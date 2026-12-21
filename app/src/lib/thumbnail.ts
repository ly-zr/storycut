// Thumbnail pictures of the YouTube package (ADR 0066): three 1280x720 PNGs, each a frame of
// the video with a big text over it in one of three layouts. The interface draws them on a
// canvas (both engines), so this file holds the parts that need no canvas: frame candidates,
// the settings of each thumbnail, fitting the text and the readability check.

import type { MediaAsset, Project } from "../engine/types";
import type { ThemeFont } from "../motion/types";
import { youtubeOf, type YoutubeState } from "./youtube";

export const THUMB_W = 1280;
export const THUMB_H = 720;
export const THUMB_COUNT = 3;
/** The smallest place YouTube shows a thumbnail (the list next to a video, phones). */
export const SMALL_W = 168;
export const SMALL_H = 94;
/** Text must stay at least this many pixels high in the small thumbnail. */
export const MIN_SMALL_PX = 10;
/** Font sizes tried, biggest first; the smallest keeps the text 10 px high at 168 px wide. */
export const MAX_FONT = 204;
export const MIN_FONT = Math.ceil((MIN_SMALL_PX * THUMB_W) / SMALL_W);
const FONT_STEP = 6;
export const MAX_LINES = 3;
/** More words than this are hard to read at a glance. */
export const MAX_WORDS = 7;
/** WCAG contrast for large text. */
export const MIN_CONTRAST = 3;
/** Pictures lower than this look soft at 1280x720; they are offered after sharper ones. */
const SHARP_HEIGHT = 600;

export type ThumbLayout = "left" | "bottom" | "center";
export const THUMB_LAYOUTS: ThumbLayout[] = ["left", "bottom", "center"];

/** What the author changed in one thumbnail; anything unset takes the default. */
export interface ThumbnailSpec {
  text?: string;
  layout?: ThumbLayout;
  asset_id?: string;
}

/** A frame a thumbnail can be made of: a picture, or a moment of a video, on the main track. */
export interface ThumbFrame {
  asset_id: string;
  path: string;
  /** A lighter copy to fall back to when the original cannot be read. */
  proxy_path: string | null;
  kind: "image" | "video";
  /** Source time of a video frame (middle of its first clip). */
  at_us: number;
  width: number;
  height: number;
}

/** One thumbnail as it is drawn. */
export interface Thumbnail {
  text: string;
  layout: ThumbLayout;
  frame: ThumbFrame | null;
}

/**
 * Pictures and videos of the main track, each once, in timeline order.
 * Bookends (intro, outro) are left out: they are the same in every video of a series.
 */
export function frameCandidates(project: Pick<Project, "timeline" | "assets">): ThumbFrame[] {
  const seen = new Set<string>();
  const frames: ThumbFrame[] = [];
  const clips = project.timeline.tracks
    .filter((t) => t.kind === "main_video")
    .flatMap((t) => t.clips)
    .filter((c) => c.asset_id && !c.params?.bookend)
    .sort((a, b) => a.start_us - b.start_us);
  for (const clip of clips) {
    const id = clip.asset_id!;
    if (seen.has(id)) continue;
    const asset = project.assets[id] as MediaAsset | undefined;
    if (!asset || (asset.kind !== "image" && asset.kind !== "video") || !asset.path) continue;
    seen.add(id);
    frames.push({
      asset_id: id,
      path: asset.path,
      proxy_path: asset.proxy_path ?? null,
      kind: asset.kind,
      at_us: asset.kind === "video" ? Math.round(clip.in_us + Math.max(0, clip.out_us - clip.in_us) / 2) : 0,
      width: asset.width || 0,
      height: asset.height || 0,
    });
  }
  return frames;
}

const isSharp = (f: ThumbFrame): boolean => f.height >= SHARP_HEIGHT || !f.height;

/** The default frame of thumbnail `i`: frames spread over the video, sharp ones when there are enough. */
export function defaultFrame(frames: ThumbFrame[], i: number): ThumbFrame | null {
  if (!frames.length) return null;
  const sharp = frames.filter(isSharp);
  const pool = sharp.length >= THUMB_COUNT ? sharp : frames;
  return pool[Math.min(pool.length - 1, Math.floor(((i + 0.5) * pool.length) / THUMB_COUNT))] ?? null;
}

export const thumbnailSpecs = (state: YoutubeState): ThumbnailSpec[] => state.thumbnails ?? [];

/** The three thumbnails as they are drawn: the author's changes over the defaults. */
export function thumbnails(project: Project, frames = frameCandidates(project)): Thumbnail[] {
  const state = youtubeOf(project);
  const specs = thumbnailSpecs(state);
  const texts = state.thumbnail_texts ?? [];
  const fallbackText = (state.title || project.title || "").trim();
  return Array.from({ length: THUMB_COUNT }, (_, i) => {
    const spec = specs[i] ?? {};
    const chosen = spec.asset_id ? frames.find((f) => f.asset_id === spec.asset_id) : undefined;
    return {
      text: spec.text ?? texts[i] ?? texts[0] ?? fallbackText,
      layout: spec.layout ?? THUMB_LAYOUTS[i % THUMB_LAYOUTS.length]!,
      frame: chosen ?? defaultFrame(frames, i),
    };
  });
}

/** Changes thumbnail `i`; the other two stay as they are. */
export function withThumbnail(state: YoutubeState, i: number, patch: ThumbnailSpec): YoutubeState {
  const specs = [...thumbnailSpecs(state)];
  while (specs.length <= i) specs.push({});
  specs[i] = { ...specs[i], ...patch };
  return { ...state, thumbnails: specs };
}

/** The frame next to `current` in the candidates (step -1 or +1, wrapping). */
export function stepFrame(frames: ThumbFrame[], current: ThumbFrame | null, step: number): ThumbFrame | null {
  if (!frames.length) return null;
  const at = current ? frames.findIndex((f) => f.asset_id === current.asset_id) : -1;
  return frames[(((at < 0 ? 0 : at + step) % frames.length) + frames.length) % frames.length] ?? null;
}

export const thumbnailFileName = (i: number): string => `thumbnail_${i + 1}.png`;

// -- text -------------------------------------------------------------------------------------

/** Where the text of a layout goes, in 1280x720 pixels. */
export interface TextBox {
  x: number;
  y: number;
  w: number;
  h: number;
  align: "left" | "center";
  /** Where the block of lines sits in the box. */
  valign: "middle" | "bottom";
}

export function textBox(layout: ThumbLayout): TextBox {
  switch (layout) {
    case "left":
      return { x: 72, y: 90, w: 780, h: 540, align: "left", valign: "middle" };
    case "bottom":
      return { x: 72, y: 330, w: 1136, h: 330, align: "left", valign: "bottom" };
    case "center":
      return { x: 110, y: 110, w: 1060, h: 500, align: "center", valign: "middle" };
  }
}

/** Line height relative to the font size (display faces are set tight). */
export const LINE_HEIGHT = 1.04;

export interface FittedText {
  lines: string[];
  size: number;
  /** Did not fit even at the smallest readable size (drawn at that size anyway, cut). */
  overflow: boolean;
}

/** Thumbnail text is set in capitals; extra spaces go. */
export const thumbText = (text: string): string => text.replace(/\s+/g, " ").trim().toLocaleUpperCase();

/** Words into lines no wider than `width` at `size` (greedy); null when a word alone is wider. */
function wrap(words: string[], width: number, size: number, measure: (text: string, size: number) => number): string[] | null {
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (measure(word, size) > width) return null;
    const next = line ? `${line} ${word}` : word;
    if (!line || measure(next, size) <= width) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * The biggest size at which the text fits the box in at most three lines. `measure` gives the
 * width of a line at a font size (a canvas in the app, a fake in tests).
 */
export function fitText(text: string, box: TextBox, measure: (text: string, size: number) => number): FittedText {
  const words = thumbText(text).split(" ").filter(Boolean);
  if (!words.length) return { lines: [], size: MAX_FONT, overflow: false };
  for (let size = MAX_FONT; size >= MIN_FONT; size -= FONT_STEP) {
    const lines = wrap(words, box.w, size, measure);
    if (lines && lines.length <= MAX_LINES && lines.length * size * LINE_HEIGHT <= box.h) return { lines, size, overflow: false };
  }
  // Too long: the smallest readable size, words cut at the box and at three lines.
  const lines = (wrap(words, box.w, MIN_FONT, measure) ?? words).slice(0, MAX_LINES);
  return { lines, size: MIN_FONT, overflow: true };
}

// -- readability ------------------------------------------------------------------------------

/** Relative luminance of an sRGB colour (0..255 channels), as WCAG counts it. */
export function luminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export const contrastRatio = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/**
 * Mean luminance of RGBA pixels (every `step`-th pixel). A bright background behind white
 * letters is what makes a thumbnail unreadable, so this is measured behind the text.
 */
export function meanLuminance(data: ArrayLike<number>, step = 4): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 2 < data.length; i += 4 * step) {
    sum += luminance(data[i]!, data[i + 1]!, data[i + 2]!);
    n++;
  }
  return n ? sum / n : 0;
}

/** frameFailed: the picture of the frame could not be read (set by the drawing code). */
export type ThumbProblem = "tooLong" | "wordy" | "contrast" | "noFrame" | "noText" | "frameFailed";

/** What may make a thumbnail hard to read when it is small. */
export function thumbProblems(thumb: Thumbnail, fitted: FittedText, backgroundLuminance: number): ThumbProblem[] {
  const problems: ThumbProblem[] = [];
  const words = thumbText(thumb.text).split(" ").filter(Boolean).length;
  if (!words) problems.push("noText");
  if (fitted.overflow) problems.push("tooLong");
  else if (words > MAX_WORDS) problems.push("wordy");
  // White letters (luminance 1) over the background behind them.
  if (words && contrastRatio(1, backgroundLuminance) < MIN_CONTRAST) problems.push("contrast");
  if (!thumb.frame) problems.push("noFrame");
  return problems;
}

/** Height of the letters in the small thumbnail, in pixels. */
export const smallTextPx = (size: number): number => (size * SMALL_W) / THUMB_W;

// -- font -------------------------------------------------------------------------------------

/**
 * The font of the thumbnail: the theme's display face (a CSS font stack) at the heaviest
 * weight its file has.
 */
export function thumbnailFont(fonts: ThemeFont[], displayStack: string): { family: string; stack: string; weight: number } {
  const family = (displayStack.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "");
  const own = fonts.filter((f) => f.family === family && (f.style ?? "normal") === "normal");
  const weights = (own.length ? own : fonts).flatMap((f) => f.weight.split(/\s+/).map(Number)).filter((w) => w > 0);
  return { family, stack: displayStack, weight: weights.length ? Math.min(900, Math.max(...weights)) : 700 };
}
