export const keyFields = {
  creators: "Creator Key",
  accounts: "Account Key",
  dailySnapshots: "Snapshot Key",
  topVideos: "Video Key",
  dailyInsights: "Insight Key",
  runs: "Run Key",
};

export function creatorFields(creator) {
  return cleanFields({
    "Creator Key": creator.creatorKey,
    "Name": creator.name || creator.creatorName,
    "OFM URL": creator.ofmUrl,
    "Account Count": creator.accountCount,
    "Active": creator.active !== false,
    "Last Seen At": creator.lastSeenAt,
  });
}

export function accountFields(result, creatorRecordId) {
  const { account, overview } = result;
  return cleanFields({
    "Account Key": account.accountKey,
    "Creator": creatorRecordId ? [creatorRecordId] : undefined,
    "Creator Key": account.creatorKey,
    "Platform": account.platform,
    "Handle": overview.handle || account.handle,
    "Display Name": overview.displayName || account.displayName,
    "OFM URL": account.analyticsUrl,
    "OFM ID": account.ofmId,
    "Bio": overview.bio || account.bio,
    "Profile Image URL": overview.profileImageUrl || account.profileImageUrl,
    "Tracked Since": overview.trackedSince,
    "Followers": overview.followers,
    "Following": overview.following,
    "Posts": overview.posts ?? overview.totalMedia,
    "Total Views": overview.views,
    "Total Likes": overview.likes,
    "Total Comments": overview.comments,
    "Active": account.active !== false,
    "Last Scraped At": result.scrapedAt,
  });
}

export function snapshotFields(result, row, accountRecordId) {
  return cleanFields({
    "Snapshot Key": `${result.account.accountKey}:${row.date}`,
    "Account": accountRecordId ? [accountRecordId] : undefined,
    "Account Key": result.account.accountKey,
    "Creator Key": result.account.creatorKey,
    "Date": row.date,
    "Followers": row.followers,
    "Following": row.following,
    "Views": row.views,
    "Likes": row.likes,
    "Comments": row.comments,
    "Total Media": row.totalMedia,
    "Followers Change": row.followersChange,
    "Followers Change %": row.followersChangePercent,
    "Following Change": row.followingChange,
    "Following Change %": row.followingChangePercent,
    "Views Change": row.viewsChange,
    "Views Change %": row.viewsChangePercent,
    "Likes Change": row.likesChange,
    "Likes Change %": row.likesChangePercent,
    "Comments Change": row.commentsChange,
    "Comments Change %": row.commentsChangePercent,
    "Total Media Change": row.totalMediaChange,
    "Total Media Change %": row.totalMediaChangePercent,
  });
}

export function videoFields(result, video, accountRecordId) {
  return cleanFields({
    "Video Key": video.videoKey,
    "Account": accountRecordId ? [accountRecordId] : undefined,
    "Account Key": result.account.accountKey,
    "Creator Key": result.account.creatorKey,
    "Observed Date": video.observedDate,
    "Rank": video.rank,
    "Published Label": video.publishedLabel,
    "Published Date": video.publishedDate,
    "Views": video.views,
    "Likes": video.likes,
    "Comments": video.comments,
    "Caption": video.caption,
    "Thumbnail URL": video.thumbnailUrl,
    "Source URL": video.sourceUrl,
    "OFM ID": video.ofmId,
    "Is New": video.isNew,
  });
}

export function insightFields(insight, maps) {
  return cleanFields({
    "Insight Key": insight.insightKey,
    "Level": insight.level,
    "Creator": maps.creatorIds.get(insight.creatorKey) ? [maps.creatorIds.get(insight.creatorKey)] : undefined,
    "Account": maps.accountIds.get(insight.accountKey) ? [maps.accountIds.get(insight.accountKey)] : undefined,
    "Creator Key": insight.creatorKey,
    "Account Key": insight.accountKey,
    "Date": insight.date,
    "Followers": insight.followers,
    "Followers Change": insight.followersChange,
    "Followers Change %": insight.followersChangePercent,
    "Views": insight.views,
    "Views Change": insight.viewsChange,
    "Views Change %": insight.viewsChangePercent,
    "Likes": insight.likes,
    "Comments": insight.comments,
    "Total Media": insight.totalMedia,
    "Engagement Rate": insight.engagementRate,
    "Momentum Score": insight.momentumScore,
    "Flags": Array.isArray(insight.flags) ? insight.flags.join(", ") : insight.flags,
    "Rank Followers Growth": insight.rankFollowersGrowth,
    "Rank Views Growth": insight.rankViewsGrowth,
  });
}

export function runFields(run, status, artifactPath, syncedAccounts = 0) {
  return cleanFields({
    "Run Key": run.runId,
    "Started At": run.startedAt,
    "Ended At": run.endedAt || new Date().toISOString(),
    "Mode": run.mode,
    "Status": status,
    "Discovered Accounts": run.summary?.requestedAccounts,
    "Scraped Accounts": run.summary?.scrapedAccounts,
    "Synced Accounts": syncedAccounts,
    "Failed Accounts": run.summary?.failedAccounts,
    "Error Summary": (run.failures || []).map((failure) => `${failure.accountKey}: ${failure.error}`).join("\n"),
    "Artifact Path": artifactPath,
  });
}

function cleanFields(fields) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => {
      if (value === undefined || value === null) return false;
      if (Array.isArray(value) && value.length === 0) return false;
      return true;
    }),
  );
}
