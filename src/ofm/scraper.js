import path from "node:path";
import { firstPage, gotoOfm, openPersistentContext } from "./browser.js";
import { attachNetworkCapture } from "./network-capture.js";
import { fetchDirectAccountAnalytics } from "./direct-api.js";
import { computeDailyDeltas, markInactivity } from "./deltas.js";

const INACTIVE_FLATLINE_DAYS = 7;
import { extractAnalyticsFromNetwork } from "./network-extractors.js";
import {
  extractHistoryFromPage,
  extractOverviewFromPage,
  extractTopVideosFromPage,
} from "./page-extractors.js";
import { loadDiscoveryReview, validateDiscoveryReview } from "./discovery.js";
import { ensureDir, safeFilename, sleep, summarizeError, uniqueBy, writeJson } from "../utils.js";
import { writeRunCsvArtifacts } from "../csv-export.js";

export async function loadActiveAccounts(settings, options = {}) {
  const review = await loadDiscoveryReview(settings);
  const validation = validateDiscoveryReview(review, settings, {
    allowUnreviewed: options.allowUnreviewed || options.dryRun || false,
    includeInactive: options.includeInactive ?? settings.scrape?.includeInactive ?? false,
  });
  if (!validation.ok && !options.allowInvalid) {
    throw new Error(validation.errors.join("\n"));
  }
  return {
    review,
    accounts: validation.activeAccounts,
    warnings: validation.errors,
  };
}

export async function runScrape(
  settings,
  { runId, runDir, dryRun = false, accountFilter, limit, headless, signal } = {},
) {
  await ensureDir(runDir);
  const startedAt = new Date().toISOString();
  const { accounts, warnings } = await loadActiveAccounts(settings, { dryRun });
  const selectedAccounts = accounts
    .filter((account) => {
      if (!accountFilter) return true;
      const needle = String(accountFilter).toLowerCase();
      return [account.accountKey, account.handle, account.creatorKey, account.creatorName]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    })
    .slice(0, limit ? Number(limit) : undefined);

  const context = await openPersistentContext(settings, { headless: headless ?? settings.ofm.headless });
  const page = await firstPage(context);
  const results = [];
  const failures = [];
  let stopped = Boolean(signal?.aborted);
  const abortHandler = () => {
    stopped = true;
    context.close().catch(() => {});
  };
  signal?.addEventListener("abort", abortHandler, { once: true });

  try {
    for (const account of selectedAccounts) {
      if (signal?.aborted) {
        stopped = true;
        break;
      }
      try {
        const result = await scrapeAccountWithRetries(page, settings, { account, runDir, runId, signal });
        results.push(result);
        console.log(`scraped ${account.accountKey}: ${result.history.length} history rows, ${result.topVideos.length} videos`);
      } catch (error) {
        if (signal?.aborted || stopped) {
          stopped = true;
          console.log(`scrape stopped while processing ${account.accountKey}`);
          break;
        }
        const failure = {
          accountKey: account.accountKey,
          handle: account.handle,
          creatorKey: account.creatorKey,
          error: summarizeError(error),
        };
        failures.push(failure);
        console.error(`failed ${account.accountKey}: ${failure.error}`);
      }
    }
  } finally {
    signal?.removeEventListener("abort", abortHandler);
    await context.close().catch(() => {});
  }

  const run = {
    runId,
    mode: dryRun ? "dry-run" : "scrape",
    startedAt,
    endedAt: new Date().toISOString(),
    dryRun,
    warnings,
    summary: {
      requestedAccounts: selectedAccounts.length,
      scrapedAccounts: results.length,
      failedAccounts: failures.length,
      stoppedAccounts: stopped ? Math.max(selectedAccounts.length - results.length - failures.length, 0) : 0,
      historyRows: results.reduce((sum, result) => sum + result.history.length, 0),
      topVideos: results.reduce((sum, result) => sum + result.topVideos.length, 0),
    },
    stopped,
    accounts: results,
    failures,
  };

  const artifactPath = path.join(runDir, "scrape-result.json");
  const csvArtifacts = await writeRunCsvArtifacts(run, { runDir, artifactPath });
  run.artifacts = { json: artifactPath, csv: csvArtifacts };
  await writeJson(artifactPath, run);
  return run;
}

async function scrapeAccountWithRetries(page, settings, args) {
  let lastError;
  for (let attempt = 0; attempt <= settings.scrape.retryCount; attempt += 1) {
    throwIfAborted(args.signal);
    try {
      return await scrapeAccount(page, settings, args);
    } catch (error) {
      lastError = error;
      throwIfAborted(args.signal);
      if (attempt < settings.scrape.retryCount) {
        await sleep(settings.scrape.retryDelayMs);
      }
    }
  }
  throw lastError;
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new Error("Operation stopped by user.");
  }
}

async function scrapeAccount(page, settings, { account, runDir }) {
  const directOnly = isDirectOnlyScrape(settings);
  if (!directOnly && !account.analyticsUrl) {
    throw new Error("Missing analyticsUrl. Review discovery output and fill this account URL.");
  }

  const label = account.accountKey || account.handle;
  const capture = directOnly ? emptyCapture() : attachNetworkCapture(page, { runDir, label, settings });
  const startedAt = new Date().toISOString();
  const referenceDate = new Date();

  try {
    if (directOnly) {
      await ensureDirectApiContext(page, settings, account);
      const direct = await fetchDirectAccountAnalytics(page, settings, account, { runDir, label, referenceDate });
      const captures = await capture.stop();
      const network = await extractAnalyticsFromNetwork(captures, account, referenceDate);
      const overview = mergeOverview(account, network.overview, direct.overview);
      const history = mergeByDate(direct.history, network.history);
      const topVideos = selectTopVideos(
        uniqueBy([...direct.topVideos, ...network.topVideos], (video) => video.videoKey || video.sourceUrl),
      );

      if (!history.length) {
        throw new Error(
          `No history rows found for ${account.accountKey}. Direct API errors: ${direct.errors.map((item) => item.error).join(" | ") || "none"}`,
        );
      }

      return {
        account,
        scrapedAt: new Date().toISOString(),
        startedAt,
        endedAt: new Date().toISOString(),
        overview,
        history,
        topVideos,
        rawCaptures: captures,
        extraction: {
          networkHistoryRows: network.history.length,
          directHistoryRows: direct.history.length,
          uiHistoryRows: 0,
          networkTopVideos: network.topVideos.length,
          directTopVideos: direct.topVideos.length,
          uiTopVideos: 0,
          directApiErrors: direct.errors,
          directApiRequests: direct.requests,
          mode: "direct-api",
        },
      };
    }

    await gotoOfm(page, settings, account.analyticsUrl, { waitForNetworkIdle: false });
    await waitForAccountPageSignal(page, settings);
    await assertNotPublicPage(page, account);

    const direct = await fetchDirectAccountAnalytics(page, settings, account, { runDir, label, referenceDate });
    const needsUi =
      settings.scrape.captureScreenshots ||
      !Object.keys(direct.overview || {}).length ||
      (!direct.history.length && settings.scrape.historyUiFallback) ||
      (direct.topVideos.length < 3 && settings.scrape.topVideosUiFallback);

    if (needsUi) {
      await waitForAnalyticsReady(page, settings);
    }
    await assertNotPublicPage(page, account);

    if (needsUi && settings.scrape.ensureDateRange !== false) {
      await ensureDateRange(page, settings);
      await waitForAnalyticsReady(page, settings);
    }

    if (settings.scrape.captureScreenshots) {
      await page.screenshot({
        path: path.join(runDir, `${safeFilename(label)}-overview.png`),
        fullPage: true,
      }).catch(() => {});
    }

    const pageLooksReady = await isAnalyticsPage(page);
    const uiOverview = pageLooksReady && settings.scrape.overviewUiFallback
      ? await extractOverviewFromPage(page, account, referenceDate)
      : {};
    const uiHistory = pageLooksReady && !direct.history.length && settings.scrape.historyUiFallback
      ? await extractHistoryFromPage(page, settings, referenceDate)
      : [];
    if (!direct.history.length && settings.scrape.captureScreenshots) {
      await page.screenshot({
        path: path.join(runDir, `${safeFilename(label)}-history.png`),
        fullPage: true,
      }).catch(() => {});
    }
    const uiVideos = pageLooksReady && direct.topVideos.length < 3 && settings.scrape.topVideosUiFallback
      ? await extractTopVideosFromPage(page, account, referenceDate, settings)
      : [];
    if (direct.topVideos.length < 3 && settings.scrape.captureScreenshots) {
      await page.screenshot({
        path: path.join(runDir, `${safeFilename(label)}-top-videos.png`),
        fullPage: true,
      }).catch(() => {});
    }
    const captures = await capture.stop();
    const network = await extractAnalyticsFromNetwork(captures, account, referenceDate);

    const overview = mergeOverview(account, network.overview, direct.overview, uiOverview);

    const history = mergeByDate(direct.history, network.history, uiHistory);
    const topVideos = selectTopVideos(
      uniqueBy([...direct.topVideos, ...uiVideos, ...network.topVideos], (video) => video.videoKey || video.sourceUrl),
    );
    if (!history.length) {
      throw new Error(
        `No history rows found for ${account.accountKey}. Direct API errors: ${direct.errors.map((item) => item.error).join(" | ") || "none"}`,
      );
    }

    return {
      account,
      scrapedAt: new Date().toISOString(),
      startedAt,
      endedAt: new Date().toISOString(),
      overview,
      history,
      topVideos,
      rawCaptures: captures,
      extraction: {
        networkHistoryRows: network.history.length,
        directHistoryRows: direct.history.length,
        uiHistoryRows: uiHistory.length,
        networkTopVideos: network.topVideos.length,
        directTopVideos: direct.topVideos.length,
        uiTopVideos: uiVideos.length,
        directApiErrors: direct.errors,
        directApiRequests: direct.requests,
      },
    };
  } catch (error) {
    await capture.stop();
    throw error;
  }
}

async function ensureDateRange(page, settings) {
  const label = settings.ofm.dateRangeLabel;
  if (!label) return;
  const text = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
  if (text.includes(label)) return;

  await page.getByText(/Last \d+ days|Today|Yesterday/i).first().click().catch(() => {});
  await page.getByText(label, { exact: true }).first().click().catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: settings.scrape.uiNetworkIdleMs || 3000 }).catch(() => {});
  await page.waitForTimeout(settings.scrape.pageSettleMs || 600);
}

function isDirectOnlyScrape(settings) {
  return settings.scrape.captureScreenshots === false &&
    settings.scrape.ensureDateRange === false &&
    settings.scrape.historyUiFallback !== true &&
    settings.scrape.topVideosUiFallback !== true &&
    settings.scrape.overviewUiFallback !== true;
}

async function ensureDirectApiContext(page, settings, account) {
  const url = page.url();
  const isOfmPage = url.startsWith(settings.ofm.baseUrl);
  if (!isOfmPage) {
    await gotoOfm(page, settings, "/dashboard/accounts", { waitForNetworkIdle: false });
    await waitForAccountPageSignal(page, settings);
  }
  await assertNotPublicPage(page, account);
}

async function waitForAccountPageSignal(page, settings) {
  await page.waitForFunction(() => {
    const body = document.body?.innerText || "";
    const path = location.pathname || "";
    return /Analytics for|Profile Overview|Total Views|History|Top Videos/i.test(body) ||
      /\/auth\/login|\/getstarted|\/pricing|\/signup/i.test(path) ||
      /Get Started Free|Already have an account\?\s*Sign in|Sign in/i.test(body);
  }, null, { timeout: settings.scrape.initialPageTimeoutMs || 12000 }).catch(() => {});
  await page.waitForTimeout(settings.scrape.pageSettleMs || 600);
}

async function assertNotPublicPage(page, account) {
  const url = page.url();
  const body = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
  const redirectedToPublicPage = /\/auth\/login|\/getstarted|\/pricing|\/signup/i.test(new URL(url).pathname) ||
    /Get Started Free|Already have an account\?\s*Sign in/i.test(body);
  if (redirectedToPublicPage) {
    throw new Error(
      `OFM Pro session is not authenticated for ${account.accountKey}. Run npm run login, sign in, then retry.`,
    );
  }
}

async function isAnalyticsPage(page) {
  const body = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
  return /Analytics for|Profile Overview|Total Views|History|Top Videos/i.test(body);
}

async function waitForAnalyticsReady(page, settings) {
  await page.waitForFunction(() => {
    const body = document.body?.innerText || "";
    return /Analytics for/i.test(body) &&
      (/Profile Overview/i.test(body) || /Total Views/i.test(body) || /History/i.test(body));
  }, null, { timeout: settings.scrape.initialPageTimeoutMs || 12000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: settings.scrape.uiNetworkIdleMs || 3000 }).catch(() => {});
  await page.waitForTimeout(settings.scrape.pageSettleMs || 600);
}

function mergeByDate(...rowGroups) {
  const byDate = new Map();
  for (const rows of rowGroups) {
    for (const row of rows || []) {
      if (!row?.date) continue;
      byDate.set(row.date, { ...(byDate.get(row.date) || {}), ...row });
    }
  }
  const merged = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  // Derive day-over-day deltas, then flag the date the account went dormant.
  return markInactivity(computeDailyDeltas(merged), INACTIVE_FLATLINE_DAYS);
}

function emptySafe(obj) {
  return Object.fromEntries(Object.entries(obj || {}).filter(([, value]) => value !== null && value !== undefined));
}

function mergeOverview(account, networkOverview = {}, directOverview = {}, uiOverview = {}) {
  const metricFields = {
    trackedSince: firstDefined(directOverview.trackedSince, networkOverview.trackedSince, uiOverview.trackedSince, account.trackedSince),
    posts: firstDefined(directOverview.posts, networkOverview.posts, uiOverview.posts, account.posts),
    followers: firstDefined(directOverview.followers, networkOverview.followers, uiOverview.followers, account.followers),
    following: firstDefined(directOverview.following, networkOverview.following, uiOverview.following, account.following),
    views: firstDefined(directOverview.views, networkOverview.views, uiOverview.views, account.views),
    likes: firstDefined(directOverview.likes, networkOverview.likes, uiOverview.likes, account.likes),
    comments: firstDefined(directOverview.comments, networkOverview.comments, uiOverview.comments, account.comments),
  };
  const identityFields = {
    handle: account.handle || uiOverview.handle || directOverview.handle || networkOverview.handle,
    displayName: account.displayName || uiOverview.displayName || directOverview.displayName || networkOverview.displayName,
    bio: account.bio || uiOverview.bio || directOverview.bio || networkOverview.bio,
    profileImageUrl: account.profileImageUrl,
  };
  const merged = {
    ...identityFields,
    ...metricFields,
    ...emptySafe(networkOverview),
    ...emptySafe(directOverview),
    ...emptySafe(uiOverview),
    ...identityFields,
    ...metricFields,
  };
  const profileImageUrl = [
    account.profileImageUrl,
    uiOverview.profileImageUrl,
    directOverview.profileImageUrl,
    networkOverview.profileImageUrl,
  ].find(isUsableProfileImageUrl);

  return emptySafe({
    ...merged,
    handle: merged.handle || account.handle,
    profileImageUrl: profileImageUrl || merged.profileImageUrl,
  });
}

function isUsableProfileImageUrl(url) {
  return Boolean(url) && !/\/assets\/logos\/|\/assets\/landing-page\/|ofm-pro-logo|favicon/i.test(String(url));
}

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== "");
}

function emptyCapture() {
  return {
    records: [],
    async stop() {
      return [];
    },
  };
}

function selectTopVideos(videos = []) {
  return [...videos]
    .sort((a, b) => {
      const rankA = Number.isFinite(a.rank) ? a.rank : Number.MAX_SAFE_INTEGER;
      const rankB = Number.isFinite(b.rank) ? b.rank : Number.MAX_SAFE_INTEGER;
      if (rankA !== rankB) return rankA - rankB;
      return (b.views || 0) - (a.views || 0);
    })
    .slice(0, 3)
    .map((video, index) => ({ ...video, rank: index + 1 }));
}
