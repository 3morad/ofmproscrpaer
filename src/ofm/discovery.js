import path from "node:path";
import { openPersistentContext, firstPage, gotoOfm, absoluteOfmUrl } from "./browser.js";
import { attachNetworkCapture } from "./network-capture.js";
import { extractAccountsFromNetwork, extractCreatorsFromNetwork } from "./network-extractors.js";
import { extractOfmAccountRows, extractAccountsFromPage } from "./page-extractors.js";
import { normalizeHandle } from "./normalize.js";
import { compactObject, ensureDir, readJson, safeFilename, slugify, writeJson } from "../utils.js";

const STATUS_WORDS = /^(active|inactive|paused|archived)$/i;
const NUMERIC = /^[\d.,%+\-\s]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWN_PLATFORMS = new Set([
  "instagram",
  "tiktok",
  "x",
  "youtube",
  "snapchat",
  "threads",
  "facebook",
  "reddit",
]);

export async function runDiscovery(settings, { runId, runDir, headless, signal } = {}) {
  await ensureDir(runDir);
  const context = await openPersistentContext(settings, { headless: headless ?? false });
  const page = await firstPage(context);
  const capture = attachNetworkCapture(page, { runDir, label: "discovery", settings });
  const byUuid = new Map();
  const fallbackCandidates = [];
  const visited = [];
  const errors = [];

  const platforms = settings.discovery.platforms?.length
    ? settings.discovery.platforms
    : [{ key: "instagram", label: "Instagram" }];
  let stopped = Boolean(signal?.aborted);
  const abortHandler = () => {
    stopped = true;
    context.close().catch(() => {});
  };
  signal?.addEventListener("abort", abortHandler, { once: true });

  try {
    // Each platform's Accounts list is a direct URL: /dashboard/accounts?platform=TIKTOK.
    // Navigate to each one rather than clicking through the sidebar.
    for (const platform of platforms) {
      if (signal?.aborted) {
        stopped = true;
        break;
      }
      const param = platform.param || platform.label;
      const url = absoluteOfmUrl(settings, `/dashboard/accounts?platform=${encodeURIComponent(param)}`);
      try {
        await gotoOfm(page, settings, url);
        await page.waitForTimeout(1200);
        visited.push(url);

        await collectAccountsAcrossPages(page, byUuid, platform.key, url);

        await page.screenshot({
          path: path.join(runDir, `discovery-${safeFilename(platform.key)}.png`),
          fullPage: true,
        }).catch(() => {});
      } catch (error) {
        if (signal?.aborted || stopped) {
          stopped = true;
          break;
        }
        errors.push({ url, error: `${platform.label}: ${error.message}` });
      }
    }

    // Loose fallback: if the structured pass found nothing, scrape anchors/text.
    if (byUuid.size === 0) {
      fallbackCandidates.push(...(await extractAccountsFromPage(page, settings)));
    }

    // Creators page enriches creator names where rows were ambiguous.
    try {
      if (signal?.aborted) {
        stopped = true;
        throw new Error("Discovery stopped by user.");
      }
      const creatorsUrl = absoluteOfmUrl(settings, "/dashboard/creators");
      await gotoOfm(page, settings, creatorsUrl);
      await page.waitForTimeout(800);
      await autoScroll(page);
      visited.push(creatorsUrl);
      await page.screenshot({
        path: path.join(runDir, "discovery-creators.png"),
        fullPage: true,
      }).catch(() => {});
    } catch (error) {
      if (signal?.aborted || stopped) {
        stopped = true;
      } else {
        errors.push({ url: "/dashboard/creators", error: error.message });
      }
    }
  } finally {
    await capture.stop();
    signal?.removeEventListener("abort", abortHandler);
    await context.close().catch(() => {});
  }

  if (stopped || signal?.aborted) {
    throw new Error("Discovery stopped by user.");
  }

  const networkCandidates = await extractAccountsFromNetwork(capture.records);
  const networkCreators = await extractCreatorsFromNetwork(capture.records);
  const structured = [...byUuid.values()];
  const merged = [...structured, ...networkCandidates, ...fallbackCandidates]
    // Drop non-account noise the network walker picks up from chart/timeseries
    // payloads: entries with a non-social "platform" or a raw UUID as the handle.
    .filter((account) => KNOWN_PLATFORMS.has(account.platform) && !UUID_RE.test(account.handle || ""));
  const accounts = dedupeByIdentity(merged)
    .map((account) => ({
      active: true,
      ...account,
      needsReview:
        account.confidence !== "high" ||
        account.creatorKey === "unknown-creator" ||
        !account.handle,
    }))
    .sort((a, b) => a.accountKey.localeCompare(b.accountKey));

  const creators = buildCreators(accounts, networkCreators);
  const review = {
    generatedAt: new Date().toISOString(),
    runId,
    reviewed: false,
    status: "review_required",
    instructions:
      "Review creators/accounts, fix handles/platforms/analyticsUrl if needed, then set reviewed to true before npm run sync.",
    expectedCreatorCount: settings.discovery.expectedCreatorCount,
    expectedAccountCount: settings.discovery.expectedAccountCount,
    counts: {
      creators: creators.length,
      accounts: accounts.length,
      needsReview: accounts.filter((account) => account.needsReview).length,
    },
    visited,
    errors,
    creators,
    accounts,
  };

  await writeJson(settings.paths.reviewFile, review);
  await writeJson(path.join(runDir, "discovery.review.json"), review);
  return review;
}

// Turn one extracted account row into a normalized account candidate, keyed by UUID.
function ingestRow(byUuid, row, platform, baseUrl) {
  if (!row?.uuid || byUuid.has(row.uuid)) return;

  const cells = (row.cells || []).filter(Boolean);
  const handle = normalizeHandle(cells[0] || "");
  const creatorRaw = cells.find(
    (cell, index) => index > 0 && !STATUS_WORDS.test(cell) && !NUMERIC.test(cell) && cell !== cells[0],
  );
  const creatorName = creatorRaw || "Unknown Creator";
  const creatorKey = slugify(creatorName) || "unknown-creator";
  const analyticsUrl = new URL(`/dashboard/accounts/${row.uuid}`, baseUrl).toString();
  const accountKey = `${platform}:${handle || row.uuid}`;

  byUuid.set(row.uuid, compactObject({
    accountKey,
    creatorKey,
    creatorName,
    platform,
    handle: handle || undefined,
    displayName: creatorRaw || undefined,
    analyticsUrl,
    ofmId: row.uuid,
    profileImageUrl: row.profileImageUrl || undefined,
    active: !cells.some((cell) => /^inactive$/i.test(cell)),
    confidence: handle ? "high" : "medium",
    sources: [`ui:${analyticsUrl}`],
  }));
}

// Collapse accounts that are the same real profile (same platform + handle)
// but arrived from different sources with different keys — e.g. the UI row
// "x:sophiluvxo" (creator known) and the network walker's "unknown-creator:x:sophiluvxo".
// The richer record (real creator + analytics URL) wins; the other fills any gaps.
function dedupeByIdentity(list) {
  const byIdentity = new Map();
  for (const account of list) {
    const identity = account.handle
      ? `${account.platform}:${account.handle.toLowerCase()}`
      : account.accountKey;
    const existing = byIdentity.get(identity);
    if (!existing) {
      byIdentity.set(identity, account);
      continue;
    }
    const [best, other] = scoreAccount(account) > scoreAccount(existing)
      ? [account, existing]
      : [existing, account];
    byIdentity.set(identity, { ...compactObject(other), ...compactObject(best) });
  }
  return [...byIdentity.values()];
}

function scoreAccount(account) {
  let score = 0;
  if (account.analyticsUrl) score += 3;
  if (account.creatorKey && account.creatorKey !== "unknown-creator") score += 3;
  if (account.ofmId) score += 1;
  if (account.confidence === "high") score += 1;
  return score;
}

export async function loadDiscoveryReview(settings) {
  return readJson(settings.paths.reviewFile);
}

export function validateDiscoveryReview(review, settings, { allowUnreviewed = false, includeInactive = false } = {}) {
  const errors = [];
  // When includeInactive is set, scrape every discovered account regardless of
  // OFM's active/inactive flag (which can be out of sync).
  const activeAccounts = (review.accounts || []).filter(
    (account) => includeInactive || account.active !== false,
  );
  const activeCreators = new Set(activeAccounts.map((account) => account.creatorKey).filter(Boolean));

  if (settings.discovery.requireReviewBeforeSync && !allowUnreviewed && review.reviewed !== true) {
    errors.push(`Discovery review is not approved. Set "reviewed": true in ${settings.discovery.reviewFile}.`);
  }

  if (activeCreators.size < settings.discovery.minimumCreatorCount) {
    errors.push(
      `Only ${activeCreators.size} active creators found; minimum is ${settings.discovery.minimumCreatorCount}.`,
    );
  }

  if (activeAccounts.length < settings.discovery.minimumAccountCount) {
    errors.push(
      `Only ${activeAccounts.length} active accounts found; minimum is ${settings.discovery.minimumAccountCount}.`,
    );
  }

  const duplicateKeys = findDuplicates(activeAccounts.map((account) => account.accountKey));
  if (duplicateKeys.length) {
    errors.push(`Duplicate account keys found: ${duplicateKeys.slice(0, 10).join(", ")}.`);
  }

  return {
    ok: errors.length === 0,
    errors,
    activeAccounts,
  };
}

function buildCreators(accounts, discoveredCreators = []) {
  const byKey = new Map();
  for (const creator of discoveredCreators) {
    byKey.set(creator.creatorKey, {
      creatorKey: creator.creatorKey,
      name: creator.name,
      ofmId: creator.ofmId,
      active: creator.active !== false,
      accountCount: creator.accountCount || 0,
      apiAccountCount: creator.accountCount || 0,
      discoveredAccountCount: 0,
      lastSeenAt: creator.lastSeenAt || new Date().toISOString(),
    });
  }

  for (const account of accounts) {
    const key = account.creatorKey || "unknown-creator";
    const existing = byKey.get(key) || {
      creatorKey: key,
      name: account.creatorName || "Unknown Creator",
      active: true,
      accountCount: 0,
      apiAccountCount: 0,
      discoveredAccountCount: 0,
      lastSeenAt: new Date().toISOString(),
    };
    existing.discoveredAccountCount += 1;
    existing.accountCount = Math.max(existing.apiAccountCount || 0, existing.discoveredAccountCount);
    if (!existing.ofmUrl && account.creatorUrl) existing.ofmUrl = account.creatorUrl;
    byKey.set(key, existing);
  }
  return [...byKey.values()]
    .map(({ apiAccountCount, discoveredAccountCount, ...creator }) => creator)
    .sort((a, b) => a.creatorKey.localeCompare(b.creatorKey));
}

function findDuplicates(values) {
  const seen = new Set();
  const duplicates = new Set();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return [...duplicates];
}

async function collectAccountsAcrossPages(page, byUuid, platformKey, url) {
  await waitForAccountsList(page);
  await trySetLargestPageSize(page);

  const seenPageStarts = new Set();
  for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
    await waitForAccountsList(page);
    const state = await readAccountsPaginationState(page);
    const pageKey = `${state.start || "unknown"}:${state.end || "unknown"}:${state.total || "unknown"}`;
    if (seenPageStarts.has(pageKey)) break;
    seenPageStarts.add(pageKey);

    await collectWhileScrolling(page, byUuid, platformKey, url);

    const latestState = await readAccountsPaginationState(page);
    if (latestState.end && latestState.total && latestState.end >= latestState.total) break;

    const clicked = await clickNextAccountsPage(page, latestState);
    if (!clicked) break;
    await waitForAccountsPageChange(page, latestState);
  }
}

async function waitForAccountsList(page) {
  await page.waitForFunction(() => {
    const body = document.body?.innerText || "";
    return /Showing\s+\d+\s*-\s*\d+\s+of\s+\d+\s+accounts/i.test(body) ||
      document.querySelectorAll('a[href*="/dashboard/accounts/"]').length > 0;
  }, null, { timeout: 25000 }).catch(() => {});
  await page.waitForTimeout(1200);
}

async function trySetLargestPageSize(page) {
  const changed = await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll("button, [role='button']"));
    const pageSizeButton = buttons.reverse().find((button) => {
      const text = (button.innerText || button.textContent || "").trim();
      const nearby = button.parentElement?.innerText || "";
      return /^(\d+)\s*$/.test(text) && /accounts\s+per\s+page/i.test(nearby);
    });
    if (!pageSizeButton) return false;
    pageSizeButton.click();
    return true;
  }).catch(() => false);

  if (!changed) return;
  await page.waitForTimeout(350);
  const selected = await page.evaluate(() => {
    const options = Array.from(document.querySelectorAll("[role='option'], button, [role='menuitem']"));
    const preferred = ["100", "75", "50"];
    for (const value of preferred) {
      const option = options.find((el) => (el.innerText || el.textContent || "").trim() === value);
      if (option) {
        option.click();
        return value;
      }
    }
    return null;
  }).catch(() => null);
  if (selected) await page.waitForTimeout(1800);
}

async function readAccountsPaginationState(page) {
  return page.evaluate(() => {
    const body = document.body?.innerText || "";
    const match = body.match(/Showing\s+(\d+)\s*-\s*(\d+)\s+of\s+(\d+)\s+accounts/i);
    if (!match) return {};
    const start = Number.parseInt(match[1], 10);
    const end = Number.parseInt(match[2], 10);
    const total = Number.parseInt(match[3], 10);
    const pageSize = end >= start ? end - start + 1 : null;
    const currentPage = pageSize ? Math.ceil(end / pageSize) : null;
    const totalPages = pageSize ? Math.ceil(total / pageSize) : null;
    return { start, end, total, pageSize, currentPage, totalPages };
  }).catch(() => ({}));
}

async function clickNextAccountsPage(page, state = {}) {
  return page.evaluate((paginationState) => {
    const controls = Array.from(document.querySelectorAll("button, [role='button'], a[href]"))
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        const disabled = el.disabled || el.getAttribute("aria-disabled") === "true";
        return !disabled && rect.width > 0 && rect.height > 0;
      });

    const nextPage = paginationState.currentPage ? String(paginationState.currentPage + 1) : null;
    if (nextPage) {
      const numbered = controls.find((el) => (el.innerText || el.textContent || "").trim() === nextPage);
      if (numbered) {
        numbered.click();
        return true;
      }
    }

    const next = controls.find((el) => {
      const text = (el.innerText || el.textContent || "").trim();
      const label = `${el.getAttribute("aria-label") || ""} ${el.title || ""}`.toLowerCase();
      return /\bnext\b/.test(label) || text === ">" || text === "›" || text === "→";
    });
    if (!next) return false;
    next.click();
    return true;
  }, state).catch(() => false);
}

async function waitForAccountsPageChange(page, previousState = {}) {
  await page.waitForFunction((state) => {
    const body = document.body?.innerText || "";
    const match = body.match(/Showing\s+(\d+)\s*-\s*(\d+)\s+of\s+(\d+)\s+accounts/i);
    if (!match) return false;
    const start = Number.parseInt(match[1], 10);
    const end = Number.parseInt(match[2], 10);
    return start !== state.start || end !== state.end;
  }, previousState, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1400);
}

// Scroll the accounts list incrementally, extracting rows at each step so
// virtualized/lazy-loaded rows are captured before they recycle out of the DOM.
// Stops once several consecutive passes add no new accounts.
async function collectWhileScrolling(page, byUuid, platformKey, url) {
  let stablePasses = 0;
  for (let step = 0; step < 30 && stablePasses < 3; step += 1) {
    const rows = await extractOfmAccountRows(page);
    const before = byUuid.size;
    for (const row of rows) ingestRow(byUuid, row, platformKey, url);
    stablePasses = byUuid.size > before ? 0 : stablePasses + 1;

    await page.evaluate(() => {
      window.scrollBy(0, window.innerHeight);
      // Also advance any large inner scroll container (table wrappers, panels).
      for (const el of document.querySelectorAll("*")) {
        if (el.clientHeight > 200 && el.scrollHeight > el.clientHeight + 50) {
          el.scrollTop += el.clientHeight;
        }
      }
    }).catch(() => {});
    await page.waitForTimeout(500);
  }
}

async function autoScroll(page) {
  await page.evaluate(async () => {
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (let i = 0; i < 8; i += 1) {
      window.scrollTo(0, document.body.scrollHeight);
      await delay(350);
    }
    window.scrollTo(0, 0);
  });
}
