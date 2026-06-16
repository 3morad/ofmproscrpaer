// Computes day-over-day change and change-percent for each metric across an
// account's daily snapshots. The OFM API returns only cumulative values, so the
// scraper derives the deltas itself. Change is computed against the previous
// *available* snapshot (gaps are skipped, not zero-filled).

const DELTA_METRICS = [
  "followers",
  "following",
  "views",
  "likes",
  "comments",
  "totalMedia",
  "shares",
  "bookmarks",
  "reposts",
  "downloads",
  "quotes",
];

export function computeDailyDeltas(history = []) {
  const rows = [...history].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  let previous = null;

  for (const row of rows) {
    if (previous) {
      for (const metric of DELTA_METRICS) {
        const current = row[metric];
        const prior = previous[metric];
        if (!Number.isFinite(current) || !Number.isFinite(prior)) continue;

        const change = current - prior;
        row[`${metric}Change`] = change;
        // Fraction (e.g. 0.0531 = +5.31%), matching the Airtable percent fields.
        row[`${metric}ChangePercent`] = prior !== 0 ? change / prior : null;
      }
    }
    previous = row;
  }

  return rows;
}

// Flags the date an account "became inactive": the start of a trailing run of
// days with no change in followers, views, or likes lasting >= `days`. Writes a
// human-readable `note` onto that single snapshot (surfaced in the Notes field).
export function markInactivity(history = [], days = 7) {
  const rows = [...history].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (rows.length < days) return rows;

  const isQuiet = (row) =>
    Number.isFinite(row.followersChange) && row.followersChange === 0 &&
    Number.isFinite(row.viewsChange) && row.viewsChange === 0 &&
    Number.isFinite(row.likesChange) && row.likesChange === 0;

  let start = rows.length;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (isQuiet(rows[i])) start = i;
    else break;
  }

  const runLength = rows.length - start;
  if (runLength >= days) {
    rows[start].note = `Became inactive — no follower/view/like change for ${runLength}+ days`;
  }
  return rows;
}
