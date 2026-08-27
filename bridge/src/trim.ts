import fs from "node:fs";
import { wavBufferToMp3 } from "./mp3.js";

const BITRATES_V1_L3 = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
];
const BITRATES_V2_L3 = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
];
const SAMPLE_RATES_V1 = [44100, 48000, 32000];
const SAMPLE_RATES_V2 = [22050, 24000, 16000];
const SAMPLE_RATES_V25 = [11025, 12000, 8000];

type FrameInfo = {
  offset: number;
  length: number;
  durationSec: number;
};

function skipId3v2(buf: Buffer): number {
  if (buf.length < 10) return 0;
  if (buf.toString("ascii", 0, 3) !== "ID3") return 0;
  const size =
    ((buf[6]! & 0x7f) << 21) |
    ((buf[7]! & 0x7f) << 14) |
    ((buf[8]! & 0x7f) << 7) |
    (buf[9]! & 0x7f);
  return Math.min(buf.length, 10 + size);
}

function parseFrame(buf: Buffer, offset: number): FrameInfo | null {
  if (offset + 4 > buf.length) return null;
  if (buf[offset] !== 0xff || (buf[offset + 1]! & 0xe0) !== 0xe0) return null;

  const b1 = buf[offset + 1]!;
  const b2 = buf[offset + 2]!;
  const versionBits = (b1 >> 3) & 0x3;
  const layerBits = (b1 >> 1) & 0x3;
  if (versionBits === 1 || layerBits !== 1) return null; // Layer III only

  const bitrateIdx = (b2 >> 4) & 0xf;
  const sampleIdx = (b2 >> 2) & 0x3;
  const padding = (b2 >> 1) & 0x1;
  if (bitrateIdx === 0 || bitrateIdx === 15 || sampleIdx === 3) return null;

  const mpeg1 = versionBits === 3;
  const mpeg25 = versionBits === 0;
  const bitrateKbps = mpeg1
    ? BITRATES_V1_L3[bitrateIdx]!
    : BITRATES_V2_L3[bitrateIdx]!;
  const sampleRate = mpeg1
    ? SAMPLE_RATES_V1[sampleIdx]!
    : mpeg25
      ? SAMPLE_RATES_V25[sampleIdx]!
      : SAMPLE_RATES_V2[sampleIdx]!;

  const length = mpeg1
    ? Math.floor((144000 * bitrateKbps) / sampleRate) + padding
    : Math.floor((72000 * bitrateKbps) / sampleRate) + padding;

  if (length < 4 || offset + length > buf.length) return null;

  const samplesPerFrame = mpeg1 ? 1152 : 576;
  return {
    offset,
    length,
    durationSec: samplesPerFrame / sampleRate,
  };
}

function collectMp3Frames(buf: Buffer): FrameInfo[] {
  const frames: FrameInfo[] = [];
  let i = skipId3v2(buf);
  while (i + 4 <= buf.length) {
    const frame = parseFrame(buf, i);
    if (!frame) {
      i += 1;
      continue;
    }
    frames.push(frame);
    i += frame.length;
  }
  return frames;
}

/** Slice MP3 by dropping leading/trailing audio time (frame-accurate). */
export function trimMp3Buffer(
  buf: Buffer,
  trimStartSec: number,
  trimEndSec: number,
): Buffer | null {
  const start = Math.max(0, trimStartSec);
  const end = Math.max(0, trimEndSec);
  if (start === 0 && end === 0) return buf;

  const frames = collectMp3Frames(buf);
  if (frames.length === 0) return null;

  const totalDur = frames.reduce((s, f) => s + f.durationSec, 0);
  const keepEnd = Math.max(start, totalDur - end);
  if (keepEnd - start < 0.05) return null;

  let t = 0;
  const kept: FrameInfo[] = [];
  for (const frame of frames) {
    const next = t + frame.durationSec;
    if (next > start && t < keepEnd) kept.push(frame);
    t = next;
    if (t >= keepEnd) break;
  }
  if (kept.length === 0) return null;

  const parts = kept.map((f) => buf.subarray(f.offset, f.offset + f.length));
  return Buffer.concat(parts);
}

function trimWavPcmToMp3(
  wav: Buffer,
  trimStartSec: number,
  trimEndSec: number,
): Buffer | null {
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
  const totalFrames = Math.floor(data.length / frameSize);
  const startFrame = Math.min(
    totalFrames,
    Math.max(0, Math.floor(trimStartSec * sampleRate)),
  );
  const endCut = Math.min(
    totalFrames - startFrame,
    Math.max(0, Math.floor(trimEndSec * sampleRate)),
  );
  const endFrame = Math.max(startFrame + 1, totalFrames - endCut);
  const slice = data.subarray(startFrame * frameSize, endFrame * frameSize);

  // Rebuild minimal WAV then convert with existing helper
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + slice.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * frameSize, 28);
  header.writeUInt16LE(frameSize, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(slice.length, 40);
  return wavBufferToMp3(Buffer.concat([header, slice]));
}

export function trimAudioFile(
  fullPath: string,
  trimStartSec: number,
  trimEndSec: number,
): Buffer | null {
  const start = Math.max(0, trimStartSec);
  const end = Math.max(0, trimEndSec);
  if (start === 0 && end === 0) {
    return fs.readFileSync(fullPath);
  }

  const buf = fs.readFileSync(fullPath);
  const lower = fullPath.toLowerCase();
  if (lower.endsWith(".mp3")) {
    return trimMp3Buffer(buf, start, end);
  }
  if (lower.endsWith(".wav")) {
    return trimWavPcmToMp3(buf, start, end);
  }
  // ogg/m4a: no in-process trim without ffmpeg
  return null;
}
