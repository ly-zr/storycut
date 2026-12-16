// Editing operations of the timeline (docs/timeline.md, ADR 0012): split, delete, ripple
// delete, duplicate, copy and paste, move, trim (trim, ripple, roll), speed, fades, volume,
// transitions, markers, filters and transforms. Every operation is a pure function from a timeline to a new one
// (or null when it cannot be done), so the history keeps timelines and undo is exact.
//
// Invariants kept by every operation (the preview and the render rely on them):
// - clips of a track are sorted by start and do not overlap, except a clip with
//   `transition_in` that starts exactly `duration_us` before the previous clip ends;
// - a transition whose clips no longer meet is dropped;
// - `duration_us` is the end of the last clip;
// - locked tracks are never changed.

import type { Clip, Marker, Project, Script, Timeline, Track, TrackKind, Transform, WordTiming } from "../engine/types";
import { clipEnd, clipLength } from "./compositor";
import { isKenBurns, type Viewpoint } from "./kenBurns";
import { isSubtitle, splitSubtitle } from "./subtitleText";
import { normalizeTransform } from "./transform";
import { MAX_SHARE } from "./transitions";

/** The shortest clip an edit may leave. */
export const MIN_CLIP_US = 100_000;
/** Speed limits (docs/timeline.md). */
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;
/** Times closer than this are the same edit point. */
const EPS = 1;

/** How far a clip's source goes: the asset's duration, or null for pictures and text. */
export type SourceLimit = (clip: Clip) => number | null;
/** Makes a new unique clip or marker id. */
export type NewId = (prefix: string) => string;

/** Track kinds a clip may be moved between. */
const GROUPS: TrackKind[][] = [["main_video", "overlay_video"], ["voice", "music", "sfx"], ["graphics"], ["subtitles"]];
export const compatible = (a: TrackKind, b: TrackKind): boolean =>
  a === b || GROUPS.some((g) => g.includes(a) && g.includes(b));

const transitionUs = (clip: Clip): number => clip.transition_in?.duration_us ?? 0;

// -- invariants -------------------------------------------------------------------------------

/** Sorts clips, drops transitions whose clips no longer meet. */
function tidy(clips: Clip[]): Clip[] {
  const sorted = [...clips].sort((a, b) => a.start_us - b.start_us);
  return sorted.map((clip, i) => {
    if (!clip.transition_in) return clip;
    const prev = sorted[i - 1];
    const meets = prev && Math.abs(clip.start_us - (clipEnd(prev) - transitionUs(clip))) <= EPS;
    return meets ? clip : { ...clip, transition_in: null };
  });
}

/** True when the clips of a track keep the overlap rule. */
export function trackValid(clips: Clip[]): boolean {
  let end = -Infinity;
  for (const clip of clips) {
    if (clip.start_us < 0 || clip.out_us - clip.in_us <= 0) return false;
    if (clip.start_us < end - transitionUs(clip) - EPS) return false;
    end = Math.max(end, clipEnd(clip));
  }
  return true;
}

/**
 * The ids with the clips linked to them: a clip whose `params.link` names another clip (the
 * sound of a graphic, ADR 0030) moves and goes away with it, unless its track is locked.
 */
export function withLinked(timeline: Timeline, ids: ReadonlySet<string>): ReadonlySet<string> {
  let out: Set<string> | null = null;
  for (const track of timeline.tracks) {
    if (track.locked) continue; // a locked track keeps its clips
    for (const clip of track.clips) {
      const link = clip.params?.link;
      if (typeof link === "string" && ids.has(link) && !ids.has(clip.id)) (out ??= new Set(ids)).add(clip.id);
    }
  }
  return out ?? ids;
}

/** Recomputes the duration; the result of every operation goes through here. */
export function finish(timeline: Timeline, tracks: Track[]): Timeline | null {
  const out = tracks.map((tr) => (tr.locked ? tr : { ...tr, clips: tidy(tr.clips) }));
  if (!out.every((tr) => tr.locked || trackValid(tr.clips))) return null;
  const end = out.reduce((m, tr) => tr.clips.reduce((n, c) => Math.max(n, clipEnd(c)), m), 0);
  return { ...timeline, tracks: out, duration_us: end };
}

/** Applies `change` to the clips of every unlocked track. */
function mapTracks(timeline: Timeline, change: (clips: Clip[], track: Track) => Clip[]): Timeline | null {
  return finish(
    timeline,
    timeline.tracks.map((tr) => (tr.locked ? tr : { ...tr, clips: change(tr.clips, tr) })),
  );
}

/** Moves the clip's source window so that `in` is not negative (pictures have no limit). */
function withSource(clip: Clip, inUs: number, outUs: number, limit: number | null): Clip | null {
  if (limit === null && inUs < 0) {
    outUs -= inUs;
    inUs = 0;
  }
  if (inUs < 0 || (limit !== null && outUs > limit + EPS)) return null;
  return { ...clip, in_us: Math.round(inUs), out_us: Math.round(outUs) };
}

/** Fades never outlast the clip. */
function clampFades(clip: Clip): Clip {
  const len = clipLength(clip);
  const fit = (v: number) => Math.max(0, Math.min(v, len));
  return {
    ...clip,
    fade_in_us: fit(clip.fade_in_us),
    fade_out_us: fit(clip.fade_out_us),
    audio: clip.audio && { ...clip.audio, fade_in_us: fit(clip.audio.fade_in_us), fade_out_us: fit(clip.audio.fade_out_us) },
  };
}

/** Shifts the clips after index `i` by `deltaUs`. */
const shiftAfter = (clips: Clip[], i: number, deltaUs: number): Clip[] =>
  deltaUs === 0 ? clips : clips.map((c, j) => (j > i ? { ...c, start_us: c.start_us + deltaUs } : c));

// -- split ------------------------------------------------------------------------------------

const lerpView = (a: Viewpoint, b: Viewpoint, k: number): Viewpoint => ({
  zoom: a.zoom + (b.zoom - a.zoom) * k,
  cx: a.cx + (b.cx - a.cx) * k,
  cy: a.cy + (b.cy - a.cy) * k,
});

/** The part `from..to` (0..1) of a Ken Burns motion, so both halves show the same frames. */
function partOfMotion(motion: Clip["motion"], from: number, to: number): Clip["motion"] {
  if (!isKenBurns(motion)) return motion;
  return { ...motion, from: lerpView(motion.from, motion.to, from), to: lerpView(motion.from, motion.to, to) };
}

/** The two halves of a clip cut at timeline time `t`. */
export function splitClip(clip: Clip, t: number, newId: string): [Clip, Clip] {
  const local = t - clip.start_us;
  const k = local / clipLength(clip);
  const cut = clip.in_us + Math.round(local * clip.speed);
  const left: Clip = {
    ...clip,
    out_us: cut,
    fade_out_us: 0,
    motion: partOfMotion(clip.motion, 0, k),
    audio: clip.audio && { ...clip.audio, fade_out_us: 0 },
  };
  const right: Clip = {
    ...clip,
    id: newId,
    start_us: t,
    in_us: cut,
    fade_in_us: 0,
    transition_in: null,
    motion: partOfMotion(clip.motion, k, 1),
    audio: clip.audio && { ...clip.audio, fade_in_us: 0 },
  };
  // A subtitle's words go to the half where they are spoken.
  const [l, r] = isSubtitle(clip) ? splitSubtitle(left, right, cut) : [left, right];
  return [clampFades(l), clampFades(r)];
}

/** True when `t` is inside the clip and not inside a transition with a neighbour. */
function canSplit(clips: Clip[], i: number, t: number): boolean {
  const clip = clips[i]!;
  const next = clips[i + 1];
  if (t <= clip.start_us + transitionUs(clip) + EPS || t >= clipEnd(clip) - EPS) return false;
  return !(next && next.transition_in && t > next.start_us - EPS);
}

/**
 * Cuts clips at `t`: the selected ones, or with no selection every clip under `t`.
 * Returns the new timeline and the ids of the right halves.
 */
export function split(
  timeline: Timeline,
  t: number,
  selected: ReadonlySet<string> | null,
  newId: NewId,
): { timeline: Timeline; created: string[] } | null {
  const created: string[] = [];
  const result = mapTracks(timeline, (clips) =>
    clips.flatMap((clip, i) => {
      if ((selected && selected.size && !selected.has(clip.id)) || !canSplit(clips, i, t)) return [clip];
      const id = newId("clip");
      created.push(id);
      return splitClip(clip, t, id);
    }),
  );
  return result && created.length ? { timeline: result, created } : null;
}

// -- delete, duplicate ------------------------------------------------------------------------

/**
 * Deletes clips. A plain delete leaves a gap; a ripple delete moves the later clips of the
 * track back by the time the clip occupied (its own transition and the one into the next
 * clip are shared time, so the neighbours meet with a cut).
 */
export function remove(timeline: Timeline, picked: ReadonlySet<string>, ripple: boolean): Timeline | null {
  const ids = withLinked(timeline, picked);
  let removed = 0;
  const result = mapTracks(timeline, (clips) => {
    if (!clips.some((c) => ids.has(c.id))) return clips;
    let shift = 0;
    const out: Clip[] = [];
    clips.forEach((clip, i) => {
      if (!ids.has(clip.id)) {
        out.push(shift ? { ...clip, start_us: clip.start_us - shift } : clip);
        return;
      }
      removed++;
      if (!ripple) return;
      const next = clips[i + 1];
      const shared = next && !ids.has(next.id) ? transitionUs(next) : 0;
      shift += clipLength(clip) - transitionUs(clip) - shared;
    });
    return out;
  });
  return removed ? result : null;
}

/** Puts a copy of each clip right after it; the later clips of the track move along. */
export function duplicate(
  timeline: Timeline,
  ids: ReadonlySet<string>,
  newId: NewId,
): { timeline: Timeline; created: string[] } | null {
  const created: string[] = [];
  const result = mapTracks(timeline, (clips) => {
    let out = clips;
    for (let i = clips.length - 1; i >= 0; i--) {
      const clip = clips[i]!;
      if (!ids.has(clip.id)) continue;
      const id = newId("clip");
      created.push(id);
      const copy: Clip = { ...clip, id, start_us: clipEnd(clip), transition_in: null };
      out = shiftAfter(out, i, clipLength(clip));
      out = [...out.slice(0, i + 1), copy, ...out.slice(i + 1)];
    }
    return out;
  });
  return result && created.length ? { timeline: result, created: created.reverse() } : null;
}

// -- copy and paste ---------------------------------------------------------------------------

export interface ClipboardItem {
  trackId: string;
  kind: TrackKind;
  /** Start relative to the earliest copied clip. */
  offsetUs: number;
  clip: Clip;
}

export function copy(timeline: Timeline, ids: ReadonlySet<string>): ClipboardItem[] {
  const picked = timeline.tracks.flatMap((tr) =>
    tr.clips.filter((c) => ids.has(c.id)).map((clip) => ({ trackId: tr.id, kind: tr.kind, clip })),
  );
  const first = Math.min(...picked.map((p) => p.clip.start_us));
  return picked.map((p) => ({ ...p, offsetUs: p.clip.start_us - first }));
}

/**
 * Inserts copied clips at `t` on their tracks (or the first unlocked track of the same kind):
 * a clip under `t` is cut there and the later clips move right to make room.
 */
export function paste(
  timeline: Timeline,
  items: ClipboardItem[],
  t: number,
  newId: NewId,
): { timeline: Timeline; created: string[] } | null {
  if (!items.length) return null;
  const byTrack = new Map<string, ClipboardItem[]>();
  for (const item of items) {
    const target =
      timeline.tracks.find((tr) => tr.id === item.trackId && !tr.locked) ??
      timeline.tracks.find((tr) => tr.kind === item.kind && !tr.locked);
    if (!target) continue;
    byTrack.set(target.id, [...(byTrack.get(target.id) ?? []), item]);
  }
  const created: string[] = [];
  const result = mapTracks(timeline, (clips, track) => {
    const group = byTrack.get(track.id);
    if (!group) return clips;
    const span = Math.max(...group.map((g) => g.offsetUs + clipLength(g.clip)));
    // Inside a transition there is nothing to cut: the clips go after it.
    let at = t;
    clips.forEach((c, i) => {
      if (c.start_us < t && t < clipEnd(c) && !canSplit(clips, i, t)) at = Math.max(at, clipEnd(c));
    });
    const cut = clips.flatMap((c, i) =>
      c.start_us < at && at < clipEnd(c) && canSplit(clips, i, at) ? splitClip(c, at, newId("clip")) : [c],
    );
    const shifted = cut.map((c) =>
      clipEnd(c) > at + EPS && c.start_us >= at - transitionUs(c) - EPS ? { ...c, start_us: c.start_us + span } : c,
    );
    const pasted = group.map((g) => {
      const id = newId("clip");
      created.push(id);
      return { ...g.clip, id, start_us: at + g.offsetUs, transition_in: g.offsetUs === 0 ? null : g.clip.transition_in };
    });
    return [...shifted, ...pasted];
  });
  return result && created.length ? { timeline: result, created } : null;
}

// -- move -------------------------------------------------------------------------------------

/**
 * Moves clips by `deltaUs` and `laneDelta` tracks. Returns null when a clip would land on a
 * locked or incompatible track, before zero, or over another clip.
 */
export function move(timeline: Timeline, picked: ReadonlySet<string>, deltaUs: number, laneDelta = 0): Timeline | null {
  // Linked clips follow along the time, not across tracks.
  const ids = laneDelta ? picked : withLinked(timeline, picked);
  const tracks = timeline.tracks.map((tr) => ({ ...tr, clips: [...tr.clips] }));
  const moving: { clip: Clip; to: number }[] = [];
  for (let i = 0; i < timeline.tracks.length; i++) {
    const track = timeline.tracks[i]!;
    if (!track.clips.some((c) => ids.has(c.id))) continue;
    if (track.locked) return null;
    const to = i + laneDelta;
    const target = timeline.tracks[to];
    if (!target || target.locked || !compatible(track.kind, target.kind)) return null;
    tracks[i]!.clips = tracks[i]!.clips.filter((c) => !ids.has(c.id));
    for (const clip of track.clips) if (ids.has(clip.id)) moving.push({ clip, to });
  }
  if (!moving.length) return null;
  for (const { clip, to } of moving) {
    const start = clip.start_us + Math.round(deltaUs);
    if (start < 0) return null;
    tracks[to]!.clips.push({ ...clip, start_us: start, transition_in: laneDelta ? null : clip.transition_in });
  }
  return finish(timeline, tracks);
}

/**
 * The correction that snaps the nearest of `edges` to one of `targets` within `thresholdUs`,
 * or 0 when nothing is that close.
 */
export function snapOffset(edges: number[], targets: number[], thresholdUs: number): number {
  let best = 0;
  let bestDist = thresholdUs;
  for (const edge of edges) {
    for (const target of targets) {
      const d = Math.abs(target - edge);
      if (d < bestDist) {
        bestDist = d;
        best = target - edge;
      }
    }
  }
  return best;
}

/** Clip edges of the timeline except those of `except`, sorted. */
export function clipEdges(timeline: Timeline, except: ReadonlySet<string>): number[] {
  const out: number[] = [];
  for (const tr of timeline.tracks) for (const c of tr.clips) if (!except.has(c.id)) out.push(c.start_us, clipEnd(c));
  return [...new Set(out)].sort((a, b) => a - b);
}

// -- trim -------------------------------------------------------------------------------------

export type TrimMode = "trim" | "ripple" | "roll";

function locate(timeline: Timeline, id: string): { track: number; index: number } | null {
  for (let t = 0; t < timeline.tracks.length; t++) {
    const index = timeline.tracks[t]!.clips.findIndex((c) => c.id === id);
    if (index >= 0) return { track: t, index };
  }
  return null;
}

/**
 * Moves one edge of a clip by `deltaUs`.
 * - trim: the clip gets longer or shorter, its neighbours stay;
 * - ripple: the later clips of the track follow, so no gap opens;
 * - roll: the edge shared with the neighbour moves, both clips change, the rest stays.
 */
export function trim(
  timeline: Timeline,
  id: string,
  edge: "start" | "end",
  deltaUs: number,
  mode: TrimMode,
  limit: SourceLimit,
): Timeline | null {
  const at = locate(timeline, id);
  if (!at) return null;
  const track = timeline.tracks[at.track]!;
  if (track.locked) return null;
  const clips = [...track.clips];
  const clip = clips[at.index]!;
  const d = Math.round(deltaUs);
  const s = clip.speed;
  let changed: Clip | null;
  if (edge === "end") {
    changed = withSource(clip, clip.in_us, clip.out_us + d * s, limit(clip));
    if (!changed) return null;
    clips[at.index] = changed;
    if (mode === "ripple") return replace(timeline, at.track, shiftAfter(clips, at.index, clipLength(changed) - clipLength(clip)));
    if (mode === "roll") {
      const next = clips[at.index + 1];
      if (!next || !meets(clip, next)) return null;
      const n = withSource(next, next.in_us + d * next.speed, next.out_us, limit(next));
      if (!n) return null;
      clips[at.index + 1] = { ...n, start_us: next.start_us + d };
    }
  } else {
    changed = withSource(clip, clip.in_us + d * s, clip.out_us, limit(clip));
    if (!changed) return null;
    if (mode === "ripple") {
      clips[at.index] = changed;
      return replace(timeline, at.track, shiftAfter(clips, at.index, clipLength(changed) - clipLength(clip)));
    }
    clips[at.index] = { ...changed, start_us: clip.start_us + d };
    if (mode === "roll") {
      const prev = clips[at.index - 1];
      if (!prev || !meets(prev, clip)) return null;
      const p = withSource(prev, prev.in_us, prev.out_us + d * prev.speed, limit(prev));
      if (!p) return null;
      clips[at.index - 1] = p;
    }
  }
  return replace(timeline, at.track, clips);
}

/** `b` follows `a` directly: a cut or a transition between them. */
const meets = (a: Clip, b: Clip): boolean => Math.abs(b.start_us - (clipEnd(a) - transitionUs(b))) <= EPS;

function replace(timeline: Timeline, trackIndex: number, clips: Clip[]): Timeline | null {
  const before = new Set(timeline.tracks[trackIndex]!.clips);
  // Only the clips this edit changed must keep the minimum length.
  if (clips.some((c) => !before.has(c) && clipLength(c) < MIN_CLIP_US)) return null;
  const tracks = timeline.tracks.map((tr, i) => (i === trackIndex ? { ...tr, clips: clips.map(clampFades) } : tr));
  return finish(timeline, tracks);
}

// -- clip properties --------------------------------------------------------------------------

/** Changes the speed of clips; the later clips of each track follow the new length. */
export function setSpeed(timeline: Timeline, ids: ReadonlySet<string>, speed: number): Timeline | null {
  const v = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
  return mapTracks(timeline, (clips) => {
    let out = clips;
    for (let i = clips.length - 1; i >= 0; i--) {
      const clip = out[i]!;
      if (!ids.has(clip.id) || clip.speed === v) continue;
      const changed = clampFades({ ...clip, speed: v });
      out = shiftAfter(out, i, clipLength(changed) - clipLength(clip));
      out = out.map((c, j) => (j === i ? changed : c));
    }
    return out;
  });
}

const AUDIO_KINDS = new Set<TrackKind>(["voice", "music", "sfx"]);
const defaultAudio = { volume_db: 0, fade_in_us: 0, fade_out_us: 0, ducking: false };

/**
 * Fade in and out of clips: the picture's opacity on picture tracks, the volume on sound
 * tracks. `null` keeps a value as it is.
 */
export function setFades(timeline: Timeline, ids: ReadonlySet<string>, inUs: number | null, outUs: number | null): Timeline | null {
  return mapTracks(timeline, (clips, track) =>
    clips.map((clip) => {
      if (!ids.has(clip.id)) return clip;
      if (AUDIO_KINDS.has(track.kind)) {
        const audio = clip.audio ?? defaultAudio;
        return clampFades({ ...clip, audio: { ...audio, fade_in_us: inUs ?? audio.fade_in_us, fade_out_us: outUs ?? audio.fade_out_us } });
      }
      return clampFades({ ...clip, fade_in_us: inUs ?? clip.fade_in_us, fade_out_us: outUs ?? clip.fade_out_us });
    }),
  );
}

/** Volume of clips in dB. A video clip with a volume plays its own sound. */
export function setVolume(timeline: Timeline, ids: ReadonlySet<string>, db: number): Timeline | null {
  const v = Math.max(-60, Math.min(12, db));
  return mapTracks(timeline, (clips) =>
    clips.map((clip) => (ids.has(clip.id) ? { ...clip, audio: { ...(clip.audio ?? defaultAudio), volume_db: v } } : clip)),
  );
}

/** Whether audio clips go down under the voice (ADR 0032). */
export function setDucking(timeline: Timeline, ids: ReadonlySet<string>, on: boolean): Timeline | null {
  return mapTracks(timeline, (clips, track) =>
    clips.map((clip) => (ids.has(clip.id) && AUDIO_KINDS.has(track.kind) ? { ...clip, audio: { ...(clip.audio ?? defaultAudio), ducking: on } } : clip)),
  );
}

/** Ducking of a whole track: on or off and how deep (`params.duck`, ADR 0032). */
export function setTrackDuck(timeline: Timeline, trackId: string, duck: { on: boolean; depth_db: number }): Timeline {
  return { ...timeline, tracks: timeline.tracks.map((tr) => (tr.id === trackId ? { ...tr, params: { ...tr.params, duck } } : tr)) };
}

/** Takes the sound away from video clips (they are silent without `audio`). */
export function muteVideoSound(timeline: Timeline, ids: ReadonlySet<string>): Timeline | null {
  return mapTracks(timeline, (clips, track) =>
    clips.map((clip) => (ids.has(clip.id) && !AUDIO_KINDS.has(track.kind) ? { ...clip, audio: null } : clip)),
  );
}

/** The longest transition the clip `id` may get with its previous clip, or 0 when none fits. */
export function maxTransition(timeline: Timeline, id: string, limit: SourceLimit): number {
  const at = locate(timeline, id);
  if (!at || at.index === 0) return 0;
  const clips = timeline.tracks[at.track]!.clips;
  const a = clips[at.index - 1]!;
  const b = clips[at.index]!;
  if (!meets(a, b)) return 0;
  const old = transitionUs(b);
  // The transition takes half its growth from each clip's unused source.
  const limitA = limit(a);
  const roomA = limitA === null ? Infinity : ((limitA - a.out_us) / a.speed) * 2;
  const roomB = limit(b) === null ? Infinity : (b.in_us / b.speed) * 2;
  const share = MAX_SHARE * Math.min(clipLength(a), clipLength(b));
  return Math.max(0, Math.floor(Math.min(old + roomA, old + roomB, share)));
}

/**
 * Sets the transition into clip `id` from the previous one (type null: a cut). The transition
 * stays centred on the joint: the previous clip gets longer by half the change, this one
 * starts half the change earlier, so everything after it stays where it was.
 */
export function setTransition(
  timeline: Timeline,
  id: string,
  type: string | null,
  durationUs: number,
  limit: SourceLimit,
): Timeline | null {
  const at = locate(timeline, id);
  if (!at || at.index === 0 || timeline.tracks[at.track]!.locked) return null;
  const clips = [...timeline.tracks[at.track]!.clips];
  const a = clips[at.index - 1]!;
  const b = clips[at.index]!;
  if (!meets(a, b)) return null;
  const old = transitionUs(b);
  const d = type ? Math.min(Math.max(0, Math.round(durationUs)), maxTransition(timeline, id, limit)) : 0;
  if (type && d <= 0) return null;
  const delta = d - old;
  const early = Math.round(delta / 2);
  const late = delta - early;
  const newA = withSource(a, a.in_us, a.out_us + late * a.speed, limit(a));
  const newB = withSource(b, b.in_us - early * b.speed, b.out_us, limit(b));
  if (!newA || !newB) return null;
  clips[at.index - 1] = newA;
  clips[at.index] = { ...newB, start_us: b.start_us - early, transition_in: type ? { type, duration_us: d } : null };
  return replace(timeline, at.track, clips);
}

/**
 * "Apply to the whole track": the other clips of the clip's track take its look and sound —
 * fades, volume and ducking; on picture tracks also filters, transform, opacity and the
 * transition (a cut when the clip has none; skipped where it does not fit). Speed, motion and
 * the clips' own content stay as they are. One undo step; null when nothing changes.
 */
export function applyToTrack(timeline: Timeline, id: string, limit: SourceLimit): Timeline | null {
  const at = locate(timeline, id);
  if (!at) return null;
  const track = timeline.tracks[at.track]!;
  if (track.locked) return null;
  const source = track.clips[at.index]!;
  const audioTrack = AUDIO_KINDS.has(track.kind);
  const picture = PICTURE_TRACKS.has(track.kind);
  const clips = track.clips.map((clip) => {
    if (clip.id === id) return clip;
    let next: Clip = { ...clip, fade_in_us: source.fade_in_us, fade_out_us: source.fade_out_us };
    if (audioTrack) {
      const from = source.audio ?? defaultAudio;
      next.audio = { ...(clip.audio ?? defaultAudio), volume_db: from.volume_db, fade_in_us: from.fade_in_us, fade_out_us: from.fade_out_us, ducking: from.ducking };
    } else if (clip.audio && source.audio) {
      next.audio = { ...clip.audio, volume_db: source.audio.volume_db };
    }
    if (picture) {
      next = {
        ...next,
        filters: source.filters.map((f) => ({ type: f.type, params: { ...f.params } })),
        transform: normalizeTransform(source.transform),
        opacity: source.opacity,
      };
    }
    return clampFades(next);
  });
  const replaced = replace(timeline, at.track, clips);
  if (!replaced) return null;
  let out = replaced;
  if (picture) {
    const type = source.transition_in?.type ?? null;
    const duration = source.transition_in?.duration_us ?? 0;
    for (const clip of clips) {
      if (clip.id === id) continue;
      if (type === (clip.transition_in?.type ?? null) && duration === (clip.transition_in?.duration_us ?? 0)) continue;
      out = setTransition(out, clip.id, type, duration, limit) ?? out;
    }
  }
  return out;
}

// -- markers and tracks -----------------------------------------------------------------------

export function addMarker(timeline: Timeline, atUs: number, label: string, id: string): Timeline {
  const marker: Marker = { id, at_us: Math.max(0, Math.round(atUs)), label, kind: "note" };
  return { ...timeline, markers: [...timeline.markers, marker].sort((a, b) => a.at_us - b.at_us) };
}

export function removeMarker(timeline: Timeline, id: string): Timeline {
  return { ...timeline, markers: timeline.markers.filter((m) => m.id !== id) };
}

export function setTrack(timeline: Timeline, trackId: string, patch: Partial<Pick<Track, "muted" | "hidden" | "locked" | "solo" | "volume_db">>): Timeline {
  return { ...timeline, tracks: timeline.tracks.map((tr) => (tr.id === trackId ? { ...tr, ...patch } : tr)) };
}

// -- navigation -------------------------------------------------------------------------------

/** Edit points (clip starts and ends) of the unhidden tracks, sorted. */
export function editPoints(timeline: Timeline): number[] {
  return clipEdges({ ...timeline, tracks: timeline.tracks.filter((tr) => !tr.hidden) }, new Set());
}

/** The edit point before or after `t`. */
export function nearestEdit(points: number[], t: number, direction: -1 | 1): number | null {
  if (direction > 0) return points.find((p) => p > t + 1000) ?? null;
  for (let i = points.length - 1; i >= 0; i--) if (points[i]! < t - 1000) return points[i]!;
  return null;
}

/** Ids of the clips inside a time range on a range of tracks (rubber-band selection). */
export function clipsInBox(timeline: Timeline, fromUs: number, toUs: number, fromLane: number, toLane: number): string[] {
  const out: string[] = [];
  timeline.tracks.forEach((tr, i) => {
    if (i < fromLane || i > toLane || tr.locked) return;
    for (const c of tr.clips) if (c.start_us < toUs && clipEnd(c) > fromUs) out.push(c.id);
  });
  return out;
}

// -- project helpers --------------------------------------------------------------------------

/** Source limits from the project's assets: videos and sounds end, pictures do not. */
export function sourceLimit(assets: Project["assets"]): SourceLimit {
  return (clip) => {
    const asset = clip.asset_id ? (assets[clip.asset_id] as { kind?: string; duration_us?: number | null } | undefined) : undefined;
    if (!asset || asset.kind === "image" || !asset.duration_us) return null;
    return asset.duration_us;
  };
}

/** Timeline times where words of the voice-over start and end: drag targets for snapping. */
export function wordBoundaries(project: Project): number[] {
  const words = new Map<string, WordTiming[]>();
  const script = project.script as Partial<Script>;
  for (const chapter of script.chapters ?? []) {
    for (const paragraph of chapter.paragraphs ?? []) {
      for (const segment of paragraph.audio?.segments ?? []) {
        if (segment.asset_id && segment.words?.length) words.set(segment.asset_id, segment.words);
      }
    }
  }
  const out: number[] = [];
  for (const track of project.timeline.tracks) {
    if (track.kind !== "voice") continue;
    for (const clip of track.clips) {
      for (const w of (clip.asset_id && words.get(clip.asset_id)) || []) {
        for (const at of [w.start_us, w.end_us]) {
          if (at >= clip.in_us && at <= clip.out_us) out.push(clip.start_us + Math.round((at - clip.in_us) / clip.speed));
        }
      }
    }
  }
  return out;
}

/**
 * The largest part of `delta` (towards 0) for which `attempt` succeeds: a drag stops at the
 * neighbouring clip instead of freezing where the mouse first went too far.
 */
export function clampDelta<T>(delta: number, attempt: (d: number) => T | null, stepUs = 1000): { delta: number; result: T } | null {
  const full = attempt(delta);
  if (full) return { delta, result: full };
  let ok = 0;
  let bad = delta;
  let best = attempt(0);
  if (!best) return null;
  while (Math.abs(bad - ok) > stepUs) {
    const mid = Math.round((ok + bad) / 2);
    const r = attempt(mid);
    if (r) {
      ok = mid;
      best = r;
    } else bad = mid;
  }
  return { delta: ok, result: best };
}

const PICTURE_TRACKS = new Set<TrackKind>(["main_video", "overlay_video"]);

/** Changes the filters of picture clips (`change` gets each clip's current filters). */
export function setFilters(
  timeline: Timeline,
  ids: ReadonlySet<string>,
  change: (filters: Clip["filters"]) => Clip["filters"],
): Timeline | null {
  return mapTracks(timeline, (clips, track) =>
    PICTURE_TRACKS.has(track.kind) ? clips.map((clip) => (ids.has(clip.id) ? { ...clip, filters: change(clip.filters ?? []) } : clip)) : clips,
  );
}

/** One look for the whole video: every picture clip gets these filters (unlocked tracks only). */
export function setFiltersEverywhere(timeline: Timeline, filters: Clip["filters"]): Timeline | null {
  return mapTracks(timeline, (clips, track) =>
    PICTURE_TRACKS.has(track.kind) ? clips.map((clip) => ({ ...clip, filters: filters.map((f) => ({ type: f.type, params: { ...f.params } })) })) : clips,
  );
}

/** Changes the transform (scale, position, rotation, crop) of picture clips; values are clamped. */
export function setTransform(
  timeline: Timeline,
  ids: ReadonlySet<string>,
  change: (transform: Transform) => Partial<Transform>,
): Timeline | null {
  return mapTracks(timeline, (clips, track) =>
    PICTURE_TRACKS.has(track.kind)
      ? clips.map((clip) => {
          if (!ids.has(clip.id)) return clip;
          const current = normalizeTransform(clip.transform);
          return { ...clip, transform: normalizeTransform({ ...current, ...change(current) }) };
        })
      : clips,
  );
}
