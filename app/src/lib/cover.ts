// The cover of a Short (ADR 0089): its best frame, 1080×1920, with the title large in the upper
// part, clear of YouTube's buttons. "Best" is measured on a small copy of every candidate:
// sharpness (the Laplacian of the brightness), colour (Hasler and Süsstrunk's colourfulness),
// exposure (neither dark nor washed out) and place in the video (the first frames are the hook).

import { MAX_WORDS, type TextBox, type ThumbFrame } from "./thumbnail";

export const COVER_W = 1080;
export const COVER_H = 1920;
/** The title: below the top bar of the Shorts player, in the upper third. */
export const COVER_BOX: TextBox = { x: 80, y: 250, w: 920, h: 560, align: "center", valign: "middle" };
/** Size of the copies the frames are measured on. */
export const PROBE_W = 90;
export const PROBE_H = 160;
/** Frames looked at: the first ones of the video. */
export const MAX_CANDIDATES = 12;
export const coverFileName = "cover.png";

export interface FrameStats {
  /** Mean brightness, 0..1. */
  luminance: number;
  /** Mean absolute Laplacian of the brightness, 0..1 scale. */
  sharpness: number;
  /** Hasler–Süsstrunk colourfulness, 0..~1. */
  colorfulness: number;
}

/** Statistics of an RGBA picture (a probe of PROBE_W×PROBE_H). */
export function frameStats(data: ArrayLike<number>, w: number, h: number): FrameStats {
  const n = w * h;
  if (!n) return { luminance: 0, sharpness: 0, colorfulness: 0 };
  const luma = new Float32Array(n);
  let sum = 0;
  let rg = 0;
  let yb = 0;
  let rg2 = 0;
  let yb2 = 0;
  for (let i = 0; i < n; i++) {
    const r = data[i * 4]! / 255;
    const g = data[i * 4 + 1]! / 255;
    const b = data[i * 4 + 2]! / 255;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luma[i] = y;
    sum += y;
    const a = r - g;
    const c = 0.5 * (r + g) - b;
    rg += a;
    yb += c;
    rg2 += a * a;
    yb2 += c * c;
  }
  const mrg = rg / n;
  const myb = yb / n;
  const srg = Math.sqrt(Math.max(0, rg2 / n - mrg * mrg));
  const syb = Math.sqrt(Math.max(0, yb2 / n - myb * myb));
  const colorfulness = Math.hypot(srg, syb) + 0.3 * Math.hypot(mrg, myb);
  let lap = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      lap += Math.abs(4 * luma[i]! - luma[i - 1]! - luma[i + 1]! - luma[i - w]! - luma[i + w]!);
      count++;
    }
  }
  return { luminance: sum / n, sharpness: count ? lap / count : 0, colorfulness };
}

/**
 * How good a frame is for a cover (higher is better). `index` is its place among `count`
 * candidates in video order: the first frame gets a little more, as the hook of the Short.
 */
export function frameScore(stats: FrameStats, index: number, count: number): number {
  const sharp = Math.min(1, stats.sharpness / 0.12);
  const colour = Math.min(1, stats.colorfulness / 0.35);
  // Best at mid brightness; very dark or very light frames lose most.
  const exposure = 1 - Math.min(1, Math.abs(stats.luminance - 0.45) / 0.4);
  const place = count > 1 ? 1 - index / (count - 1) : 1;
  return 0.4 * sharp + 0.25 * colour + 0.25 * exposure + 0.1 * place;
}

/** The index of the best of the scored frames (the earlier one on a tie); -1 with none. */
export function bestIndex(scores: readonly (number | null)[]): number {
  let best = -1;
  scores.forEach((s, i) => {
    if (s !== null && (best < 0 || s > scores[best]!)) best = i;
  });
  return best;
}

/** The frames a cover is chosen from: the first ones of the video, videos and pictures. */
export const coverCandidates = (frames: readonly ThumbFrame[]): ThumbFrame[] => frames.slice(0, MAX_CANDIDATES);

/** The title as set on the cover: at most a few words (the rest goes to the page). */
export function coverText(title: string): string {
  const words = title.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  return words.slice(0, MAX_WORDS).join(" ");
}

/** Where a picture is cut to fill the tall cover: around its middle. */
export function coverCrop(w: number, h: number): { sx: number; sy: number; sw: number; sh: number } {
  const aspect = COVER_W / COVER_H;
  if (w / h > aspect) {
    const sw = h * aspect;
    return { sx: (w - sw) / 2, sy: 0, sw, sh: h };
  }
  const sh = w / aspect;
  return { sx: 0, sy: (h - sh) / 2, sw: w, sh };
}
