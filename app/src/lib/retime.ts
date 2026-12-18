// Tracks that follow the voice-over (ADR 0064). Graphics, extra video, music and effects are
// laid at moments of the narration; when the voice-over changes length (a translated version,
// a paragraph voiced again) the assembly moves the main video and voice, and these tracks are
// moved with them. The main video track keeps the scene times its neighbours follow
// (`params.scene_times`); a new assembly maps every clip from those times to the new ones:
// piecewise linearly between scene edges, so a graphic stays on its words and a chapter's
// music still begins with the chapter.

import type { Clip, Project, Scene, Timeline, Track, TrackKind } from "../engine/types";
import { clipEnd } from "./compositor";
import { MIN_CLIP_US, trackValid } from "./edit";

/** Scene id → [start, end] in narration time (without the intro and lead-in). */
export type SceneTimes = Record<string, [number, number]>;

/** Tracks moved with the narration. Main video and voice are laid by the assembly itself. */
const FOLLOWING: TrackKind[] = ["graphics", "overlay_video", "music", "sfx"];

export const sceneTimesOf = (scenes: Pick<Scene, "id" | "start_us" | "end_us" | "word_count">[], stale: ReadonlySet<string> = new Set()): SceneTimes =>
  Object.fromEntries(scenes.filter((s) => !stale.has(s.id) && s.word_count > 0 && s.end_us >= s.start_us).map((s) => [s.id, [s.start_us, s.end_us]]));

const isTimes = (v: unknown): v is SceneTimes =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((t) => Array.isArray(t) && t.length === 2 && t.every(Number.isFinite));

const mainTrack = (timeline: Timeline): Track | undefined => timeline.tracks.find((t) => t.kind === "main_video");

/** The scene times the following tracks of a timeline were laid for, if it keeps them. */
export function framedTimes(timeline: Timeline): SceneTimes | null {
  const times = mainTrack(timeline)?.params?.scene_times;
  return isTimes(times) ? times : null;
}

/** The timeline that says its following tracks are laid for `times`. */
export function withFrame(timeline: Timeline, times: SceneTimes): Timeline {
  const main = mainTrack(timeline);
  if (!main) return timeline;
  return { ...timeline, tracks: timeline.tracks.map((t) => (t === main ? { ...t, params: { ...t.params, scene_times: times } } : t)) };
}

// -- the map of time ---------------------------------------------------------------------------

/** A map from old timeline time to new: increasing corners, constant shift outside them. */
export type TimeMap = (us: number) => number;

/** The map from `from` to `to` (both narration time) on a timeline where narration starts at `lead`. */
export function timeMap(from: SceneTimes, to: SceneTimes, lead: number): TimeMap | null {
  const raw: [number, number][] = [];
  for (const [id, [a0, a1]] of Object.entries(from)) {
    const target = to[id];
    if (!target) continue;
    raw.push([a0, target[0]], [a1, target[1]]);
  }
  raw.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // Corners that would fold time back (a scene moved before another) are dropped.
  const corners: [number, number][] = [];
  for (const [x, y] of raw) {
    const last = corners[corners.length - 1];
    if (last && (x < last[0] || y < last[1])) continue;
    if (last && x === last[0]) continue;
    corners.push([x, y]);
  }
  if (!corners.length || corners.every(([x, y]) => x === y)) return null;
  const xs = corners.map((c) => c[0] + lead);
  const ys = corners.map((c) => c[1] + lead);
  const n = xs.length;
  return (us) => {
    if (us <= xs[0]!) return us + ys[0]! - xs[0]!;
    if (us >= xs[n - 1]!) return us + ys[n - 1]! - xs[n - 1]!;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid]! <= us) lo = mid;
      else hi = mid;
    }
    const k = (us - xs[lo]!) / (xs[hi]! - xs[lo]!);
    return Math.round(ys[lo]! + k * (ys[hi]! - ys[lo]!));
  };
}

// -- moving the clips --------------------------------------------------------------------------

type Durations = Record<string, { duration_us?: number | null } | undefined>;

/** Music and ambience beds stretch with the narration; other clips keep their length. */
// (the ambience track: lib/ambience.ts, not imported here, since it imports the assembly)
const stretches = (track: Track): boolean => track.kind === "music" || (track.kind === "sfx" && track.params?.ambience === true);

/** A stretched clip: its end is mapped too, as far as its source goes; its gain points follow. */
function stretch(clip: Clip, start: number, end: number, map: TimeMap, assets: Durations): Clip {
  const limit = clip.asset_id ? (assets[clip.asset_id]?.duration_us ?? null) : null;
  let out = clip.in_us + Math.max(MIN_CLIP_US, end - start) * clip.speed;
  if (limit !== null) out = Math.min(out, Math.max(limit, clip.out_us));
  out = Math.round(out);
  const envelope = clip.audio?.envelope?.map((p) => {
    const at = clip.in_us + (map(clip.start_us + (p.at_us - clip.in_us) / clip.speed) - start) * clip.speed;
    return { ...p, at_us: Math.round(Math.min(out, Math.max(clip.in_us, at))) };
  });
  return {
    ...clip,
    start_us: start,
    out_us: out,
    audio: clip.audio && envelope ? { ...clip.audio, envelope } : clip.audio,
  };
}

function moveTrack(track: Track, map: TimeMap, assets: Durations, moved: Map<string, number>): Track {
  const long = stretches(track);
  const clips: Clip[] = [];
  for (const clip of track.clips) {
    const link = typeof clip.params?.link === "string" ? clip.params.link : null;
    const prev = clips[clips.length - 1];
    let next: Clip;
    if (link && moved.has(link)) {
      // The sound of a graphic goes with its graphic.
      next = { ...clip, start_us: Math.max(0, clip.start_us + moved.get(link)!) };
    } else if (long) {
      // A crossfade keeps meeting the clip before it.
      const start = clip.transition_in && prev ? clipEnd(prev) - clip.transition_in.duration_us : Math.max(0, map(clip.start_us));
      next = stretch(clip, start, map(clipEnd(clip)), map, assets);
    } else {
      next = { ...clip, start_us: Math.max(0, map(clip.start_us)) };
    }
    // Clips squeezed together stay one after another.
    if (prev && !next.transition_in && next.start_us < clipEnd(prev)) next = { ...next, start_us: clipEnd(prev) };
    moved.set(clip.id, next.start_us - clip.start_us);
    clips.push(next);
  }
  return { ...track, clips };
}

/**
 * Moves the clips of the following tracks from the scene times `from` to `to`. Locked tracks
 * stay; a track the move would break (clips overlapping) stays as it was. Null when nothing moves.
 */
export function moveFollowing(timeline: Timeline, from: SceneTimes, to: SceneTimes, lead: number, assets: Durations): Timeline | null {
  const map = timeMap(from, to, lead);
  if (!map) return null;
  const moved = new Map<string, number>();
  const following = (t: Track) => FOLLOWING.includes(t.kind) && !t.locked && t.clips.length > 0;
  // Graphics first, so that their sounds on the effects tracks can go with them.
  const order = [...timeline.tracks.filter((t) => following(t) && t.kind === "graphics"), ...timeline.tracks.filter((t) => following(t) && t.kind !== "graphics")];
  const done = new Map<Track, Track>();
  for (const track of order) {
    const next = moveTrack(
      { ...track, clips: [...track.clips].sort((a, b) => a.start_us - b.start_us) },
      map,
      assets,
      moved,
    );
    if (trackValid(next.clips)) done.set(track, next);
  }
  if (!done.size) return null;
  const tracks = timeline.tracks.map((t) => done.get(t) ?? t);
  const end = tracks.reduce((m, tr) => tr.clips.reduce((n, c) => Math.max(n, clipEnd(c)), m), 0);
  return { ...timeline, tracks, duration_us: Math.max(timeline.duration_us, end) };
}

/** The project's assets, as moveFollowing reads their lengths. */
export const durationsOf = (project: Project): Durations => project.assets as Durations;
