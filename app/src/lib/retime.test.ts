import { describe, expect, it } from "vitest";
import type { Clip, Timeline, Track, TrackKind } from "../engine/types";
import { framedTimes, moveFollowing, sceneTimesOf, timeMap, withFrame, type SceneTimes } from "./retime";

const S = 1_000_000;

function clip(id: string, start: number, length: number, extra: Partial<Clip> = {}): Clip {
  return {
    id,
    asset_id: null,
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

const track = (kind: TrackKind, clips: Clip[], extra: Partial<Track> = {}): Track => ({
  id: `t_${kind}_${extra.id ?? ""}`,
  kind,
  name: "",
  muted: false,
  locked: false,
  hidden: false,
  volume_db: 0,
  clips,
  ...extra,
});

const timeline = (...tracks: Track[]): Timeline => ({ duration_us: 200 * S, markers: [], tracks });

// Two scenes: 0–10 s and 10–20 s become 0–15 s and 15–25 s (a longer translation).
const FROM: SceneTimes = { a: [0, 10 * S], b: [10 * S, 20 * S] };
const TO: SceneTimes = { a: [0, 15 * S], b: [15 * S, 25 * S] };
const LEAD = S;

describe("time map", () => {
  it("maps linearly inside scenes and shifts outside them", () => {
    const map = timeMap(FROM, TO, LEAD)!;
    expect(map(0)).toBe(0); // the intro and lead-in stay
    expect(map(LEAD + 5 * S)).toBe(LEAD + 7.5 * S);
    expect(map(LEAD + 15 * S)).toBe(LEAD + 20 * S);
    expect(map(LEAD + 30 * S)).toBe(LEAD + 35 * S); // the tail moves by the last shift
  });

  it("is null when nothing moves, and ignores scenes that changed order", () => {
    expect(timeMap(FROM, FROM, LEAD)).toBeNull();
    const map = timeMap({ ...FROM, c: [20 * S, 30 * S] }, { ...TO, c: [2 * S, 3 * S] }, 0)!;
    expect(map(5 * S)).toBe(7.5 * S);
  });

  it("keeps scene times of voiced, current scenes", () => {
    const scenes = [
      { id: "a", start_us: 0, end_us: 5, word_count: 3 },
      { id: "b", start_us: 5, end_us: 9, word_count: 0 },
      { id: "c", start_us: 9, end_us: 12, word_count: 2 },
    ];
    expect(sceneTimesOf(scenes, new Set(["c"]))).toEqual({ a: [0, 5] });
  });
});

describe("moving the following tracks", () => {
  it("moves graphics with their sounds and keeps their length", () => {
    const tl = withFrame(
      timeline(
        track("main_video", []),
        track("graphics", [clip("g1", LEAD + 4 * S, 4 * S), clip("g2", LEAD + 12 * S, 4 * S)]),
        track("sfx", [clip("snd", LEAD + 4.2 * S, S, { params: { link: "g1" } })]),
      ),
      FROM,
    );
    expect(framedTimes(tl)).toEqual(FROM);
    const moved = moveFollowing(tl, FROM, TO, LEAD, {})!;
    const [g1, g2] = moved.tracks[1]!.clips;
    expect(g1).toMatchObject({ start_us: LEAD + 6 * S, out_us: 4 * S });
    expect(g2!.start_us).toBe(LEAD + 17 * S);
    expect(moved.tracks[2]!.clips[0]!.start_us).toBe(LEAD + 6.2 * S);
  });

  it("stretches music within its source and keeps crossfades", () => {
    const assets = { m1: { duration_us: 60 * S }, m2: { duration_us: 12 * S } };
    const music = track("music", [
      clip("m1", LEAD, 12 * S, {
        asset_id: "m1",
        audio: { volume_db: 0, fade_in_us: 0, fade_out_us: 0, ducking: true, envelope: [{ at_us: 10 * S, gain_db: 6 }] },
      }),
      clip("m2", LEAD + 9 * S, 11 * S, { asset_id: "m2", transition_in: { type: "fade", duration_us: 3 * S } }),
    ]);
    // Scene b grows from 10 s to 15 s.
    const moved = moveFollowing(timeline(music), FROM, { a: [0, 15 * S], b: [15 * S, 30 * S] }, LEAD, assets)!;
    const [m1, m2] = moved.tracks[0]!.clips;
    // 0–12 s of narration becomes 0–18 s: the first piece has music enough for it.
    expect(m1).toMatchObject({ start_us: LEAD, out_us: 18 * S });
    expect(m1!.audio!.envelope![0]!.at_us).toBe(15 * S);
    // The second piece still meets the first; it would need 15 s, but its file has 12.
    expect(m2!.start_us).toBe(LEAD + 15 * S);
    expect(m2!.out_us).toBe(12 * S);
  });

  it("leaves locked tracks and main video alone", () => {
    const tl = timeline(track("main_video", [clip("v", LEAD, 10 * S)]), track("graphics", [clip("g", LEAD + 4 * S, S)], { locked: true }));
    expect(moveFollowing(tl, FROM, TO, LEAD, {})).toBeNull();
  });

  it("keeps squeezed clips one after another", () => {
    const tl = timeline(track("sfx", [clip("x", LEAD + 9 * S, 3 * S), clip("y", LEAD + 12 * S, S)]));
    // b shrinks to 1 s: the second effect would land inside the first.
    const moved = moveFollowing(tl, FROM, { a: [0, 10 * S], b: [10 * S, 11 * S] }, LEAD, {})!;
    const [x, y] = moved.tracks[0]!.clips;
    expect(y!.start_us).toBe(x!.start_us + 3 * S);
  });
});
