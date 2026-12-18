import { describe, expect, it } from "vitest";
import type { Clip, Timeline, Track } from "../engine/types";
import { duckRamp } from "./audioMixer";
import type { MixItem } from "./audioMix";
import { ATTACK_US, BRIDGE_US, duckAmount, duckCurve, duckFloor, duckGain, duckPoints, duckSettings, RELEASE_US, speechSpans } from "./ducking";

const clip = (id: string, start: number, length: number): Clip => ({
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
});

const track = (kind: Track["kind"], clips: Clip[], extra: Partial<Track> = {}): Track => ({
  id: kind,
  kind,
  name: "",
  muted: false,
  locked: false,
  hidden: false,
  volume_db: 0,
  clips,
  ...extra,
});

const timeline = (tracks: Track[]): Timeline => ({ duration_us: 60_000_000, tracks, markers: [] });

describe("speech spans", () => {
  it("joins voice clips across short pauses and keeps long pauses", () => {
    const spans = speechSpans(
      timeline([
        track("voice", [clip("a", 1_000_000, 2_000_000), clip("b", 3_500_000, 1_000_000), clip("c", 4_500_000 + BRIDGE_US, 1_000_000)]),
        track("music", [clip("m", 0, 30_000_000)]),
      ]),
    );
    expect(spans).toEqual([
      [1_000_000, 4_500_000],
      [4_500_000 + BRIDGE_US, 5_500_000 + BRIDGE_US],
    ]);
  });

  it("ignores a muted voice track", () => {
    expect(speechSpans(timeline([track("voice", [clip("a", 0, 1_000_000)], { muted: true })]))).toEqual([]);
  });
});

describe("ducking curve", () => {
  const points = duckPoints([[2_000_000, 5_000_000]]);

  it("goes down before the voice and comes back after it", () => {
    expect(duckAmount(points, 0)).toBe(0);
    expect(duckAmount(points, 2_000_000 - ATTACK_US)).toBe(0);
    expect(duckAmount(points, 2_000_000 - ATTACK_US / 2)).toBeCloseTo(0.5, 6);
    expect(duckAmount(points, 3_000_000)).toBe(1);
    expect(duckAmount(points, 5_000_000 + RELEASE_US / 4)).toBeCloseTo(0.75, 6);
    expect(duckAmount(points, 9_000_000)).toBe(0);
  });

  it("starts part-way down when the voice starts right at the beginning", () => {
    const early = duckPoints([[100_000, 1_000_000]]);
    expect(early[0]).toEqual({ at: 0, amount: 1 - 100_000 / ATTACK_US });
    expect(duckAmount(early, 0)).toBeCloseTo(0.6, 6);
  });

  it("gives the gain between 1 and the track's floor", () => {
    const floor = duckFloor({ on: true, depthDb: 20 });
    expect(floor).toBeCloseTo(0.1, 6);
    expect(duckGain(points, floor, 3_000_000)).toBeCloseTo(0.1, 6);
    expect(duckGain(points, floor, 0)).toBe(1);
    expect(duckFloor({ on: false, depthDb: 20 })).toBe(1);
  });

  it("samples the same curve for the export", () => {
    const rate = 1000;
    const curve = duckCurve(points, 0.1, 0, 10_000, rate)!;
    for (const at of [0, 1_800_000, 1_875_000, 3_000_000, 5_400_000, 9_000_000]) {
      expect(curve[(at * rate) / 1e6]).toBeCloseTo(duckGain(points, 0.1, at), 5);
    }
    expect(duckCurve(points, 1, 0, 100, rate)).toBeNull();
    expect(duckCurve(points, 0.1, 0, 100, rate)).toBeNull(); // the first 0.1 s do not duck
  });

  it("gives the preview the corners inside a clip", () => {
    const item = { startUs: 1_000_000, lengthUs: 6_000_000, duck: 0.1 } as MixItem;
    const ramp = duckRamp(item, points, 1_000_000);
    expect(ramp.map((p) => p.at)).toEqual([1_000_000, 2_000_000 - ATTACK_US, 2_000_000, 5_000_000, 5_000_000 + RELEASE_US, 7_000_000]);
    expect(ramp[3]!.gain).toBeCloseTo(0.1, 6);
    expect(ramp[ramp.length - 1]!.gain).toBe(1);
  });
});

describe("track settings", () => {
  it("defaults by track and clamps the depth", () => {
    expect(duckSettings(track("music", []))).toEqual({ on: true, depthDb: 15 });
    expect(duckSettings(track("sfx", []))).toEqual({ on: true, depthDb: 8 });
    expect(duckSettings(track("voice", [])).on).toBe(false);
    expect(duckSettings(track("music", [], { params: { duck: { on: false, depth_db: 99 } } }))).toEqual({ on: false, depthDb: 30 });
  });
});
