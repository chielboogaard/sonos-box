#!/usr/bin/env bash
# Build a Windows LAN release zip (built app + install scripts — no git source needed on the PC).
# Output: drop/sonos-box-lan-windows.zip
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGING="${ROOT}/.deploy-lan"
DROP="${ROOT}/drop"
ZIP_NAME="${ZIP_NAME:-sonos-box-lan-windows.zip}"

cd "$ROOT"

echo "Installing dependencies..."
npm ci

echo "Building web + bridge..."
npm run build

echo "Staging LAN Windows package..."
rm -rf "$STAGING"
mkdir -p "$STAGING" "$DROP"

cp "$ROOT/package.json" "$STAGING/"
cp "$ROOT/package-lock.json" "$STAGING/"

mkdir -p "$STAGING/bridge"
cp "$ROOT/bridge/package.json" "$STAGING/bridge/"
cp -R "$ROOT/bridge/dist" "$STAGING/bridge/dist"
cp -R "$ROOT/bridge/seed" "$STAGING/bridge/seed"
cp "$ROOT/bridge/.env.example" "$STAGING/bridge/.env.example"

# LAN-only: always ship users.json (and other local runtime JSON if present).
# Azure zip still excludes this — password hashes must not go to the public site.
DATA_SOUNDS="$ROOT/bridge/data/sounds"
USERS_SRC="$DATA_SOUNDS/users.json"
if [[ ! -f "$USERS_SRC" ]]; then
  echo "ERROR: missing $USERS_SRC — required for LAN zip. Create users locally first." >&2
  exit 1
fi
mkdir -p "$STAGING/bridge/data/sounds"
cp "$USERS_SRC" "$STAGING/bridge/data/sounds/users.json"
echo "  + bridge/data/sounds/users.json (required)"
for f in settings.json schedules.json tags.json meta.json; do
  if [[ -f "$DATA_SOUNDS/$f" ]]; then
    cp "$DATA_SOUNDS/$f" "$STAGING/bridge/data/sounds/$f"
    echo "  + bridge/data/sounds/$f"
  fi
done

mkdir -p "$STAGING/web"
cp -R "$ROOT/web/dist" "$STAGING/web/dist"
cp "$ROOT/web/package.json" "$STAGING/web/"

mkdir -p "$STAGING/sounds"
cp -R "$ROOT/sounds/presets" "$STAGING/sounds/presets"
if [[ -d "$ROOT/sounds/uploads" ]]; then
  cp -R "$ROOT/sounds/uploads" "$STAGING/sounds/uploads"
fi
if [[ -f "$ROOT/sounds/uploads-meta.json" ]]; then
  cp "$ROOT/sounds/uploads-meta.json" "$STAGING/sounds/uploads-meta.json"
fi

echo "Installing production dependencies into staging..."
(
  cd "$STAGING"
  npm ci --omit=dev
)

# Windows installer scripts at windows\ (not infra\windows) so AppRoot is the zip root
mkdir -p "$STAGING/windows"
cp "$ROOT/infra/windows/Resolve-AppRoot.ps1" "$STAGING/windows/"
cp "$ROOT/infra/windows/start-lan.ps1" "$STAGING/windows/"
cp "$ROOT/infra/windows/install.ps1" "$STAGING/windows/"
cp "$ROOT/infra/windows/uninstall.ps1" "$STAGING/windows/"

cat > "$STAGING/README-LAN.txt" <<'EOF'
Sonos Carnival — Windows LAN host
=================================

This zip is a ready-to-run build. You do not need the git repo on this PC.

1. Install Node.js 20+ from https://nodejs.org/ (add to PATH).
2. Unzip this folder somewhere temporary (or keep it).
3. Right-click windows\install.ps1 → Run with PowerShell
   (or: powershell -NoProfile -ExecutionPolicy Bypass -File windows\install.ps1 -StartNow)

That copies the app to %LOCALAPPDATA%\SonosCarnivalSoundboard, creates bridge\.env
(edit SESSION_SECRET; OWNER_* only if users.json was not packaged), and registers
Task Scheduler auto-start at logon.

Users file lives next to the running app:
  <app>\bridge\data\sounds\users.json
  e.g. %LOCALAPPDATA%\SonosCarnivalSoundboard\bridge\data\sounds\users.json
  or   C:\sonos-box-lan-windows\bridge\data\sounds\users.json if you start from the unzip folder.

Open: http://localhost:8787  or  http://<this-pc-lan-ip>:8787

If Sonos cannot play clips, set LAN_IP or MEDIA_BASE_URL in bridge\.env.

Uninstall auto-start only:
  powershell -NoProfile -ExecutionPolicy Bypass -File windows\uninstall.ps1

Upgrade: build a new zip, run install.ps1 again (existing users.json on the PC is kept).
EOF

echo "Creating $DROP/$ZIP_NAME..."
rm -f "$DROP/$ZIP_NAME"
(
  cd "$STAGING"
  zip -qry "$DROP/$ZIP_NAME" .
)

echo
echo "Packaged: $DROP/$ZIP_NAME"
echo "  Size: $(du -h "$DROP/$ZIP_NAME" | awk '{print $1}')"
echo "  On the Windows PC: unzip → run windows\\install.ps1"
echo "  Includes users.json from bridge/data/sounds/ (not for Azure)."
echo "  Still requires Node.js 20+ installed on that PC."
echo "  users.json INCLUDED (LAN zip only — treat as private)."
