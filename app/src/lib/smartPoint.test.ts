import { describe, expect, it } from "vitest";
import { findMainPoint } from "./smartPoint";

function picture(w: number, h: number, paint: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y);
      data.set([r, g, b, 255], (y * w + x) * 4);
    }
  return data;
}

describe("smart point (ADR 0116)", () => {
  it("finds a face-coloured patch on a plain background", () => {
    const data = picture(96, 54, (x, y) => (Math.hypot(x - 70, y - 18) < 7 ? [220, 170, 140] : [60, 70, 90]));
    const p = findMainPoint(data, 96, 54);
    expect(p.cx).toBeCloseTo(70.5 / 96, 1);
    expect(p.cy).toBeCloseTo(18.5 / 54, 1);
  });

  it("finds a detailed object in an empty grey picture", () => {
    const data = picture(96, 54, (x, y) => (x > 15 && x < 30 && y > 30 && y < 45 ? ((x + y) % 2 ? [255, 255, 255] : [0, 0, 0]) : [128, 128, 128]));
    const p = findMainPoint(data, 96, 54);
    expect(p.cx).toBeGreaterThan(0.15);
    expect(p.cx).toBeLessThan(0.35);
    expect(p.cy).toBeGreaterThan(0.55);
  });

  it("keeps the centre of a flat picture", () => {
    expect(findMainPoint(picture(10, 10, () => [90, 90, 90]), 10, 10)).toEqual({ cx: 0.5, cy: 0.5 });
  });
});
