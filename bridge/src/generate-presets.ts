import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeStereoMp3, renderTonePcm } from "./mp3.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const presetsDir = path.resolve(__dirname, "../../sounds/presets");

const presets: Record<
  string,
  Array<{
    frequency: number;
    durationMs: number;
    gain?: number;
    type?: "sine" | "square";
  }>
> = {
  "air-horn.mp3": [
    { frequency: 420, durationMs: 180, type: "square", gain: 0.4 },
    { frequency: 380, durationMs: 220, type: "square", gain: 0.45 },
    { frequency: 450, durationMs: 400, type: "square", gain: 0.5 },
  ],
  "party-whistle.mp3": [
    { frequency: 1800, durationMs: 90, gain: 0.35 },
    { frequency: 2200, durationMs: 90, gain: 0.35 },
    { frequency: 2600, durationMs: 90, gain: 0.35 },
    { frequency: 3000, durationMs: 140, gain: 0.32 },
    { frequency: 2400, durationMs: 120, gain: 0.3 },
  ],
  "claxon.mp3": [
    { frequency: 340, durationMs: 280, type: "square", gain: 0.45 },
    { frequency: 280, durationMs: 280, type: "square", gain: 0.45 },
    { frequency: 340, durationMs: 280, type: "square", gain: 0.45 },
  ],
  "crowd-cheer.mp3": [
    { frequency: 220, durationMs: 140, gain: 0.25 },
    { frequency: 330, durationMs: 140, gain: 0.28 },
    { frequency: 440, durationMs: 160, gain: 0.3 },
    { frequency: 554, durationMs: 180, gain: 0.32 },
    { frequency: 659, durationMs: 320, gain: 0.35 },
  ],
};

fs.mkdirSync(presetsDir, { recursive: true });

for (const file of fs.readdirSync(presetsDir)) {
  if (file.endsWith(".wav")) {
    fs.unlinkSync(path.join(presetsDir, file));
  }
}

for (const [name, tones] of Object.entries(presets)) {
  const { left, right } = renderTonePcm(tones);
  const mp3 = encodeStereoMp3(left, right);
  const out = path.join(presetsDir, name);
  fs.writeFileSync(out, mp3);
  console.log(`Wrote ${out} (${mp3.length} bytes)`);
}
