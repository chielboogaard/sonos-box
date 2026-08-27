import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

type Mp3EncoderCtor = new (
  channels: number,
  sampleRate: number,
  kbps: number,
) => {
  encodeBuffer: (left: Int16Array, right?: Int16Array) => Int8Array;
  flush: () => Int8Array;
};

let Mp3Encoder: Mp3EncoderCtor | null = null;

function loadEncoder(): Mp3EncoderCtor {
  if (Mp3Encoder) return Mp3Encoder;

  const lameMin = require.resolve("lamejs/lame.min.js");
  const code = fs.readFileSync(lameMin, "utf8");
  const sandbox: Record<string, unknown> = {
    console,
    Math,
    Int8Array,
    Int16Array,
    Int32Array,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Float32Array,
    Float64Array,
    Array,
    Number,
    String,
    Object,
    Error,
    Date,
    module: { exports: {} },
    exports: {},
  };
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox, { filename: "lame.min.js" });
  const lamejs = sandbox.lamejs as { Mp3Encoder: Mp3EncoderCtor };
  if (!lamejs?.Mp3Encoder) {
    throw new Error("Failed to load lamejs Mp3Encoder");
  }
  Mp3Encoder = lamejs.Mp3Encoder;
  return Mp3Encoder;
}

export function encodeStereoMp3(
  left: Int16Array,
  right: Int16Array,
  sampleRate = 44100,
  kbps = 192,
): Buffer {
  const Encoder = loadEncoder();
  const enc = new Encoder(2, sampleRate, kbps);
  const block = 1152;
  const parts: Buffer[] = [];

  for (let i = 0; i < left.length; i += block) {
    let l = left.subarray(i, i + block);
    let r = right.subarray(i, i + block);
    if (l.length < block) {
      const pl = new Int16Array(block);
      const pr = new Int16Array(block);
      pl.set(l);
      pr.set(r);
      l = pl;
      r = pr;
    }
    const buf = enc.encodeBuffer(l, r);
    if (buf.length > 0) parts.push(Buffer.from(buf));
  }
  const end = enc.flush();
  if (end.length > 0) parts.push(Buffer.from(end));
  return Buffer.concat(parts);
}

export function renderTonePcm(
  tones: Array<{
    frequency: number;
    durationMs: number;
    gain?: number;
    type?: "sine" | "square";
  }>,
  sampleRate = 44100,
): { left: Int16Array; right: Int16Array; durationMs: number } {
  const totalFrames = tones.reduce(
    (sum, t) => sum + Math.floor((t.durationMs / 1000) * sampleRate),
    0,
  );
  const left = new Int16Array(totalFrames);
  const right = new Int16Array(totalFrames);
  let frame = 0;
  let durationMs = 0;

  for (const tone of tones) {
    const n = Math.floor((tone.durationMs / 1000) * sampleRate);
    durationMs += tone.durationMs;
    const gain = tone.gain ?? 0.45;
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      const env =
        Math.min(1, i / (sampleRate * 0.01)) *
        Math.min(1, (n - i) / (sampleRate * 0.02));
      const phase = 2 * Math.PI * tone.frequency * t;
      const wave =
        tone.type === "square"
          ? Math.sin(phase) >= 0
            ? 1
            : -1
          : Math.sin(phase);
      const v = Math.max(
        -32767,
        Math.min(32767, Math.floor(wave * gain * env * 32767)),
      );
      left[frame + i] = v;
      right[frame + i] = v;
    }
    frame += n;
  }

  return { left, right, durationMs };
}

/** Best-effort WAV(PCM) → MP3 for uploads Sonos can actually play. */
export function wavBufferToMp3(wav: Buffer): Buffer | null {
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }

  let offset = 12;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let data: Buffer | null = null;

  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "fmt ") {
      const format = wav.readUInt16LE(start);
      channels = wav.readUInt16LE(start + 2);
      sampleRate = wav.readUInt32LE(start + 4);
      bitsPerSample = wav.readUInt16LE(start + 14);
      if (format !== 1 || (bitsPerSample !== 16 && bitsPerSample !== 8)) {
        return null;
      }
    } else if (id === "data") {
      data = wav.subarray(start, start + size);
      break;
    }
    offset = start + size + (size % 2);
  }

  if (!data || !channels || !sampleRate) return null;

  const frameSize = channels * (bitsPerSample / 8);
  const frames = Math.floor(data.length / frameSize);
  const left = new Int16Array(frames);
  const right = new Int16Array(frames);

  for (let i = 0; i < frames; i++) {
    const base = i * frameSize;
    let l = 0;
    let r = 0;
    if (bitsPerSample === 16) {
      l = data.readInt16LE(base);
      r = channels > 1 ? data.readInt16LE(base + 2) : l;
    } else {
      l = (data[base]! - 128) << 8;
      r = channels > 1 ? (data[base + 1]! - 128) << 8 : l;
    }
    left[i] = l;
    right[i] = r;
  }

  return encodeStereoMp3(left, right, sampleRate);
}

// Keep path helper available for scripts that resolve repo files.
export function repoPath(...parts: string[]): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, ...parts);
}
