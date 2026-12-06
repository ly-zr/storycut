import { describe, expect, it } from "vitest";
import type { Clip } from "../engine/types";
import { clipEnd, clipsAt, fadeAt, sourceTime } from "./compositor";

const clip = (id: string, start: number, length: number, extra: Partial<Clip> = {}): Clip =>
  ({ id, start_us: start, in_us: 0, out_us: length, speed: 1, fade_in_us: 0, fade_out_us: 0, ...extra }) as Clip;

describe("compositor timing", () => {
  const clips = [clip("a", 0, 6_000_000), clip("b", 5_800_000, 6_000_000), clip("c", 11_800_000, 5_000_000)];

  it("finds the clips on screen, two during a transition", () => {
    expect(clipsAt(clips, 1_000_000).map((c) => c.id)).toEqual(["a"]);
    expect(clipsAt(clips, 5_900_000).map((c) => c.id)).toEqual(["a", "b"]);
    expect(clipsAt(clips, 16_799_999).map((c) => c.id)).toEqual(["c"]);
    expect(clipsAt(clips, clipEnd(clips[2]!))).toEqual([]);
  });

  it("fades in and out over black and maps timeline time to the source", () => {
    const faded = clip("f", 1_000_000, 4_000_000, { fade_in_us: 1_000_000, fade_out_us: 2_000_000 });
    expect(fadeAt(faded, 1_500_000)).toBeCloseTo(0.5);
    expect(fadeAt(faded, 3_000_000)).toBe(1);
    expect(fadeAt(faded, 4_000_000)).toBeCloseTo(0.5);
    expect(sourceTime(clip("v", 2_000_000, 4_000_000, { in_us: 500_000, speed: 2 }), 3_000_000)).toBe(2_500_000);
  });
});
