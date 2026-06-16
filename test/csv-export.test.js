import test from "node:test";
import assert from "node:assert/strict";
import { buildCombinedCsvRows, combinedCsvColumns, stringifyCsv } from "../src/csv-export.js";

test("buildCombinedCsvRows creates one Airtable import row per account snapshot", () => {
  const rows = buildCombinedCsvRows({
    runId: "scrape-test",
    mode: "dry-run",
    startedAt: "2026-06-12T00:00:00.000Z",
    endedAt: "2026-06-12T00:00:02.000Z",
    summary: { requestedAccounts: 1, scrapedAccounts: 1, failedAccounts: 0 },
    failures: [],
    accounts: [
      {
        account: {
          accountKey: "instagram:example",
          creatorKey: "creator-one",
          creatorName: "Creator One",
          platform: "instagram",
          handle: "example",
          active: true,
        },
        overview: { handle: "example", followers: 10, views: 200, likes: 20, comments: 2 },
        scrapedAt: "2026-06-12T00:00:01.000Z",
        history: [
          { date: "2026-06-11", followers: 10, views: 200, likes: 20, comments: 2, totalMedia: 3 },
        ],
        topVideos: [
          {
            videoKey: "instagram:example:video-1",
            observedDate: "2026-06-12",
            rank: 1,
            views: 100,
            likes: 10,
            comments: 1,
            caption: "hello, \"airtable\"",
            sourceUrl: "https://www.instagram.com/p/example",
          },
        ],
      },
    ],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]["Creator Name"], "Creator One");
  assert.equal(rows[0]["IG Account"], "example");
  assert.equal(rows[0]["Snapshot Key"], "instagram:example:2026-06-11");
  assert.equal(rows[0]["Top Video 1 URL"], "https://www.instagram.com/p/example");
  assert.equal(rows[0]["Engagement Rate"], 22 / 200);
});

test("stringifyCsv escapes commas, quotes, and newlines", () => {
  const csv = stringifyCsv(
    [{ Name: "Creator, One", Bio: "line 1\n\"line 2\"" }],
    ["Name", "Bio"],
  );

  assert.match(csv, /^Name,Bio\r\n/);
  assert.match(csv, /"Creator, One"/);
  assert.match(csv, /"line 1\n""line 2"""/);
});

test("combinedCsvColumns includes the import-critical headers", () => {
  assert.ok(combinedCsvColumns.includes("Creator Name"));
  assert.ok(combinedCsvColumns.includes("IG Account"));
  assert.ok(combinedCsvColumns.includes("TikTok Account"));
  assert.ok(combinedCsvColumns.includes("X Account"));
  assert.ok(combinedCsvColumns.includes("Top Video 3 URL"));
  assert.ok(combinedCsvColumns.includes("Momentum Score"));
});
