// Geometry of the timeline canvas: what is visible, what is under the mouse, zoom anchoring.
// Kept free of React and the DOM so it is easy to test; Timeline.tsx draws with it.

import type { Clip, Track, TrackKind } from "../engine/types";
import { clipLength } from "./compositor";

export const HEAD_W = 180;
export const RULER_H = 26;
export const LANE_H = 44;
/** Clip rectangles are inset from the lane edges. */
export const CLIP_PAD = 4;
export const MIN_PX_PER_SECOND = 0.2;
export const MAX_PX_PER_SECOND = 400;
/** An empty project still shows 10 minutes. */
export const MIN_VISIBLE_SECONDS = 600;

export const clampZoom = (pxPerSecond: number): number =>
  Math.min(MAX_PX_PER_SECOND, Math.max(MIN_PX_PER_SECOND, pxPerSecond));

/** Seconds between ruler labels, so labels stay ~80 px apart. */
export function tickStep(pxPerSecond: number): number {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
  return steps.find((s) => s * pxPerSecond >= 80) ?? 3600;
}

/**
 * Clips of one track sorted by start, with the longest clip length, so the clips in a time
 * range are found by binary search: 700 clips cost a few steps per frame, not a full pass.
 */
export class TrackIndex {
  readonly clips: Clip[];
  private readonly maxLength: number;

  constructor(clips: Clip[]) {
    const sorted = clips.every((c, i) => i === 0 || clips[i - 1]!.start_us <= c.start_us);
    this.clips = sorted ? clips : [...clips].sort((a, b) => a.start_us - b.start_us);
    this.maxLength = this.clips.reduce((m, c) => Math.max(m, clipLength(c)), 0);
  }

  /** Index of the first clip starting at or after a time. */
  private lowerBound(us: number): number {
    let lo = 0;
    let hi = this.clips.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.clips[mid]!.start_us < us) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Clips that overlap [fromUs, toUs]. */
  visible(fromUs: number, toUs: number): Clip[] {
    const out: Clip[] = [];
    for (let i = this.lowerBound(fromUs - this.maxLength); i < this.clips.length; i++) {
      const clip = this.clips[i]!;
      if (clip.start_us > toUs) break;
      if (clip.start_us + clipLength(clip) >= fromUs) out.push(clip);
    }
    return out;
  }

  /** The clip under a time; of overlapping clips (transitions) the later one, drawn on top. */
  at(us: number): Clip | null {
    const found = this.visible(us, us).filter((c) => us < c.start_us + clipLength(c) || clipLength(c) === 0);
    return found[found.length - 1] ?? null;
  }
}

export interface Viewport {
  scrollLeft: number;
  scrollTop: number;
  width: number;
  height: number;
  pxPerSecond: number;
}

export const timeAtX = (view: Viewport, x: number): number => ((view.scrollLeft + x) / view.pxPerSecond) * 1e6;
export const xAtTime = (view: Viewport, us: number): number => (us / 1e6) * view.pxPerSecond - view.scrollLeft;

/**
 * Lanes from top to bottom. The project keeps its own track order (render and the engine
 * rely on it); the editor shows sound effects on top, then text and graphics, the pictures,
 * subtitles right above the voice, and the music at the bottom.
 */
const LANE_RANK: Record<TrackKind, number> = {
  sfx: 0,
  graphics: 1,
  overlay_video: 2,
  main_video: 3,
  subtitles: 4,
  voice: 5,
  music: 6,
};

export function laneOrder(tracks: readonly Track[]): Track[] {
  return tracks
    .map((track, i) => ({ track, i }))
    .sort((a, b) => (LANE_RANK[a.track.kind] ?? 9) - (LANE_RANK[b.track.kind] ?? 9) || a.i - b.i)
    .map((x) => x.track);
}

/** Track index under a y coordinate of the canvas, or -1 for the ruler, or null below lanes. */
export function laneAtY(view: Viewport, y: number, tracks: number): number | null {
  if (y < RULER_H) return -1;
  const lane = Math.floor((y - RULER_H + view.scrollTop) / LANE_H);
  return lane >= 0 && lane < tracks ? lane : null;
}

/** Scroll position that keeps the time under `anchorX` in place when the zoom changes. */
export function anchoredScroll(scrollLeft: number, anchorX: number, fromPx: number, toPx: number): number {
  const anchorSeconds = (scrollLeft + anchorX) / fromPx;
  return Math.max(0, anchorSeconds * toPx - anchorX);
}

/** Total width of the timeline in pixels. */
export function contentWidth(durationUs: number, pxPerSecond: number): number {
  const seconds = Math.max(MIN_VISIBLE_SECONDS, durationUs / 1e6 + 60);
  return Math.ceil(seconds * pxPerSecond);
}

/** Ruler ticks in view: seconds from the first one left of the view to the last one right of it. */
export function rulerTicks(view: Viewport): number[] {
  const step = tickStep(view.pxPerSecond);
  const first = Math.max(0, Math.floor(view.scrollLeft / view.pxPerSecond / step) * step);
  const last = (view.scrollLeft + view.width) / view.pxPerSecond;
  const out: number[] = [];
  for (let s = first; s <= last; s += step) out.push(s);
  return out;
}

/**
 * Source times of thumbnail tiles in a clip: one tile per `tileW` pixels starting at the
 * clip's left edge, only the tiles inside the view. Times are source (in_us-based) times.
 */
export function thumbnailTiles(
  clip: Clip,
  view: Viewport,
  tileW: number,
): { x: number; sourceUs: number }[] {
  const left = xAtTime(view, clip.start_us);
  const width = (clipLength(clip) / 1e6) * view.pxPerSecond;
  const out: { x: number; sourceUs: number }[] = [];
  if (tileW < 4 || width <= 0) return out;
  const first = Math.max(0, Math.floor(-left / tileW));
  const last = Math.min(Math.ceil(width / tileW), Math.ceil((view.width - left) / tileW));
  for (let i = first; i < last; i++) {
    const offsetUs = ((i * tileW) / view.pxPerSecond) * 1e6 * (clip.speed || 1);
    out.push({ x: left + i * tileW, sourceUs: clip.in_us + offsetUs });
  }
  return out;
}
