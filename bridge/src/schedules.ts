import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { getSound } from "./sounds.js";

/** ISO weekday: 1 = Monday … 7 = Sunday */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type SoundSchedule = {
  id: string;
  soundId: string;
  /** Local time HH:MM (24h) in config.timezone */
  time: string;
  days: Weekday[];
  roomId: string | null;
  volume: number | null;
  enabled: boolean;
  label: string;
  createdAt: string;
  /** YYYY-MM-DDTHH:MM last successful fire (dedupe within the minute) */
  lastFiredKey: string | null;
};

type ScheduleFile = { schedules: SoundSchedule[] };

function ensureDir(): void {
  fs.mkdirSync(path.dirname(config.schedulesPath), { recursive: true });
}

function readFile(): ScheduleFile {
  ensureDir();
  if (!fs.existsSync(config.schedulesPath)) return { schedules: [] };
  try {
    const parsed = JSON.parse(
      fs.readFileSync(config.schedulesPath, "utf8"),
    ) as ScheduleFile;
    if (!parsed || !Array.isArray(parsed.schedules)) return { schedules: [] };
    return { schedules: parsed.schedules };
  } catch {
    return { schedules: [] };
  }
}

function writeFile(data: ScheduleFile): void {
  ensureDir();
  fs.writeFileSync(
    config.schedulesPath,
    `${JSON.stringify(data, null, 2)}\n`,
    "utf8",
  );
}

export function normalizeWeekdays(input: unknown): Weekday[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<Weekday>();
  for (const item of input) {
    const n = typeof item === "number" ? item : Number(item);
    if (!Number.isInteger(n) || n < 1 || n > 7) continue;
    seen.add(n as Weekday);
  }
  return [...seen].sort((a, b) => a - b);
}

export function normalizeTime(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const t = input.trim();
  const m = t.match(/^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?$/);
  if (!m) return null;
  const hour = Number(m[1]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  return `${String(hour).padStart(2, "0")}:${m[2]}`;
}

export function listSchedules(): SoundSchedule[] {
  return readFile().schedules.sort((a, b) => {
    const byTime = a.time.localeCompare(b.time);
    if (byTime !== 0) return byTime;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function getSchedule(id: string): SoundSchedule | null {
  return listSchedules().find((s) => s.id === id) ?? null;
}

export function createSchedule(input: {
  soundId: unknown;
  time: unknown;
  days: unknown;
  roomId?: unknown;
  volume?: unknown;
  enabled?: unknown;
  label?: unknown;
}): SoundSchedule {
  if (typeof input.soundId !== "string" || !getSound(input.soundId)) {
    throw new Error("Valid soundId required");
  }
  const time = normalizeTime(input.time);
  if (!time) throw new Error("time must be HH:MM (24h)");
  const days = normalizeWeekdays(input.days);
  if (days.length === 0) throw new Error("Pick at least one weekday");

  const roomId =
    typeof input.roomId === "string" && input.roomId.trim()
      ? input.roomId.trim()
      : null;
  const volume =
    typeof input.volume === "number" && Number.isFinite(input.volume)
      ? Math.min(100, Math.max(1, Math.round(input.volume)))
      : null;
  const enabled = input.enabled === false ? false : true;
  const label =
    typeof input.label === "string"
      ? input.label.replace(/\s+/g, " ").trim().slice(0, 64)
      : "";

  const schedule: SoundSchedule = {
    id: randomUUID(),
    soundId: input.soundId,
    time,
    days,
    roomId,
    volume,
    enabled,
    label,
    createdAt: new Date().toISOString(),
    lastFiredKey: null,
  };

  const data = readFile();
  data.schedules.push(schedule);
  writeFile(data);
  return schedule;
}

export function updateSchedule(
  id: string,
  patch: {
    soundId?: unknown;
    time?: unknown;
    days?: unknown;
    roomId?: unknown;
    volume?: unknown;
    enabled?: unknown;
    label?: unknown;
  },
): SoundSchedule | null {
  const data = readFile();
  const idx = data.schedules.findIndex((s) => s.id === id);
  if (idx < 0) return null;
  const current = data.schedules[idx]!;
  const next: SoundSchedule = { ...current };

  if ("soundId" in patch) {
    if (typeof patch.soundId !== "string" || !getSound(patch.soundId)) {
      throw new Error("Valid soundId required");
    }
    next.soundId = patch.soundId;
  }
  if ("time" in patch) {
    const time = normalizeTime(patch.time);
    if (!time) throw new Error("time must be HH:MM (24h)");
    next.time = time;
  }
  if ("days" in patch) {
    const days = normalizeWeekdays(patch.days);
    if (days.length === 0) throw new Error("Pick at least one weekday");
    next.days = days;
  }
  if ("roomId" in patch) {
    next.roomId =
      typeof patch.roomId === "string" && patch.roomId.trim()
        ? patch.roomId.trim()
        : null;
  }
  if ("volume" in patch) {
    if (patch.volume == null || patch.volume === "") {
      next.volume = null;
    } else if (typeof patch.volume === "number" && Number.isFinite(patch.volume)) {
      next.volume = Math.min(100, Math.max(1, Math.round(patch.volume)));
    } else {
      throw new Error("volume must be a number or null");
    }
  }
  if ("enabled" in patch) {
    next.enabled = Boolean(patch.enabled);
  }
  if ("label" in patch) {
    next.label =
      typeof patch.label === "string"
        ? patch.label.replace(/\s+/g, " ").trim().slice(0, 64)
        : "";
  }

  data.schedules[idx] = next;
  writeFile(data);
  return next;
}

export function deleteSchedule(id: string): boolean {
  const data = readFile();
  const before = data.schedules.length;
  data.schedules = data.schedules.filter((s) => s.id !== id);
  if (data.schedules.length === before) return false;
  writeFile(data);
  return true;
}

export function markScheduleFired(id: string, fireKey: string): void {
  const data = readFile();
  const idx = data.schedules.findIndex((s) => s.id === id);
  if (idx < 0) return;
  data.schedules[idx] = { ...data.schedules[idx]!, lastFiredKey: fireKey };
  writeFile(data);
}
