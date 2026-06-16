# Airtable Schema

Create one Airtable base with the tables and fields below. Field names are case-sensitive because the sync uses the public Web API.

The scraper upserts on the key field in each table. Do not rename these key fields unless you also change the code/config.

## Creators

Primary field:
- `Creator Key` - single line text

Fields:
- `Name` - single line text
- `OFM URL` - URL
- `Account Count` - number
- `Active` - checkbox
- `Last Seen At` - date/time

## Accounts

Primary field:
- `Account Key` - single line text

Fields:
- `Creator` - linked record to `Creators`
- `Creator Key` - single line text
- `Platform` - single select or single line text
- `Handle` - single line text
- `Display Name` - single line text
- `OFM URL` - URL
- `OFM ID` - single line text
- `Bio` - long text
- `Profile Image URL` - URL
- `Tracked Since` - date
- `Followers` - number
- `Following` - number
- `Posts` - number
- `Total Views` - number
- `Total Likes` - number
- `Total Comments` - number
- `Active` - checkbox
- `Last Scraped At` - date/time

## Daily Snapshots

Primary field:
- `Snapshot Key` - single line text

Fields:
- `Account` - linked record to `Accounts`
- `Account Key` - single line text
- `Creator Key` - single line text
- `Date` - date
- `Followers` - number
- `Following` - number
- `Views` - number
- `Likes` - number
- `Comments` - number
- `Total Media` - number
- `Followers Change` - number
- `Followers Change %` - percent
- `Following Change` - number
- `Following Change %` - percent
- `Views Change` - number
- `Views Change %` - percent
- `Likes Change` - number
- `Likes Change %` - percent
- `Comments Change` - number
- `Comments Change %` - percent
- `Total Media Change` - number
- `Total Media Change %` - percent

## Top Videos

Primary field:
- `Video Key` - single line text

Fields:
- `Account` - linked record to `Accounts`
- `Account Key` - single line text
- `Creator Key` - single line text
- `Observed Date` - date
- `Rank` - number
- `Published Label` - single line text
- `Published Date` - date
- `Views` - number
- `Likes` - number
- `Comments` - number
- `Caption` - long text
- `Thumbnail URL` - URL
- `Source URL` - URL
- `OFM ID` - single line text
- `Is New` - checkbox

## Daily Insights

Primary field:
- `Insight Key` - single line text

Fields:
- `Level` - single select: `Account`, `Creator`
- `Creator` - linked record to `Creators`
- `Account` - linked record to `Accounts`
- `Creator Key` - single line text
- `Account Key` - single line text
- `Date` - date
- `Followers` - number
- `Followers Change` - number
- `Followers Change %` - percent
- `Views` - number
- `Views Change` - number
- `Views Change %` - percent
- `Likes` - number
- `Comments` - number
- `Total Media` - number
- `Engagement Rate` - percent
- `Momentum Score` - number
- `Flags` - long text
- `Rank Followers Growth` - number
- `Rank Views Growth` - number

## Runs

Primary field:
- `Run Key` - single line text

Fields:
- `Started At` - date/time
- `Ended At` - date/time
- `Mode` - single line text
- `Status` - single select or single line text
- `Discovered Accounts` - number
- `Scraped Accounts` - number
- `Synced Accounts` - number
- `Failed Accounts` - number
- `Error Summary` - long text
- `Artifact Path` - single line text
