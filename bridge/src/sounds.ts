import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { config } from "./config.js";
import { wavBufferToMp3 } from "./mp3.js";
import { trimAudioFile } from "./trim.js";

export type Sound = {
  id: string;
  name: string;
  filename: string;
  source: "preset" | "upload";
  tags: string[];
  createdAt: string;
  mediaPath: string;
  /** 0–1 multiplier on blast volume for this clip (default 1). */
  volumeScale: number;
  /** Seconds to skip from the start of the file. */
  trimStartSec: number;
  /** Seconds to skip from the end of the file. */
  trimEndSec: number;
};

type SoundMeta = {
  name?: string;
  tags?: string[];
  volumeScale?: number;
  trimStartSec?: number;
  trimEndSec?: number;
  /** When this clip was first added. Independent of file mtime. */
  addedAt?: string;
};

type MetaFile = Record<string, SoundMeta>;

const ALLOWED_EXT = new Set([".mp3", ".wav", ".ogg", ".m4a"]);

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/\.[^.]+$/, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "sound"
  );
}

/** Human label from filename — strips upload uuid suffix. */
function friendlyName(filename: string): string {
  const base = path.basename(filename, path.extname(filename));
  return (
    base
      .replace(/-[a-f0-9]{8}$/i, "")
      .replace(/-/g, " ")
      .replace(/\s+/g, " ")
      .trim() || base
  );
}

function ensureDirs(): void {
  fs.mkdirSync(config.presetsDir, { recursive: true });
  fs.mkdirSync(config.uploadsDir, { recursive: true });
  fs.mkdirSync(config.clipsDir, { recursive: true });
  fs.mkdirSync(path.dirname(config.soundsMetaPath), { recursive: true });
}

/** UI uses 0–10 with 50 steps (0.2); stored/applied as 0–1. */
export function normalizeVolumeScale(input: unknown, fallback = 1): number {
  const n =
    typeof input === "number"
      ? input
      : typeof input === "string" && input.trim() !== ""
        ? Number(input)
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  // Accept either 0–1 or 0–10 from clients
  const raw = n > 1 ? n / 10 : n;
  const stepped = Math.round(raw * 50) / 50;
  return Math.min(1, Math.max(0, stepped));
}

export function normalizeTrimSec(input: unknown, fallback = 0): number {
  const n =
    typeof input === "number"
      ? input
      : typeof input === "string" && input.trim() !== ""
        ? Number(input)
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  const stepped = Math.round(n * 10) / 10;
  return Math.min(10, Math.max(0, stepped));
}

function volumeScaleForId(meta: MetaFile, id: string): number {
  return normalizeVolumeScale(meta[id]?.volumeScale, 1);
}

function trimStartForId(meta: MetaFile, id: string): number {
  return normalizeTrimSec(meta[id]?.trimStartSec, 0);
}

function trimEndForId(meta: MetaFile, id: string): number {
  return normalizeTrimSec(meta[id]?.trimEndSec, 0);
}

function metaIsEmpty(meta: SoundMeta): boolean {
  return (
    !meta.name &&
    !(meta.tags && meta.tags.length > 0) &&
    (meta.volumeScale == null || meta.volumeScale === 1) &&
    !(meta.trimStartSec && meta.trimStartSec > 0) &&
    !(meta.trimEndSec && meta.trimEndSec > 0) &&
    !meta.addedAt
  );
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

/** Earliest clock time we can prove for a file already on disk. */
function fileAddedAt(stat: fs.Stats): string {
  const birth = stat.birthtimeMs;
  const modified = stat.mtimeMs;
  const ms =
    birth > 0 && modified > 0 ? Math.min(birth, modified) : birth || modified;
  return new Date(ms || Date.now()).toISOString();
}

export function normalizeTags(input: unknown): string[] {
  const raw =
    typeof input === "string"
      ? input.split(/[,;\n]/)
      : Array.isArray(input)
        ? input
        : [];

  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 32);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 12) break;
  }
  return tags;
}

function readJsonMeta(filePath: string): MetaFile {
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as MetaFile;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function readMeta(): MetaFile {
  ensureDirs();
  return {
    ...readJsonMeta(config.soundsMetaPath),
    ...readJsonMeta(config.uploadsMetaPath),
  };
}

function writeMeta(meta: MetaFile): void {
  ensureDirs();
  const uploads: MetaFile = {};
  const rest: MetaFile = {};
  for (const [key, value] of Object.entries(meta)) {
    if (key.startsWith("upload:")) uploads[key] = value;
    else rest[key] = value;
  }
  fs.writeFileSync(
    config.soundsMetaPath,
    `${JSON.stringify(rest, null, 2)}\n`,
    "utf8",
  );
  fs.mkdirSync(path.dirname(config.uploadsMetaPath), { recursive: true });
  fs.writeFileSync(
    config.uploadsMetaPath,
    `${JSON.stringify(uploads, null, 2)}\n`,
    "utf8",
  );
}

function tagsForId(meta: MetaFile, id: string): string[] {
  return normalizeTags(meta[id]?.tags ?? []);
}

export function normalizeSoundName(input: unknown, fallback: string): string {
  if (typeof input !== "string") return fallback;
  const name = input.replace(/\s+/g, " ").trim().slice(0, 64);
  return name || fallback;
}

function displayName(meta: MetaFile, id: string, filename: string): string {
  const custom = meta[id]?.name;
  if (typeof custom === "string" && custom.trim()) {
    return normalizeSoundName(custom, friendlyName(filename));
  }
  return friendlyName(filename);
}

function listDirSounds(
  dir: string,
  source: "preset" | "upload",
  meta: MetaFile,
): Sound[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => ALLOWED_EXT.has(path.extname(file).toLowerCase()))
    .map((filename) => {
      const full = path.join(dir, filename);
      const stat = fs.statSync(full);
      const id = `${source}:${filename}`;
      return {
        id,
        name: displayName(meta, id, filename),
        filename,
        source,
        tags: tagsForId(meta, id),
        createdAt: isIsoDate(meta[id]?.addedAt)
          ? meta[id]!.addedAt!
          : fileAddedAt(stat),
        mediaPath: `/media/${source}/${encodeURIComponent(filename)}`,
        volumeScale: volumeScaleForId(meta, id),
        trimStartSec: trimStartForId(meta, id),
        trimEndSec: trimEndForId(meta, id),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function listSounds(): Sound[] {
  ensureDirs();
  const meta = readMeta();
  return [
    ...listDirSounds(config.presetsDir, "preset", meta),
    ...listDirSounds(config.uploadsDir, "upload", meta),
  ];
}

export function getSound(id: string): Sound | null {
  return listSounds().find((s) => s.id === id) ?? null;
}

export function resolveSoundPath(sound: Sound): string {
  return path.join(
    sound.source === "preset" ? config.presetsDir : config.uploadsDir,
    sound.filename,
  );
}

function clipCacheKey(sound: Sound): string {
  const full = resolveSoundPath(sound);
  const mtime = fs.existsSync(full) ? fs.statSync(full).mtimeMs : 0;
  const raw = `${sound.id}|${mtime}|${sound.trimStartSec}|${sound.trimEndSec}`;
  return createHash("sha1").update(raw).digest("hex").slice(0, 16);
}

/**
 * Resolve the HTTP URL Sonos should fetch. When trim is set, bake a cached
 * clip file so players get a normal MP3 without query params.
 */
export function mediaUrlFor(sound: Sound): string {
  if (sound.trimStartSec <= 0 && sound.trimEndSec <= 0) {
    return `${config.mediaBaseUrl}/media/${sound.source}/${encodeURIComponent(sound.filename)}`;
  }

  ensureDirs();
  const key = clipCacheKey(sound);
  const clipName = `${key}.mp3`;
  const clipPath = path.join(config.clipsDir, clipName);
  if (!fs.existsSync(clipPath)) {
    const trimmed = trimAudioFile(
      resolveSoundPath(sound),
      sound.trimStartSec,
      sound.trimEndSec,
    );
    if (!trimmed) {
      // Fall back to full file if trim unsupported (ogg/m4a) or too short
      return `${config.mediaBaseUrl}/media/${sound.source}/${encodeURIComponent(sound.filename)}`;
    }
    fs.writeFileSync(clipPath, trimmed);
  }
  return `${config.mediaBaseUrl}/media/clip/${clipName}`;
}

export function resolveClipFile(filename: string): string | null {
  if (
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    !filename.endsWith(".mp3")
  ) {
    return null;
  }
  ensureDirs();
  const full = path.join(config.clipsDir, filename);
  if (!fs.existsSync(full)) return null;
  return full;
}

/** Rough duration for wait/restore timing. */
export function soundDurationMs(sound: Sound): number {
  const full = resolveSoundPath(sound);
  let rawMs = 1500;
  try {
    const buf = fs.readFileSync(full);
    if (sound.filename.toLowerCase().endsWith(".mp3")) {
      // CBR 192kbps stereo estimate; fine for short clips
      rawMs = Math.max(500, Math.round((buf.length * 8) / 192));
    } else if (sound.filename.toLowerCase().endsWith(".wav") && buf.length > 44) {
      const byteRate = buf.readUInt32LE(28) || 176400;
      const dataSize = buf.readUInt32LE(40);
      rawMs = Math.max(500, Math.round((dataSize / byteRate) * 1000));
    }
  } catch {
    // fall through
  }
  const cutMs = (sound.trimStartSec + sound.trimEndSec) * 1000;
  return Math.max(300, Math.round(rawMs - cutMs));
}

export function saveUpload(
  originalName: string,
  buffer: Buffer,
  tagsInput?: unknown,
  nameInput?: unknown,
): Sound {
  ensureDirs();
  const ext = path.extname(originalName).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    throw new Error("Unsupported file type. Use mp3, wav, ogg, or m4a.");
  }

  let outExt = ext;
  let outBuf = buffer;

  // Sonos on this setup plays MP3 reliably; convert WAV uploads.
  if (ext === ".wav") {
    const mp3 = wavBufferToMp3(buffer);
    if (mp3) {
      outExt = ".mp3";
      outBuf = mp3;
    }
  }

  const filename = `${slugify(originalName)}-${randomUUID().slice(0, 8)}${outExt}`;
  const dest = path.join(config.uploadsDir, filename);
  fs.writeFileSync(dest, outBuf);

  const id = `upload:${filename}`;
  const tags = normalizeTags(tagsInput);
  const fallbackName = friendlyName(filename);
  const customName =
    typeof nameInput === "string" && nameInput.trim()
      ? normalizeSoundName(nameInput, fallbackName)
      : "";
  const metaEntry: SoundMeta = { addedAt: new Date().toISOString() };
  if (tags.length > 0) metaEntry.tags = tags;
  if (customName && customName !== fallbackName) metaEntry.name = customName;
  const meta = readMeta();
  meta[id] = metaEntry;
  writeMeta(meta);

  return getSound(id)!;
}

export function updateSound(
  id: string,
  patch: {
    tags?: unknown;
    name?: unknown;
    volumeScale?: unknown;
    trimStartSec?: unknown;
    trimEndSec?: unknown;
  },
): Sound | null {
  const sound = getSound(id);
  if (!sound) return null;

  const meta = readMeta();
  const current = meta[id] ?? {};
  const next: SoundMeta = { ...current };

  if ("tags" in patch) {
    const tags = normalizeTags(patch.tags);
    if (tags.length === 0) delete next.tags;
    else next.tags = tags;
  }

  if ("name" in patch) {
    const fallback = friendlyName(sound.filename);
    const name = normalizeSoundName(patch.name, fallback);
    // Store custom name only when it differs from filename default
    if (name === fallback) delete next.name;
    else next.name = name;
  }

  if ("volumeScale" in patch) {
    const scale = normalizeVolumeScale(patch.volumeScale, 1);
    if (scale === 1) delete next.volumeScale;
    else next.volumeScale = scale;
  }

  if ("trimStartSec" in patch) {
    const sec = normalizeTrimSec(patch.trimStartSec, 0);
    if (sec === 0) delete next.trimStartSec;
    else next.trimStartSec = sec;
  }

  if ("trimEndSec" in patch) {
    const sec = normalizeTrimSec(patch.trimEndSec, 0);
    if (sec === 0) delete next.trimEndSec;
    else next.trimEndSec = sec;
  }

  if (metaIsEmpty(next)) {
    delete meta[id];
  } else {
    meta[id] = next;
  }
  writeMeta(meta);
  return getSound(id);
}

/** @deprecated prefer updateSound — kept for call-site clarity */
export function updateSoundTags(id: string, tagsInput: unknown): Sound | null {
  return updateSound(id, { tags: tagsInput });
}

/** Remove one tag from every sound. Returns how many sounds changed. */
export function stripTagFromSounds(rawTag: string): number {
  const [tag] = normalizeTags(rawTag);
  if (!tag) return 0;
  const meta = readMeta();
  let changed = 0;
  for (const [id, entry] of Object.entries(meta)) {
    const tags = normalizeTags(entry?.tags ?? []);
    if (!tags.includes(tag)) continue;
    const nextTags = tags.filter((t) => t !== tag);
    const next: SoundMeta = { ...entry };
    // Keep an explicit empty list so a restart does not restore the seed tag.
    if (nextTags.length === 0) next.tags = [];
    else next.tags = nextTags;
    meta[id] = next;
    changed += 1;
  }
  if (changed > 0) writeMeta(meta);
  return changed;
}

export function deleteUpload(id: string): boolean {
  const sound = getSound(id);
  if (!sound || sound.source !== "upload") return false;
  const full = resolveSoundPath(sound);
  if (fs.existsSync(full)) fs.unlinkSync(full);
  const meta = readMeta();
  if (meta[id]) {
    delete meta[id];
    writeMeta(meta);
  }
  return true;
}

export function resolveMediaFile(
  source: string,
  filename: string,
): string | null {
  if (source !== "preset" && source !== "upload") return null;
  if (
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\")
  ) {
    return null;
  }
  const dir = source === "preset" ? config.presetsDir : config.uploadsDir;
  const full = path.join(dir, filename);
  if (!fs.existsSync(full)) return null;
  return full;
}
