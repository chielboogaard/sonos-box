import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { listSounds, normalizeTags, stripTagFromSounds } from "./sounds.js";

type CatalogFile = { tags: string[] };

function ensureDir(): void {
  fs.mkdirSync(path.dirname(config.tagsCatalogPath), { recursive: true });
}

function readCatalog(): string[] {
  ensureDir();
  if (!fs.existsSync(config.tagsCatalogPath)) return [];
  try {
    const parsed = JSON.parse(
      fs.readFileSync(config.tagsCatalogPath, "utf8"),
    ) as CatalogFile;
    return normalizeTags(parsed?.tags ?? []);
  } catch {
    return [];
  }
}

function writeCatalog(tags: string[]): void {
  ensureDir();
  fs.writeFileSync(
    config.tagsCatalogPath,
    `${JSON.stringify({ tags: normalizeTags(tags) }, null, 2)}\n`,
    "utf8",
  );
}

/** Tags used on sounds + catalog entries (for filters / suggestions). */
export function listAllTags(): string[] {
  const set = new Set<string>(readCatalog());
  for (const sound of listSounds()) {
    for (const tag of sound.tags) set.add(tag);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function listCatalogTags(): string[] {
  return readCatalog();
}

export function addCatalogTag(input: unknown): string {
  const [tag] = normalizeTags(
    typeof input === "string" ? input : Array.isArray(input) ? input : [],
  );
  if (!tag) throw new Error("Provide a tag name");
  const current = readCatalog();
  if (!current.includes(tag)) {
    writeCatalog([...current, tag]);
  }
  return tag;
}

export function removeCatalogTag(raw: string): boolean {
  const [tag] = normalizeTags(raw);
  if (!tag) return false;
  const current = readCatalog();
  if (!current.includes(tag)) return false;
  writeCatalog(current.filter((t) => t !== tag));
  return true;
}

/** Drop a tag from the catalog and from every sound that uses it. */
export function deleteTag(raw: string): { tag: string; removedFromSounds: number } | null {
  const [tag] = normalizeTags(raw);
  if (!tag) return null;
  const inCatalog = readCatalog().includes(tag);
  const onSounds = listSounds().some((sound) => sound.tags.includes(tag));
  if (!inCatalog && !onSounds) return null;
  if (inCatalog) removeCatalogTag(tag);
  const removedFromSounds = onSounds ? stripTagFromSounds(tag) : 0;
  return { tag, removedFromSounds };
}
