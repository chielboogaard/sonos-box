# Sonos Carnival Soundboard

Link to sounds: https://www.myinstants.com/en/index/nl/

Overlay horn / carnival / custom clips on Sonos while Spotify (or anything else) keeps playing via the normal Sonos app.

Clips use Sonos **AUDIO_CLIP** on the LAN — music ducks during the blast, then continues. This does **not** replace the main source (unlike a normal “play this URL”).

## Architecture

- **`web/`** — Vite + React SPA (soundboard UI)
- **`bridge/`** — LAN / App Service Node server: login, uploads, discovery, local `audioClip`
- **`sounds/presets/`** — built-in MP3 clips (committed)
- **`bridge/seed/`** — committed preset tags / catalog defaults
- **`bridge/data/`** — **local runtime only** (uploads, users, settings) — gitignored
- **`infra/`** — Azure packaging, App Service / DevOps, Windows LAN auto-start

At an event, open **`http://<bridge-lan-ip>:8787`** so the UI and API share an origin (LAN PC). The Azure URL is the public browser-only board.

### Windows LAN PC (build zip → install)

You do **not** need the full repo on the host PC — only a built zip + Node 20+.

```bash
npm run package:lan          # → drop/sonos-box-lan-windows.zip
```

On the PC: unzip → `windows\install.ps1 -StartNow`. Details: [`infra/README.md`](infra/README.md#windows-lan-host-always-on-pc).

## Quick start

```bash
npm install
npm run generate-presets -w bridge   # optional
cp bridge/.env.example bridge/.env
npm run build -w web
npm run start                        # or: npm run dev:bridge
```

Then open `http://localhost:8787` (or your LAN IP).

### First login (owner bootstrap)

Users are **not** stored in git. On first boot, set in `bridge/.env` (or App Service settings):

```bash
OWNER_USERNAME=flugelhorn
OWNER_PASSWORD=choose-a-strong-password
```

That creates `users.json` under the data directory. After you can log in, remove `OWNER_PASSWORD` from env. Manage users in the **Users** tab.

## Uploads and Azure

Local uploads are saved in **`sounds/uploads/`** (git). Commit and push them; the Azure pipeline copies that folder into the zip. Azure only **plays** those clips — no upload UI.

`bridge/data/` stays gitignored (users, settings, schedules).

## Runtime data (LAN users / settings)

| Location | Purpose |
|----------|---------|
| Local default | `bridge/data/sounds/` (users, settings, schedules) |
| Azure App Service | `DATA_DIR=/home/data/sounds` (not used for clips on the public board) |

## Git + Azure DevOps

```bash
git init
git add .
git status   # confirm bridge/data and .env are NOT listed
git commit -m "Initial commit: Sonos carnival soundboard"
# create Azure DevOps repo, then:
git remote add origin https://dev.azure.com/<org>/<project>/_git/sonos-box
git push -u origin main
```

Pipeline YAML: [`azure-pipelines.yml`](azure-pipelines.yml). Full portal steps: [`infra/README.md`](infra/README.md).

Package without deploying:

```bash
chmod +x infra/package-app.sh
./infra/package-app.sh   # → drop/sonos-box.zip
```

## How playback works

1. Bridge discovers Sonos **groups** and targets each group’s **coordinator** (needed for stereo pairs like Era 100 L/R).
2. Clip files are served from `/media/...` on the bridge (speakers must reach that URL).
3. Bridge POSTs to `https://<coordinator>:1443/api/v1/players/<playerId>/audioClip` with `X-Sonos-Api-Key`.
4. Sonos mixes the short MP3/WAV on top of the current session (Spotify Connect stays alive).

Set `MEDIA_BASE_URL` in `bridge/.env` if auto-detected LAN IP is wrong.

Optional env:

- `DATA_DIR` — persistent sounds/users directory
- `SONOS_API_KEY` — LAN Control API key (default is the well-known Sonos sample key)
- `SONOS_APP_ID` — app id sent with each clip (`com.triple.carnival`)
- `DEFAULT_VOLUME` — default blast volume (clip volume, not room volume)

## Azure

See [`infra/README.md`](infra/README.md) for App Service + DevOps and optional Blob static hosting.

## Smoke test checklist

- [ ] Bridge and Sonos on the same Wi‑Fi (for AUDIO_CLIP)
- [ ] Spotify (or other) playing on the room
- [ ] Login works (owner bootstrapped via env)
- [ ] Pad tap overlays clip; Spotify continues afterward
- [ ] Upload a custom MP3 and play it
- [ ] Redeploy app — uploads and users still present (`DATA_DIR`)
- [ ] `users.json` / uploads never appear in `git status`
