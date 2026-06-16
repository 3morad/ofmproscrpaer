import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir } from "./utils.js";
import { normalizePlatform, normalizeHandle } from "./ofm/normalize.js";

const IDENTITY_COLUMNS = ["Report ID", "Date", "Creator", "Username", "Account URL", "OFM Account ID"];

// Per-platform CSV spec: file name + ordered metric columns mapped to snapshot
// fields. "views" surfaces as Impressions on TikTok/X; "comments" as Replies on X.
const PLATFORM_CSV = {
  instagram: {
    file: "instagram-performance.csv",
    metrics: [["Views", "views"], ["Likes", "likes"], ["Comments", "comments"]],
  },
  tiktok: {
    file: "tiktok-performance.csv",
    metrics: [
      ["Impressions", "views"], ["Likes", "likes"], ["Comments", "comments"],
      ["Shares", "shares"], ["Bookmarks", "bookmarks"], ["Reposts", "reposts"], ["Downloads", "downloads"],
    ],
  },
  x: {
    file: "x-performance.csv",
    metrics: [
      ["Impressions", "views"], ["Likes", "likes"], ["Replies", "comments"],
      ["Bookmarks", "bookmarks"], ["Reposts", "reposts"], ["Quotes", "quotes"],
    ],
  },
};

function socialUrlFor(platform, handle) {
  if (!handle) return "";
  if (platform === "instagram") return `https://www.instagram.com/${handle}`;
  if (platform === "tiktok") return `https://www.tiktok.com/@${handle}`;
  if (platform === "x") return `https://x.com/${handle}`;
  return "";
}

function columnsFor(platform) {
  const spec = PLATFORM_CSV[platform];
  const metricCols = ["Followers", "Following", ...spec.metrics.map(([label]) => label), "Total Media"];
  const withChange = metricCols.flatMap((label) => [label, `${label} Change`]);
  return [...IDENTITY_COLUMNS, ...withChange];
}

function rowFor(platform, account, snapshot) {
  const spec = PLATFORM_CSV[platform];
  const handle = normalizeHandle(account.handle || "");
  const row = {
    "Report ID": `${platform}:${handle}:${snapshot.date}`,
    Date: snapshot.date,
    Creator: account.creatorName || account.creatorKey || "",
    Username: handle,
    "Account URL": socialUrlFor(platform, handle),
    "OFM Account ID": account.ofmId || "",
  };
  const metrics = [
    ["Followers", "followers"],
    ["Following", "following"],
    ...spec.metrics,
    ["Total Media", "totalMedia"],
  ];
  for (const [label, field] of metrics) {
    row[label] = snapshot[field];
    row[`${label} Change`] = snapshot[`${field}Change`];
  }
  return row;
}

// Writes one CSV per platform (instagram/tiktok/x). Returns a map of the files
// actually written: { instagram: "<path>", ... }.
export async function writeRunCsvArtifacts(scrapeRun, { runDir } = {}) {
  const csvDir = path.join(runDir, "csv");
  await ensureDir(csvDir);

  const rowsByPlatform = { instagram: [], tiktok: [], x: [] };
  for (const result of scrapeRun.accounts || []) {
    const platform = normalizePlatform(result.account.platform);
    if (!rowsByPlatform[platform]) continue;
    const history = [...(result.history || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    for (const snapshot of history) {
      if (!snapshot?.date) continue;
      rowsByPlatform[platform].push(rowFor(platform, result.account, snapshot));
    }
  }

  const artifacts = {};
  for (const platform of Object.keys(rowsByPlatform)) {
    const rows = rowsByPlatform[platform];
    if (!rows.length) continue;
    const filePath = path.join(csvDir, PLATFORM_CSV[platform].file);
    await fs.writeFile(filePath, `﻿${stringifyCsv(rows, columnsFor(platform))}`, "utf8");
    artifacts[platform] = filePath;
  }
  return artifacts;
}

export function stringifyCsv(rows, columns) {
  const lines = [columns.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => csvCell(row[column])).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

function csvCell(value) {
  if (value === undefined || value === null) return "";
  const text = Array.isArray(value)
    ? value.join(", ")
    : value instanceof Date
      ? value.toISOString()
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}
