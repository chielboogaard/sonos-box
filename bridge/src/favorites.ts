import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { listSounds } from "./sounds.js";

type FavoritesFile = {
  byUserId: Record<string, string[]>;
};

function ensureDir(): void {
  fs.mkdirSync(path.dirname(config.favoritesPath), { recursive: true });
}

function readFile(): FavoritesFile {
  ensureDir();
  if (!fs.existsSync(config.favoritesPath)) return { byUserId: {} };
  try {
    const parsed = JSON.parse(
      fs.readFileSync(config.favoritesPath, "utf8"),
    ) as FavoritesFile;
    if (!parsed || typeof parsed.byUserId !== "object" || !parsed.byUserId) {
      return { byUserId: {} };
    }
    return parsed;
  } catch {
    return { byUserId: {} };
  }
}

function writeFile(data: FavoritesFile): void {
  ensureDir();
  fs.writeFileSync(
    config.favoritesPath,
    `${JSON.stringify(data, null, 2)}\n`,
    "utf8",
  );
}

function knownSoundIds(): Set<string> {
  return new Set(listSounds().map((sound) => sound.id));
}

export function listFavoriteIds(userId: string): string[] {
  const ids = readFile().byUserId[userId] ?? [];
  const known = knownSoundIds();
  return ids.filter((id) => known.has(id));
}

export function toggleFavorite(
  userId: string,
  soundId: string,
): { favorited: boolean; ids: string[] } {
  const known = knownSoundIds();
  if (!known.has(soundId)) {
    throw new Error("Sound not found");
  }
  const data = readFile();
  const current = (data.byUserId[userId] ?? []).filter((id) => known.has(id));
  const has = current.includes(soundId);
  const ids = has
    ? current.filter((id) => id !== soundId)
    : [...current, soundId];
  data.byUserId[userId] = ids;
  writeFile(data);
  return { favorited: !has, ids };
}
