import {
  metricKey,
  normalizeHandle,
  normalizePlatform,
  parseInteger,
  parseIsoDate,
  parsePercent,
  withChangeFields,
} from "./normalize.js";
import { slugify } from "../utils.js";

export function parseMetricCell(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const joined = lines.join(" ");
  const percentToken = joined.match(/[+-]?\d+(?:\.\d+)?%/);
  const signedTokens = [...joined.matchAll(/[+-]\s*\d[\d,]*(?:\.\d+)?(?!%)/g)].map((match) => match[0]);
  const numberTokens = [...joined.matchAll(/(?<![+\-\d.])\d[\d,]*(?:\.\d+)?(?![%\d.])/g)].map(
    (match) => match[0],
  );

  const value = parseInteger(numberTokens[0] ?? lines[0]);
  const change = parseInteger(signedTokens[0] ?? (numberTokens.length > 1 ? numberTokens[1] : null));
  const percent = parsePercent(percentToken?.[0]);
  return { value, change, percent, raw: text };
}

export function parseHistoryRowFromCells(cells, referenceDate = new Date()) {
  if (!cells?.length) return null;
  const date = parseIsoDate(cells[0], referenceDate);
  if (!date) return null;

  const row = { date };
  const columns = ["followers", "following", "views", "likes", "comments", "totalMedia"];
  for (let i = 0; i < columns.length; i += 1) {
    const parsed = parseMetricCell(cells[i + 1]);
    withChangeFields(columns[i], row, parsed.value, parsed.change, parsed.percent);
  }
  return row;
}

export function parseOverviewText(text, account = {}, referenceDate = new Date()) {
  const body = String(text || "");
  const overview = {};

  const title = body.match(/Analytics for\s+([^\n]+)/i);
  const handle = account.handle || normalizeHandle(title?.[1] || "");
  if (handle) overview.handle = handle;

  const trackedSince = body.match(/Tracked since\s+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/i);
  if (trackedSince) overview.trackedSince = parseIsoDate(trackedSince[1], referenceDate);

  for (const label of ["Followers", "Following", "Posts", "Total Views", "Total Likes", "Total Comments"]) {
    const key = metricKey(label);
    const regex = new RegExp(`${label.replace(" ", "\\s+")}\\s+([\\d,.]+)`, "i");
    const match = body.match(regex);
    if (match && key) overview[key === "totalMedia" ? "posts" : key] = parseInteger(match[1]);
  }

  return overview;
}

export function parseTopVideoText(text, referenceDate = new Date()) {
  const raw = String(text || "");
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const joined = lines.join(" ");
  const ageLabel = joined.match(/\b(?:today|yesterday|\d+\s+days?\s+ago)\b/i)?.[0] || null;
  const publishedDate = parseIsoDate(ageLabel, referenceDate);
  const handle = normalizeHandle(joined.match(/@([a-zA-Z0-9._-]+)/)?.[1] || "");
  const isNew = /\bNEW\b/i.test(joined);

  const numbers = [];
  for (const line of lines) {
    if (ageLabel && line.toLowerCase().includes(ageLabel.toLowerCase())) continue;
    if (/^@/.test(line) || /^new$/i.test(line)) continue;
    for (const match of line.matchAll(/(?<![+\-\d.])\d[\d,]*(?:\.\d+)?(?![%\d.])/g)) {
      numbers.push(parseInteger(match[0]));
    }
  }

  const captionLines = lines.filter((line) => {
    if (ageLabel && line.toLowerCase().includes(ageLabel.toLowerCase())) return false;
    if (/^@/.test(line)) return false;
    if (/^new$/i.test(line)) return false;
    if (/^\d[\d,]*$/.test(line)) return false;
    return true;
  });

  return {
    publishedLabel: ageLabel,
    publishedDate,
    handle: handle || null,
    isNew,
    views: numbers[0] ?? null,
    likes: numbers[1] ?? null,
    comments: numbers[2] ?? null,
    caption: captionLines.join("\n").trim() || null,
    rawText: raw,
  };
}

export function accountKeyFor({ creatorKey, creatorName, platform, handle, id, url }) {
  const resolvedCreatorKey = creatorKey || slugify(creatorName) || "unknown-creator";
  const resolvedPlatform = normalizePlatform(platform || url || "unknown");
  const resolvedHandle = normalizeHandle(handle || id || url || "unknown-account");
  return `${resolvedCreatorKey}:${resolvedPlatform}:${resolvedHandle}`;
}
