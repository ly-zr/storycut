// The render (engine/storycut_engine/render) re-implements the preview's formulas in Python.
// This test writes down what the TypeScript code computes; the engine's tests check the
// Python code against the same file. After changing kenBurns.ts, filters.ts or transitions.ts, update it:
//   UPDATE_RENDER_PARITY=1 npx vitest run src/lib/renderParity.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyPixel, grainNoise, lookOf, parseCube, PRESETS, sampleLut, type Filter } from "./filters";
import { motionRect, viewRect, type KenBurnsMotion } from "./kenBurns";
import { mixAt, slideOffsets, TRANSITION_TYPES } from "./transitions";

const FIXTURE = new URL("../../../engine/tests/fixtures/render_parity.json", import.meta.url);
const rect = (r: { x: number; y: number; w: number; h: number }) => [r.x, r.y, r.w, r.h];

function build() {
  const sources: [number, number][] = [
    [1600, 1200],
    [4000, 1000],
    [900, 1600],
    [1920, 1080],
  ];
  const views = [
    { zoom: 1, cx: 0.5, cy: 0.5 },
    { zoom: 1.2, cx: 0.38, cy: 0.4 },
    { zoom: 1.15, cx: 0, cy: 1 },
    { zoom: 0.8, cx: 0.62, cy: 0.55 },
  ];
  const viewCases = sources.flatMap(([w, h]) =>
    views.map((view) => ({ view, args: [w, h, 16 / 9], rect: rect(viewRect(view, w, h, 16 / 9)) })),
  );
  const motions: KenBurnsMotion[] = [
    { type: "ken_burns", pattern: "zoom_in", from: { zoom: 1, cx: 0.5, cy: 0.5 }, to: { zoom: 1.18, cx: 0.42, cy: 0.55 }, easing: "linear" },
    { type: "ken_burns", pattern: "pan_left", from: { zoom: 1, cx: 1, cy: 0.52 }, to: { zoom: 1, cx: 0, cy: 0.52 }, easing: "linear" },
    { type: "ken_burns", pattern: "pan_up", from: { zoom: 1, cx: 0.5, cy: 0.75 }, to: { zoom: 1, cx: 0.5, cy: 0.25 }, easing: "linear" },
  ];
  const motionCases = motions.flatMap((motion) =>
    sources.flatMap(([w, h]) =>
      [0, 0.25, 0.5, 1, 1.2].map((t) => ({ motion, t, args: [w, h, 16 / 9], rect: rect(motionRect(motion, t, w, h, 16 / 9)) })),
    ),
  );
  const [W, H] = [1920, 1080];
  const points: [number, number][] = [
    [0, 0],
    [480, 270],
    [959, 539],
    [1500, 900],
    [1919, 1079],
  ];
  const mixCases = TRANSITION_TYPES.filter((t) => !t.startsWith("slide")).flatMap((type) =>
    [0, 0.1, 0.35, 0.5, 0.8, 1].flatMap((t) =>
      points.map(([x, y]) => {
        const m = mixAt(type, t, x, y, W, H);
        return { type, t, x, y, size: [W, H], mix: [m.a, m.b, m.c] };
      }),
    ),
  );
  const slideCases = (["slideleft", "slideright"] as const).flatMap((type) =>
    [0, 0.3, 1].map((t) => {
      const o = slideOffsets(type, t);
      return { type, t, offsets: [o.a, o.b] };
    }),
  );
  // A 5×5×5 LUT that is not linear (so interpolation shows) with a domain other than 0..1.
  const lines = ["TITLE \"parity\"", "LUT_3D_SIZE 5", "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1.2"];
  for (let b = 0; b < 5; b++)
    for (let g = 0; g < 5; g++)
      for (let r = 0; r < 5; r++) {
        const [R, G, B] = [r / 4, g / 4, b / 4];
        lines.push([R * R, 0.2 + 0.6 * G * B, 1 - 0.8 * B + 0.1 * R].map((v) => v.toFixed(6)).join(" "));
      }
  const cube = lines.map((line) => `${line}\n`).join("");
  const lut = parseCube(cube);
  const colours: [number, number, number][] = [
    [0, 0, 0],
    [1, 1, 1],
    [0.5, 0.5, 0.5],
    [0.9, 0.3, 0.1],
    [0.12, 0.64, 0.83],
  ];
  const lutCases = colours.map((c) => ({ rgb: c, out: sampleLut(lut, ...c) }));
  const stacks: Filter[][] = [
    [],
    [{ type: "eq", params: { brightness: 0.1, contrast: 1.3, saturation: 0.4, gamma: 1.4 } }],
    [{ type: "color", params: { temperature: 0.6, tint: -0.4 } }],
    [{ type: "vignette", params: { amount: 0.8, size: 0.3 } }],
    [{ type: "grain", params: { amount: 1 } }],
    [{ type: "lut", params: { path: "luts/parity.cube", intensity: 0.7 } }],
    [{ type: "lut", params: { path: "luts/parity.cube" } }, { type: "eq", params: { contrast: 5, saturation: -1 } }],
    ...Object.values(PRESETS),
  ];
  const [FW, FH] = [640, 360];
  const pixels: [number, number][] = [
    [0, 0],
    [320, 180],
    [100, 300],
    [639, 359],
  ];
  const filterCases = stacks.flatMap((filters) =>
    colours.flatMap((rgb, i) =>
      pixels.map(([x, y], j) => {
        const frame = i * 7 + j;
        return { filters, rgb, x, y, size: [FW, FH], frame, out: applyPixel(lookOf(filters), lut, rgb, x, y, FW, FH, frame) };
      }),
    ),
  );
  const grainCases = [
    [0, 0, 0],
    [1, 0, 0],
    [1919, 1079, 86399],
    [37, 512, 12],
  ].map(([x, y, f]) => ({ x, y, frame: f, noise: grainNoise(x!, y!, f!) }));
  return {
    viewRect: viewCases,
    motionRect: motionCases,
    mixAt: mixCases,
    slideOffsets: slideCases,
    filters: { cube, lut: lutCases, pixels: filterCases, grain: grainCases },
  };
}

describe("render parity fixture", () => {
  it("matches what the preview computes", () => {
    const current = build();
    if (process.env.UPDATE_RENDER_PARITY) writeFileSync(FIXTURE, JSON.stringify(current, null, 1) + "\n");
    const saved = JSON.parse(readFileSync(FIXTURE, "utf-8")) as unknown;
    expect(saved).toEqual(JSON.parse(JSON.stringify(current)));
  });
});
