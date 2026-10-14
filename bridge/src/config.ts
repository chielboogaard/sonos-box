import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bridgeRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(bridgeRoot, "..");

// Load bridge/.env even when cwd is the install/repo root (Windows LAN zip).
dotenv.config({ path: path.join(bridgeRoot, ".env") });
dotenv.config(); // optional override from cwd `.env`

function allNonInternalIPv4(): string[] {
  const ips: string[] = [];
  try {
    const nets = os.networkInterfaces();
    for (const entries of Object.values(nets)) {
      if (!entries) continue;
      for (const net of entries) {
        if (net.family === "IPv4" && !net.internal) {
          ips.push(net.address);
        }
      }
    }
  } catch {
    // Some sandboxes block os.networkInterfaces()
  }
  return ips;
}

/** Same /24 as remote host (good enough for typical office LANs). */
function sameSubnet24(a: string, b: string): boolean {
  const ap = a.split(".");
  const bp = b.split(".");
  if (ap.length !== 4 || bp.length !== 4) return false;
  return ap[0] === bp[0] && ap[1] === bp[1] && ap[2] === bp[2];
}

function pickLanIp(preferredRemoteHosts: string[] = []): string {
  const ips = allNonInternalIPv4();
  const forced = process.env.LAN_IP?.trim();
  if (forced && (!ips.length || ips.includes(forced))) return forced;

  for (const remote of preferredRemoteHosts) {
    const match = ips.find((ip) => sameSubnet24(ip, remote));
    if (match) return match;
  }

  // Prefer classic private ranges; deprioritize common VPN / secondary nets if we
  // also have a 10.51.* (event office) address.
  const office = ips.find((ip) => ip.startsWith("10.51."));
  if (office) return office;

  return ips[0] ?? "127.0.0.1";
}

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "0.0.0.0";
let lanIp = pickLanIp();

function mediaBaseFrom(ip: string): string {
  return process.env.MEDIA_BASE_URL?.trim() || `http://${ip}:${port}`;
}

const dataDir = process.env.DATA_DIR?.trim()
  ? path.resolve(process.env.DATA_DIR.trim())
  : path.join(bridgeRoot, "data", "sounds");

export const config = {
  port,
  host,
  sessionSecret:
    process.env.SESSION_SECRET ?? "dev-only-change-me-sonos-carnival",
  defaultVolume: Number(process.env.DEFAULT_VOLUME ?? 22),
  get lanIp() {
    return lanIp;
  },
  get mediaBaseUrl() {
    return mediaBaseFrom(lanIp);
  },
  /**
   * Re-pick LAN IP so Sonos can fetch clips (must share a subnet with speakers).
   * No-op when MEDIA_BASE_URL / LAN_IP are set explicitly.
   */
  alignLanIpWithHosts(remoteHosts: string[]): void {
    if (process.env.MEDIA_BASE_URL?.trim() || process.env.LAN_IP?.trim()) {
      return;
    }
    const next = pickLanIp(remoteHosts);
    if (next !== lanIp) {
      lanIp = next;
      console.log(
        `Media LAN IP aligned to ${lanIp} (Sonos hosts: ${remoteHosts.slice(0, 3).join(", ")})`,
      );
    }
  },
  cookieSecure: process.env.COOKIE_SECURE === "true",
  /**
   * Local Control API key used by Sonos sample apps for LAN audioClip.
   * Override with SONOS_API_KEY if Sonos changes / locks this down.
   */
  sonosApiKey:
    process.env.SONOS_API_KEY ?? "622493a2-4877-496c-9bba-abcb502908a5",
  sonosAppId: process.env.SONOS_APP_ID ?? "com.triple.carnival",
  sonosSecurePort: Number(process.env.SONOS_SECURE_PORT ?? 1443),
  /**
   * Sonos firmware controls duck depth; HIGH priority feels harsher.
   * LOW still allows clip-to-clip interrupt for spam taps.
   */
  clipPriority:
    process.env.CLIP_PRIORITY === "HIGH" ? ("HIGH" as const) : ("LOW" as const),
  /** Soften clip loudness vs Spotify (0–1). Lower = milder duck feel. */
  clipVolumeScale: Math.min(
    1,
    Math.max(0.15, Number(process.env.CLIP_VOLUME_SCALE ?? 0.5)),
  ),
  /**
   * Singalong: drop room volume to this fraction of current (never hard mute).
   * 0.25 ≈ quarter volume for ~1s, then restore.
   */
  singalongDuckFraction: Math.min(
    0.8,
    Math.max(0.05, Number(process.env.SINGALONG_DUCK_FRACTION ?? 0.25)),
  ),
  /** Floor volume while ducked (1–100). Keeps music audible. */
  singalongDuckFloor: Math.min(
    30,
    Math.max(1, Number(process.env.SINGALONG_DUCK_FLOOR ?? 5)),
  ),
  /**
   * Mutable runtime data (uploads, clips, users, settings, schedules, tags, meta).
   * Defaults to bridge/data/sounds locally.
   * On Azure App Service set DATA_DIR=/home/data/sounds so deploys never wipe uploads.
   */
  dataDir,
  clipsDir: path.join(dataDir, "clips"),
  soundsMetaPath: path.join(dataDir, "meta.json"),
  schedulesPath: path.join(dataDir, "schedules.json"),
  tagsCatalogPath: path.join(dataDir, "tags.json"),
  usersPath: path.join(dataDir, "users.json"),
  settingsPath: path.join(dataDir, "settings.json"),
  favoritesPath: path.join(dataDir, "favorites.json"),
  /** Committed seed for preset tags/trims (merged into meta.json on first boot / upgrades). */
  metaPresetsSeedPath: path.join(bridgeRoot, "seed", "meta.presets.json"),
  tagsSeedPath: path.join(bridgeRoot, "seed", "tags.json"),
  presetsDir: path.join(repoRoot, "sounds", "presets"),
  /**
   * User uploads live in git (`sounds/uploads`) so a push includes them in Azure builds.
   * Azure public board only reads this folder — no upload UI there.
   */
  uploadsDir: path.join(repoRoot, "sounds", "uploads"),
  uploadsMetaPath: path.join(repoRoot, "sounds", "uploads-meta.json"),
  /** Pre-git-uploads location (migrated into sounds/uploads on boot). */
  legacyUploadsDir: path.join(dataDir, "uploads"),
  /** Wall clock for schedules (office NL). */
  timezone: process.env.TZ?.trim() || process.env.SCHEDULE_TZ?.trim() || "Europe/Amsterdam",
  scheduleTickMs: Math.min(
    60_000,
    Math.max(5_000, Number(process.env.SCHEDULE_TICK_MS ?? 15_000)),
  ),
  webDistDir: path.join(repoRoot, "web", "dist"),
  /**
   * Public browser-only soundboard (no login, no Sonos).
   * Auto-on in Azure App Service (WEBSITE_SITE_NAME). Override with PUBLIC_SOUNDBOARD=true|false.
   */
  publicSoundboard: (() => {
    const raw = process.env.PUBLIC_SOUNDBOARD?.trim().toLowerCase();
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    return Boolean(process.env.WEBSITE_SITE_NAME?.trim());
  })(),
};
