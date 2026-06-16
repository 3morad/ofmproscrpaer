import { AirtableClient } from "./client.js";
import { normalizeHandle } from "../ofm/normalize.js";
import { compactObject, slugify } from "../utils.js";

// Scraper platform keys are instagram/tiktok/x; the Accounts table uses
// Instagram/TikTok/Twitter. Normalize both sides to a shared key for matching.
function normalizePlatformKey(value) {
  const raw = String(value || "").toLowerCase();
  if (raw.includes("instagram")) return "instagram";
  if (raw.includes("tiktok")) return "tiktok";
  if (raw.includes("twitter") || raw === "x" || raw.includes("x.com")) return "x";
  return raw || "";
}

// Usernames in Airtable are sometimes suffixed to disambiguate shared handles
// (e.g. the TikTok "spyonelliee" is stored as "spyonelliee_tt").
function usernameHandle(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/_(tt|ig|x|tw|yt)$/i, "");
}

export function getPerformanceConfig(settings) {
  const env = settings.env || process.env;
  const perf = settings.performance || {};
  return {
    token: env.AIRTABLE_TOKEN,
    baseId: env.PERFORMANCE_BASE_ID || perf.baseId,
    tables: perf.tables || {
      instagram: "Instagram Performance",
      tiktok: "TikTok Performance",
      x: "X Performance",
    },
    accountsTable: perf.accountsTable || "Accounts",
    modelsTable: perf.modelsTable || "Models",
    sinceDate: perf.sinceDate || null,
    source: perf.source || "OFM Pro",
    autoCreateAccounts: perf.autoCreateAccounts !== false,
    newAccountStatus: perf.newAccountStatus || "Active",
    batchSize: 10,
    requestsPerSecond: settings.airtable?.requestsPerSecond || 4,
    typecast: true,
  };
}

export function assertPerformanceConfigured(settings) {
  const config = getPerformanceConfig(settings);
  const missing = [];
  if (!config.token) missing.push("AIRTABLE_TOKEN");
  if (!config.baseId) missing.push("PERFORMANCE_BASE_ID");
  if (missing.length) {
    throw new Error(`Missing Performance Airtable config: ${missing.join(", ")}. Add them to .env.`);
  }
  return config;
}

// Build a creator-anchored index of Accounts:
//  - byCreatorPlatform: "modelId|platform" -> [{ handle, id }]
//  - exactHandle:       "platform:handle"  -> id   (cross-creator fallback)
// modelSlugToId maps a slugified Model name to its record id so scraped creators
// (which carry a creatorKey/creatorName) can be tied to the right Model.
function buildAccountIndex(accountRecords, modelSlugToId) {
  const byCreatorPlatform = new Map();
  const exactHandle = new Map();

  for (const record of accountRecords) {
    const fields = record.fields || {};
    const platform = normalizePlatformKey(fields.Platform);
    if (!platform) continue;

    const handles = new Set();
    if (fields["Account URL"]) handles.add(normalizeHandle(fields["Account URL"]));
    if (fields.Username) handles.add(usernameHandle(fields.Username));

    for (const handle of handles) {
      if (!handle) continue;
      const key = `${platform}:${handle}`;
      if (!exactHandle.has(key)) exactHandle.set(key, record.id);
    }

    const modelId = Array.isArray(fields.Model) ? fields.Model[0] : undefined;
    if (modelId) {
      const groupKey = `${modelId}|${platform}`;
      if (!byCreatorPlatform.has(groupKey)) byCreatorPlatform.set(groupKey, []);
      byCreatorPlatform.get(groupKey).push({ handles: [...handles].filter(Boolean), id: record.id });
    }
  }
  return { byCreatorPlatform, exactHandle };
}

// Resolve a scraped account to an Account record id. Creator (Model) is the anchor:
// scope candidates to the same creator + platform, and use the handle only to pick
// among that creator's accounts — never across creators.
function resolveAccountId(account, index, modelSlugToId) {
  const platform = normalizePlatformKey(account.platform);
  const handle = normalizeHandle(account.handle || "");
  const creatorSlug = account.creatorKey || slugify(account.creatorName || "");
  const modelId = modelSlugToId.get(creatorSlug);

  if (modelId) {
    const candidates = index.byCreatorPlatform.get(`${modelId}|${platform}`) || [];
    if (candidates.length === 1) {
      return { id: candidates[0].id, method: "creator-unique" };
    }
    if (candidates.length > 1) {
      const exact = candidates.find((c) => c.handles.includes(handle));
      if (exact) return { id: exact.id, method: "creator+handle" };

      // Tiebreak within this creator's accounts only (safe: same creator).
      const fuzzy = candidates.filter((c) =>
        c.handles.some(
          (h) => h.length >= 5 && handle.length >= 5 && (h.startsWith(handle) || handle.startsWith(h)),
        ),
      );
      const uniqueIds = [...new Set(fuzzy.map((c) => c.id))];
      if (uniqueIds.length === 1) return { id: uniqueIds[0], method: "creator+fuzzy" };

      return { id: null, method: "ambiguous", candidates: candidates.map((c) => c.handles[0]) };
    }
    // No accounts for this creator+platform — fall through to a handle fallback.
  }

  const fallback = index.exactHandle.get(`${platform}:${handle}`);
  if (fallback) return { id: fallback, method: "handle" };

  return { id: null, method: modelId ? "no-account-for-creator" : "no-creator-match" };
}

const AIRTABLE_PLATFORM_NAME = { instagram: "Instagram", tiktok: "TikTok", x: "Twitter" };

function socialUrlFor(platform, handle) {
  if (!handle) return undefined;
  if (platform === "instagram") return `https://www.instagram.com/${handle}`;
  if (platform === "tiktok") return `https://www.tiktok.com/@${handle}`;
  if (platform === "x") return `https://x.com/${handle}`;
  return undefined;
}

// Fields for an Account record auto-created when OFM has an account whose creator
// (Model) already exists in Airtable but the account itself is missing.
function newAccountFields(account, modelId, config) {
  const platform = normalizePlatformKey(account.platform);
  const handle = normalizeHandle(account.handle || "");
  return compactObject({
    Username: handle,
    Platform: AIRTABLE_PLATFORM_NAME[platform] || account.platform,
    Model: [modelId],
    "Account URL": socialUrlFor(platform, handle),
    Status: config.newAccountStatus,
  });
}

// Platform-specific metric fields. OFM's "views" maps to "Impressions" on
// TikTok/X, and "comments" maps to "Replies" on X. Each platform table only has
// the fields relevant to it.
const PLATFORM_METRIC_FIELDS = {
  instagram: (s) => ({
    Views: s.views,
    "Views Change": s.viewsChange,
    Likes: s.likes,
    "Likes Change": s.likesChange,
    Comments: s.comments,
    "Comments Change": s.commentsChange,
  }),
  tiktok: (s) => ({
    Impressions: s.views,
    "Impressions Change": s.viewsChange,
    Likes: s.likes,
    "Likes Change": s.likesChange,
    Comments: s.comments,
    "Comments Change": s.commentsChange,
    Shares: s.shares,
    "Shares Change": s.sharesChange,
    Bookmarks: s.bookmarks,
    "Bookmarks Change": s.bookmarksChange,
    Reposts: s.reposts,
    "Reposts Change": s.repostsChange,
    Downloads: s.downloads,
    "Downloads Change": s.downloadsChange,
  }),
  x: (s) => ({
    Impressions: s.views,
    "Impressions Change": s.viewsChange,
    Likes: s.likes,
    "Likes Change": s.likesChange,
    Replies: s.comments,
    "Replies Change": s.commentsChange,
    Bookmarks: s.bookmarks,
    "Bookmarks Change": s.bookmarksChange,
    Reposts: s.reposts,
    "Reposts Change": s.repostsChange,
    Quotes: s.quotes,
    "Quotes Change": s.quotesChange,
  }),
};

function performanceFields(account, snapshot, accountRecordId, source, platform) {
  const handle = normalizeHandle(account.handle || "");
  // Only the Account link + raw metrics are written. Model / Platform / Account
  // URL are lookups derived from the linked Account (single source of truth).
  const common = {
    "Report ID": `${platform}:${handle}:${snapshot.date}`,
    Date: snapshot.date,
    Account: [accountRecordId],
    Source: source,
    Notes: snapshot.note,
    Followers: snapshot.followers,
    "Followers Change": snapshot.followersChange,
    Following: snapshot.following,
    "Following Change": snapshot.followingChange,
    "Total Media": snapshot.totalMedia,
    "Total Media Change": snapshot.totalMediaChange,
  };
  const metricFields = (PLATFORM_METRIC_FIELDS[platform] || PLATFORM_METRIC_FIELDS.instagram)(snapshot);
  return compactObject({ ...common, ...metricFields });
}

export async function syncPerformanceFromRun(settings, scrapeRun, { dryRun = false } = {}) {
  const config = assertPerformanceConfigured(settings);
  const client = new AirtableClient(config);

  const modelRecords = await client.listRecords(config.modelsTable, { fields: ["Model Name"] });
  const modelSlugToId = new Map();
  for (const record of modelRecords) {
    const name = record.fields?.["Model Name"];
    if (name) modelSlugToId.set(slugify(name), record.id);
  }

  const accountRecords = await client.listRecords(config.accountsTable, {
    fields: ["Username", "Platform", "Account URL", "Model"],
  });
  const index = buildAccountIndex(accountRecords, modelSlugToId);

  // Pass 1: resolve to an existing Account, or queue creation when the creator
  // (Model) exists in Airtable but the account record itself is missing.
  const matched = []; // { result, account, recordId }
  const toCreate = []; // { result, account, modelId }
  const unmatched = [];
  const matchMethods = {};

  for (const result of scrapeRun.accounts || []) {
    const account = result.account;
    const match = resolveAccountId(account, index, modelSlugToId);

    if (match.id) {
      matched.push({ result, account, recordId: match.id });
      matchMethods[match.method] = (matchMethods[match.method] || 0) + 1;
      continue;
    }

    const creatorSlug = account.creatorKey || slugify(account.creatorName || "");
    const modelId = modelSlugToId.get(creatorSlug);
    if (modelId) {
      toCreate.push({ result, account, modelId });
    } else {
      unmatched.push({
        accountKey: account.accountKey,
        creator: account.creatorKey,
        handle: normalizeHandle(account.handle || ""),
        reason: "no-creator-in-airtable",
      });
    }
  }

  // Pass 2: auto-create the missing accounts (creator known) so they link.
  let createdAccounts = 0;
  const wouldCreate = toCreate.map(({ account }) => ({
    accountKey: account.accountKey,
    creator: account.creatorKey,
    platform: normalizePlatformKey(account.platform),
    handle: normalizeHandle(account.handle || ""),
  }));

  if (toCreate.length && config.autoCreateAccounts && !dryRun) {
    const newRecords = toCreate.map(({ account, modelId }) => ({
      fields: newAccountFields(account, modelId, config),
    }));
    const created = await client.createRecords(config.accountsTable, newRecords);
    created.forEach((record, i) => {
      matched.push({ result: toCreate[i].result, account: toCreate[i].account, recordId: record.id });
    });
    createdAccounts = created.length;
    if (created.length) matchMethods.created = (matchMethods.created || 0) + created.length;
  }

  // Build the daily rows, bucketed by platform (one table per platform).
  const recordsByPlatform = { instagram: [], tiktok: [], x: [] };
  const skippedPlatforms = {};
  for (const { result, account, recordId } of matched) {
    const platform = normalizePlatformKey(account.platform);
    if (!recordsByPlatform[platform]) {
      skippedPlatforms[platform] = (skippedPlatforms[platform] || 0) + 1;
      continue;
    }
    for (const snapshot of result.history || []) {
      if (!snapshot?.date) continue;
      if (config.sinceDate && snapshot.date < config.sinceDate) continue;
      recordsByPlatform[platform].push({
        fields: performanceFields(account, snapshot, recordId, config.source, platform),
      });
    }
  }

  // Upsert each platform's rows into its own table.
  const perPlatform = {};
  let candidateRows = 0;
  let rowsUpserted = 0;
  for (const platform of Object.keys(recordsByPlatform)) {
    const rows = recordsByPlatform[platform];
    const table = config.tables[platform];
    candidateRows += rows.length;
    let upserted = 0;
    if (!dryRun && table && rows.length) {
      const synced = await client.batchUpsert(table, rows, ["Report ID"]);
      upserted = synced.length;
    }
    rowsUpserted += upserted;
    perPlatform[platform] = { table, candidateRows: rows.length, rowsUpserted: upserted };
  }

  return {
    dryRun,
    performanceRowsUpserted: rowsUpserted,
    candidateRows,
    perPlatform,
    matchedAccounts: matched.length,
    createdAccounts,
    wouldCreateAccounts: dryRun || !config.autoCreateAccounts ? wouldCreate.length : 0,
    wouldCreate: dryRun || !config.autoCreateAccounts ? wouldCreate : [],
    matchMethods,
    unmatchedAccounts: unmatched.length,
    unmatched,
    sinceDate: config.sinceDate,
    baseId: config.baseId,
  };
}
