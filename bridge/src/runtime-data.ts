import fs from "node:fs";
import path from "node:path";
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
        continue;
      }
      const seedAdded =
        value &&
        typeof value === "object" &&
        "addedAt" in value &&
        typeof (value as { addedAt?: unknown }).addedAt === "string"
          ? (value as { addedAt: string }).addedAt
          : null;
      const current = existingMeta[key];
      if (
        seedAdded &&
        current &&
        typeof current === "object" &&
        !("addedAt" in current)
      ) {
        (current as { addedAt?: string }).addedAt = seedAdded;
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

  // Move legacy DATA_DIR uploads into the git-tracked sounds/uploads folder
  if (
    fs.existsSync(config.legacyUploadsDir) &&
    config.legacyUploadsDir !== config.uploadsDir
  ) {
    for (const file of fs.readdirSync(config.legacyUploadsDir)) {
      if (file.startsWith(".")) continue;
      const from = path.join(config.legacyUploadsDir, file);
      const to = path.join(config.uploadsDir, file);
      if (fs.statSync(from).isFile() && !fs.existsSync(to)) {
        fs.copyFileSync(from, to);
        console.log(`Migrated upload ${file} → sounds/uploads`);
      }
    }
    const dataMeta = readJsonObject(config.soundsMetaPath) ?? {};
    const uploadKeys = Object.fromEntries(
      Object.entries(dataMeta).filter(([k]) => k.startsWith("upload:")),
    );
    if (
      Object.keys(uploadKeys).length > 0 &&
      !fs.existsSync(config.uploadsMetaPath)
    ) {
      fs.writeFileSync(
        config.uploadsMetaPath,
        `${JSON.stringify(uploadKeys, null, 2)}\n`,
        "utf8",
      );
      console.log(`Wrote ${config.uploadsMetaPath} from local meta`);
    }
  }

  if (!fs.existsSync(config.tagsCatalogPath) && fs.existsSync(config.tagsSeedPath)) {
    fs.copyFileSync(config.tagsSeedPath, config.tagsCatalogPath);
    console.log(`Seeded tags.json from ${config.tagsSeedPath}`);
  }

  console.log(`Runtime data directory: ${config.dataDir}`);
}
