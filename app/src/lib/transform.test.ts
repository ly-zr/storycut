import { describe, expect, it } from "vitest";
import type { Clip, Timeline } from "../engine/types";
import { setTransform } from "./edit";
import {
  applyAffine,
  clipWindow,
  forwardPlacement,
  inversePlacement,
  isPlacementIdentity,
  normalizeTransform,
  placedCorners,
  wrapDegrees,
} from "./transform";

describe("clip transform", () => {
  it("clamps values and fills in missing ones", () => {
    expect(normalizeTransform(undefined)).toEqual({ scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] });
    const tr = normalizeTransform({ scale: 100, x: -9, rotation: 270, crop: [0.9, -1, 0.2] as unknown as [number, number, number, number] });
    expect(tr).toEqual({ scale: 8, x: -2, y: 0, rotation: -90, crop: [0.45, 0, 0.2, 0] });
    expect(wrapDegrees(-180)).toBe(180);
    expect(wrapDegrees(725)).toBe(5);
  });

  it("places the clip frame and maps the output back into it", () => {
    const tr = normalizeTransform({ scale: 0.5, x: 0.25, y: 0, rotation: 0 });
    expect(isPlacementIdentity(tr)).toBe(false);
    // Half size, centre moved a quarter of the width to the right.
    expect(placedCorners(tr, 1920, 1080)).toEqual([
      [960, 270],
      [1920, 270],
      [1920, 810],
      [960, 810],
    ]);
    const rotated = normalizeTransform({ scale: 1.4, x: -0.1, y: 0.2, rotation: 37 });
    const f = forwardPlacement(rotated, 1920, 1080);
    const inv = inversePlacement(rotated, 1920, 1080);
    for (const [x, y] of [[0, 0], [1920, 1080], [300, 700]] as const) {
      const [px, py] = applyAffine(f, x, y);
      const [qx, qy] = applyAffine(inv, px, py);
      expect(qx).toBeCloseTo(x, 6);
      expect(qy).toBeCloseTo(y, 6);
    }
    // A quarter turn clockwise: the top-left corner goes to the top-right.
    const [tl] = placedCorners(normalizeTransform({ rotation: 90 }), 1600, 900);
    expect(tl![0]).toBeCloseTo(1250);
    expect(tl![1]).toBeCloseTo(-350);
  });

  it("takes the window from the cropped source", () => {
    const clip = { start_us: 0, in_us: 0, out_us: 1_000_000, speed: 1, motion: null, transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0.25, 0, 0, 0] } } as unknown as Clip;
    // 1600×900 without the left quarter: 1200×900 left, the 16:9 window is 1200×675 in its middle.
    const r = clipWindow(clip, 0, { width: 1600, height: 900 }, 16 / 9);
    expect(r.x).toBeCloseTo(400);
    expect(r.y).toBeCloseTo(112.5);
    expect(r.w).toBeCloseTo(1200);
    expect(r.h).toBeCloseTo(675);
  });

  it("is edited on picture tracks only, with clamping", () => {
    const clip = (id: string) => ({ id, start_us: 0, in_us: 0, out_us: 1_000_000, speed: 1, transform: normalizeTransform(null) }) as Clip;
    const timeline = {
      duration_us: 1_000_000,
      markers: [],
      tracks: [
        { id: "v", kind: "main_video", locked: false, clips: [clip("a")] },
        { id: "m", kind: "music", locked: false, clips: [clip("b")] },
      ],
    } as unknown as Timeline;
    const next = setTransform(timeline, new Set(["a", "b"]), (tr) => ({ scale: tr.scale * 20, rotation: 200 }))!;
    expect(next.tracks[0]!.clips[0]!.transform).toMatchObject({ scale: 8, rotation: -160 });
    expect(next.tracks[1]!.clips[0]!.transform.scale).toBe(1);
  });
});
