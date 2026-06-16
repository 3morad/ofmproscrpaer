import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { extractAnalyticsFromNetwork, extractCreatorsFromNetwork } from "../src/ofm/network-extractors.js";

test("extractCreatorsFromNetwork keeps creators even when account count is zero", async () => {
  const file = await writeTempJson({
    data: {
      items: [
        { id: "creator-1", name: "Sabrina Luv", accounts: [{ count: 16 }] },
        { id: "creator-2", name: "Penelope Vega", accounts: [{ count: 0 }] },
      ],
    },
  });

  const creators = await extractCreatorsFromNetwork([{ file, url: "https://app.ofmpro.com/v2/user/creators/fetch" }]);
  assert.equal(creators.length, 2);
  assert.equal(creators.find((creator) => creator.creatorKey === "penelope-vega").accountCount, 0);
});

test("extractAnalyticsFromNetwork parses OFM history and media URL fields", async () => {
  const historyFile = await writeTempJson({
    data: {
      items: [
        {
          snapshot_date: "2026-06-08",
          followers_count: "2356",
          following_count: "25",
          media_count: "51",
          total_views: "1956264",
          total_likes: "12344",
          total_comments: "202",
        },
      ],
    },
  });
  const mediaFile = await writeTempJson({
    data: {
      items: [
        {
          id: "video-1",
          share_url: "https://www.instagram.com/p/example",
          view_count: 1000,
          like_count: 50,
          comment_count: 4,
          caption: "example top video",
          created_at: "2026-06-07T12:00:00Z",
        },
      ],
    },
  });

  const analytics = await extractAnalyticsFromNetwork(
    [
      { file: historyFile, url: "https://app.ofmpro.com/v2/user/creators/accounts/analytics-v3/history/id" },
      { file: mediaFile, url: "https://app.ofmpro.com/v2/user/creators/accounts/medias/id" },
    ],
    { accountKey: "instagram:example", handle: "example" },
    new Date("2026-06-09T00:00:00Z"),
  );

  assert.equal(analytics.history[0].date, "2026-06-08");
  assert.equal(analytics.history[0].views, 1956264);
  assert.equal(analytics.topVideos[0].sourceUrl, "https://www.instagram.com/p/example");
  assert.equal(analytics.topVideos[0].views, 1000);
});

async function writeTempJson(data) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ofm-test-"));
  const file = path.join(dir, "payload.json");
  await fs.writeFile(file, JSON.stringify(data), "utf8");
  return file;
}
