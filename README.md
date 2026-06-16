# OFM Pro Analytics Scraper

Network-first scraper for OFM Pro account analytics with Airtable sync.

## Setup

1. Install Node.js 20+.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill in `AIRTABLE_TOKEN` and `AIRTABLE_BASE_ID`.
4. Create the Airtable tables from `docs/AIRTABLE_SCHEMA.md`.
5. Optional: copy `config/settings.example.json` to `config/settings.json` and adjust paths/count thresholds.

## Workflow

Log in once:

```powershell
npm run login
```

Discover creators/accounts:

```powershell
npm run discover
```

Review `data/discovery/accounts.review.json`. Fix creator/platform/handle values if needed, then set:

```json
"reviewed": true
```

Dry-run scrape:

```powershell
npm run scrape -- --dry-run
```

Sync to Airtable:

```powershell
npm run sync
```

If PowerShell blocks `npm.ps1`, use `npm.cmd` instead, for example `npm.cmd test` or `npm.cmd run sync`.

Install the daily Windows scheduled task:

```powershell
npm run schedule:install
```

The scheduler uses the local Windows timezone and starts at the local time equivalent of `00:00 UTC`.

## Notes

- Raw JSON/XHR captures are saved under `data/runs/<runId>/raw/`.
- The scraper uses captured JSON first and falls back to UI table/card parsing.
- Sync is partial-safe: good accounts are written, failed accounts are logged in the run artifact and Airtable `Runs` table.
- Airtable rows are upserted by stable keys; v1 never deletes Airtable records automatically.
