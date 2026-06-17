$ErrorActionPreference = "Stop"

$taskName = "OFM Pro Performance Sync"
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$node = (Get-Command node -ErrorAction Stop).Source

# Target 00:00 in UTC+1, which is 23:00 UTC. Converted to the machine's local
# time so the daily trigger always fires at that same absolute moment.
$targetUtc = [DateTime]::SpecifyKind(([DateTime]::UtcNow.Date).AddDays(1).AddHours(23), [DateTimeKind]::Utc)
$localStart = $targetUtc.ToLocalTime()

$action = New-ScheduledTaskAction `
  -Execute $node `
  -Argument "src\cli.js daily --headless" `
  -WorkingDirectory $projectRoot

$trigger = New-ScheduledTaskTrigger -Daily -At $localStart

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description "Daily OFM Pro discover + scrape + sync to Instagram/TikTok/X Performance tables at 00:00 UTC+1 (23:00 UTC)." `
  -Force | Out-Null

Write-Host "Installed scheduled task '$taskName' at local time $($localStart.ToString('HH:mm')) (= 00:00 UTC+1 / 23:00 UTC)."
