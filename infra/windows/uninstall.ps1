# Remove the LAN soundboard Task Scheduler job (does not delete app files).
$ErrorActionPreference = "Stop"

$TaskName = "SonosCarnivalSoundboard"
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $existing) {
  Write-Host "No scheduled task named '$TaskName' - nothing to remove."
  exit 0
}

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Host "Removed scheduled task '$TaskName'."
Write-Host "App files are left in place. Stop a running bridge via Task Manager (node) if needed."
Write-Host "Default install folder: $env:LOCALAPPDATA\SonosCarnivalSoundboard"
