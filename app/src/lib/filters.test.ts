import { describe, expect, it } from "vitest";
import {
  applyPixel,
  applyPreset,
  applyToImageData,
  isIdentity,
  lookOf,
  LutCache,
  lutFileName,
  lutPaths,
  normalizeFilters,
  paramOf,
  parseCube,
  presetOf,
  PRESETS,
  sampleLut,
  withParam,
} from "./filters";

const identityCube = (n: number) => {
  const lines = [`LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) lines.push(`${r / (n - 1)} ${g / (n - 1)} ${b / (n - 1)}`);
  return lines.join("\n");
};

describe("filters", () => {
  it("fills defaults, clamps values and ignores unknown types", () => {
    const look = lookOf([
      { type: "eq", params: { contrast: 9, saturation: "x" } },
      { type: "sharpen", params: { amount: 1 } },
    ]);
    expect(look.eq).toEqual({ brightness: 0, contrast: 2, saturation: 1, gamma: 1 });
    expect(look.lut).toBeNull();
    expect(isIdentity(lookOf([]))).toBe(true);
    expect(isIdentity(look)).toBe(false);
  });

  it("keeps filters in the fixed order and drops the ones that change nothing", () => {
    let fs = withParam([], "grain", "amount", 0.3);
    fs = withParam(fs, "eq", "contrast", 1.2);
    expect(fs.map((f) => f.type)).toEqual(["eq", "grain"]);
    expect(paramOf(fs, "eq", "contrast")).toBe(1.2);
    fs = withParam(fs, "eq", "contrast", null);
    expect(fs.map((f) => f.type)).toEqual(["grain"]);
    expect(normalizeFilters([{ type: "vignette", params: { amount: 0 } }])).toEqual([]);
  });

  it("applies presets over the colour filters and keeps the LUT", () => {
    const withLut = withParam([], "lut", "path", "luts/a.cube");
    const archive = applyPreset(withLut, "archive");
    expect(presetOf(archive)).toBe("archive");
    expect(lutPaths([{ filters: archive } as never])).toEqual(["luts/a.cube"]);
    expect(applyPreset(archive, null)).toEqual(withLut);
    for (const id of Object.keys(PRESETS)) expect(presetOf(PRESETS[id as keyof typeof PRESETS])).toBe(id);
  });

  it("reads .cube files and interpolates between entries", () => {
    const lut = parseCube(`# comment\nTITLE "id"\n${identityCube(3)}\n`);
    expect(lut.size).toBe(3);
    const [r, g, b] = sampleLut(lut, 0.3, 0.71, 1);
    expect(r).toBeCloseTo(0.3, 6);
    expect(g).toBeCloseTo(0.71, 6);
    expect(b).toBeCloseTo(1, 6);
    expect(() => parseCube("LUT_1D_SIZE 4\n0 0 0")).toThrow(/1D/);
    expect(() => parseCube("LUT_3D_SIZE 2\n0 0 0")).toThrow(/expected 8/);
    expect(() => parseCube("0 0 0")).toThrow(/LUT_3D_SIZE/);
  });

  it("changes pixels only where a filter does something", () => {
    const look = lookOf([{ type: "eq", params: { saturation: 0 } }]);
    const [r, g, b] = applyPixel(look, null, [1, 0, 0], 0, 0, 10, 10, 0);
    expect(r).toBeCloseTo(0.2126, 6);
    expect(g).toBeCloseTo(r, 9);
    expect(b).toBeCloseTo(r, 9);
    // The vignette leaves the centre alone and darkens the corner.
    const vignette = lookOf([{ type: "vignette", params: { amount: 1, size: 0.2 } }]);
    expect(applyPixel(vignette, null, [1, 1, 1], 5, 5, 10, 10, 0)).toEqual([1, 1, 1]);
    expect(applyPixel(vignette, null, [1, 1, 1], 0, 0, 10, 10, 0)[0]).toBeLessThan(0.1);
  });

  it("applies the look and the fade to image data", () => {
    const data = new Uint8ClampedArray([200, 100, 50, 255, 10, 20, 30, 255]);
    applyToImageData(data, 2, 1, lookOf([{ type: "eq", params: { brightness: 0.1 } }]), null, 0, 0.5);
    expect(Array.from(data)).toEqual([113, 63, 38, 255, 18, 23, 28, 255]);
  });

  it("makes LUT file names safe and free", () => {
    expect(lutFileName("C:\\looks\\Teal & Orange.cube", new Set())).toBe("Teal___Orange.cube");
    expect(lutFileName("film.CUBE", new Set(["film.cube", "film-2.cube"]))).toBe("film-3.cube");
    expect(lutFileName("...", new Set())).toBe("lut.cube");
  });

  it("loads each LUT once and reports broken files", async () => {
    let reads = 0;
    const cache = new LutCache(async (path) => {
      reads++;
      return new Blob([path.includes("bad") ? "nope" : identityCube(2)]);
    });
    await cache.preload(["luts/a.cube", "luts/bad.cube"]);
    expect(cache.get("luts/a.cube")?.size).toBe(2);
    expect(cache.get("luts/bad.cube")).toBeNull();
    expect(cache.error("luts/bad.cube")).toMatch(/LUT_3D_SIZE/);
    expect(reads).toBe(2);
  });
});
