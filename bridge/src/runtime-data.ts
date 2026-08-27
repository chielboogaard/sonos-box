import fs from "node:fs";
import { config } from "./config.js";

type MetaFile = Record<string, unknown>;

function readJsonObject(filePath: string): MetaFile | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as MetaFile;
  } catch {
    return null;
  }
}

/**
 * Ensure runtime data directory exists and seed missing committed defaults
 * (preset meta / tag catalog) without overwriting uploads or user edits.
 */
export function ensureRuntimeData(): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.uploadsDir, { recursive: true });
  fs.mkdirSync(config.clipsDir, { recursive: true });
  fs.mkdirSync(config.presetsDir, { recursive: true });

  const seedMeta = readJsonObject(config.metaPresetsSeedPath) ?? {};
  const existingMeta = readJsonObject(config.soundsMetaPath);

  if (!existingMeta) {
    fs.writeFileSync(
      config.soundsMetaPath,
      `${JSON.stringify(seedMeta, null, 2)}\n`,
      "utf8",
    );
    console.log(`Seeded meta.json from ${config.metaPresetsSeedPath}`);
  } else {
    let changed = false;
    for (const [key, value] of Object.entries(seedMeta)) {
      if (!(key in existingMeta)) {
        existingMeta[key] = value;
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(
        config.soundsMetaPath,
        `${JSON.stringify(existingMeta, null, 2)}\n`,
        "utf8",
      );
      console.log("Merged new preset seed entries into meta.json");
    }
  }

  if (!fs.existsSync(config.tagsCatalogPath) && fs.existsSync(config.tagsSeedPath)) {
    fs.copyFileSync(config.tagsSeedPath, config.tagsCatalogPath);
    console.log(`Seeded tags.json from ${config.tagsSeedPath}`);
  }

  console.log(`Runtime data directory: ${config.dataDir}`);
}
