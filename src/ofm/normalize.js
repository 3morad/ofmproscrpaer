const MONTHS = new Map([
  ["jan", 0],
  ["january", 0],
  ["feb", 1],
  ["february", 1],
  ["mar", 2],
  ["march", 2],
  ["apr", 3],
  ["april", 3],
  ["may", 4],
  ["jun", 5],
  ["june", 5],
  ["jul", 6],
  ["july", 6],
  ["aug", 7],
  ["august", 7],
  ["sep", 8],
  ["sept", 8],
  ["september", 8],
  ["oct", 9],
  ["october", 9],
  ["nov", 10],
  ["november", 10],
  ["dec", 11],
  ["december", 11],
]);

export function parseInteger(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value) : null;

  const raw = String(value).trim();
  if (!raw || raw === "-" || raw.toLowerCase() === "n/a") return null;

  const multiplier = /k\b/i.test(raw) ? 1_000 : /m\b/i.test(raw) ? 1_000_000 : 1;
  const cleaned = raw
    .replace(/[,%]/g, "")
    .replace(/[^\d+.\-]/g, "");
  if (!cleaned || cleaned === "+" || cleaned === "-") return null;

  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? Math.round(parsed * multiplier) : null;
}

export function parsePercent(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const cleaned = String(value).trim().replace("%", "").replace(",", "");
  if (!cleaned || cleaned === "-") return null;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? Math.round((parsed / 100) * 1_000_000_000_000) / 1_000_000_000_000 : null;
}

export function parseIsoDate(value, referenceDate = new Date()) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }

  const raw = String(value).trim().replace(/\s+/g, " ");
  if (!raw) return null;

  const iso = raw.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const daysAgo = raw.match(/\b(\d+)\s+days?\s+ago\b/i);
  if (daysAgo) {
    const date = new Date(Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate(),
    ));
    date.setUTCDate(date.getUTCDate() - Number.parseInt(daysAgo[1], 10));
    return date.toISOString().slice(0, 10);
  }

  if (/today/i.test(raw)) {
    return new Date(Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate(),
    )).toISOString().slice(0, 10);
  }

  if (/yesterday/i.test(raw)) {
    const date = new Date(Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate() - 1,
    ));
    return date.toISOString().slice(0, 10);
  }

  let match = raw.match(/\b(\d{1,2})\s+([A-Za-z]{3,9}),?\s*(\d{4})?\b/);
  if (match) {
    return buildMonthDate(match[2], match[1], match[3], referenceDate);
  }

  match = raw.match(/\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s*(\d{4})?\b/);
  if (match) {
    return buildMonthDate(match[1], match[2], match[3], referenceDate);
  }

  return null;
}

function buildMonthDate(monthText, dayText, yearText, referenceDate) {
  const month = MONTHS.get(String(monthText).toLowerCase());
  if (month === undefined) return null;

  let year = yearText ? Number.parseInt(yearText, 10) : referenceDate.getUTCFullYear();
  const day = Number.parseInt(dayText, 10);
  if (!Number.isFinite(year) || !Number.isFinite(day)) return null;

  const date = new Date(Date.UTC(year, month, day));
  const reference = new Date(Date.UTC(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth(),
    referenceDate.getUTCDate() + 7,
  ));
  if (!yearText && date > reference) {
    year -= 1;
  }

  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

export function normalizePlatform(value) {
  const raw = String(value || "").toLowerCase();
  if (raw.includes("instagram") || raw.includes("instagr.am")) return "instagram";
  if (raw.includes("tiktok") || raw.includes("tik tok")) return "tiktok";
  if (raw.includes("twitter") || raw.includes("x.com") || raw === "x") return "x";
  if (raw.includes("youtube")) return "youtube";
  if (raw.includes("snap")) return "snapchat";
  return raw.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

export function normalizeHandle(value) {
  const raw = String(value || "")
    .trim()
    .replace(/^@+/, "")
    .replace(/^https?:\/\/(www\.)?/i, "");
  const profileMatch = raw.match(/(?:instagram\.com|tiktok\.com|x\.com|twitter\.com)\/@?([^/?#]+)/i);
  if (profileMatch) return profileMatch[1].replace(/^@+/, "").toLowerCase();
  return raw
    .split(/[/?#\s]/)[0]
    .replace(/[^a-zA-Z0-9._-]/g, "")
    .toLowerCase();
}

export function metricKey(label) {
  const normalized = String(label || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/^followers?/.test(normalized)) return "followers";
  if (/^following/.test(normalized)) return "following";
  if (/^views?/.test(normalized) || /^total views?/.test(normalized)) return "views";
  if (/^likes?/.test(normalized) || /^total likes?/.test(normalized)) return "likes";
  if (/^comments?/.test(normalized) || /^total comments?/.test(normalized)) return "comments";
  if (/media/.test(normalized) || /^posts?/.test(normalized)) return "totalMedia";
  return null;
}

export function withChangeFields(baseKey, metric, value, change, percent) {
  metric[baseKey] = value;
  if (change !== null && change !== undefined) metric[`${baseKey}Change`] = change;
  if (percent !== null && percent !== undefined) metric[`${baseKey}ChangePercent`] = percent;
  return metric;
}
