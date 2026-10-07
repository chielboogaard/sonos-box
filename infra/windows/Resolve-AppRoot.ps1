# Shared: find app root whether scripts live in infra/windows (dev) or windows/ (release zip).
function Get-SonosAppRoot {
  $here = $PSScriptRoot

  # Release package: <app>\windows\*.ps1
  $packaged = Join-Path $here "..\package.json"
  if ((Test-Path $packaged) -and (Test-Path (Join-Path $here "..\bridge"))) {
    return (Resolve-Path (Join-Path $here "..")).Path
  }

  # Dev repo: <repo>\infra\windows\*.ps1
  $dev = Join-Path $here "..\..\package.json"
  if (Test-Path $dev) {
    return (Resolve-Path (Join-Path $here "..\..")).Path
  }

  throw "Cannot find Sonos Carnival app root from $here"
}
