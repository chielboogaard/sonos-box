# Start the LAN Sonos Carnival Soundboard (login + Sonos).
# Works from a release zip (windows\) or the git repo (infra\windows\).
$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "Resolve-AppRoot.ps1")
$AppRoot = Get-SonosAppRoot

$EnvFile = Join-Path $AppRoot "bridge\.env"
$LogDir = Join-Path $AppRoot "bridge\data"
$LogFile = Join-Path $LogDir "lan-bridge.log"
$WebDist = Join-Path $AppRoot "web\dist"
$BridgeDist = Join-Path $AppRoot "bridge\dist\index.js"

function Write-Log([string]$Message) {
  $line = "{0}  {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
  Write-Host $line
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Log "ERROR: node not found on PATH. Install Node.js 20+ from https://nodejs.org/ then retry."
  exit 1
}

if (-not (Test-Path $EnvFile)) {
  Write-Log "ERROR: missing $EnvFile - run install.ps1 or copy bridge\.env.example to bridge\.env"
  exit 1
}

# Force LAN mode (not the public Azure-style board)
$env:PUBLIC_SOUNDBOARD = "false"

Set-Location $AppRoot
Write-Log "Starting LAN bridge from $AppRoot (Node $(node -v))"

if (-not (Test-Path $BridgeDist) -or -not (Test-Path $WebDist)) {
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Log "ERROR: build missing and npm not found. Use the release zip or install Node with npm."
    exit 1
  }
  Write-Log "Build missing - running npm run build..."
  npm run build 2>&1 | Tee-Object -FilePath $LogFile -Append
  if ($LASTEXITCODE -ne 0) {
    Write-Log "ERROR: npm run build failed (exit $LASTEXITCODE)"
    exit $LASTEXITCODE
  }
}

Write-Log "node bridge/dist/index.js - logs append to $LogFile"
# Prefer direct node so a release install does not need npm on PATH for day-to-day start
& node "bridge\dist\index.js" 2>&1 | Tee-Object -FilePath $LogFile -Append
$exit = $LASTEXITCODE
Write-Log "Bridge exited with code $exit"
exit $exit
