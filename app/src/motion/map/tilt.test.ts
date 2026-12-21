import { describe, expect, it } from "vitest";
import { DESIGN_H, DESIGN_W } from "../scene";
import { tiltPoint, tiltScale, TILT_ZOOM } from "./tilt";

describe("tilted map", () => {
  it("keeps the frame's edges and makes the near rows larger", () => {
    // The top row is shown at its own size, the bottom one TILT_ZOOM times larger.
    expect(tiltPoint(0, 0)).toEqual([0, 0]);
    const [bx, by] = tiltPoint(0, DESIGN_H);
    expect(by).toBeCloseTo(DESIGN_H);
    expect(bx).toBeCloseTo(DESIGN_W / 2 - (DESIGN_W / 2) * TILT_ZOOM);
    expect(tiltScale(DESIGN_H)).toBeCloseTo(TILT_ZOOM);
    // The middle column stays in the middle; the middle of the map moves up (it is further away).
    const [cx, cy] = tiltPoint(DESIGN_W / 2, DESIGN_H / 2);
    expect(cx).toBe(DESIGN_W / 2);
    expect(cy).toBeLessThan(DESIGN_H / 2);
    // Rows keep their order.
    expect(tiltPoint(100, 300)[1]).toBeLessThan(tiltPoint(100, 301)[1]);
  });
});
