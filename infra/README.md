# Deployment

## Windows LAN host (always-on PC)

You only need a **built package** on the PC — not the full git source. It listens on port **8787** (`http://<pc-lan-ip>:8787`). Node.js 20+ must still be installed (the zip is not a single `.exe`; bundling Node would make a much larger installer).

### Recommended: release zip

On a dev machine (Mac/Linux/Windows with bash):

```bash
npm run package:lan
# → drop/sonos-box-lan-windows.zip
```

On the Windows LAN PC:

1. Install [Node.js 20+](https://nodejs.org/).
2. Unzip the zip.
3. Run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\windows\install.ps1 -StartNow
```

That copies the app to `%LOCALAPPDATA%\SonosCarnivalSoundboard`, opens `bridge\.env` for `OWNER_*` / `SESSION_SECRET`, and registers Task Scheduler job `SonosCarnivalSoundboard` at logon.

Logs: `%LOCALAPPDATA%\SonosCarnivalSoundboard\bridge\data\lan-bridge.log`.

Remove auto-start: `windows\uninstall.ps1`.

### Alternative: run from the git repo

```powershell
npm install
copy bridge\.env.example bridge\.env
npm run build
powershell -NoProfile -ExecutionPolicy Bypass -File infra\windows\install.ps1 -StartNow
```

`start-lan.ps1` forces `PUBLIC_SOUNDBOARD=false` (LAN login + Sonos, not the public board).

The LAN zip **always** includes `bridge/data/sounds/users.json` from the build machine (hashed passwords). Azure packaging still excludes it. Correct path on the PC (next to the running app):

- Unzip folder: `<unzip>\bridge\data\sounds\users.json`
- After `install.ps1`: `%LOCALAPPDATA%\SonosCarnivalSoundboard\bridge\data\sounds\users.json`

## Azure deployment

Two options:

1. **App Service** — public browser-only board from git clips (no Sonos, no users)
2. **Blob static website** — SPA only (bridge still needs to run on the event LAN)

## App Service + Azure DevOps

### One-time Azure setup

1. Create a Linux Node 20 App Service (same resource group as you prefer).
2. Application settings:

| Setting | Value |
|---------|--------|
| `DATA_DIR` | `/home/data/sounds` |
| `SESSION_SECRET` | long random string |
| `COOKIE_SECURE` | `true` |
| `WEBSITE_NODE_DEFAULT_VERSION` | `~20` |
| `OWNER_USERNAME` | first-boot owner (once) |
| `OWNER_PASSWORD` | first-boot password (once, then remove) |

3. **Startup Command**: `bash startup.sh`

`/home/data/...` lives outside `wwwroot`, so zip deploys replace the app code without deleting uploads, users, or schedules.

### Azure DevOps pipeline

1. Create an Azure DevOps repo (or push this git remote).
2. Create an **Azure Resource Manager** service connection to the subscription.
3. Pipelines → New pipeline → Azure Repos → Existing YAML → `azure-pipelines.yml`.
4. Set pipeline variables:
   - `AZURE_SERVICE_CONNECTION` — service connection name
   - `WEB_APP_NAME` — App Service name
5. Create environment `sonos-box-prod` when prompted (approvals optional).
6. Run the pipeline on `main`.

Local package smoke test:

```bash
chmod +x infra/package-app.sh
./infra/package-app.sh
# → drop/sonos-box.zip (no bridge/data inside)
```

### What is / isn’t in the zip

Included: `bridge/dist`, `bridge/seed`, `web/dist`, `sounds/presets`, production `node_modules`.

Excluded: `bridge/data/**` (users.json, uploads, clips, meta, schedules, settings).

Preset tags ship via `bridge/seed/` and merge into `DATA_DIR/meta.json` on boot without overwriting existing upload metadata.

## Blob static website (SPA only)

The SPA can still be hosted as an Azure Storage **static website**. The Sonos bridge must stay reachable on the LAN for playback.

### One-time setup

1. Install [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) and run `az login`.
2. Create a resource group (if needed):

```bash
az group create --name rg-sonos-carnival --location westeurope
```

3. Deploy with IP allowlisting:

```bash
export RESOURCE_GROUP=rg-sonos-carnival
export STORAGE_ACCOUNT=sonoscarvivalweb   # globally unique, lowercase
export ALLOWED_IPS=203.0.113.10           # your public IP(s), comma-separated
./infra/deploy-static.sh
```

### Network protection

The script sets the storage firewall to **Deny** by default and allows only `ALLOWED_IPS`.

- Add office/VPN egress IPs if people load the Blob UI from there.
- **Controlling Sonos requires the bridge on the same LAN** — open the UI from the bridge origin when blasting clips.

### Mixed content reminder

Azure static websites are HTTPS. A browser on that origin cannot call a plain HTTP LAN API. Prefer opening the UI from the bridge (same origin) when triggering sounds.
