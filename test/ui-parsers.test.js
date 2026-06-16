import test from "node:test";
import assert from "node:assert/strict";
import { parseHistoryRowFromCells, parseMetricCell, parseTopVideoText } from "../src/ofm/ui-parsers.js";

test("parseMetricCell extracts value, absolute change, and percent change", () => {
  assert.deepEqual(parseMetricCell("1,956,264\n+34,646\n1.80%"), {
    value: 1956264,
    change: 34646,
    percent: 0.018,
    raw: "1,956,264\n+34,646\n1.80%",
  });
});

test("parseHistoryRowFromCells parses OFM history rows", () => {
  const row = parseHistoryRowFromCells(
    [
      "2026-06-08\nMon",
      "2,356\n+36\n1.55%",
      "25\n0\n0.00%",
      "1,956,264\n+34,646\n1.80%",
      "12,344\n+251\n2.08%",
      "202\n+1\n0.50%",
      "51\n+3\n6.25%",
    ],
    new Date("2026-06-09T00:00:00Z"),
  );

  assert.equal(row.date, "2026-06-08");
  assert.equal(row.followers, 2356);
  assert.equal(row.followersChange, 36);
  assert.equal(row.followersChangePercent, 0.0155);
  assert.equal(row.followingChange, 0);
  assert.equal(row.views, 1956264);
  assert.equal(row.totalMedia, 51);
});

test("parseTopVideoText extracts metadata from visible video cards", () => {
  const parsed = parseTopVideoText(
    "3 days ago\ntryna be a holy person\nbut i still have some bills to pay\n4826\nNEW\n@heyitssabrinaluuvvv\n14\n2",
    new Date("2026-06-09T00:00:00Z"),
  );

  assert.equal(parsed.publishedLabel, "3 days ago");
  assert.equal(parsed.publishedDate, "2026-06-06");
  assert.equal(parsed.handle, "heyitssabrinaluuvvv");
  assert.equal(parsed.views, 4826);
  assert.equal(parsed.likes, 14);
  assert.equal(parsed.comments, 2);
  assert.equal(parsed.isNew, true);
  assert.match(parsed.caption, /holy person/);
});
