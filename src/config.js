import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exists, toBool, toInt } from "./utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(__dirname, "..");

const defaultSettings = {
  ofm: {
    baseUrl: "https://app.ofmpro.com",
    apiBaseUrl: "https://api.ofmpro.com",
    storageDir: "data/browser-profile",
    headless: false,
    dateRangeLabel: "Last 30 days",
    navigationTimeoutMs: 60000,
    requestCapture: {
      maxBodyBytes: 1_000_000,
      urlAllowlist: [
        "api",
        "analytics",
        "account",
        "accounts",
        "creator",
        "creators",
        "history",
        "media",
        "metrics",
        "snapshot",
        "video",
        "videos",
      ],
    },
  },
  discovery: {
    startPaths: ["/dashboard/accounts", "/dashboard/creators"],
    platforms: [
      { key: "instagram", label: "Instagram", param: "INSTAGRAM" },
      { key: "tiktok", label: "TikTok", param: "TIKTOK" },
      { key: "x", label: "Twitter / X", param: "TWITTER" },
    ],
    reviewFile: "data/discovery/accounts.review.json",
    requireReviewBeforeSync: true,
    expectedCreatorCount: 9,
    expectedAccountCount: 90,
    minimumCreatorCount: 7,
    minimumAccountCount: 75,
  },
  scrape: {
    retryCount: 2,
    retryDelayMs: 3000,
    accountConcurrency: 1,
    captureScreenshots: false,
    maxHistoryPages: 20,
    historyUiFallback: false,
    topVideosUiFallback: false,
    overviewUiFallback: false,
    directApiRequestTimeoutMs: 10000,
    initialPageTimeoutMs: 12000,
    uiWaitMs: 8000,
    uiNetworkIdleMs: 3000,
    pageSettleMs: 600,
    ensureDateRange: false,
    // Scrape every discovered account, even ones OFM marks inactive (OFM's
    // active/inactive flag can be wrong / out of sync).
    includeInactive: true,
  },
  airtable: {
    batchSize: 10,
    requestsPerSecond: 4,
    typecast: true,
    linkRecords: true,
  },
  performance: {
    baseId: "app7A0FIh2akSwLue",
    tables: {
      instagram: "Instagram Performance",
      tiktok: "TikTok Performance",
      x: "X Performance",
    },
    accountsTable: "Accounts",
    modelsTable: "Models",
    sinceDate: "2026-06-01",
    source: "OFM Pro",
    autoCreateAccounts: true,
    newAccountStatus: "Active",
  },
};

function deepMerge(base, override) {
  if (!override || typeof override !== "object" || Array.isArray(override)) return base;
  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      merged[key] = deepMerge(base?.[key] || {}, value);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function parseEnv(text) {
  const env = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const equalsIndex = line.indexOf("=");
    if (equalsIndex < 0) continue;
    const key = line.slice(0, equalsIndex).trim();
    let value = line.slice(equalsIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

export function resolveProjectPath(...parts) {
  const joined = path.join(...parts);
  return path.isAbsolute(joined) ? joined : path.join(projectRoot, joined);
}

export async function loadEnv() {
  const envPath = resolveProjectPath(".env");
  if (!(await exists(envPath))) return {};
  return parseEnv(await fs.readFile(envPath, "utf8"));
}

export async function loadSettings() {
  const env = await loadEnv();
  const configPath = resolveProjectPath("config", "settings.json");
  let settings = { ...defaultSettings };

  if (await exists(configPath)) {
    const config = JSON.parse(await fs.readFile(configPath, "utf8"));
    settings = deepMerge(settings, config);
  }

  settings.ofm.baseUrl = env.OFM_BASE_URL || process.env.OFM_BASE_URL || settings.ofm.baseUrl;
  settings.ofm.headless = toBool(process.env.OFM_HEADLESS, settings.ofm.headless);
  settings.discovery.expectedCreatorCount = toInt(
    env.EXPECTED_CREATOR_COUNT || process.env.EXPECTED_CREATOR_COUNT,
    settings.discovery.expectedCreatorCount,
  );
  settings.discovery.expectedAccountCount = toInt(
    env.EXPECTED_ACCOUNT_COUNT || process.env.EXPECTED_ACCOUNT_COUNT,
    settings.discovery.expectedAccountCount,
  );

  settings.paths = {
    reviewFile: resolveProjectPath(settings.discovery.reviewFile),
    storageDir: resolveProjectPath(settings.ofm.storageDir),
    runsDir: resolveProjectPath("data", "runs"),
    discoveryDir: resolveProjectPath("data", "discovery"),
  };

  settings.env = { ...env, ...process.env };
  return settings;
}

export function getAirtableConfig(settings) {
  const env = settings.env || process.env;
  return {
    token: env.AIRTABLE_TOKEN,
    baseId: env.AIRTABLE_BASE_ID,
    tables: {
      creators: env.AIRTABLE_TABLE_CREATORS || "Creators",
      accounts: env.AIRTABLE_TABLE_ACCOUNTS || "Accounts",
      dailySnapshots: env.AIRTABLE_TABLE_DAILY_SNAPSHOTS || "Daily Snapshots",
      topVideos: env.AIRTABLE_TABLE_TOP_VIDEOS || "Top Videos",
      dailyInsights: env.AIRTABLE_TABLE_DAILY_INSIGHTS || "Daily Insights",
      runs: env.AIRTABLE_TABLE_RUNS || "Runs",
    },
    batchSize: settings.airtable.batchSize,
    requestsPerSecond: settings.airtable.requestsPerSecond,
    typecast: settings.airtable.typecast,
    linkRecords: settings.airtable.linkRecords,
  };
}

export function assertAirtableConfigured(settings) {
  const config = getAirtableConfig(settings);
  const missing = [];
  if (!config.token) missing.push("AIRTABLE_TOKEN");
  if (!config.baseId) missing.push("AIRTABLE_BASE_ID");
  if (missing.length) {
    throw new Error(`Missing Airtable configuration: ${missing.join(", ")}. Add them to .env.`);
  }
  return config;
}
