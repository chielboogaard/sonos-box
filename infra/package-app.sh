#!/usr/bin/env bash
# Build a deployable zip for Azure App Service.
# Excludes bridge/data (runtime uploads/users) — set DATA_DIR=/home/data/sounds on the app.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGING="${ROOT}/.deploy"
DROP="${ROOT}/drop"
ZIP_NAME="${ZIP_NAME:-sonos-box.zip}"

cd "$ROOT"

echo "Installing dependencies..."
npm ci

echo "Building web + bridge..."
npm run build

echo "Staging deploy package (no runtime data)..."
rm -rf "$STAGING"
mkdir -p "$STAGING" "$DROP"

# Root workspace manifests
cp "$ROOT/package.json" "$STAGING/"
cp "$ROOT/package-lock.json" "$STAGING/"

# Bridge runtime (compiled JS + seed + package manifest)
mkdir -p "$STAGING/bridge"
cp "$ROOT/bridge/package.json" "$STAGING/bridge/"
cp -R "$ROOT/bridge/dist" "$STAGING/bridge/dist"
cp -R "$ROOT/bridge/seed" "$STAGING/bridge/seed"

# Built SPA
mkdir -p "$STAGING/web"
cp -R "$ROOT/web/dist" "$STAGING/web/dist"
cp "$ROOT/web/package.json" "$STAGING/web/"

# Built-in preset clips (committed assets)
mkdir -p "$STAGING/sounds"
cp -R "$ROOT/sounds/presets" "$STAGING/sounds/presets"
if [[ -d "$ROOT/sounds/uploads" ]]; then
  cp -R "$ROOT/sounds/uploads" "$STAGING/sounds/uploads"
fi
if [[ -f "$ROOT/sounds/uploads-meta.json" ]]; then
  cp "$ROOT/sounds/uploads-meta.json" "$STAGING/sounds/uploads-meta.json"
fi

# Production node_modules only (workspaces)
echo "Installing production dependencies into staging..."
(
  cd "$STAGING"
  npm ci --omit=dev
)

# Startup hint for App Service (optional; also set in portal)
cat > "$STAGING/startup.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
export DATA_DIR="${DATA_DIR:-/home/data/sounds}"
mkdir -p "$DATA_DIR/uploads" "$DATA_DIR/clips"
exec node bridge/dist/index.js
EOF
chmod +x "$STAGING/startup.sh"

echo "Creating $DROP/$ZIP_NAME..."
rm -f "$DROP/$ZIP_NAME"
(
  cd "$STAGING"
  zip -qry "$DROP/$ZIP_NAME" .
)

echo
echo "Packaged: $DROP/$ZIP_NAME"
echo "  Size: $(du -h "$DROP/$ZIP_NAME" | awk '{print $1}')"
echo "  Runtime data (users/settings) is NOT included — DATA_DIR=/home/data/sounds"
echo "  Uploaded clips from sounds/uploads ARE included when committed."
