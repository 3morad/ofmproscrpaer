import test from "node:test";
import assert from "node:assert/strict";
import { parseInteger, parseIsoDate, parsePercent } from "../src/ofm/normalize.js";

test("parseInteger handles formatted and signed values", () => {
  assert.equal(parseInteger("1,956,264"), 1956264);
  assert.equal(parseInteger("+34,646"), 34646);
  assert.equal(parseInteger("-1,234"), -1234);
  assert.equal(parseInteger("12.3K"), 12300);
  assert.equal(parseInteger("1.5M"), 1500000);
  assert.equal(parseInteger(null), null);
});

test("parsePercent returns Airtable-friendly decimal fractions", () => {
  assert.equal(parsePercent("1.80%"), 0.018);
  assert.equal(parsePercent("-3.85%"), -0.0385);
  assert.equal(parsePercent("0.00%"), 0);
  assert.equal(parsePercent(null), null);
});

test("parseIsoDate handles ISO, month labels, and relative days", () => {
  const reference = new Date("2026-06-09T12:00:00Z");
  assert.equal(parseIsoDate("2026-06-08", reference), "2026-06-08");
  assert.equal(parseIsoDate("May 10", reference), "2026-05-10");
  assert.equal(parseIsoDate("29 May, 2026", reference), "2026-05-29");
  assert.equal(parseIsoDate("3 days ago", reference), "2026-06-06");
  assert.equal(parseIsoDate("today", reference), "2026-06-09");
  assert.equal(parseIsoDate("yesterday", reference), "2026-06-08");
});
