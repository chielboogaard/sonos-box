import { config } from "./config.js";
import {
  listSchedules,
  markScheduleFired,
  type SoundSchedule,
  type Weekday,
} from "./schedules.js";
import { playSound } from "./sonos.js";
import { getOutputCap, isSoundboardEnabled } from "./settings.js";

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

type ZonedParts = {
  dateKey: string;
  timeKey: string;
  weekday: Weekday;
};

/** Current wall-clock in config.timezone (Europe/Amsterdam by default). */
export function zonedNow(date = new Date()): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: config.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).map((p) => [p.type, p.value]),
  ) as Record<string, string>;

  const weekdayMap: Record<string, Weekday> = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 7,
  };
  const weekday = weekdayMap[parts.weekday ?? ""] ?? 1;

  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    timeKey: `${parts.hour}:${parts.minute}`,
    weekday,
  };
}

function fireKey(schedule: SoundSchedule, now: ZonedParts): string {
  return `${now.dateKey}T${schedule.time}`;
}

function dueSchedules(now: ZonedParts): SoundSchedule[] {
  return listSchedules().filter((s) => {
    if (!s.enabled) return false;
    if (!s.days.includes(now.weekday)) return false;
    if (s.time !== now.timeKey) return false;
    if (s.lastFiredKey === fireKey(s, now)) return false;
    return true;
  });
}

async function runDue(schedule: SoundSchedule, now: ZonedParts): Promise<void> {
  const key = fireKey(schedule, now);
  // Mark first so a slow/failing play doesn't double-fire in the same minute
  markScheduleFired(schedule.id, key);
  try {
    const cap = getOutputCap();
    const requested = schedule.volume ?? config.defaultVolume;
    const result = await playSound({
      soundId: schedule.soundId,
      roomId: schedule.roomId ?? undefined,
      volume: cap == null ? requested : Math.min(requested, cap),
    });
    console.log(
      `[schedule] fired ${schedule.label || schedule.id} → ${result.played.join(", ") || "ok"} (${result.playersHit} players)`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[schedule] failed ${schedule.label || schedule.id}: ${message}`);
  }
}

export async function tickSchedules(): Promise<void> {
  if (ticking) return;
  if (!isSoundboardEnabled()) return;
  ticking = true;
  try {
    const now = zonedNow();
    const due = dueSchedules(now);
    for (const schedule of due) {
      await runDue(schedule, now);
    }
  } finally {
    ticking = false;
  }
}

export function startScheduler(): void {
  if (timer) return;
  console.log(
    `Scheduler started (timezone ${config.timezone}, tick every ${config.scheduleTickMs}ms)`,
  );
  void tickSchedules();
  timer = setInterval(() => {
    void tickSchedules();
  }, config.scheduleTickMs);
}

export function stopScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
