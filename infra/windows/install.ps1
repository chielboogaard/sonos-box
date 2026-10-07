# Install / configure the LAN soundboard for this PC and register logon auto-start.
#
# Release zip:  unzip anywhere → run windows\install.ps1
# Dev repo:     run infra\windows\install.ps1 (same as before)
#
# Optional: -InstallDir "C:\Apps\SonosCarnival"  copies this package there first.
param(
  [string]$InstallDir = "",
  [switch]$StartNow
)

$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "Resolve-AppRoot.ps1")
$SourceRoot = Get-SonosAppRoot

$TaskName = "SonosCarnivalSoundboard"
$DefaultInstall = Join-Path $env:LOCALAPPDATA "SonosCarnivalSoundboard"

if ($InstallDir) {
  $TargetRoot = $InstallDir
} elseif ($PSScriptRoot -match '[\\/]infra[\\/]windows$') {
  # Dev checkout: keep running from the repo unless -InstallDir is set
  $TargetRoot = $SourceRoot
} else {
  # Release package: install under LocalAppData by default
  $TargetRoot = $DefaultInstall
}

function Copy-AppTree([string]$From, [string]$To) {
  $fromResolved = (Resolve-Path $From).Path
  if (Test-Path $To) {
    $toResolved = (Resolve-Path $To).Path
    if ($fromResolved -eq $toResolved) { return }
  }
  Write-Host "Copying app to $To ..."
  New-Item -ItemType Directory -Force -Path $To | Out-Null
  # Robocopy: exclude runtime data / logs so upgrades keep users.json
  & robocopy $From $To /MIR /NFL /NDL /NJH /NJS /XD `
    "bridge\data" ".git" "node_modules\.cache" `
    /XF "lan-bridge.log" | Out-Null
  # robocopy exit codes 0-7 are success
  if ($LASTEXITCODE -ge 8) {
    throw "robocopy failed with exit code $LASTEXITCODE"
  }
}

if ($TargetRoot -ne $SourceRoot) {
  Copy-AppTree -From $SourceRoot -To $TargetRoot
}

# Seed users from the package on first install only (robocopy skips bridge\data so upgrades keep PC users)
$srcUsers = Join-Path $SourceRoot "bridge\data\sounds\users.json"
$dstUsersDir = Join-Path $TargetRoot "bridge\data\sounds"
$dstUsers = Join-Path $dstUsersDir "users.json"
if ((Test-Path $srcUsers) -and -not (Test-Path $dstUsers)) {
  New-Item -ItemType Directory -Force -Path $dstUsersDir | Out-Null
  Copy-Item $srcUsers $dstUsers
  Write-Host "Seeded users.json from package → $dstUsers"
}

$EnvExample = Join-Path $TargetRoot "bridge\.env.example"
$EnvFile = Join-Path $TargetRoot "bridge\.env"
if (-not (Test-Path $EnvFile)) {
  if (-not (Test-Path $EnvExample)) {
    throw "Missing bridge\.env.example in $TargetRoot"
  }
  Copy-Item $EnvExample $EnvFile
  Write-Host ""
  Write-Host "Created $EnvFile"
  Write-Host "Edit it now: set SESSION_SECRET (and LAN_IP / MEDIA_BASE_URL if needed)."
  Write-Host "Users come from bridge\data\sounds\users.json in the zip — OWNER_* only if that file is missing."
  Write-Host ""
  notepad $EnvFile
  Write-Host "Save and close Notepad, then press Enter to continue..."
  [void][System.Console]::ReadLine()
}

$StartScript = Join-Path $TargetRoot "windows\start-lan.ps1"
if (-not (Test-Path $StartScript)) {
  # Dev repo layout
  $StartScript = Join-Path $TargetRoot "infra\windows\start-lan.ps1"
}
if (-not (Test-Path $StartScript)) {
  throw "start-lan.ps1 not found under $TargetRoot"
}

$action = New-ScheduledTaskAction `
  -Execute "powershell.exe" `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$StartScript`"" `
  -WorkingDirectory $TargetRoot

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero)

$principal = New-ScheduledTaskPrincipal `
  -UserId $env:USERNAME `
  -LogonType Interactive `
  -RunLevel Limited

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description "Sonos Carnival Soundboard LAN bridge (port 8787)" `
  -Force | Out-Null

Write-Host ""
Write-Host "Installed / registered '$TaskName'."
Write-Host "  App:    $TargetRoot"
Write-Host "  Start:  $StartScript"
Write-Host "  Open:   http://localhost:8787  or  http://<this-pc-lan-ip>:8787"
Write-Host "  Logs:   $(Join-Path $TargetRoot 'bridge\data\lan-bridge.log')"
Write-Host ""
Write-Host "Requires Node.js 20+ on PATH. Uninstall: .\uninstall.ps1"
Write-Host ""

if ($StartNow) {
  Write-Host "Starting now..."
  Start-Process powershell.exe -ArgumentList `
    "-NoProfile -ExecutionPolicy Bypass -File `"$StartScript`""
} else {
  Write-Host "Start now:"
  Write-Host "  powershell -NoProfile -ExecutionPolicy Bypass -File `"$StartScript`""
  Write-Host "Or reboot and log in."
}
