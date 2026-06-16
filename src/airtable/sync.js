import {
  accountFields,
  creatorFields,
  insightFields,
  keyFields,
  runFields,
  snapshotFields,
  videoFields,
} from "./schema.js";
import { AirtableClient } from "./client.js";
import { getAirtableConfig } from "../config.js";
import { computeInsights } from "../insights.js";

export async function syncRunToAirtable(settings, scrapeRun, { artifactPath } = {}) {
  const config = getAirtableConfig(settings);
  const client = new AirtableClient(config);
  const creators = creatorsFromRun(scrapeRun);

  const creatorRecords = await client.batchUpsert(
    config.tables.creators,
    creators.map((creator) => ({ fields: creatorFields(creator) })),
    [keyFields.creators],
  );
  const creatorIds = mapRecordIds(creatorRecords, keyFields.creators);

  const accountRecords = await client.batchUpsert(
    config.tables.accounts,
    scrapeRun.accounts.map((result) => ({
      fields: accountFields(result, config.linkRecords ? creatorIds.get(result.account.creatorKey) : undefined),
    })),
    [keyFields.accounts],
  );
  const accountIds = mapRecordIds(accountRecords, keyFields.accounts);

  const snapshotRecords = [];
  const videoRecords = [];
  for (const result of scrapeRun.accounts) {
    const accountRecordId = config.linkRecords ? accountIds.get(result.account.accountKey) : undefined;
    snapshotRecords.push(
      ...result.history.map((row) => ({ fields: snapshotFields(result, row, accountRecordId) })),
    );
    videoRecords.push(...result.topVideos.map((video) => ({ fields: videoFields(result, video, accountRecordId) })));
  }

  const syncedSnapshots = await client.batchUpsert(config.tables.dailySnapshots, snapshotRecords, [
    keyFields.dailySnapshots,
  ]);
  const syncedVideos = await client.batchUpsert(config.tables.topVideos, videoRecords, [keyFields.topVideos]);

  const insights = computeInsights(scrapeRun);
  const syncedInsights = await client.batchUpsert(
    config.tables.dailyInsights,
    insights.map((insight) => ({
      fields: insightFields(insight, { creatorIds, accountIds }),
    })),
    [keyFields.dailyInsights],
  );

  await client.batchUpsert(
    config.tables.runs,
    [
      {
        fields: runFields(
          scrapeRun,
          scrapeRun.failures?.length ? "partial_success" : "success",
          artifactPath,
          scrapeRun.accounts.length,
        ),
      },
    ],
    [keyFields.runs],
  );

  return {
    creators: creatorRecords.length,
    accounts: accountRecords.length,
    dailySnapshots: syncedSnapshots.length,
    topVideos: syncedVideos.length,
    dailyInsights: syncedInsights.length,
    runs: 1,
  };
}

function creatorsFromRun(scrapeRun) {
  const byKey = new Map();
  for (const result of scrapeRun.accounts) {
    const key = result.account.creatorKey;
    const existing = byKey.get(key) || {
      creatorKey: key,
      name: result.account.creatorName,
      accountCount: 0,
      active: true,
      lastSeenAt: scrapeRun.endedAt,
    };
    existing.accountCount += 1;
    byKey.set(key, existing);
  }
  return [...byKey.values()];
}

function mapRecordIds(records, keyField) {
  const map = new Map();
  for (const record of records) {
    const key = record.fields?.[keyField];
    if (key) map.set(key, record.id);
  }
  return map;
}
