import test from "node:test";
import assert from "node:assert/strict";
import { computeInsights } from "../src/insights.js";

test("computeInsights creates account and creator insight rows", () => {
  const insights = computeInsights({
    accounts: [
      {
        account: {
          accountKey: "sabrina:instagram:heyitssabrinaluuvvv",
          creatorKey: "sabrina",
        },
        history: [
          { date: "2026-06-07", followers: 2320, views: 1921618, likes: 12093, comments: 201 },
          {
            date: "2026-06-08",
            followers: 2356,
            followersChange: 36,
            followersChangePercent: 0.0155,
            views: 1956264,
            viewsChange: 34646,
            viewsChangePercent: 0.018,
            likes: 12344,
            comments: 202,
            totalMedia: 51,
            totalMediaChange: 3,
          },
        ],
      },
    ],
  });

  const accountInsight = insights.find((insight) => insight.level === "Account");
  const creatorInsight = insights.find((insight) => insight.level === "Creator");

  assert.equal(accountInsight.insightKey, "account:sabrina:instagram:heyitssabrinaluuvvv:2026-06-08");
  assert.equal(accountInsight.engagementRate, (12344 + 202) / 1956264);
  assert.ok(accountInsight.flags.includes("New media posted"));
  assert.equal(creatorInsight.insightKey, "creator:sabrina:2026-06-08");
  assert.equal(creatorInsight.views, 1956264);
});
