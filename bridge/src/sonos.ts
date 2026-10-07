import https from "node:https";
import { AsyncDeviceDiscovery, Sonos } from "sonos";
import { config } from "./config.js";
import { getSound, mediaUrlFor, soundDurationMs } from "./sounds.js";

export type PlayerTarget = {
  id: string;
  host: string;
};

export type Room = {
  id: string;
  name: string;
  host: string;
  /** All physical players in the room (stereo pair members, etc.). */
  players: PlayerTarget[];
};

let cachedRooms: { at: number; rooms: Room[] } | null = null;
const CACHE_MS = 60_000;
/** Empty results expire fast so a failed boot scan doesn't hide speakers. */
const EMPTY_CACHE_MS = 8_000;

type DiscoveryDevice = {
  host: string;
  port: number;
  deviceDescription(): Promise<{
    roomName?: string;
    UDN?: string;
  }>;
  getAllGroups(): Promise<
    Array<{
      Coordinator: string;
      Name: string;
      host: string;
      ZoneGroupMember: Array<{
        UUID: string;
        Location: string;
        ZoneName: string;
        Invisible?: string;
      }>;
    }>
  >;
};

function hostFromLocation(location: string): string | null {
  try {
    return new URL(location).hostname;
  } catch {
    return null;
  }
}

async function roomsFromCoordinator(
  device: DiscoveryDevice,
): Promise<Room[]> {
  const groups = await device.getAllGroups();
  const rooms: Room[] = [];

  for (const group of groups) {
    const coordinatorMember =
      group.ZoneGroupMember.find((m) => m.UUID === group.Coordinator) ??
      group.ZoneGroupMember.find((m) => m.Invisible !== "1");

    if (!coordinatorMember) continue;

    const host =
      group.host ||
      hostFromLocation(coordinatorMember.Location) ||
      device.host;

    const name =
      coordinatorMember.ZoneName ||
      group.Name?.replace(/\s*\+\s*\d+$/, "") ||
      host;

    // Include bonded/invisible stereo satellites — audioClip is per-player.
    const players: PlayerTarget[] = [];
    for (const member of group.ZoneGroupMember) {
      const memberHost = hostFromLocation(member.Location);
      if (!memberHost) continue;
      players.push({ id: member.UUID, host: memberHost });
    }
    if (players.length === 0) {
      players.push({ id: group.Coordinator, host });
    }

    rooms.push({
      id: group.Coordinator,
      name,
      host,
      players,
    });
  }

  return rooms;
}

export function getCachedRooms(): Room[] {
  return cachedRooms?.rooms ?? [];
}

/**
 * force=true waits for a full SSDP scan.
 * force=false never blocks: returns cache (possibly empty) and scans in the background.
 */
export async function discoverRooms(force = false): Promise<Room[]> {
  if (force) return runDiscovery();

  if (cachedRooms) {
    const age = Date.now() - cachedRooms.at;
    const ttl = cachedRooms.rooms.length > 0 ? CACHE_MS : EMPTY_CACHE_MS;
    if (age < ttl) return cachedRooms.rooms;
    if (cachedRooms.rooms.length > 0) {
      void runDiscovery().catch(() => undefined);
      return cachedRooms.rooms;
    }
  }

  void runDiscovery().catch(() => undefined);
  return cachedRooms?.rooms ?? [];
}

async function runDiscovery(): Promise<Room[]> {
  const discovery = new AsyncDeviceDiscovery();
  let devices: DiscoveryDevice[] = [];
  try {
    devices = (await discovery.discoverMultiple({
      timeout: 3000,
    })) as DiscoveryDevice[];
  } catch {
    if (cachedRooms?.rooms.length) return cachedRooms.rooms;
    cachedRooms = { at: Date.now(), rooms: [] };
    return [];
  }

  let rooms: Room[] = [];
  for (const device of devices) {
    try {
      rooms = await roomsFromCoordinator(device);
      if (rooms.length > 0) break;
    } catch {
      // try next
    }
  }

  if (rooms.length === 0) {
    rooms = await Promise.all(
      devices.map(async (device) => {
        const desc = await device.deviceDescription();
        const id =
          desc.UDN?.replace(/^uuid:/, "") ?? `${device.host}:${device.port}`;
        return {
          id,
          name: desc.roomName ?? device.host,
          host: device.host,
          players: [{ id, host: device.host }],
        };
      }),
    );
  }

  const unique = [...new Map(rooms.map((r) => [r.id, r])).values()].sort(
    (a, b) => a.name.localeCompare(b.name),
  );

  // Keep last-known speakers if this scan found nothing (transient SSDP miss)
  if (unique.length === 0 && cachedRooms?.rooms.length) {
    cachedRooms = { ...cachedRooms, at: Date.now() };
    return cachedRooms.rooms;
  }

  const hosts = unique.flatMap((r) => r.players.map((p) => p.host));
  config.alignLanIpWithHosts(hosts);

  cachedRooms = { at: Date.now(), rooms: unique };
  return unique;
}

export function warmDiscovery(): void {
  void discoverRooms(true).catch(() => undefined);
}

function postAudioClip(options: {
  host: string;
  playerId: string;
  name: string;
  streamUrl: string;
  volume: number;
  priority: "LOW" | "HIGH";
}): Promise<{ id?: string; status?: string }> {
  const body = JSON.stringify({
    name: options.name.slice(0, 64),
    appId: config.sonosAppId,
    streamUrl: options.streamUrl,
    volume: options.volume,
    priority: options.priority,
    clipType: "CUSTOM",
  });

  const path = `/api/v1/players/${encodeURIComponent(options.playerId)}/audioClip`;

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: options.host,
        port: config.sonosSecurePort,
        path,
        method: "POST",
        rejectUnauthorized: false, // Sonos LAN cert is self-signed
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "X-Sonos-Api-Key": config.sonosApiKey,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data: {
            id?: string;
            status?: string;
            errorCode?: string;
            reason?: string;
          } = {};
          try {
            data = JSON.parse(text) as typeof data;
          } catch {
            // keep empty
          }
          if (
            res.statusCode &&
            res.statusCode >= 200 &&
            res.statusCode < 300
          ) {
            resolve(data);
            return;
          }
          reject(
            new Error(
              data.errorCode ||
                data.reason ||
                text ||
                `audioClip HTTP ${res.statusCode}`,
            ),
          );
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(4000, () => {
      req.destroy(new Error("audioClip request timed out"));
    });
    req.write(body);
    req.end();
  });
}

/**
 * Overlay a short clip via Sonos AUDIO_CLIP on every player in the room
 * (stereo pairs need both L and R — coordinator alone is only one box).
 */
export async function playSound(options: {
  soundId: string;
  roomId?: string;
  volume?: number;
}): Promise<{
  played: string[];
  uri: string;
  durationMs: number;
  mode: "audioClip";
  playersHit: number;
  volume: number;
}> {
  const sound = getSound(options.soundId);
  if (!sound) {
    throw new Error("Sound not found");
  }

  const uri = mediaUrlFor(sound);
  const volume = Math.max(
    0,
    Math.min(100, options.volume ?? config.defaultVolume),
  );

  let rooms = cachedRooms?.rooms ?? [];
  if (rooms.length === 0) {
    rooms = await discoverRooms(false);
  } else {
    void discoverRooms(false).catch(() => undefined);
  }

  if (rooms.length === 0) {
    throw new Error("No Sonos speakers found on the network");
  }

  const targets = options.roomId
    ? rooms.filter((r) => r.id === options.roomId || r.host === options.roomId)
    : rooms;

  if (targets.length === 0) {
    throw new Error("Selected room not found");
  }

  const durationMs = soundDurationMs(sound);
  // LOW ducks Spotify less harshly than HIGH; still interruptible for spam.
  const priority = config.clipPriority;
  const perSoundScale =
    typeof sound.volumeScale === "number" && Number.isFinite(sound.volumeScale)
      ? Math.min(1, Math.max(0, sound.volumeScale))
      : 1;
  const clipVolume = Math.max(
    0,
    Math.min(
      100,
      Math.round(volume * config.clipVolumeScale * perSoundScale),
    ),
  );
  if (clipVolume <= 0) {
    throw new Error("This sound’s volume cap is set to 0");
  }

  const played: string[] = [];
  const errors: string[] = [];
  let playersHit = 0;

  await Promise.all(
    targets.map(async (room) => {
      const results = await Promise.allSettled(
        room.players.map((player) =>
          postAudioClip({
            host: player.host,
            playerId: player.id,
            name: sound.name,
            streamUrl: uri,
            volume: clipVolume,
            priority,
          }),
        ),
      );

      const ok = results.filter((r) => r.status === "fulfilled").length;
      const fail = results
        .filter((r): r is PromiseRejectedResult => r.status === "rejected")
        .map((r) =>
          r.reason instanceof Error ? r.reason.message : String(r.reason),
        );

      if (ok > 0) {
        played.push(room.name);
        playersHit += ok;
      }
      if (fail.length > 0) {
        errors.push(`${room.name}: ${fail.join("; ")}`);
      }
    }),
  );

  if (played.length === 0) {
    throw new Error(
      errors.join("; ") ||
        "audioClip failed — is the bridge reachable from the Sonos speakers?",
    );
  }

  return {
    played,
    uri,
    durationMs,
    mode: "audioClip",
    playersHit,
    volume: clipVolume,
  };
}

export type NowPlaying = {
  roomId: string;
  roomName: string;
  state: string;
  volume: number;
  source: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  albumArtUrl: string | null;
  uri: string | null;
  positionSec: number | null;
  durationSec: number | null;
};

function detectSource(uri: string | null | undefined): string {
  if (!uri) return "Idle";
  if (uri.includes("/media/")) return "Soundboard";
  if (uri.includes("spotify") || uri.includes("x-sonos-vli")) return "Spotify";
  if (uri.includes("soundcloud")) return "SoundCloud";
  if (uri.includes("x-rincon-mp3radio") || uri.includes("x-sonosapi-stream")) {
    return "Stream";
  }
  if (uri.includes("x-rincon-queue")) return "Queue";
  if (uri.includes("x-sonos-htastream") || uri.includes("TV")) return "TV";
  return "Sonos";
}

async function resolveRoom(roomId?: string): Promise<Room> {
  let rooms = cachedRooms?.rooms ?? [];
  if (rooms.length === 0) {
    // Prefer cache / SWR — avoid a forced 2s SSDP wait on every now-playing poll
    rooms = await discoverRooms(false);
  }

  if (rooms.length === 0) {
    throw new Error("No Sonos speakers found on the network");
  }

  const room = roomId
    ? rooms.find((r) => r.id === roomId || r.host === roomId)
    : rooms[0];

  if (!room) {
    throw new Error("Selected room not found");
  }

  return room;
}

export async function getNowPlaying(roomId?: string): Promise<NowPlaying> {
  const room = await resolveRoom(roomId);
  const device = new Sonos(room.host);
  const [state, volume, track] = await Promise.all([
    device.getCurrentState(),
    device.getVolume(),
    device.currentTrack().catch(() => null),
  ]);

  const uri = track?.uri ?? null;
  const title = track?.title?.trim() || null;
  const artist = track?.artist?.trim() || null;
  const album = track?.album?.trim() || null;

  return {
    roomId: room.id,
    roomName: room.name,
    state,
    volume,
    source: detectSource(uri),
    title,
    artist,
    album,
    albumArtUrl: track?.albumArtURL || track?.albumArtURI || null,
    uri,
    positionSec:
      typeof track?.position === "number" ? track.position : null,
    durationSec:
      typeof track?.duration === "number" ? track.duration : null,
  };
}

export type TransportAction = "play" | "pause" | "toggle" | "next";

export async function controlTransport(
  action: TransportAction,
  roomId?: string,
): Promise<{ action: TransportAction; state: string; roomId: string }> {
  const room = await resolveRoom(roomId);
  const device = new Sonos(room.host);
  const state = await device.getCurrentState();

  if (action === "next") {
    await device.next();
  } else if (action === "pause") {
    await device.pause();
  } else if (action === "play") {
    await device.play();
  } else {
    // toggle
    if (state === "playing" || state === "transitioning") {
      await device.pause();
    } else {
      await device.play();
    }
  }

  const nextState = await device.getCurrentState().catch(() => state);
  return { action, state: nextState, roomId: room.id };
}

export async function setRoomVolume(
  volume: number,
  roomId?: string,
): Promise<{ roomId: string; volume: number }> {
  const room = await resolveRoom(roomId);
  const device = new Sonos(room.host);
  const next = Math.min(100, Math.max(0, Math.round(volume)));
  await device.setVolume(next);
  const actual = await device.getVolume().catch(() => next);
  return { roomId: room.id, volume: actual };
}

export async function duckRoomVolume(options: {
  roomId?: string;
  durationMs?: number;
  /** Absolute target 1–100. If omitted/0, uses fraction of current volume. */
  duckTo?: number;
}): Promise<{
  roomId: string;
  previous: number;
  duckTo: number;
  durationMs: number;
  volume: number;
}> {
  const room = await resolveRoom(options.roomId);
  const device = new Sonos(room.host);
  const previous = await device.getVolume();
  const durationMs = Math.min(
    5000,
    Math.max(200, Math.round(options.durationMs ?? 1000)),
  );

  const floor = config.singalongDuckFloor;
  let duckTo: number;
  if (
    typeof options.duckTo === "number" &&
    Number.isFinite(options.duckTo) &&
    options.duckTo > 0
  ) {
    duckTo = Math.round(options.duckTo);
  } else {
    duckTo = Math.round(previous * config.singalongDuckFraction);
  }
  // Keep music audible: never hard-mute, never louder than before.
  duckTo = Math.min(
    previous,
    Math.max(previous <= 0 ? 0 : floor, Math.min(100, duckTo)),
  );
  if (previous > 0 && duckTo >= previous) {
    duckTo = Math.max(floor, previous - Math.max(1, Math.round(previous * 0.5)));
  }

  await device.setVolume(duckTo);
  await new Promise((resolve) => setTimeout(resolve, durationMs));
  await device.setVolume(previous);
  const volume = await device.getVolume().catch(() => previous);

  return {
    roomId: room.id,
    previous,
    duckTo,
    durationMs,
    volume,
  };
}
