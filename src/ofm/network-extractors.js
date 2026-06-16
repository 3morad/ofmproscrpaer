import fs from "node:fs/promises";
import {
  normalizeHandle,
  normalizePlatform,
  parseInteger,
  parseIsoDate,
  parsePercent,
} from "./normalize.js";
import { accountKeyFor } from "./ui-parsers.js";
import { compactObject, slugify, uniqueBy } from "../utils.js";

const metricAliases = {
  followers: ["followers", "follower_count", "followers_count", "followersCount", "totalFollowers"],
  followersChange: ["followers_change", "followerChange", "followersDelta", "newFollowers"],
  followersChangePercent: ["followers_change_percent", "followersChangePercent", "followersGrowthRate"],
  following: ["following", "following_count", "followingCount"],
  followingChange: ["following_change", "followingChange", "followingDelta"],
  followingChangePercent: ["following_change_percent", "followingChangePercent"],
  views: ["views", "view_count", "total_views", "viewsCount", "totalViews"],
  viewsChange: ["views_change", "viewsChange", "viewsDelta"],
  viewsChangePercent: ["views_change_percent", "viewsChangePercent", "viewsGrowthRate"],
  likes: ["likes", "like_count", "total_likes", "likesCount", "totalLikes"],
  likesChange: ["likes_change", "likesChange", "likesDelta"],
  likesChangePercent: ["likes_change_percent", "likesChangePercent"],
  comments: ["comments", "comment_count", "total_comments", "commentsCount", "totalComments"],
  commentsChange: ["comments_change", "commentsChange", "commentsDelta"],
  commentsChangePercent: ["comments_change_percent", "commentsChangePercent"],
  totalMedia: ["totalMedia", "total_media", "media_count", "tracked_media_count", "mediaCount", "posts", "postsCount"],
  totalMediaChange: ["total_media_change", "totalMediaChange", "mediaDelta", "postsChange"],
  totalMediaChangePercent: ["total_media_change_percent", "totalMediaChangePercent", "postsChangePercent"],
  shares: ["total_shares", "shares", "share_count", "sharesCount", "totalShares"],
  bookmarks: ["total_bookmarks", "bookmarks", "bookmark_count", "saves", "totalBookmarks"],
  reposts: ["total_reposts", "reposts", "repost_count", "totalReposts"],
  downloads: ["total_downloads", "downloads", "download_count", "totalDownloads"],
  quotes: ["total_quotes", "quotes", "quote_count", "totalQuotes"],
};

export async function loadCapturedJson(captureRecords) {
  const payloads = [];
  for (const record of captureRecords || []) {
    if (!record.file || !record.file.endsWith(".json")) continue;
    try {
      const text = await fs.readFile(record.file, "utf8");
      payloads.push({ record, json: JSON.parse(text) });
    } catch {
      // Ignore non-JSON bodies saved with JSON-like content type.
    }
  }
  return payloads;
}

export async function extractAccountsFromNetwork(captureRecords) {
  const payloads = await loadCapturedJson(captureRecords);
  const candidates = [];

  for (const payload of payloads) {
    walk(payload.json, (value, path) => {
      if (!isPlainObject(value)) return;
      const account = normalizeAccountObject(value, path.join("."));
      if (account) candidates.push({ ...account, sources: [`network:${payload.record.url}`] });
    });
  }

  return uniqueBy(candidates, (candidate) => candidate.accountKey);
}

export async function extractCreatorsFromNetwork(captureRecords) {
  const payloads = await loadCapturedJson(captureRecords);
  const creators = [];

  for (const payload of payloads) {
    if (!/\/creators\/fetch/i.test(payload.record.url || "")) continue;
    const items = payload.json?.data?.items;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const creator = normalizeCreatorObject(item);
      if (creator) creators.push({ ...creator, sources: [`network:${payload.record.url}`] });
    }
  }

  return uniqueBy(creators, (creator) => creator.creatorKey);
}

export async function extractAnalyticsFromNetwork(captureRecords, account, referenceDate = new Date()) {
  const payloads = await loadCapturedJson(captureRecords);
  return extractAnalyticsFromPayloads(payloads, account, referenceDate);
}

export function extractAnalyticsFromPayloads(payloads, account, referenceDate = new Date()) {
  const overviewCandidates = [];
  const history = [];
  const topVideos = [];

  for (const payload of payloads) {
    walk(payload.json, (value, path) => {
      if (!isPlainObject(value)) return;

      const overview = normalizeOverviewObject(value, account, referenceDate);
      if (overview) overviewCandidates.push(overview);

      const snapshot = normalizeSnapshotObject(value, referenceDate);
      if (snapshot) history.push(snapshot);

      const video = normalizeVideoObject(value, account, referenceDate, path.join("."));
      if (video) topVideos.push(video);
    });
  }

  const overview = overviewCandidates.sort((a, b) => Object.keys(b).length - Object.keys(a).length)[0] || {};

  return {
    overview,
    history: uniqueBy(history, (row) => row.date).sort((a, b) => a.date.localeCompare(b.date)),
    topVideos: uniqueBy(topVideos, (video) => video.videoKey || video.sourceUrl || video.ofmId),
  };
}

function normalizeAccountObject(obj, pathHint) {
  if (obj.account_data && obj.creator_data) {
    return normalizeOfmCreatorAccountObject(obj);
  }

  const handle =
    firstPresent(obj, ["handle", "username", "userName", "accountName", "socialHandle", "slug"]) ||
    socialUrlHandle(obj);
  const platform = normalizePlatform(
    firstPresent(obj, ["platform", "type", "network", "provider", "socialNetwork"]) || socialUrl(obj) || pathHint,
  );
  const creatorName =
    firstPresent(obj, ["creatorName", "modelName", "talentName", "name"]) ||
    nestedName(obj.creator || obj.model || obj.talent);
  const creatorKey = slugify(firstPresent(obj, ["creatorKey", "creatorSlug"]) || creatorName);
  const url = firstPresent(obj, ["analyticsUrl", "url", "href", "profileUrl", "socialUrl"]);
  const id = firstPresent(obj, ["id", "_id", "accountId", "profileId"]);

  if (!handle && !id && !url) return null;
  if (!handle && !String(pathHint).match(/account|profile|creator|social/i)) return null;

  const normalizedHandle = normalizeHandle(handle || url || id);
  if (!normalizedHandle) return null;

  return compactObject({
    accountKey: accountKeyFor({ creatorKey, creatorName, platform, handle: normalizedHandle, id, url }),
    creatorKey: creatorKey || "unknown-creator",
    creatorName: creatorName || "Unknown Creator",
    platform,
    handle: normalizedHandle,
    displayName: firstPresent(obj, ["displayName", "fullName", "name", "title"]),
    analyticsUrl: url && /^https?:\/\//i.test(url) ? url : undefined,
    ofmId: id ? String(id) : undefined,
    profileImageUrl: firstPresent(obj, ["avatar", "avatarUrl", "profileImage", "profileImageUrl", "imageUrl"]),
    active: true,
    confidence: handle ? "high" : "medium",
  });
}

function normalizeCreatorObject(obj) {
  const name = firstPresent(obj, ["name", "displayName", "fullName", "title"]);
  const id = firstPresent(obj, ["id", "_id", "creatorId", "user_creator_id"]);
  if (!name || !id) return null;

  const accountCount = Array.isArray(obj.accounts) ? parseInteger(obj.accounts[0]?.count) : undefined;
  return compactObject({
    creatorKey: slugify(name),
    name,
    ofmId: String(id),
    accountCount,
    active: true,
    lastSeenAt: new Date().toISOString(),
  });
}

function normalizeOfmCreatorAccountObject(obj) {
  const accountData = obj.account_data || {};
  const creatorData = obj.creator_data || {};
  const handle = normalizeHandle(accountData.username || accountData.handle || "");
  const platform = normalizePlatform(accountData.platform || "");
  const creatorName = creatorData.name || accountData.nickname || "Unknown Creator";
  const creatorKey = slugify(creatorName) || "unknown-creator";
  const accountId = obj.id || accountData.id;

  if (!handle || !platform || !accountId) return null;

  return compactObject({
    accountKey: `${platform}:${handle}`,
    creatorKey,
    creatorName,
    platform,
    handle,
    displayName: accountData.nickname || creatorName,
    ofmId: String(accountId),
    profileImageUrl: accountData.avatar_url || accountData.avatarUrl,
    active: accountData.status ? String(accountData.status).toUpperCase() === "ACTIVE" : true,
    confidence: "high",
  });
}

function normalizeOverviewObject(obj, account, referenceDate) {
  const metrics = pickMetrics(obj);
  const handle = normalizeHandle(firstPresent(obj, ["handle", "username", "accountName"]) || account.handle);
  const trackedSince = parseIsoDate(firstPresent(obj, ["trackedSince", "tracked_since", "createdAt"]), referenceDate);
  const trackedSinceOfm = parseIsoDate(firstPresent(obj, ["tracked_at", "created_at"]), referenceDate);

  if (!handle && Object.keys(metrics).length < 2) return null;

  return compactObject({
    handle,
    displayName: firstPresent(obj, ["displayName", "fullName", "nickname", "name"]),
    bio: firstPresent(obj, ["bio", "description"]),
    profileImageUrl: firstPresent(obj, ["avatar", "avatar_url", "avatarUrl", "profileImage", "profileImageUrl", "imageUrl"]),
    trackedSince: trackedSince || trackedSinceOfm,
    posts: metrics.totalMedia,
    followers: metrics.followers,
    following: metrics.following,
    views: metrics.views,
    likes: metrics.likes,
    comments: metrics.comments,
  });
}

function normalizeSnapshotObject(obj, referenceDate) {
  const date = parseIsoDate(
    firstPresent(obj, ["date", "day", "snapshot_date", "snapshotDate", "createdAt", "timestamp"]),
    referenceDate,
  );
  if (!date) return null;

  const metrics = pickMetrics(obj);
  const metricCount = ["followers", "following", "views", "likes", "comments", "totalMedia"].filter(
    (key) => metrics[key] !== undefined,
  ).length;
  if (metricCount < 2) return null;

  return compactObject({ date, ...metrics });
}

function normalizeVideoObject(obj, account, referenceDate, pathHint) {
  const isVideoPath = /video|videos|media|post|posts|reel|tiktok/i.test(pathHint);
  const id = firstPresent(obj, ["id", "_id", "videoId", "mediaId", "postId", "shortcode"]);
  const sourceUrl = firstPresent(obj, ["sourceUrl", "share_url", "url", "permalink", "postUrl", "videoUrl", "externalUrl"]);
  const thumbnailUrl = firstPresent(obj, [
    "thumbnailUrl",
    "thumbnail_url",
    "thumbnail",
    "coverUrl",
    "display_url",
    "imageUrl",
    "previewUrl",
  ]);
  const caption = firstPresent(obj, ["caption", "description", "text", "title"]);
  const metrics = pickMetrics(obj);

  if (!isVideoPath && !sourceUrl && !thumbnailUrl) return null;
  if (metrics.views === undefined && metrics.likes === undefined && metrics.comments === undefined) return null;

  const observedDate = new Date().toISOString().slice(0, 10);
  const publishedDate = parseIsoDate(firstPresent(obj, ["publishedAt", "createdAt", "date"]), referenceDate);
  const videoId = id ? String(id) : sourceUrl || thumbnailUrl || caption;
  if (!videoId) return null;

  return compactObject({
    videoKey: `${account.accountKey || "unknown"}:${slugify(videoId).slice(0, 80)}`,
    ofmId: id ? String(id) : undefined,
    observedDate,
    publishedDate,
    publishedLabel: firstPresent(obj, ["publishedLabel", "ageLabel"]),
    sourceUrl,
    thumbnailUrl,
    caption,
    views: metrics.views,
    likes: metrics.likes,
    comments: metrics.comments,
    isNew: Boolean(firstPresent(obj, ["isNew", "new"])),
  });
}

function pickMetrics(obj) {
  const metrics = {};
  for (const [normalized, aliases] of Object.entries(metricAliases)) {
    const value = firstPresent(obj, aliases);
    if (value === undefined || value === null || value === "") continue;
    metrics[normalized] = normalized.endsWith("Percent") ? parsePercent(value) : parseInteger(value);
  }
  return compactObject(metrics);
}

function firstPresent(obj, keys) {
  for (const key of keys) {
    if (obj?.[key] !== undefined && obj?.[key] !== null && obj?.[key] !== "") return obj[key];
  }
  return undefined;
}

function nestedName(value) {
  if (!value || typeof value !== "object") return undefined;
  return firstPresent(value, ["name", "displayName", "fullName", "title"]);
}

function socialUrl(obj) {
  return firstPresent(obj, ["profileUrl", "socialUrl", "instagramUrl", "tiktokUrl", "twitterUrl", "xUrl"]);
}

function socialUrlHandle(obj) {
  const url = socialUrl(obj);
  return url ? normalizeHandle(url) : undefined;
}

function walk(value, visitor, path = []) {
  visitor(value, path);
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, visitor, [...path, String(index)]));
  } else if (isPlainObject(value)) {
    Object.entries(value).forEach(([key, child]) => walk(child, visitor, [...path, key]));
  }
}

function isPlainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}
