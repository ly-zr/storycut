import { describe, expect, it } from "vitest";
import { bestIndex, COVER_H, COVER_W, coverCrop, coverText, frameScore, frameStats } from "./cover";

/** An RGBA picture w×h from a function of the pixel. */
function picture(w: number, h: number, at: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = at(x, y);
      out.set([r, g, b, 255], (y * w + x) * 4);
    }
  return out;
}

describe("Short cover (ADR 0089)", () => {
  it("measures sharpness, colour and brightness", () => {
    const flat = frameStats(picture(20, 20, () => [120, 120, 120]), 20, 20);
    expect(flat.sharpness).toBe(0);
    expect(flat.colorfulness).toBe(0);
    expect(flat.luminance).toBeCloseTo(120 / 255, 2);
    const checker = frameStats(picture(20, 20, (x, y) => ((x + y) % 2 ? [240, 240, 240] : [20, 20, 20])), 20, 20);
    expect(checker.sharpness).toBeGreaterThan(0.5);
    const colours = frameStats(picture(20, 20, (x) => (x < 10 ? [230, 40, 40] : [30, 90, 200])), 20, 20);
    expect(colours.colorfulness).toBeGreaterThan(0.2);
  });

  it("prefers a sharp, colourful, well exposed frame, and the earlier one on a tie", () => {
    const sharp = { luminance: 0.45, sharpness: 0.12, colorfulness: 0.35 };
    const dark = { luminance: 0.05, sharpness: 0.12, colorfulness: 0.35 };
    const blurry = { luminance: 0.45, sharpness: 0.01, colorfulness: 0.35 };
    expect(frameScore(sharp, 3, 4)).toBeGreaterThan(frameScore(dark, 0, 4));
    expect(frameScore(sharp, 3, 4)).toBeGreaterThan(frameScore(blurry, 0, 4));
    expect(frameScore(sharp, 0, 4)).toBeGreaterThan(frameScore(sharp, 3, 4));
    expect(bestIndex([0.2, null, 0.5, 0.5])).toBe(2);
    expect(bestIndex([null])).toBe(-1);
  });

  it("cuts a picture to the tall cover around its middle and shortens the title", () => {
    const wide = coverCrop(1920, 1080);
    expect(wide.sh).toBe(1080);
    expect(wide.sw / wide.sh).toBeCloseTo(COVER_W / COVER_H);
    expect(wide.sx).toBeCloseTo((1920 - wide.sw) / 2);
    const tall = coverCrop(1000, 3000);
    expect(tall.sw).toBe(1000);
    expect(tall.sy).toBeCloseTo((3000 - tall.sh) / 2);
    expect(coverText("  one two three four five six seven eight nine ")).toBe("one two three four five six seven");
  });
});
