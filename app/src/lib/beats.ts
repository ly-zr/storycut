// Cuts on the beat (ADR 0089). The beats of a piece of music are found in its cached waveform
// (one peak level per 1/100 s, the same `waveform` both engines give the timeline): an onset
// curve, the tempo by autocorrelation between 70 and 180 beats a minute (leaning to ~110), then
// the phase. Each joint of the main video then moves to the nearest beat, if it is close.

import type { Clip, MediaAsset, Project, Timeline, Track } from "../engine/types";
import { clipEnd } from "./compositor";
import { finish } from "./edit";
import { musicTrackOf } from "./music";

export interface BeatGrid {
  /** Time between beats, µs. */
  period_us: number;
  /** Source times of the beats, µs. */
  beats_us: number[];
  /** How clear the pulse is: the autocorrelation at the beat over that at no shift (0 = none, 1 = clicks). */
  strength: number;
}

export const MIN_BPM = 70;
export const MAX_BPM = 180;
/** The tempo most music for video sits near: a tie goes to it. */
const PREFERRED_BPM = 110;
/** A pulse weaker than this is no beat to cut on. */
export const MIN_STRENGTH = 0.12;
/** A joint moves at most this far to meet a beat. */
export const MAX_SHIFT_US = 200_000;
/** No clip is left shorter than this by a move. */
export const MIN_CLIP_US = 600_000;

/** The onset curve: how much louder each step is than the one before (log scale, rises only). */
export function onsets(peaks: ArrayLike<number>): Float32Array {
  const out = new Float32Array(peaks.length);
  let before = Math.log1p(peaks[0] ?? 0);
  for (let i = 1; i < peaks.length; i++) {
    const level = Math.log1p(peaks[i]!);
    out[i] = Math.max(0, level - before);
    before = level;
  }
  return out;
}

/** The beats of a waveform (`rate` peaks a second); null when no steady pulse is heard. */
export function beatGrid(peaks: ArrayLike<number>, rate: number): BeatGrid | null {
  if (rate <= 0 || peaks.length < rate * 4) return null;
  const onset = onsets(peaks);
  const n = onset.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += onset[i]!;
  mean /= n;
  if (mean <= 0) return null;
  const centred = new Float32Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    centred[i] = onset[i]! - mean;
    energy += centred[i]! * centred[i]!;
  }
  energy /= n;
  if (energy <= 0) return null;

  const minLag = Math.max(2, Math.floor((60 * rate) / MAX_BPM));
  const maxLag = Math.min(n - 1, Math.ceil((60 * rate) / MIN_BPM));
  const raw: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = lag; i < n; i++) sum += centred[i]! * centred[i - lag]!;
    raw.push(sum / (n - lag));
  }
  let best = -1;
  let bestScore = -Infinity;
  raw.forEach((value, k) => {
    const bpm = (60 * rate) / (minLag + k);
    // A gentle lean to the usual tempo, so half and double tempos lose a tie.
    const lean = Math.exp(-0.5 * (Math.log2(bpm / PREFERRED_BPM) / 0.9) ** 2);
    const score = value * (0.6 + 0.4 * lean);
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  });
  const peak = raw[best] ?? 0;
  if (best < 0 || peak <= 0) return null;
  const strength = peak / energy;
  if (strength < MIN_STRENGTH) return null;

  // The peak between its neighbours (a parabola) gives the period between whole steps.
  const a = raw[best - 1] ?? peak;
  const c = raw[best + 1] ?? peak;
  const denom = a - 2 * peak + c;
  const offset = denom < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;
  const period = minLag + best + offset;

  // The phase: where onsets fall on the comb of beats most strongly.
  let phase = 0;
  let phaseScore = -Infinity;
  for (let p = 0; p < Math.ceil(period); p++) {
    let sum = 0;
    for (let at = p; at < n; at += period) {
      const i = Math.round(at);
      sum += (onset[i] ?? 0) + 0.5 * ((onset[i - 1] ?? 0) + (onset[i + 1] ?? 0));
    }
    if (sum > phaseScore) {
      phaseScore = sum;
      phase = p;
    }
  }
  const beats: number[] = [];
  for (let at = phase; at < n; at += period) beats.push(Math.round((at * 1e6) / rate));
  return { period_us: Math.round((period * 1e6) / rate), beats_us: beats, strength };
}

/** Timeline times of the beats under the music clips laid automatically. */
export function timelineBeats(timeline: Timeline, grids: ReadonlyMap<string, BeatGrid>): number[] {
  const track = musicTrackOf(timeline);
  if (!track || track.muted) return [];
  const out: number[] = [];
  for (const clip of track.clips) {
    const grid = clip.asset_id ? grids.get(clip.asset_id) : undefined;
    if (!grid) continue;
    for (const beat of grid.beats_us) {
      if (beat < clip.in_us || beat >= clip.out_us) continue;
      out.push(clip.start_us + Math.round((beat - clip.in_us) / clip.speed));
    }
  }
  return out.sort((x, y) => x - y);
}

/** The music assets whose beats are wanted: the pieces on the music track. */
export function musicAssets(project: Project, timeline: Timeline = project.timeline): MediaAsset[] {
  const ids = new Set((musicTrackOf(timeline)?.clips ?? []).map((c) => c.asset_id).filter((id): id is string => !!id));
  return [...ids].map((id) => project.assets[id] as MediaAsset | undefined).filter((a): a is MediaAsset => !!a?.path);
}

function nearest(sorted: number[], at: number): number | null {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < at) lo = mid + 1;
    else hi = mid;
  }
  const candidates = [sorted[lo - 1], sorted[lo]].filter((v): v is number => v !== undefined);
  if (!candidates.length) return null;
  return candidates.reduce((b, v) => (Math.abs(v - at) < Math.abs(b - at) ? v : b));
}

const isStill = (project: Pick<Project, "assets">, clip: Clip): boolean =>
  !clip.asset_id || (project.assets[clip.asset_id] as MediaAsset | undefined)?.kind !== "video";

/** Moves where clip `next` begins by `d` (µs): the clip before ends there, `next` shows the same frames after it. */
function moveJoint(project: Pick<Project, "assets">, prev: Clip, next: Clip, d: number): void {
  prev.out_us += Math.round(d * prev.speed);
  next.start_us += d;
  // A picture keeps its whole motion over the new length; a video starts that much later.
  if (isStill(project, next)) next.out_us -= Math.round(d * next.speed);
  else next.in_us += Math.round(d * next.speed);
}

export interface BeatReport {
  /** Joints moved onto a beat. */
  moved: number;
  /** Joints of the main video. */
  joints: number;
}

/**
 * The main video with its joints on the beats nearest to them (at most MAX_SHIFT_US away, no
 * clip shorter than MIN_CLIP_US). The transition stays centred on its joint; the voice and the
 * graphics do not move. Null when the track is locked or nothing moved.
 */
export function snapToBeats(project: Pick<Project, "assets">, timeline: Timeline, beats: number[]): { timeline: Timeline; report: BeatReport } | null {
  const track: Track | undefined = timeline.tracks.find((t) => t.kind === "main_video");
  if (!track || track.locked || !beats.length) return null;
  const clips = track.clips.map((c) => ({ ...c })).sort((a, b) => a.start_us - b.start_us);
  let moved = 0;
  let joints = 0;
  for (let i = 1; i < clips.length; i++) {
    const prev = clips[i - 1]!;
    const next = clips[i]!;
    // Bookends and the loop's last frame belong to the edges of the video.
    if (prev.params?.bookend || next.params?.bookend || next.params?.loop) continue;
    const half = Math.round((next.transition_in?.duration_us ?? 0) / 2);
    const joint = next.start_us + half;
    if (Math.abs(clipEnd(prev) - half - joint) > 1000) continue; // not touching: a gap or an overlap made by hand
    joints++;
    const beat = nearest(beats, joint);
    if (beat === null) continue;
    const d = beat - joint;
    if (d === 0 || Math.abs(d) > MAX_SHIFT_US) continue;
    const prevOwn = joint - (prev.start_us + Math.round((prev.transition_in?.duration_us ?? 0) / 2));
    const nextEnd = i + 1 < clips.length ? clips[i + 1]!.start_us + Math.round((clips[i + 1]!.transition_in?.duration_us ?? 0) / 2) : clipEnd(next);
    if (prevOwn + d < MIN_CLIP_US || nextEnd - joint - d < MIN_CLIP_US) continue;
    moveJoint(project, prev, next, d);
    moved++;
  }
  if (!moved) return null;
  const next = finish(
    timeline,
    timeline.tracks.map((t) => (t === track ? { ...t, clips } : t)),
  );
  return next ? { timeline: next, report: { moved, joints } } : null;
}
