// Ducking: music (and other clips that ask for it) goes down under the voice (docs/audio.md,
// ADR 0032). The curve is read from the voice track, not from the sound itself: speech spans
// are the voice clips, joined across short pauses, and the curve is piecewise linear, so the
// preview (Web Audio ramps), the web export and the desktop render
// (engine/storycut_engine/render/ducking.py) compute the very same gain.

import type { Timeline, Track, TrackKind } from "../engine/types";
import { clipEnd } from "./compositor";

/** The music is already down when the first word starts: the curve starts this early. */
export const ATTACK_US = 250_000;
/** And comes back up over this long after the last word. */
export const RELEASE_US = 800_000;
/** Pauses shorter than this do not let the music up (no pumping between sentences). */
export const BRIDGE_US = 1_500_000;
export const MIN_DEPTH_DB = 3;
export const MAX_DEPTH_DB = 30;
/** How far each track goes down under the voice by default. */
export const DEFAULT_DEPTH_DB: Partial<Record<TrackKind, number>> = { music: 15, sfx: 8 };

export interface DuckSettings {
  on: boolean;
  depthDb: number;
}

/** A corner of the curve: at `at` (timeline µs) the track is `amount` ducked (0 = not, 1 = fully). */
export interface DuckPoint {
  at: number;
  amount: number;
}

/** Ducking settings of a track: `params.duck = {on, depth_db}`; voice and picture tracks never duck. */
export function duckSettings(track: Pick<Track, "kind" | "params">): DuckSettings {
  const fallback = DEFAULT_DEPTH_DB[track.kind];
  if (fallback === undefined) return { on: false, depthDb: 0 };
  const raw = (track.params?.duck ?? {}) as { on?: unknown; depth_db?: unknown };
  const depth = typeof raw.depth_db === "number" && Number.isFinite(raw.depth_db) ? raw.depth_db : fallback;
  return { on: raw.on !== false, depthDb: Math.min(MAX_DEPTH_DB, Math.max(MIN_DEPTH_DB, depth)) };
}

/** The lowest gain of a ducked clip (1 when the track does not duck). */
export function duckFloor(settings: DuckSettings): number {
  return settings.on ? 10 ** (-settings.depthDb / 20) : 1;
}

/** Whether any track is solo (ADR 0091). */
export const anySolo = (tracks: readonly Pick<Track, "solo">[]): boolean => tracks.some((t) => t.solo);
/** A muted track, or one not solo while another is: it is not heard (mirrors render/ducking.py). */
export const silenced = (track: Pick<Track, "muted" | "solo">, solo: boolean): boolean => track.muted || (solo && !track.solo);

/** Where the voice speaks: clips of the heard voice tracks, joined across short pauses. */
export function speechSpans(timeline: Timeline): [number, number][] {
  const solo = anySolo(timeline.tracks);
  const spans = timeline.tracks
    .filter((t) => t.kind === "voice" && !silenced(t, solo))
    .flatMap((t) => t.clips.map((c) => [c.start_us, clipEnd(c)] as [number, number]))
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const merged: [number, number][] = [];
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1];
    if (last && a - last[1] < BRIDGE_US) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

/**
 * Corners of the ducking curve, sorted: for each span the curve rises from 0 to 1 over
 * ATTACK_US before it, stays at 1 and falls back over RELEASE_US after it. Spans are at least
 * BRIDGE_US apart, longer than attack and release together, so ramps never overlap.
 */
export function duckPoints(spans: [number, number][]): DuckPoint[] {
  const points: DuckPoint[] = [];
  for (const [a, b] of spans) {
    const from = a - ATTACK_US;
    if (from >= 0) points.push({ at: from, amount: 0 });
    else points.push({ at: 0, amount: -from / ATTACK_US });
    points.push({ at: a, amount: 1 }, { at: b, amount: 1 }, { at: b + RELEASE_US, amount: 0 });
  }
  return points;
}

/** How much the curve ducks at `at`: linear between corners, 0 outside them. */
export function duckAmount(points: readonly DuckPoint[], at: number): number {
  const first = points[0];
  if (!first || at < first.at || at >= points[points.length - 1]!.at) return 0;
  if (at === first.at) return first.amount;
  // Binary search for the last corner at or before `at`.
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.at <= at) lo = mid;
    else hi = mid;
  }
  const p = points[lo]!;
  const q = points[hi]!;
  if (q.at === p.at) return q.amount;
  return p.amount + ((q.amount - p.amount) * (at - p.at)) / (q.at - p.at);
}

/** The gain a ducked clip is multiplied by at `at`: 1 without speech, `floor` under it. */
export function duckGain(points: readonly DuckPoint[], floor: number, at: number): number {
  return 1 - duckAmount(points, at) * (1 - floor);
}

const cache = new WeakMap<Timeline, DuckPoint[]>();

/** The ducking curve of a timeline (kept while the timeline object is the same). */
export function timelineDuck(timeline: Timeline): DuckPoint[] {
  let points = cache.get(timeline);
  if (!points) {
    points = duckPoints(speechSpans(timeline));
    cache.set(timeline, points);
  }
  return points;
}

/**
 * The ducking gain of `length` samples starting at sample `start` of the timeline (`rate` Hz),
 * or null when nothing of it ducks. The export multiplies a clip's samples by it.
 */
export function duckCurve(points: readonly DuckPoint[], floor: number, start: number, length: number, rate: number): Float32Array | null {
  if (floor >= 1 || !points.length) return null;
  const out = new Float32Array(length);
  let k = 0;
  let any = false;
  for (let i = 0; i < length; i++) {
    const at = ((start + i) * 1e6) / rate;
    while (k < points.length && points[k]!.at <= at) k++;
    // points[k - 1].at <= at < points[k].at
    let amount = 0;
    if (k > 0 && k < points.length) {
      const p = points[k - 1]!;
      const q = points[k]!;
      amount = q.at === p.at ? q.amount : p.amount + ((q.amount - p.amount) * (at - p.at)) / (q.at - p.at);
    }
    const gain = 1 - amount * (1 - floor);
    if (gain < 1) any = true;
    out[i] = gain;
  }
  return any ? out : null;
}
