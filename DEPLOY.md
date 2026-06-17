# Deploying on a Windows VPS

The daily job runs **`npm run daily`** = **discover → auto-approve the review → scrape → sync** to the
Instagram / TikTok / X Performance tables in Airtable. It's scheduled for **00:00 UTC+1 (23:00 UTC)**.

## 1. One-time setup (fresh Windows Server)

Open an **elevated PowerShell** and run:

```powershell
# Install Node.js LTS
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$lts = (Invoke-RestMethod "https://nodejs.org/dist/index.json" | Where-Object { $_.lts } | Select-Object -First 1).version
$msi = "$env:TEMP\node-$lts.msi"
Invoke-WebRequest "https://nodejs.org/dist/$lts/node-$lts-x64.msi" -OutFile $msi
Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn" -Wait
$env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")

# Get the code
git clone https://github.com/3morad/ofmproscrpaer.git
cd ofmproscrpaer
npm install
npx playwright install chromium
```

## 2. Configuration (these are NOT in the repo — create them on the VPS)

`.env` (use **ascii** so PowerShell doesn't add a BOM):
```powershell
@"
AIRTABLE_TOKEN=pat_your_token_here
PERFORMANCE_BASE_ID=app7A0FIh2akSwLue
"@ | Set-Content .env -Encoding ascii
```

`config/settings.json` (lowers the discovery minimum so ~50–100 accounts pass validation):
```powershell
@"
{
  "discovery": {
    "minimumCreatorCount": 7,
    "minimumAccountCount": 30
  }
}
"@ | Set-Content config\settings.json -Encoding ascii
```

> ⚠️ Always use `-Encoding ascii` (not `utf8`) on Windows PowerShell — `utf8` writes a BOM that breaks
> `JSON.parse` (`Unexpected token '﻿'`).

## 3. Log into OFM Pro (one time; session is long-lived)
```powershell
npm run login
```
Log in in the browser window that opens, confirm the dashboard loads, press Enter.

## 4. Install the daily scheduled task
```powershell
npm run schedule:install
```
This registers the task **"OFM Pro Performance Sync"** running `node src/cli.js daily --headless` daily at
**00:00 UTC+1 (23:00 UTC)**, converted to the VPS's local time.

Then make it run unattended:
- Open **Task Scheduler** → **"OFM Pro Performance Sync"** → **Properties**
- **"Run whether user is logged on or not"** (enter the VPS Administrator password)
- ⚠️ It **must run as the same Administrator** that did `npm run login` — Windows encrypts the OFM session
  cookies per-user, so a task running as **SYSTEM** can't decrypt them and will fail with "not authenticated".

## 5. Test it (don't wait for midnight)
```powershell
# Run the whole pipeline live and watch it:
npm run daily

# Or trigger the scheduled task itself, then check the result:
Start-ScheduledTask -TaskName "OFM Pro Performance Sync"
Get-ScheduledTaskInfo -TaskName "OFM Pro Performance Sync"   # LastTaskResult should be 0
```
`LastTaskResult: 0` = success. Then confirm new rows (today's Date) in the Airtable Performance tables.

## Updating the code later
```powershell
cd C:\path\to\ofmproscrpaer
git pull
npm install
```
`.env` and `config/settings.json` are gitignored, so `git pull` never overwrites them.

## Maintenance
- **OFM session expires (rare):** re-run `npm run login` on the VPS.
- **Re-register the schedule** (e.g. after changing the time): `npm run schedule:remove` then `npm run schedule:install`.
- **Logs:** check `Get-ScheduledTaskInfo` for `LastTaskResult`; run `npm run daily` manually to see full output.

## Common errors
| Error | Cause / fix |
|---|---|
| `Only N active accounts found; minimum is 75` | `config/settings.json` missing on the VPS → create it (step 2). |
| `Unexpected token '﻿'` | A file was saved with a UTF-8 BOM → rewrite with `-Encoding ascii`. |
| `session is not authenticated` | OFM session expired or task ran as wrong user → `npm run login` / fix task user. |
| `LastTaskResult: 3221225786` (`0xC000013A`) | The run was terminated/killed (Ctrl-C), not a clean finish. |
