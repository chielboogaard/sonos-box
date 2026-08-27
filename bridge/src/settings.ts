import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

type SettingsFile = {
  /** When false, only transport + volume (no soundboard play). */
  soundboardEnabled: boolean;
};

const DEFAULTS: SettingsFile = {
  soundboardEnabled: true,
};

function ensureDir(): void {
  fs.mkdirSync(path.dirname(config.settingsPath), { recursive: true });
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

export function setSoundboardEnabled(enabled: boolean): SettingsFile {
  const next = { soundboardEnabled: Boolean(enabled) };
  writeSettings(next);
  return next;
}
