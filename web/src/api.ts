const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export type Room = {
  id: string;
  name: string;
  host: string;
  players?: Array<{ id: string; host: string }>;
};

export type Sound = {
  id: string;
  name: string;
  filename: string;
  source: "preset" | "upload";
  tags: string[];
  createdAt: string;
  mediaPath: string;
  /** 0–1 multiplier on blast volume (1 = full). */
  volumeScale: number;
  trimStartSec: number;
  trimEndSec: number;
};

export type Role = "owner" | "editor" | "user";

export type BoardSettings = {
  soundboardEnabled: boolean;
  /** null = no extra ceiling for non-admins. */
  outputCap: number | null;
};

export type AuthUser = {
  username: string;
  role: Role;
  maxVolume: number | null;
  soundboardEnabled: boolean;
  soundsEnabled: boolean;
  outputCap: number | null;
};

export type ManagedUser = {
  id: string;
  username: string;
  role: Role;
  maxVolume: number | null;
  soundsEnabled: boolean;
  createdAt: string;
  updatedAt: string;
};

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

/** ISO weekday: 1 = Mon … 7 = Sun */
export type SoundSchedule = {
  id: string;
  soundId: string;
  time: string;
  days: number[];
  roomId: string | null;
  volume: number | null;
  enabled: boolean;
  label: string;
  createdAt: string;
  lastFiredKey: string | null;
};

async function request<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...init?.headers,
    },
  });

  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return data;
}

export function mediaUrl(sound: Sound): string {
  return `${API_BASE}${sound.mediaPath}`;
}

export const api = {
  health: () =>
    request<{
      ok: boolean;
      publicSoundboard?: boolean;
      sonosRoomCount?: number;
    }>("/api/health"),
  me: () => request<AuthUser>("/api/me"),
  login: (username: string, password: string) =>
    request<AuthUser>("/api/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () =>
    request<{ ok: boolean }>("/api/logout", { method: "POST" }),
  rooms: (opts?: { refresh?: boolean }) => {
    const q = opts?.refresh ? "?refresh=1" : "";
    return request<{ rooms: Room[] }>(`/api/rooms${q}`);
  },
  sounds: () => request<{ sounds: Sound[]; tags?: string[] }>("/api/sounds"),
  favorites: () => request<{ ids: string[] }>("/api/favorites"),
  toggleFavorite: (soundId: string) =>
    request<{ favorited: boolean; ids: string[] }>("/api/favorites/toggle", {
      method: "POST",
      body: JSON.stringify({ soundId }),
    }),
  tags: () =>
    request<{ tags: string[]; catalog: string[] }>("/api/tags"),
  createTag: (tag: string) =>
    request<{ tag: string; tags: string[]; catalog: string[] }>("/api/tags", {
      method: "POST",
      body: JSON.stringify({ tag }),
    }),
  deleteCatalogTag: (tag: string) =>
    request<{
      ok: boolean;
      tag: string;
      removedFromSounds: number;
      tags: string[];
      catalog: string[];
      sounds: Sound[];
    }>(`/api/tags/${encodeURIComponent(tag)}`, { method: "DELETE" }),
  nowPlaying: (roomId?: string) =>
    request<{ nowPlaying: NowPlaying }>(
      `/api/now-playing${roomId ? `?roomId=${encodeURIComponent(roomId)}` : ""}`,
    ),
  transport: (action: "play" | "pause" | "toggle" | "next", roomId?: string) =>
    request<{ action: string; state: string; roomId: string }>("/api/transport", {
      method: "POST",
      body: JSON.stringify({ action, roomId }),
    }),
  setVolume: (volume: number, roomId?: string) =>
    request<{ roomId: string; volume: number }>("/api/volume", {
      method: "POST",
      body: JSON.stringify({ volume, roomId }),
    }),
  duck: (opts?: { roomId?: string; durationMs?: number; duckTo?: number }) =>
    request<{
      roomId: string;
      previous: number;
      duckTo: number;
      durationMs: number;
      volume: number;
    }>("/api/duck", {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),
  upload: async (
    file: File,
    opts?: { tags?: string; name?: string },
  ) => {
    const body = new FormData();
    body.append("file", file);
    if (opts?.tags?.trim()) body.append("tags", opts.tags.trim());
    if (opts?.name?.trim()) body.append("name", opts.name.trim());
    return request<{ sound: Sound }>("/api/sounds", {
      method: "POST",
      body,
    });
  },
  updateTags: (id: string, tags: string[] | string) =>
    request<{ sound: Sound }>(`/api/sounds/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ tags }),
    }),
  updateSound: (
    id: string,
    patch: {
      name?: string;
      tags?: string[] | string;
      volumeScale?: number;
      trimStartSec?: number;
      trimEndSec?: number;
    },
  ) =>
    request<{ sound: Sound }>(`/api/sounds/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteSound: (id: string) =>
    request<{ ok: boolean }>(`/api/sounds/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  play: (soundId: string, roomId?: string, volume?: number) =>
    request<{
      played: string[];
      uri: string;
      durationMs: number;
      playersHit?: number;
      volume?: number;
    }>("/api/play", {
      method: "POST",
      body: JSON.stringify({
        soundId,
        roomId: roomId || undefined,
        volume: typeof volume === "number" ? volume : undefined,
      }),
    }),
  schedules: () =>
    request<{
      schedules: SoundSchedule[];
      timezone: string;
      now: { dateKey: string; timeKey: string; weekday: number };
    }>("/api/schedules"),
  createSchedule: (body: {
    soundId: string;
    time: string;
    days: number[];
    roomId?: string | null;
    volume?: number | null;
    enabled?: boolean;
    label?: string;
  }) =>
    request<{ schedule: SoundSchedule }>("/api/schedules", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateSchedule: (
    id: string,
    patch: Partial<{
      soundId: string;
      time: string;
      days: number[];
      roomId: string | null;
      volume: number | null;
      enabled: boolean;
      label: string;
    }>,
  ) =>
    request<{ schedule: SoundSchedule }>(
      `/api/schedules/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    ),
  deleteSchedule: (id: string) =>
    request<{ ok: boolean }>(`/api/schedules/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  users: () =>
    request<{
      users: ManagedUser[];
      settings: BoardSettings;
    }>("/api/users"),
  createUser: (body: {
    username: string;
    password: string;
    role: Role;
    maxVolume?: number | null;
  }) =>
    request<{ user: ManagedUser }>("/api/users", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateUser: (
    id: string,
    patch: Partial<{
      username: string;
      role: Role;
      maxVolume: number | null;
      password: string;
      soundsEnabled: boolean;
    }>,
  ) =>
    request<{ user: ManagedUser }>(`/api/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteUser: (id: string) =>
    request<{ ok: boolean }>(`/api/users/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  getSettings: () => request<{ settings: BoardSettings }>("/api/settings"),
  setSoundboardEnabled: (soundboardEnabled: boolean) =>
    request<{ settings: BoardSettings }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ soundboardEnabled }),
    }),
  setOutputCap: (outputCap: number | null) =>
    request<{ settings: BoardSettings }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ outputCap }),
    }),
};
