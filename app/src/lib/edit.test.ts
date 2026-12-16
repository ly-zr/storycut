import { describe, expect, it } from "vitest";
import type { Clip, Timeline, Track, TrackKind } from "../engine/types";
import { clipEnd, clipLength } from "./compositor";
import {
  applyToTrack,
  clipsInBox,
  copy,
  duplicate,
  editPoints,
  maxTransition,
  move,
  nearestEdit,
  paste,
  remove,
  setFades,
  setSpeed,
  setTransition,
  snapOffset,
  split,
  splitClip,
  trackValid,
  trim,
  type SourceLimit,
} from "./edit";
import { motionRect, type KenBurnsMotion } from "./kenBurns";

const S = 1_000_000;

function clip(id: string, start: number, length: number, extra: Partial<Clip> = {}): Clip {
  return {
    id,
    asset_id: id,
    template_id: null,
    start_us: start,
    in_us: 0,
    out_us: length,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
    audio: null,
    params: {},
    ...extra,
  };
}

function track(id: string, kind: TrackKind, clips: Clip[], extra: Partial<Track> = {}): Track {
  return { id, kind, name: "", muted: false, locked: false, hidden: false, volume_db: 0, clips, ...extra };
}

function timeline(...tracks: Track[]): Timeline {
  const end = Math.max(0, ...tracks.flatMap((t) => t.clips.map(clipEnd)));
  return { duration_us: end, tracks, markers: [] };
}

const ids = (...list: string[]) => new Set(list);
let counter = 0;
const newId = (prefix: string) => `${prefix}_${++counter}`;
/** Pictures have no source limit; ids starting with "v" are 10 s videos. */
const limit: SourceLimit = (c) => (c.id.startsWith("v") ? 10 * S : null);
const starts = (t: Timeline, i = 0) => t.tracks[i]!.clips.map((c) => c.start_us);

describe("split", () => {
  it("cuts a clip into two halves that play the same source", () => {
    const tl = timeline(track("m", "main_video", [clip("v1", 0, 4 * S, { in_us: 2 * S, out_us: 6 * S, fade_in_us: S, fade_out_us: S })]));
    const out = split(tl, S, null, newId)!;
    const [a, b] = out.timeline.tracks[0]!.clips;
    expect(a).toMatchObject({ start_us: 0, in_us: 2 * S, out_us: 3 * S, fade_in_us: S, fade_out_us: 0 });
    expect(b).toMatchObject({ start_us: S, in_us: 3 * S, out_us: 6 * S, fade_in_us: 0, fade_out_us: S });
    expect(out.created).toEqual([b!.id]);
  });

  it("keeps the source time at speed", () => {
    const [a, b] = splitClip(clip("v1", 0, 2 * S, { out_us: 4 * S, speed: 2 }), S, "x");
    expect(a.out_us).toBe(2 * S);
    expect(b.in_us).toBe(2 * S);
    expect(clipLength(a) + clipLength(b)).toBe(2 * S);
  });

  it("splits a Ken Burns motion so both halves show the frames of the whole", () => {
    const motion: KenBurnsMotion = { type: "ken_burns", pattern: "zoom_in", from: { zoom: 1, cx: 0.4, cy: 0.5 }, to: { zoom: 1.3, cx: 0.6, cy: 0.45 }, easing: "linear" };
    const whole = clip("p", 0, 4 * S, { motion: motion as unknown as Clip["motion"] });
    const [a, b] = splitClip(whole, S, "x");
    const rect = (m: unknown, k: number) => motionRect(m as KenBurnsMotion, k, 1600, 1200, 16 / 9);
    expect(rect(b.motion, 0).x).toBeCloseTo(rect(motion, 0.25).x, 6);
    expect(rect(a.motion, 1).w).toBeCloseTo(rect(motion, 0.25).w, 6);
    expect(rect(b.motion, 0.5).y).toBeCloseTo(rect(motion, 0.625).y, 6);
  });

  it("only splits the selected clips, and not inside a transition", () => {
    const tl = timeline(
      track("m", "main_video", [clip("a", 0, 4 * S), clip("b", 3 * S, 4 * S, { transition_in: { type: "xfade:fade", duration_us: S } })]),
      track("v", "voice", [clip("s", 0, 6 * S)]),
    );
    expect(split(tl, 3.5 * S, null, newId)!.timeline.tracks.map((t) => t.clips.length)).toEqual([2, 2]);
    expect(split(tl, 5 * S, ids("s"), newId)!.timeline.tracks.map((t) => t.clips.length)).toEqual([2, 2]);
    expect(split(tl, 10 * S, null, newId)).toBeNull();
  });

  it("leaves locked tracks alone", () => {
    const tl = timeline(track("m", "main_video", [clip("a", 0, 4 * S)], { locked: true }));
    expect(split(tl, S, null, newId)).toBeNull();
  });
});

describe("remove", () => {
  const tl = timeline(track("m", "main_video", [clip("a", 0, 2 * S), clip("b", 2 * S, 3 * S), clip("c", 5 * S, 2 * S)]));

  it("leaves a gap", () => {
    const out = remove(tl, ids("b"), false)!;
    expect(starts(out)).toEqual([0, 5 * S]);
    expect(out.duration_us).toBe(7 * S);
  });

  it("closes the gap with ripple", () => {
    const out = remove(tl, ids("b"), true)!;
    expect(starts(out)).toEqual([0, 2 * S]);
    expect(out.duration_us).toBe(4 * S);
  });

  it("ripple over transitions makes the neighbours meet with a cut", () => {
    const fade = (d: number) => ({ transition_in: { type: "xfade:fade", duration_us: d } });
    const withT = timeline(
      track("m", "main_video", [clip("a", 0, 2 * S), clip("b", 1.5 * S, 3 * S, fade(0.5 * S)), clip("c", 4 * S, 2 * S, fade(0.5 * S)), clip("d", 5.6 * S, 2 * S, fade(0.4 * S))]),
    );
    const out = remove(withT, ids("b"), true)!;
    const [a, c, d] = out.tracks[0]!.clips;
    expect(c!.start_us).toBe(clipEnd(a!));
    expect(c!.transition_in).toBeNull();
    expect(d!.transition_in?.duration_us).toBe(0.4 * S);
    const both = remove(withT, ids("b", "c"), true)!;
    expect(both.tracks[0]!.clips[1]!.start_us).toBe(2 * S);
  });
});

describe("duplicate, copy and paste", () => {
  it("puts the copy after the clip and moves the rest", () => {
    const tl = timeline(track("m", "main_video", [clip("a", 0, 2 * S), clip("b", 2 * S, 3 * S)]));
    const out = duplicate(tl, ids("a"), newId)!;
    expect(starts(out.timeline)).toEqual([0, 2 * S, 4 * S]);
    expect(out.timeline.tracks[0]!.clips[1]!.id).toBe(out.created[0]);
  });

  it("pastes at the playhead, cutting the clip under it", () => {
    const tl = timeline(track("m", "main_video", [clip("a", 0, 4 * S), clip("b", 4 * S, 2 * S)]));
    const board = copy(tl, ids("b"));
    const out = paste(tl, board, S, newId)!;
    const clips = out.timeline.tracks[0]!.clips;
    expect(clips.map((c) => [c.start_us, clipLength(c)])).toEqual([
      [0, S],
      [S, 2 * S],
      [3 * S, 3 * S],
      [6 * S, 2 * S],
    ]);
    expect(trackValid(clips)).toBe(true);
  });

  it("pastes to a track of the same kind when the original is locked", () => {
    const tl = timeline(track("m", "sfx", [clip("a", 0, S)]), track("n", "sfx", []));
    const board = copy(tl, ids("a"));
    const locked = { ...tl, tracks: [{ ...tl.tracks[0]!, locked: true }, tl.tracks[1]!] };
    const out = paste(locked, board, 5 * S, newId)!;
    expect(out.timeline.tracks[1]!.clips[0]!.start_us).toBe(5 * S);
  });
});

describe("move", () => {
  const tl = timeline(
    track("m", "main_video", [clip("a", 0, 2 * S), clip("b", 4 * S, 2 * S)]),
    track("o", "overlay_video", []),
    track("v", "voice", []),
  );

  it("moves into free space and refuses overlaps", () => {
    expect(starts(move(tl, ids("a"), S)!)).toEqual([S, 4 * S]);
    expect(move(tl, ids("a"), 3 * S)).toBeNull();
    expect(move(tl, ids("a"), -S)).toBeNull();
  });

  it("moves between compatible tracks only", () => {
    expect(move(tl, ids("a"), 0, 1)!.tracks[1]!.clips).toHaveLength(1);
    expect(move(tl, ids("a"), 0, 2)).toBeNull();
  });

  it("drops a transition whose clips no longer meet", () => {
    const t2 = timeline(track("m", "main_video", [clip("a", 0, 2 * S), clip("b", 1.5 * S, 2 * S, { transition_in: { type: "xfade:fade", duration_us: 0.5 * S } })]));
    expect(move(t2, ids("b"), S)!.tracks[0]!.clips[1]!.transition_in).toBeNull();
    expect(move(t2, ids("b"), -S)).toBeNull();
    expect(move(t2, ids("a", "b"), S)!.tracks[0]!.clips[1]!.transition_in).not.toBeNull();
  });

  it("snaps the nearest edge", () => {
    expect(snapOffset([10, 50], [53, 100], 5)).toBe(3);
    expect(snapOffset([10], [100], 5)).toBe(0);
  });
});

describe("trim", () => {
  const tl = timeline(track("m", "main_video", [clip("v1", 0, 2 * S, { in_us: S, out_us: 3 * S }), clip("v2", 2 * S, 2 * S, { in_us: S, out_us: 3 * S }), clip("p", 6 * S, 2 * S)]));

  it("trims an end within the source and the neighbours", () => {
    expect(clipLength(trim(tl, "v2", "end", S, "trim", limit)!.tracks[0]!.clips[1]!)).toBe(3 * S);
    expect(trim(tl, "v2", "end", 9 * S, "trim", limit)).toBeNull(); // past the source
    expect(trim(tl, "v1", "end", S, "trim", limit)).toBeNull(); // over v2
    expect(trim(tl, "v2", "end", -1.95 * S, "trim", limit)).toBeNull(); // too short
  });

  it("trims a start, moving the clip's start", () => {
    const out = trim(tl, "v2", "start", -S, "trim", limit);
    expect(out).toBeNull(); // v1 is in the way
    const c = trim(tl, "v2", "start", 0.5 * S, "trim", limit)!.tracks[0]!.clips[1]!;
    expect(c).toMatchObject({ start_us: 2.5 * S, in_us: 1.5 * S });
  });

  it("ripple moves the later clips", () => {
    expect(starts(trim(tl, "v1", "end", S, "ripple", limit)!)).toEqual([0, 3 * S, 7 * S]);
    expect(starts(trim(tl, "v2", "start", 0.5 * S, "ripple", limit)!)).toEqual([0, 2 * S, 5.5 * S]);
  });

  it("roll moves the shared edge", () => {
    const out = trim(tl, "v1", "end", 0.5 * S, "roll", limit)!;
    const [a, b, c] = out.tracks[0]!.clips;
    expect(clipEnd(a!)).toBe(2.5 * S);
    expect(b).toMatchObject({ start_us: 2.5 * S, in_us: 1.5 * S });
    expect(clipEnd(b!)).toBe(4 * S);
    expect(c!.start_us).toBe(6 * S);
    expect(trim(tl, "v2", "end", S, "roll", limit)).toBeNull(); // no neighbour at that edge
  });

  it("lets a picture grow at the start without a source limit", () => {
    const c = trim(tl, "p", "start", -S, "trim", limit)!.tracks[0]!.clips[2]!;
    expect(c).toMatchObject({ start_us: 5 * S, in_us: 0 });
    expect(clipLength(c)).toBe(3 * S);
  });
});

describe("properties", () => {
  it("speed changes the length and moves the later clips", () => {
    const tl = timeline(track("m", "main_video", [clip("a", 0, 2 * S), clip("b", 2 * S, 2 * S)]));
    const out = setSpeed(tl, ids("a"), 2)!;
    expect(starts(out)).toEqual([0, S]);
    expect(setSpeed(tl, ids("a"), 10)!.tracks[0]!.clips[0]!.speed).toBe(4);
  });

  it("fades go to the picture or to the sound by track", () => {
    const tl = timeline(track("m", "main_video", [clip("a", 0, 2 * S)]), track("v", "voice", [clip("s", 0, 2 * S)]));
    const out = setFades(tl, ids("a", "s"), 0.5 * S, 9 * S)!;
    expect(out.tracks[0]!.clips[0]).toMatchObject({ fade_in_us: 0.5 * S, fade_out_us: 2 * S });
    expect(out.tracks[1]!.clips[0]!.audio).toMatchObject({ fade_in_us: 0.5 * S, fade_out_us: 2 * S });
  });

  it("a transition stays centred on the joint", () => {
    const tl = timeline(track("m", "main_video", [clip("a", 0, 4 * S), clip("b", 4 * S, 4 * S), clip("c", 8 * S, 4 * S)]));
    const out = setTransition(tl, "b", "xfade:fade", S, limit)!;
    const [a, b, c] = out.tracks[0]!.clips;
    expect(clipEnd(a!)).toBe(4.5 * S);
    expect(b).toMatchObject({ start_us: 3.5 * S, transition_in: { type: "xfade:fade", duration_us: S } });
    expect(clipEnd(b!)).toBe(8 * S);
    expect(c!.start_us).toBe(8 * S);
    // And back to a cut.
    const cut = setTransition(out, "b", null, 0, limit)!;
    expect(cut.tracks[0]!.clips.map((x) => [x.start_us, clipLength(x)])).toEqual(tl.tracks[0]!.clips.map((x) => [x.start_us, clipLength(x)]));
  });

  it("a transition is limited by the source and the 40 % rule", () => {
    const tl = timeline(track("m", "main_video", [clip("v1", 0, 2 * S, { in_us: 0, out_us: 2 * S }), clip("v2", 2 * S, 4 * S, { in_us: 0.2 * S, out_us: 4.2 * S })]));
    expect(maxTransition(tl, "v2", limit)).toBe(0.4 * S); // v2 has 0.2 s before its in point
    expect(maxTransition(tl, "v1", limit)).toBe(0);
    const out = setTransition(tl, "v2", "xfade:fade", 2 * S, limit)!;
    expect(out.tracks[0]!.clips[1]!.transition_in?.duration_us).toBe(0.4 * S);
  });
});

describe("navigation and selection", () => {
  const tl = timeline(track("m", "main_video", [clip("a", 0, 2 * S), clip("b", 3 * S, 2 * S)]), track("v", "voice", [clip("s", S, 3 * S)], { locked: true }));

  it("finds edit points", () => {
    const points = editPoints(tl);
    expect(points).toEqual([0, S, 2 * S, 3 * S, 4 * S, 5 * S]);
    expect(nearestEdit(points, 2.5 * S, 1)).toBe(3 * S);
    expect(nearestEdit(points, 2.5 * S, -1)).toBe(2 * S);
    expect(nearestEdit(points, 5 * S, 1)).toBeNull();
  });

  it("selects clips in a box, not on locked tracks", () => {
    expect(clipsInBox(tl, 1.5 * S, 3.5 * S, 0, 1)).toEqual(["a", "b"]);
  });
});

describe("applyToTrack", () => {
  it("gives every picture clip of the track the clip's look, fades and transition", () => {
    const look = [{ type: "color", params: { saturation: 0.5 } }];
    const tl = timeline(
      track("m", "main_video", [
        clip("a", 0, 4 * S),
        clip("b", 4 * S, 4 * S, { filters: look, fade_in_us: S / 2, transform: { scale: 1.2, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] } }),
        clip("c", 8 * S, 4 * S, { motion: { pattern: "zoom_in" } }),
      ]),
    );
    const withTransition = setTransition(tl, "b", "xfade:fade", S, limit)!;
    const out = applyToTrack(withTransition, "b", limit)!;
    const [a, b, c] = out.tracks[0]!.clips;
    expect(a!.filters).toEqual(look);
    expect(c!.filters).toEqual(look);
    expect(c!.filters).not.toBe(b!.filters);
    expect(a!.fade_in_us).toBe(S / 2);
    expect(c!.transform.scale).toBe(1.2);
    expect(c!.transition_in).toEqual({ type: "xfade:fade", duration_us: S });
    // The first clip has nothing before it; motion stays each clip's own.
    expect(a!.transition_in).toBeNull();
    expect(c!.motion).toEqual({ pattern: "zoom_in" });
  });

  it("copies volume, fades and ducking on sound tracks", () => {
    const sound = { volume_db: -6, fade_in_us: S / 4, fade_out_us: S / 4, ducking: true };
    const tl = timeline(track("s", "music", [clip("a", 0, 4 * S, { audio: sound }), clip("b", 5 * S, 4 * S)]));
    const out = applyToTrack(tl, "a", limit)!;
    expect(out.tracks[0]!.clips[1]!.audio).toMatchObject(sound);
  });

  it("does nothing on a locked track", () => {
    const tl = timeline(track("s", "music", [clip("a", 0, S), clip("b", S, S)], { locked: true }));
    expect(applyToTrack(tl, "a", limit)).toBeNull();
  });
});
