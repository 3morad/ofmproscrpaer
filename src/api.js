import { Router } from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { loadSettings, resolveProjectPath, getAirtableConfig, projectRoot } from "./config.js";
import { runDiscovery, loadDiscoveryReview } from "./ofm/discovery.js";
import { runScrape } from "./ofm/scraper.js";
import { syncRunToAirtable } from "./airtable/sync.js";
import { syncPerformanceFromRun, getPerformanceConfig } from "./airtable/performance-sync.js";
import { openPersistentContext, firstPage, gotoOfm } from "./ofm/browser.js";
import { makeRunId, ensureDir, readJson, writeJson, exists, toBool } from "./utils.js";

let activeOperation = null;
let activeAbortController = null;
let loginContext = null;
let loginPage = null;

function sse(res) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  return {
    event(name, data) {
      res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end() {
      res.end();
    },
  };
}

function captureConsole(stream) {
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args) => {
    origLog(...args);
    stream.event("log", { level: "info", message: args.join(" ") });
  };
  console.error = (...args) => {
    origErr(...args);
    stream.event("log", { level: "error", message: args.join(" ") });
  };
  return () => {
    console.log = origLog;
    console.error = origErr;
  };
}

function maskToken(token) {
  if (!token || token.length < 8) return token ? "***" : "";
  return token.slice(0, 4) + "•".repeat(8) + token.slice(-4);
}

function buildEnvFile(env) {
  const lines = [];
  const add = (key, val, comment) => {
    if (comment) lines.push(`\n# ${comment}`);
    lines.push(`${key}=${val || ""}`);
  };
  add("OFM_BASE_URL", env.OFM_BASE_URL || "https://app.ofmpro.com");
  lines.push("");
  add("AIRTABLE_TOKEN", env.AIRTABLE_TOKEN, "Airtable Personal Access Token with data.records:read and data.records:write scopes.");
  add("AIRTABLE_BASE_ID", env.AIRTABLE_BASE_ID);
  add("PERFORMANCE_BASE_ID", env.PERFORMANCE_BASE_ID || "app7A0FIh2akSwLue", "Base holding the Performance + Accounts + Models tables.");
  lines.push("");
  add("AIRTABLE_TABLE_CREATORS", env.AIRTABLE_TABLE_CREATORS || "Creators", "Optional table name overrides.");
  add("AIRTABLE_TABLE_ACCOUNTS", env.AIRTABLE_TABLE_ACCOUNTS || "Accounts");
  add("AIRTABLE_TABLE_DAILY_SNAPSHOTS", env.AIRTABLE_TABLE_DAILY_SNAPSHOTS || "Daily Snapshots");
  add("AIRTABLE_TABLE_TOP_VIDEOS", env.AIRTABLE_TABLE_TOP_VIDEOS || "Top Videos");
  add("AIRTABLE_TABLE_DAILY_INSIGHTS", env.AIRTABLE_TABLE_DAILY_INSIGHTS || "Daily Insights");
  add("AIRTABLE_TABLE_RUNS", env.AIRTABLE_TABLE_RUNS || "Runs");
  lines.push("");
  add("EXPECTED_CREATOR_COUNT", env.EXPECTED_CREATOR_COUNT || "9", "Optional operational expectations.");
  add("EXPECTED_ACCOUNT_COUNT", env.EXPECTED_ACCOUNT_COUNT || "90");
  return lines.join("\n") + "\n";
}

export function createApiRouter() {
  const router = Router();

  router.get("/status", async (_req, res) => {
    try {
      const settings = await loadSettings();
      const airtable = getAirtableConfig(settings);
      const hasToken = Boolean(airtable.token);
      const hasBaseId = Boolean(airtable.baseId);
      const loginCheckPath = path.join(settings.paths.discoveryDir, "login-check.json");
      const loginCheck = (await exists(loginCheckPath)) ? await readJson(loginCheckPath) : null;
      const reviewExists = await exists(settings.paths.reviewFile);
      let review = null;
      if (reviewExists) {
        try { review = await readJson(settings.paths.reviewFile); } catch {}
      }

      let lastRun = null;
      if (await exists(settings.paths.runsDir)) {
        const entries = await fs.readdir(settings.paths.runsDir, { withFileTypes: true });
        const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
        for (const dir of dirs.slice(0, 5)) {
          const resultPath = path.join(settings.paths.runsDir, dir, "scrape-result.json");
          if (await exists(resultPath)) {
            lastRun = await readJson(resultPath);
            const runDir = path.join(settings.paths.runsDir, dir);
            lastRun.csvUrls = await csvUrlsForRun(lastRun.runId || dir, runDir, lastRun);
            lastRun.csvAvailable = Object.keys(lastRun.csvUrls).length > 0;
            break;
          }
        }
      }

      res.json({
        airtableConfigured: hasToken && hasBaseId,
        airtableToken: hasToken ? maskToken(airtable.token) : null,
        loginCheck,
        discovery: review
          ? { reviewed: review.reviewed, counts: review.counts, generatedAt: review.generatedAt }
          : null,
        lastRun: lastRun
          ? {
              runId: lastRun.runId,
              mode: lastRun.mode,
              startedAt: lastRun.startedAt,
              endedAt: lastRun.endedAt,
              summary: lastRun.summary,
              failureCount: lastRun.failures?.length || 0,
              csvAvailable: lastRun.csvAvailable,
              csvUrls: lastRun.csvUrls,
            }
          : null,
        activeOperation,
        loginSessionOpen: Boolean(loginContext),
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/config", async (_req, res) => {
    try {
      const settings = await loadSettings();
      const airtable = getAirtableConfig(settings);
      const performance = getPerformanceConfig(settings);
      res.json({
        env: {
          OFM_BASE_URL: settings.ofm.baseUrl,
          AIRTABLE_TOKEN: maskToken(airtable.token),
          AIRTABLE_TOKEN_SET: Boolean(airtable.token),
          AIRTABLE_BASE_ID: airtable.baseId || "",
          PERFORMANCE_BASE_ID: performance.baseId || "",
          AIRTABLE_TABLE_CREATORS: airtable.tables.creators,
          AIRTABLE_TABLE_ACCOUNTS: airtable.tables.accounts,
          AIRTABLE_TABLE_DAILY_SNAPSHOTS: airtable.tables.dailySnapshots,
          AIRTABLE_TABLE_TOP_VIDEOS: airtable.tables.topVideos,
          AIRTABLE_TABLE_DAILY_INSIGHTS: airtable.tables.dailyInsights,
          AIRTABLE_TABLE_RUNS: airtable.tables.runs,
          EXPECTED_CREATOR_COUNT: String(settings.discovery.expectedCreatorCount),
          EXPECTED_ACCOUNT_COUNT: String(settings.discovery.expectedAccountCount),
        },
        settings: {
          ofm: {
            baseUrl: settings.ofm.baseUrl,
            headless: settings.ofm.headless,
            dateRangeLabel: settings.ofm.dateRangeLabel,
            navigationTimeoutMs: settings.ofm.navigationTimeoutMs,
          },
          discovery: {
            requireReviewBeforeSync: settings.discovery.requireReviewBeforeSync,
            expectedCreatorCount: settings.discovery.expectedCreatorCount,
            expectedAccountCount: settings.discovery.expectedAccountCount,
            minimumCreatorCount: settings.discovery.minimumCreatorCount,
            minimumAccountCount: settings.discovery.minimumAccountCount,
          },
          scrape: { ...settings.scrape },
          airtable: { ...settings.airtable },
        },
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.put("/config", async (req, res) => {
    try {
      const { env, settings: newSettings } = req.body;
      if (env) {
        const envPath = resolveProjectPath(".env");
        const currentEnv = {};
        if (await exists(envPath)) {
          const text = await fs.readFile(envPath, "utf8");
          for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) continue;
            const eq = trimmed.indexOf("=");
            if (eq >= 0) currentEnv[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
          }
        }
        const merged = { ...currentEnv };
        for (const [k, v] of Object.entries(env)) {
          if (k === "AIRTABLE_TOKEN" && (v === "" || v.includes("•"))) continue;
          if (k === "AIRTABLE_TOKEN_SET") continue;
          merged[k] = v;
        }
        await fs.writeFile(envPath, buildEnvFile(merged), "utf8");
      }
      if (newSettings) {
        const configPath = resolveProjectPath("config", "settings.json");
        await ensureDir(path.dirname(configPath));
        await fs.writeFile(configPath, JSON.stringify(newSettings, null, 2) + "\n", "utf8");
      }
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.post("/login/open", async (_req, res) => {
    if (activeOperation) return res.status(409).json({ error: `"${activeOperation}" is running.` });
    if (loginContext) return res.status(409).json({ error: "Login session already open." });
    try {
      const settings = await loadSettings();
      loginContext = await openPersistentContext(settings, { headless: false });
      loginPage = await firstPage(loginContext);
      await gotoOfm(loginPage, settings, "/");
      res.json({ ok: true, message: "Browser opened. Log in, then click Complete." });
    } catch (error) {
      loginContext = null;
      loginPage = null;
      res.status(500).json({ error: error.message });
    }
  });

  router.post("/login/complete", async (_req, res) => {
    if (!loginContext) return res.status(400).json({ error: "No active login session." });
    try {
      const settings = await loadSettings();
      const url = loginPage.url();
      const title = await loginPage.title().catch(() => "");
      await writeJson(path.join(settings.paths.discoveryDir, "login-check.json"), {
        checkedAt: new Date().toISOString(),
        url,
        title,
      });
      await loginContext.close();
      loginContext = null;
      loginPage = null;
      res.json({ ok: true, url, title });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.post("/login/cancel", async (_req, res) => {
    if (!loginContext) return res.json({ ok: true });
    try {
      await loginContext.close();
    } catch {}
    loginContext = null;
    loginPage = null;
    res.json({ ok: true });
  });

  router.post("/operation/stop", async (_req, res) => {
    if (!activeOperation || !activeAbortController) {
      return res.json({ ok: true, stopped: false });
    }
    const operation = activeOperation;
    activeAbortController.abort();
    res.json({ ok: true, stopped: true, operation });
  });

  router.get("/stream/discover", async (req, res) => {
    if (activeOperation) return res.status(409).json({ error: `"${activeOperation}" is running.` });
    activeOperation = "discover";
    const controller = new AbortController();
    activeAbortController = controller;
    const stream = sse(res);
    const restore = captureConsole(stream);
    try {
      const settings = await loadSettings();
      const runId = makeRunId("discover");
      const runDir = path.join(settings.paths.runsDir, runId);
      await ensureDir(runDir);
      stream.event("started", { runId });
      const result = await runDiscovery(settings, {
        runId,
        runDir,
        headless: toBool(req.query.headless, false),
        signal: controller.signal,
      });
      stream.event("result", {
        counts: result.counts,
        reviewed: result.reviewed,
        generatedAt: result.generatedAt,
      });
      stream.event("done", { ok: true });
    } catch (error) {
      if (controller.signal.aborted) {
        stream.event("stopped", { message: "Discovery stopped." });
        stream.event("done", { ok: true, stopped: true });
      } else {
        stream.event("error", { message: error.message });
      }
    } finally {
      restore();
      activeOperation = null;
      activeAbortController = null;
      stream.end();
    }
  });

  router.get("/stream/scrape", async (req, res) => {
    if (activeOperation) return res.status(409).json({ error: `"${activeOperation}" is running.` });
    activeOperation = "scrape";
    const controller = new AbortController();
    activeAbortController = controller;
    const stream = sse(res);
    const restore = captureConsole(stream);
    try {
      const settings = await loadSettings();
      const runId = makeRunId("scrape");
      const runDir = path.join(settings.paths.runsDir, runId);
      stream.event("started", { runId });
      const run = await runScrape(settings, {
        runId,
        runDir,
        dryRun: toBool(req.query.dryRun, false),
        accountFilter: req.query.account || undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        headless: toBool(req.query.headless, settings.ofm.headless),
        signal: controller.signal,
      });
      stream.event("result", {
        runId: run.runId,
        mode: run.mode,
        summary: run.summary,
        failureCount: run.failures?.length || 0,
        stopped: run.stopped,
        csvUrls: csvUrlsFromArtifacts(run.runId, run.artifacts?.csv),
      });
      if (run.stopped) stream.event("stopped", { message: "Scrape stopped.", runId });
      stream.event("done", { ok: true, runId });
    } catch (error) {
      if (controller.signal.aborted) {
        stream.event("stopped", { message: "Scrape stopped." });
        stream.event("done", { ok: true, stopped: true });
      } else {
        stream.event("error", { message: error.message });
      }
    } finally {
      restore();
      activeOperation = null;
      activeAbortController = null;
      stream.end();
    }
  });

  router.get("/stream/sync", async (req, res) => {
    if (activeOperation) return res.status(409).json({ error: `"${activeOperation}" is running.` });
    activeOperation = "sync";
    const controller = new AbortController();
    activeAbortController = controller;
    const stream = sse(res);
    const restore = captureConsole(stream);
    try {
      const settings = await loadSettings();
      let run, runDir;
      if (req.query.fromRun) {
        const artifactPath = path.resolve(String(req.query.fromRun));
        run = await readJson(artifactPath);
        runDir = path.dirname(artifactPath);
        stream.event("log", { level: "info", message: `Syncing from existing run: ${run.runId}` });
      } else {
        const runId = makeRunId("sync");
        runDir = path.join(settings.paths.runsDir, runId);
        stream.event("started", { runId });
        stream.event("log", { level: "info", message: "Scraping before sync..." });
        run = await runScrape(settings, {
          runId,
          runDir,
          dryRun: false,
          accountFilter: req.query.account || undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          headless: toBool(req.query.headless, settings.ofm.headless),
          signal: controller.signal,
        });
        if (run.stopped || controller.signal.aborted) {
          stream.event("result", {
            runId: run.runId,
            mode: run.mode,
            summary: run.summary,
            stopped: true,
            csvUrls: csvUrlsFromArtifacts(run.runId, run.artifacts?.csv),
          });
          stream.event("stopped", { message: "Sync stopped before Airtable upload.", runId });
          stream.event("done", { ok: true, stopped: true });
          return;
        }
        stream.event("log", { level: "info", message: `Scrape done: ${run.summary.scrapedAccounts} accounts. Starting Airtable sync...` });
      }
      if (controller.signal.aborted) {
        stream.event("stopped", { message: "Sync stopped." });
        stream.event("done", { ok: true, stopped: true });
        return;
      }
      const artifactPath = path.join(runDir, "scrape-result.json");
      const summary = await syncRunToAirtable(settings, run, { artifactPath });
      await writeJson(path.join(runDir, "sync-summary.json"), summary);
      stream.event("result", {
        ...summary,
        csvUrls: csvUrlsFromArtifacts(run.runId, run.artifacts?.csv),
      });
      stream.event("done", { ok: true });
    } catch (error) {
      if (controller.signal.aborted) {
        stream.event("stopped", { message: "Sync stopped." });
        stream.event("done", { ok: true, stopped: true });
      } else {
        stream.event("error", { message: error.message });
      }
    } finally {
      restore();
      activeOperation = null;
      activeAbortController = null;
      stream.end();
    }
  });

  router.get("/stream/performance", async (req, res) => {
    if (activeOperation) return res.status(409).json({ error: `"${activeOperation}" is running.` });
    activeOperation = "performance";
    const controller = new AbortController();
    activeAbortController = controller;
    const stream = sse(res);
    const restore = captureConsole(stream);
    try {
      const settings = await loadSettings();
      const dryRun = toBool(req.query.dryRun, false);
      let run, runDir;

      if (req.query.fromRun || toBool(req.query.fromLast, false)) {
        let artifactPath;
        if (req.query.fromRun) {
          artifactPath = path.resolve(String(req.query.fromRun));
        } else {
          const latest = await latestRunArtifact(settings);
          if (!latest) throw new Error("No existing run to preview from. Run a scrape first.");
          artifactPath = latest.path;
        }
        run = await readJson(artifactPath);
        runDir = path.dirname(artifactPath);
        stream.event("log", { level: "info", message: `Using existing run: ${run.runId}` });
      } else {
        const runId = makeRunId("performance");
        runDir = path.join(settings.paths.runsDir, runId);
        stream.event("started", { runId });
        stream.event("log", { level: "info", message: "Scraping before Performance sync..." });
        run = await runScrape(settings, {
          runId,
          runDir,
          dryRun: false,
          accountFilter: req.query.account || undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          headless: toBool(req.query.headless, settings.ofm.headless),
          signal: controller.signal,
        });
        if (run.stopped || controller.signal.aborted) {
          stream.event("stopped", { message: "Stopped before Performance sync.", runId });
          stream.event("done", { ok: true, stopped: true });
          return;
        }
        stream.event("log", {
          level: "info",
          message: `Scrape done: ${run.summary.scrapedAccounts} accounts. Syncing to Performance${dryRun ? " (dry-run)" : ""}...`,
        });
      }

      if (controller.signal.aborted) {
        stream.event("stopped", { message: "Performance sync stopped." });
        stream.event("done", { ok: true, stopped: true });
        return;
      }

      const summary = await syncPerformanceFromRun(settings, run, { dryRun });
      await writeJson(path.join(runDir, "performance-summary.json"), summary);
      stream.event("result", summary);
      stream.event("done", { ok: true });
    } catch (error) {
      if (controller.signal.aborted) {
        stream.event("stopped", { message: "Performance sync stopped." });
        stream.event("done", { ok: true, stopped: true });
      } else {
        stream.event("error", { message: error.message });
      }
    } finally {
      restore();
      activeOperation = null;
      activeAbortController = null;
      stream.end();
    }
  });

  router.get("/runs", async (_req, res) => {
    try {
      const settings = await loadSettings();
      if (!(await exists(settings.paths.runsDir))) return res.json([]);
      const entries = await fs.readdir(settings.paths.runsDir, { withFileTypes: true });
      const runs = [];
      const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
      for (const dir of dirs) {
        const resultPath = path.join(settings.paths.runsDir, dir, "scrape-result.json");
        if (!(await exists(resultPath))) continue;
        try {
          const data = await readJson(resultPath);
          const syncPath = path.join(settings.paths.runsDir, dir, "sync-summary.json");
          const synced = await exists(syncPath);
          const csvUrls = await csvUrlsForRun(data.runId || dir, path.join(settings.paths.runsDir, dir), data);
          runs.push({
            runId: data.runId || dir,
            dir,
            mode: data.mode,
            startedAt: data.startedAt,
            endedAt: data.endedAt,
            dryRun: data.dryRun,
            summary: data.summary,
            failureCount: data.failures?.length || 0,
            synced,
            stopped: data.stopped,
            csvAvailable: Object.keys(csvUrls).length > 0,
            csvUrls,
          });
        } catch {}
      }
      res.json(runs);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/runs/:id", async (req, res) => {
    try {
      const settings = await loadSettings();
      const runDir = path.join(settings.paths.runsDir, req.params.id);
      const resultPath = path.join(runDir, "scrape-result.json");
      if (!(await exists(resultPath))) return res.status(404).json({ error: "Run not found." });
      const data = await readJson(resultPath);
      const syncPath = path.join(runDir, "sync-summary.json");
      const syncSummary = (await exists(syncPath)) ? await readJson(syncPath) : null;
      const csvUrls = await csvUrlsForRun(req.params.id, runDir, data);
      res.json({
        ...data,
        syncSummary,
        artifactPath: resultPath,
        csvAvailable: Object.keys(csvUrls).length > 0,
        csvUrls,
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/runs/:id/csv", async (req, res) => {
    try {
      const settings = await loadSettings();
      const runDir = resolveRunDir(settings, req.params.id);
      const resultPath = path.join(runDir, "scrape-result.json");
      if (!(await exists(resultPath))) return res.status(404).json({ error: "Run not found." });
      const data = await readJson(resultPath);
      const platform = req.query.platform ? String(req.query.platform) : undefined;
      const csvPath = csvPathForRun(runDir, data, platform);
      if (!(await exists(csvPath))) return res.status(404).json({ error: "CSV not found for this run." });
      res.download(csvPath, `${data.runId || req.params.id}-${platform || "performance"}.csv`);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/review", async (_req, res) => {
    try {
      const settings = await loadSettings();
      if (!(await exists(settings.paths.reviewFile))) {
        return res.json(null);
      }
      res.json(await readJson(settings.paths.reviewFile));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.put("/review", async (req, res) => {
    try {
      const settings = await loadSettings();
      await writeJson(settings.paths.reviewFile, req.body);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  return router;
}

async function latestRunArtifact(settings) {
  if (!(await exists(settings.paths.runsDir))) return null;
  const entries = await fs.readdir(settings.paths.runsDir, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
  for (const dir of dirs) {
    const p = path.join(settings.paths.runsDir, dir, "scrape-result.json");
    if (await exists(p)) return { path: p, dir };
  }
  return null;
}

const CSV_FILES = {
  instagram: "instagram-performance.csv",
  tiktok: "tiktok-performance.csv",
  x: "x-performance.csv",
};

function csvPathForRun(runDir, runData = {}, platform) {
  const csv = runData.artifacts?.csv;
  if (platform) {
    if (csv && typeof csv === "object" && csv[platform]) return csv[platform];
    return path.join(runDir, "csv", CSV_FILES[platform] || CSV_FILES.instagram);
  }
  if (csv && typeof csv === "object") {
    const first = Object.values(csv)[0];
    if (first) return first;
  }
  if (typeof csv === "string") return csv;
  return path.join(runDir, "csv", CSV_FILES.instagram);
}

// Returns { instagram: "<url>", ... } for the platform CSVs that exist on disk.
async function csvUrlsForRun(runId, runDir, runData) {
  const urls = {};
  for (const platform of Object.keys(CSV_FILES)) {
    if (await exists(csvPathForRun(runDir, runData, platform))) {
      urls[platform] = `/api/runs/${encodeURIComponent(runId)}/csv?platform=${platform}`;
    }
  }
  return urls;
}

function csvUrlsFromArtifacts(runId, csv) {
  const urls = {};
  if (csv && typeof csv === "object") {
    for (const platform of Object.keys(csv)) {
      urls[platform] = `/api/runs/${encodeURIComponent(runId)}/csv?platform=${platform}`;
    }
  }
  return urls;
}

function resolveRunDir(settings, runId) {
  const runsRoot = path.resolve(settings.paths.runsDir);
  const runDir = path.resolve(runsRoot, String(runId));
  if (runDir !== runsRoot && runDir.startsWith(`${runsRoot}${path.sep}`)) return runDir;
  throw new Error("Invalid run id.");
}
