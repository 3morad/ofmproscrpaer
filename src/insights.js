export function computeInsights(scrapeRun) {
  const accountInsights = scrapeRun.accounts
    .map((result) => computeAccountInsight(result))
    .filter(Boolean);

  rankInsights(accountInsights, "followersChange", "rankFollowersGrowth");
  rankInsights(accountInsights, "viewsChange", "rankViewsGrowth");

  const creatorInsights = computeCreatorInsights(accountInsights);
  return [...accountInsights, ...creatorInsights];
}

function computeAccountInsight(result) {
  const sortedHistory = [...(result.history || [])].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sortedHistory.at(-1);
  if (!latest) return null;

  const engagementRate = latest.views > 0 ? ((latest.likes || 0) + (latest.comments || 0)) / latest.views : null;
  const momentumScore = scoreMomentum({
    followersChangePercent: latest.followersChangePercent,
    viewsChangePercent: latest.viewsChangePercent,
    likesChangePercent: latest.likesChangePercent,
    commentsChangePercent: latest.commentsChangePercent,
    engagementRate,
  });

  return {
    insightKey: `account:${result.account.accountKey}:${latest.date}`,
    level: "Account",
    creatorKey: result.account.creatorKey,
    accountKey: result.account.accountKey,
    date: latest.date,
    followers: latest.followers,
    followersChange: latest.followersChange,
    followersChangePercent: latest.followersChangePercent,
    views: latest.views,
    viewsChange: latest.viewsChange,
    viewsChangePercent: latest.viewsChangePercent,
    likes: latest.likes,
    comments: latest.comments,
    totalMedia: latest.totalMedia,
    engagementRate,
    momentumScore,
    flags: buildFlags(latest, engagementRate),
  };
}

function computeCreatorInsights(accountInsights) {
  const byCreatorDate = new Map();
  for (const insight of accountInsights) {
    const key = `${insight.creatorKey}:${insight.date}`;
    const aggregate = byCreatorDate.get(key) || {
      insightKey: `creator:${insight.creatorKey}:${insight.date}`,
      level: "Creator",
      creatorKey: insight.creatorKey,
      date: insight.date,
      followers: 0,
      followersChange: 0,
      views: 0,
      viewsChange: 0,
      likes: 0,
      comments: 0,
      totalMedia: 0,
      accountCount: 0,
      flags: [],
    };

    aggregate.followers += insight.followers || 0;
    aggregate.followersChange += insight.followersChange || 0;
    aggregate.views += insight.views || 0;
    aggregate.viewsChange += insight.viewsChange || 0;
    aggregate.likes += insight.likes || 0;
    aggregate.comments += insight.comments || 0;
    aggregate.totalMedia += insight.totalMedia || 0;
    aggregate.accountCount += 1;
    aggregate.flags.push(...(insight.flags || []));
    byCreatorDate.set(key, aggregate);
  }

  return [...byCreatorDate.values()].map((aggregate) => {
    const engagementRate =
      aggregate.views > 0 ? ((aggregate.likes || 0) + (aggregate.comments || 0)) / aggregate.views : null;
    const followersBase = aggregate.followers - aggregate.followersChange;
    const viewsBase = aggregate.views - aggregate.viewsChange;
    return {
      ...aggregate,
      followersChangePercent: followersBase > 0 ? aggregate.followersChange / followersBase : null,
      viewsChangePercent: viewsBase > 0 ? aggregate.viewsChange / viewsBase : null,
      engagementRate,
      momentumScore: scoreMomentum({
        followersChangePercent: followersBase > 0 ? aggregate.followersChange / followersBase : null,
        viewsChangePercent: viewsBase > 0 ? aggregate.viewsChange / viewsBase : null,
        engagementRate,
      }),
      flags: [...new Set(aggregate.flags)].slice(0, 10),
    };
  });
}

function rankInsights(insights, metric, rankField) {
  const ranked = [...insights]
    .filter((insight) => Number.isFinite(insight[metric]))
    .sort((a, b) => b[metric] - a[metric]);
  ranked.forEach((insight, index) => {
    insight[rankField] = index + 1;
  });
}

function scoreMomentum(values) {
  const parts = [
    cap(values.followersChangePercent, -0.25, 0.25) * 35,
    cap(values.viewsChangePercent, -0.5, 0.5) * 35,
    cap(values.likesChangePercent, -0.5, 0.5) * 15,
    cap(values.commentsChangePercent, -0.5, 0.5) * 10,
    cap(values.engagementRate, 0, 0.2) * 5,
  ].filter(Number.isFinite);

  if (!parts.length) return null;
  return Math.round(parts.reduce((sum, value) => sum + value, 0) * 100) / 100;
}

function cap(value, min, max) {
  if (!Number.isFinite(value)) return null;
  return Math.max(min, Math.min(max, value));
}

function buildFlags(row, engagementRate) {
  const flags = [];
  if ((row.followersChangePercent || 0) >= 0.1) flags.push("Follower spike");
  if ((row.viewsChangePercent || 0) >= 0.2) flags.push("Views spike");
  if ((row.likesChangePercent || 0) >= 0.2) flags.push("Likes spike");
  if ((row.commentsChangePercent || 0) >= 0.2) flags.push("Comments spike");
  if ((row.followersChange || 0) < 0) flags.push("Follower drop");
  if (engagementRate !== null && engagementRate >= 0.05) flags.push("High engagement");
  if ((row.totalMediaChange || 0) > 0) flags.push("New media posted");
  return flags;
}
