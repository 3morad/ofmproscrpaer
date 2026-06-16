import { compactObject, slugify, uniqueBy } from "../utils.js";
import { normalizeHandle, normalizePlatform, parseIsoDate } from "./normalize.js";
import {
  accountKeyFor,
  parseHistoryRowFromCells,
  parseOverviewText,
  parseTopVideoText,
} from "./ui-parsers.js";

// Extracts real OFM Pro account rows by keying off the canonical
// /dashboard/accounts/<uuid> analytics link. Returns one entry per
// unique account UUID, with the surrounding row text for handle/creator.
export async function extractOfmAccountRows(page) {
  return page.evaluate(() => {
    const UUID = /\/dashboard\/accounts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
    const anchors = Array.from(document.querySelectorAll('a[href*="/dashboard/accounts/"]'));
    const seen = new Set();
    const rows = [];

    for (const anchor of anchors) {
      const match = (anchor.href || "").match(UUID);
      if (!match) continue;
      const uuid = match[1].toLowerCase();
      if (seen.has(uuid)) continue;

      // Walk up to the table row (or the closest wide container) holding this link.
      let row = anchor.closest('tr, [role="row"]');
      if (!row) {
        let current = anchor;
        for (let depth = 0; current && depth < 8; depth += 1) {
          const rect = current.getBoundingClientRect();
          if (rect.width > 400 && rect.height > 30 && rect.height < 200) { row = current; break; }
          current = current.parentElement;
        }
      }
      if (!row) row = anchor.parentElement;

      const cellEls = Array.from(row.querySelectorAll('td, [role="cell"]'));
      const cells = (cellEls.length
        ? cellEls.map((c) => c.innerText || "")
        : (row.innerText || "").split(/\n+/)
      ).map((s) => s.trim()).filter(Boolean);

      const avatar = row.querySelector("img");
      seen.add(uuid);
      rows.push({ uuid, href: anchor.href, cells, profileImageUrl: avatar?.src || "" });
    }

    return rows;
  });
}

export async function extractAccountsFromPage(page, settings) {
  const raw = await page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll("a[href]")).map((anchor) => ({
      href: anchor.href,
      text: anchor.innerText || anchor.textContent || "",
      cardText: nearestText(anchor),
      imageUrl: anchor.querySelector("img")?.src || nearestImage(anchor),
    }));

    const textBlocks = Array.from(document.querySelectorAll("main, [role='main'], body"))
      .slice(0, 3)
      .map((node) => node.innerText || "")
      .join("\n");

    return { anchors, textBlocks };

    function nearestText(element) {
      let current = element;
      for (let depth = 0; current && depth < 6; depth += 1) {
        const text = current.innerText || current.textContent || "";
        const rect = current.getBoundingClientRect();
        if (text.length > 10 && rect.width > 120 && rect.height > 30) return text;
        current = current.parentElement;
      }
      return "";
    }

    function nearestImage(element) {
      let current = element.parentElement;
      for (let depth = 0; current && depth < 5; depth += 1) {
        const img = current.querySelector("img");
        if (img?.src) return img.src;
        current = current.parentElement;
      }
      return "";
    }
  });

  const candidates = [];
  for (const anchor of raw.anchors) {
    const candidate = normalizeAccountAnchor(anchor, settings);
    if (candidate) candidates.push(candidate);
  }

  for (const match of raw.textBlocks.matchAll(/@([a-zA-Z0-9._-]{2,})/g)) {
    const handle = normalizeHandle(match[1]);
    if (!handle) continue;
    candidates.push({
      accountKey: accountKeyFor({ creatorName: "Unknown Creator", platform: "unknown", handle }),
      creatorKey: "unknown-creator",
      creatorName: "Unknown Creator",
      platform: "unknown",
      handle,
      active: true,
      confidence: "low",
      sources: [`ui:${page.url()}`],
    });
  }

  return uniqueBy(candidates, (candidate) => candidate.accountKey);
}

export async function extractOverviewFromPage(page, account, referenceDate = new Date()) {
  const raw = await page.evaluate(() => ({
    text: document.body.innerText || "",
    profileImageUrl:
      Array.from(document.querySelectorAll("img"))
        .map((img) => img.src)
        .find((src) => /profile|avatar|image|cdn/i.test(src)) || "",
  }));

  return compactObject({
    ...parseOverviewText(raw.text, account, referenceDate),
    profileImageUrl: raw.profileImageUrl,
  });
}

export async function extractHistoryFromPage(page, settings, referenceDate = new Date()) {
  await clickTab(page, "History");
  await waitForHistoryTable(page, settings);
  const rowsByDate = new Map();
  let previousSignature = "";

  for (let pageIndex = 0; pageIndex < settings.scrape.maxHistoryPages; pageIndex += 1) {
    await waitForHistoryTable(page, settings);
    const cellsRows = await extractHistoryCells(page);
    const parsedRows = cellsRows
      .map((cells) => parseHistoryRowFromCells(cells, referenceDate))
      .filter(Boolean);

    const signature = parsedRows.map((row) => row.date).join("|");
    if (!parsedRows.length || signature === previousSignature) break;
    previousSignature = signature;

    for (const row of parsedRows) rowsByDate.set(row.date, row);

    const clickedNext = await clickNextHistoryPage(page);
    if (!clickedNext) break;
    await waitForHistoryPageChange(page, signature, settings);
  }

  return [...rowsByDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export async function extractTopVideosFromPage(page, account, referenceDate = new Date(), settings = {}) {
  await clickTab(page, "Top Videos");
  await waitForTopVideos(page, settings);

  const cards = await page.evaluate(() => {
    const seen = new Set();
    const mediaNodes = Array.from(document.querySelectorAll("img, video"));
    const results = [];

    for (const media of mediaNodes) {
      let current = media;
      let card = null;
      for (let depth = 0; current && depth < 8; depth += 1) {
        const rect = current.getBoundingClientRect();
        const text = current.innerText || current.textContent || "";
        if (rect.width >= 140 && rect.height >= 180 && /days? ago|today|yesterday|@\w+|\bNEW\b/i.test(text)) {
          card = current;
        }
        current = current.parentElement;
      }

      if (!card || seen.has(card)) continue;
      seen.add(card);
      const anchors = Array.from(card.querySelectorAll("a[href]")).map((anchor) => anchor.href);
      const img = card.querySelector("img");
      const video = card.querySelector("video");
      const dataUrl = card.getAttribute("data-url") || card.getAttribute("data-href") || "";
      const socialUrl = anchors.find((href) => /instagram\.com|tiktok\.com|x\.com|twitter\.com/i.test(href));
      results.push({
        text: card.innerText || card.textContent || "",
        thumbnailUrl: img?.src || video?.poster || "",
        sourceUrl: socialUrl || anchors.find((href) => !href.includes(location.host)) || dataUrl || anchors[0] || "",
      });
    }

    return results.slice(0, 3);
  });

  return cards.map((card, index) => {
    const parsed = parseTopVideoText(card.text, referenceDate);
    const sourceToken = card.sourceUrl || card.thumbnailUrl || parsed.caption || `rank-${index + 1}`;
    return compactObject({
      ...parsed,
      rank: index + 1,
      thumbnailUrl: card.thumbnailUrl,
      sourceUrl: card.sourceUrl,
      observedDate: new Date().toISOString().slice(0, 10),
      videoKey: `${account.accountKey}:${slugify(sourceToken).slice(0, 80)}`,
    });
  });
}

async function extractHistoryCells(page) {
  return page.evaluate(() => {
    const tables = Array.from(document.querySelectorAll("table"));
    for (const table of tables) {
      const rows = Array.from(table.querySelectorAll("tr")).map((row) =>
        Array.from(row.querySelectorAll("th,td")).map((cell) => cell.innerText.trim()),
      );
      const header = rows[0]?.join(" ").toLowerCase() || "";
      if (header.includes("date") && header.includes("followers") && header.includes("views")) {
        return rows.slice(1).filter((row) => row.length >= 6);
      }
    }

    const roleRows = Array.from(document.querySelectorAll("[role='row']")).map((row) =>
      Array.from(row.querySelectorAll("[role='cell'], [role='columnheader']")).map((cell) => cell.innerText.trim()),
    );
    const header = roleRows[0]?.join(" ").toLowerCase() || "";
    if (header.includes("date") && header.includes("followers") && header.includes("views")) {
      return roleRows.slice(1).filter((row) => row.length >= 6);
    }

    return [];
  });
}

async function waitForHistoryTable(page, settings = {}) {
  await page.waitForFunction(() => {
    const tables = Array.from(document.querySelectorAll("table"));
    const hasTable = tables.some((table) => {
      const text = table.innerText || "";
      return /Date/i.test(text) && /Followers/i.test(text) && /Views/i.test(text);
    });
    const roleRows = Array.from(document.querySelectorAll("[role='row']"));
    const hasRoleTable = roleRows.some((row) => {
      const text = row.innerText || row.textContent || "";
      return /Date/i.test(text) && /Followers/i.test(text) && /Views/i.test(text);
    });
    return hasTable || hasRoleTable;
  }, null, { timeout: settings.scrape?.uiWaitMs || 8000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: settings.scrape?.uiNetworkIdleMs || 3000 }).catch(() => {});
  await page.waitForTimeout(settings.scrape?.pageSettleMs || 600);
}

async function waitForHistoryPageChange(page, previousSignature, settings = {}) {
  await page.waitForFunction((signature) => {
    const dates = Array.from(document.querySelectorAll("table tr, [role='row']"))
      .map((row) => (row.innerText || row.textContent || "").trim())
      .map((text) => text.match(/\b\d{4}-\d{2}-\d{2}\b|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s+\d{1,2}/i)?.[0])
      .filter(Boolean);
    return dates.length > 0 && dates.join("|") !== signature;
  }, previousSignature, { timeout: settings.scrape?.uiWaitMs || 8000 }).catch(() => {});
  await page.waitForTimeout(settings.scrape?.pageSettleMs || 600);
}

async function waitForTopVideos(page, settings = {}) {
  await page.waitForFunction(() => {
    const body = document.body?.innerText || "";
    const mediaCount = document.querySelectorAll("img, video").length;
    return /Top Videos|Most performing videos/i.test(body) &&
      mediaCount > 0 &&
      /days? ago|today|yesterday|@\w+|\bNEW\b/i.test(body);
  }, null, { timeout: settings.scrape?.uiWaitMs || 8000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: settings.scrape?.uiNetworkIdleMs || 3000 }).catch(() => {});
  await page.waitForTimeout(settings.scrape?.pageSettleMs || 600);
}

async function clickTab(page, label) {
  const tab = page.getByText(label, { exact: true }).first();
  if ((await tab.count().catch(() => 0)) > 0) {
    await tab.click().catch(() => {});
    await page.waitForTimeout(700);
    return;
  }

  await page.evaluate((tabLabel) => {
    const candidate = Array.from(document.querySelectorAll("button, [role='tab'], [role='button'], a")).find(
      (el) => (el.innerText || el.textContent || "").trim().toLowerCase() === tabLabel.toLowerCase(),
    );
    candidate?.click();
  }, label);
  await page.waitForTimeout(700);
}

async function clickNextHistoryPage(page) {
  return page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll("button, [role='button'], a")).filter((el) => {
      const text = (el.innerText || el.textContent || "").trim();
      const label = `${el.getAttribute("aria-label") || ""} ${el.title || ""}`.toLowerCase();
      const disabled = el.disabled || el.getAttribute("aria-disabled") === "true";
      if (disabled) return false;
      return /next/.test(label) || text === ">" || text === "›" || text === "→";
    });

    const next = candidates[candidates.length - 1];
    if (!next) return false;
    next.click();
    return true;
  });
}

function normalizeAccountAnchor(anchor, settings) {
  const text = `${anchor.text}\n${anchor.cardText}`;
  const href = anchor.href || "";
  const looksRelevant = /account|analytics|creator|profile|instagram|tiktok|twitter|x\.com|@\w+/i.test(
    `${href}\n${text}`,
  );
  if (!looksRelevant) return null;

  const handle =
    normalizeHandle(text.match(/@([a-zA-Z0-9._-]{2,})/)?.[1] || "") ||
    normalizeHandle(href.match(/\/@?([a-zA-Z0-9._-]{2,})(?:[/?#]|$)/)?.[1] || "");
  if (!handle) return null;

  const platform = normalizePlatform(`${href}\n${text}`);
  const creatorName = inferCreatorName(text);
  const creatorKey = slugify(creatorName) || "unknown-creator";
  const analyticsUrl = href.startsWith(settings.ofm.baseUrl) || href.includes("ofmpro") ? href : undefined;

  return compactObject({
    accountKey: accountKeyFor({ creatorKey, creatorName, platform, handle, url: href }),
    creatorKey,
    creatorName,
    platform,
    handle,
    displayName: firstDisplayName(text, handle),
    analyticsUrl,
    profileImageUrl: anchor.imageUrl,
    active: true,
    confidence: analyticsUrl ? "high" : "medium",
    sources: [`ui:${href || "page-text"}`],
  });
}

function inferCreatorName(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const nonHandle = lines.find((line) => !line.startsWith("@") && !/followers|views|likes|comments/i.test(line));
  return nonHandle || "Unknown Creator";
}

function firstDisplayName(text, handle) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.includes(handle) && !line.startsWith("@"));
}
