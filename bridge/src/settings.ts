import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

type SettingsFile = {
  /** When false, only transport + volume (no soundboard play). */
  soundboardEnabled: boolean;
  /**
   * Ceiling for everyone except full admins.
   * null = no extra ceiling (each user’s own max still applies).
   */
  outputCap: number | null;
};

const DEFAULTS: SettingsFile = {
  soundboardEnabled: true,
  outputCap: null,
};

function ensureDir(): void {
  fs.mkdirSync(path.dirname(config.settingsPath), { recursive: true });
}

function normalizeCap(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function readSettings(): SettingsFile {
  ensureDir();
  if (!fs.existsSync(config.settingsPath)) {
    writeSettings(DEFAULTS);
    return { ...DEFAULTS };
  }
  try {
    const parsed = JSON.parse(
      fs.readFileSync(config.settingsPath, "utf8"),
    ) as Partial<SettingsFile>;
    return {
      soundboardEnabled:
        typeof parsed.soundboardEnabled === "boolean"
          ? parsed.soundboardEnabled
          : true,
      outputCap: normalizeCap(parsed.outputCap),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function writeSettings(settings: SettingsFile): void {
  ensureDir();
  fs.writeFileSync(
    config.settingsPath,
    `${JSON.stringify(settings, null, 2)}\n`,
    "utf8",
  );
}

export function getSettings(): SettingsFile {
  return readSettings();
}

export function isSoundboardEnabled(): boolean {
  return readSettings().soundboardEnabled;
}

export function getOutputCap(): number | null {
  return readSettings().outputCap;
}

export function updateSettings(patch: Partial<SettingsFile>): SettingsFile {
  const current = readSettings();
  const next: SettingsFile = { ...current };
  if (typeof patch.soundboardEnabled === "boolean") {
    next.soundboardEnabled = patch.soundboardEnabled;
  }
  if ("outputCap" in patch) {
    next.outputCap = normalizeCap(patch.outputCap);
  }
  writeSettings(next);
  return next;
}

export function setSoundboardEnabled(enabled: boolean): SettingsFile {
  return updateSettings({ soundboardEnabled: Boolean(enabled) });
}
