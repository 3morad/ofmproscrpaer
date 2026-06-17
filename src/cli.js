#!/usr/bin/env node
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { assertAirtableConfigured, loadSettings } from "./config.js";
import { openPersistentContext, firstPage, gotoOfm } from "./ofm/browser.js";
import { runDiscovery } from "./ofm/discovery.js";
import { runScrape } from "./ofm/scraper.js";
import { syncRunToAirtable } from "./airtable/sync.js";
import { syncPerformanceFromRun, assertPerformanceConfigured } from "./airtable/performance-sync.js";
import { ensureDir, makeRunId, parseArgs, readJson, toBool, writeJson } from "./utils.js";

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { options } = parseArgs(rest);
  const settings = await loadSettings();

  switch (command) {
    case "login":
      await login(settings, options);
      break;
    case "discover":
      await discover(settings, options);
      break;
    case "scrape":
      await scrape(settings, options);
      break;
    case "sync":
      await sync(settings, options);
      break;
    case "performance":
      await performance(settings, options);
      break;
    case "daily":
      await daily(settings, options);
      break;
    default:
      printHelp();
      process.exitCode = command ? 1 : 0;
  }
}

async function login(settings, options) {
  const context = await openPersistentContext(settings, { headless: false });
  const page = await firstPage(context);
  await gotoOfm(page, settings, "/");

  console.log("OFM Pro is open in a persistent browser profile.");
  console.log("Log in completely, confirm you can see the account overview, then press Enter here.");

  const rl = readline.createInterface({ input, output });
  await rl.question("");
  rl.close();

  await writeJson(path.join(settings.paths.discoveryDir, "login-check.json"), {
    checkedAt: new Date().toISOString(),
    url: page.url(),
    title: await page.title().catch(() => ""),
  });
  await context.close();
  console.log("Login session saved.");
}

async function discover(settings, options) {
  const runId = makeRunId("discover");
  const runDir = path.join(settings.paths.runsDir, runId);
  await ensureDir(runDir);
  const review = await runDiscovery(settings, {
    runId,
    runDir,
    headless: toBool(options.headless, false),
  });

  console.log(`Discovery complete: ${review.counts.creators} creators, ${review.counts.accounts} accounts.`);
  console.log(`Review file: ${settings.paths.reviewFile}`);
  if (review.counts.needsReview) {
    console.log(`${review.counts.needsReview} accounts need manual review before sync.`);
  }
}

async function scrape(settings, options) {
  const runId = makeRunId("scrape");
  const runDir = path.join(settings.paths.runsDir, runId);
  const run = await runScrape(settings, {
    runId,
    runDir,
    dryRun: toBool(options["dry-run"], false),
    accountFilter: options.account,
    limit: options.limit,
    headless: toBool(options.headless, settings.ofm.headless),
  });

  console.log(`Scrape artifact: ${path.join(runDir, "scrape-result.json")}`);
  if (run.artifacts?.csv) {
    console.log(`CSV artifact: ${run.artifacts.csv}`);
  }
  console.log(
    `Scraped ${run.summary.scrapedAccounts}/${run.summary.requestedAccounts} accounts with ${run.summary.failedAccounts} failures.`,
  );
}

async function sync(settings, options) {
  assertAirtableConfigured(settings);

  let run;
  let runDir;
  if (options["from-run"]) {
    const artifactPath = path.resolve(String(options["from-run"]));
    run = await readJson(artifactPath);
    runDir = path.dirname(artifactPath);
  } else {
    const runId = makeRunId("sync");
    runDir = path.join(settings.paths.runsDir, runId);
    run = await runScrape(settings, {
      runId,
      runDir,
      dryRun: false,
      accountFilter: options.account,
      limit: options.limit,
      headless: toBool(options.headless, settings.ofm.headless),
    });
  }

  const artifactPath = path.join(runDir, "scrape-result.json");
  const summary = await syncRunToAirtable(settings, run, { artifactPath });
  await writeJson(path.join(runDir, "sync-summary.json"), summary);
  console.log("Airtable sync complete:");
  for (const [key, value] of Object.entries(summary)) {
    console.log(`- ${key}: ${value}`);
  }
}

async function performance(settings, options) {
  assertPerformanceConfigured(settings);

  let run;
  let runDir;
  if (options["from-run"]) {
    const artifactPath = path.resolve(String(options["from-run"]));
    run = await readJson(artifactPath);
    runDir = path.dirname(artifactPath);
  } else {
    const runId = makeRunId("performance");
    runDir = path.join(settings.paths.runsDir, runId);
    run = await runScrape(settings, {
      runId,
      runDir,
      dryRun: false,
      accountFilter: options.account,
      limit: options.limit,
      headless: toBool(options.headless, settings.ofm.headless),
    });
  }

  const dryRun = toBool(options["dry-run"], false);
  const summary = await syncPerformanceFromRun(settings, run, { dryRun });
  await writeJson(path.join(runDir, "performance-summary.json"), summary);
  console.log(dryRun ? "Performance DRY-RUN (nothing written):" : "Performance sync complete:");
  console.log(`- rows ${dryRun ? "that would upsert" : "upserted"}: ${dryRun ? summary.candidateRows : summary.performanceRowsUpserted}/${summary.candidateRows}`);
  for (const [platform, info] of Object.entries(summary.perPlatform || {})) {
    console.log(`    ${platform} (${info.table}): ${dryRun ? info.candidateRows : info.rowsUpserted}/${info.candidateRows} rows`);
  }
  console.log(`- accounts matched: ${summary.matchedAccounts} (unmatched: ${summary.unmatchedAccounts})`);
  if (summary.createdAccounts) console.log(`- accounts auto-created in Airtable: ${summary.createdAccounts}`);
  if (summary.wouldCreateAccounts) console.log(`- accounts that would be auto-created: ${summary.wouldCreateAccounts}`);
  const methods = Object.entries(summary.matchMethods || {}).map(([k, v]) => `${k} ${v}`).join(", ");
  if (methods) console.log(`- match methods: ${methods}`);
  for (const item of (summary.wouldCreate || []).slice(0, 25)) {
    console.log(`    would create: ${item.creator || "?"} / ${item.platform}:${item.handle}`);
  }
  if (summary.unmatched.length) {
    console.log("- unmatched (creator not in Airtable):");
    for (const item of summary.unmatched.slice(0, 25)) {
      console.log(`    ${item.creator || "?"} / ${item.handle}`);
    }
  }
}

// Full unattended pipeline for the scheduler: discover the current OFM account
// list, auto-approve the review, then scrape + sync to the Performance tables.
async function daily(settings, options) {
  assertPerformanceConfigured(settings);
  const headless = toBool(options.headless, true);

  // 1) Discover the current account list from OFM.
  const discRunId = makeRunId("discover");
  const discRunDir = path.join(settings.paths.runsDir, discRunId);
  await ensureDir(discRunDir);
  console.log("[1/3] Discovering accounts...");
  const review = await runDiscovery(settings, { runId: discRunId, runDir: discRunDir, headless });
  console.log(`Discovered ${review.counts.creators} creators / ${review.counts.accounts} accounts.`);

  // Safety net: don't auto-approve + scrape on a clearly broken discovery.
  if (review.counts.accounts < settings.discovery.minimumAccountCount) {
    throw new Error(
      `Discovery found only ${review.counts.accounts} accounts (minimum ${settings.discovery.minimumAccountCount}). Aborting before scrape so the previous data isn't replaced with a bad run.`,
    );
  }

  // 2) Auto-confirm the review so the scrape can run unattended.
  review.reviewed = true;
  review.status = "reviewed";
  for (const account of review.accounts || []) account.needsReview = false;
  await writeJson(settings.paths.reviewFile, review);
  console.log("[2/3] Review auto-confirmed.");

  // 3) Scrape + sync to the platform Performance tables.
  console.log("[3/3] Scraping + syncing to Performance...");
  const perfRunId = makeRunId("performance");
  const perfRunDir = path.join(settings.paths.runsDir, perfRunId);
  const run = await runScrape(settings, { runId: perfRunId, runDir: perfRunDir, dryRun: false, headless });
  const summary = await syncPerformanceFromRun(settings, run);
  await writeJson(path.join(perfRunDir, "performance-summary.json"), summary);

  console.log("Daily run complete:");
  console.log(`- scraped ${run.summary.scrapedAccounts}/${run.summary.requestedAccounts} accounts (failed ${run.summary.failedAccounts})`);
  for (const [platform, info] of Object.entries(summary.perPlatform || {})) {
    console.log(`  ${platform} -> ${info.table}: ${info.rowsUpserted}/${info.candidateRows} rows`);
  }
  if (summary.createdAccounts) console.log(`- auto-created ${summary.createdAccounts} Account records`);
  if (summary.unmatchedAccounts) console.log(`- unmatched accounts (creator not in Airtable): ${summary.unmatchedAccounts}`);
}

function printHelp() {
  console.log(`
OFM Pro Analytics Scraper

Commands:
  npm run login                 Open OFM Pro and save a persistent login session
  npm run discover              Auto-discover creators/accounts into review JSON
  npm run scrape -- --dry-run   Scrape analytics and write local artifacts only
  npm run sync                  Scrape and sync normalized records to Airtable
  npm run performance           Scrape and upsert daily metrics to the Performance base
  npm run daily                 Discover + auto-approve review + scrape + sync (used by the scheduler)

Useful options:
  --headless                    Run browser headless
  --account <text>              Limit scrape/sync to matching account/creator text
  --limit <number>              Limit number of accounts, useful for smoke tests
  --from-run <file>             Sync an existing scrape-result.json artifact
`);
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exitCode = 1;
});
