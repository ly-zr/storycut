// The render (engine/storycut_engine/render) re-implements the preview's formulas in Python.
// This test writes down what the TypeScript code computes; the engine's tests check the
// Python code against the same file. After changing kenBurns.ts, transform.ts, filters.ts or
// transitions.ts or ducking.ts, update it:
//   UPDATE_RENDER_PARITY=1 npx vitest run src/lib/renderParity.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyPixel, grainNoise, lookOf, parseCube, PRESETS, sampleLut, type Filter } from "./filters";
import type { Clip, Timeline, Track, Transform } from "../engine/types";
import { motionRect, viewRect, type KenBurnsMotion } from "./kenBurns";
import { clipWindow, forwardPlacement, inversePlacement, normalizeTransform, type Affine } from "./transform";
import { mixAt, slideOffsets, TRANSITION_TYPES } from "./transitions";
import { duckCurve, duckFloor, duckPoints, duckSettings, speechSpans } from "./ducking";
import { envelopeCorners, envelopeCurve } from "./envelope";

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
    { type: "ken_burns", pattern: "diagonal", from: { zoom: 1.2, cx: 0.42, cy: 0.58 }, to: { zoom: 1.2, cx: 0.58, cy: 0.42 }, easing: "ease" },
    { type: "ken_burns", pattern: "pan_zoom", from: { zoom: 1.1, cx: 0.45, cy: 0.5 }, to: { zoom: 1.3, cx: 0.62, cy: 0.5 }, easing: "ease" },
    { type: "ken_burns", pattern: "zoom_out", from: { zoom: 1.2, cx: 0.5, cy: 0.5 }, to: { zoom: 1, cx: 0.5, cy: 0.5 }, easing: "linear", handheld: 1 },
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
    [{ type: "vignette", params: { amount: 0.7, size: 0.15, x: 0.3, y: 0.65 } }],
    [{ type: "area", params: { amount: 0.6, x: 0.4, y: 0.45, w: 0.3, h: 0.5, soft: 0.1 } }],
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
  const affine = (m: Affine) => [m.xx, m.xy, m.x0, m.yx, m.yy, m.y0];
  const transforms: unknown[] = [
    { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    { scale: 0.5, x: 0.25, y: -0.1, rotation: 0, crop: [0, 0, 0, 0] },
    { scale: 1.3, x: 0, y: 0, rotation: 12.5, crop: [0.1, 0.05, 0, 0.2] },
    { scale: 0.8, x: -0.3, y: 0.4, rotation: -90, crop: [0.5, 0, 0.6, -1] },
    { scale: 20, x: 3, y: -3, rotation: 540, crop: [0.2, 0.2, 0.2, 0.2] },
    { scale: "big", rotation: -190 },
    {},
  ];
  const transformCases = transforms.map((input) => {
    const tr = normalizeTransform(input as Partial<Transform>);
    return { input, normalized: tr, inverse: affine(inversePlacement(tr, 1920, 1080)), forward: affine(forwardPlacement(tr, 1920, 1080)) };
  });
  const windowCases = [null, ...motions].flatMap((motion) =>
    transforms.slice(1, 4).flatMap((transform) =>
      [[1600, 1200] as const, [900, 1600] as const].flatMap(([w, h]) =>
        [0, 1_300_000, 2_500_000].map((t) => {
          const clip = { start_us: 0, in_us: 0, out_us: 5_000_000, speed: 1, motion, transform } as unknown as Clip;
          return { motion, transform, t, args: [w, h, 16 / 9], rect: rect(clipWindow(clip, t, { width: w, height: h }, 16 / 9)) };
        }),
      ),
    ),
  );
  const voice = (start: number, length: number, speed = 1) => ({ start_us: start, in_us: 0, out_us: Math.round(length * speed), speed });
  const voiceClips = [voice(100_000, 2_000_000), voice(2_900_000, 1_000_000), voice(4_000_000, 500_000, 1.25), voice(7_000_000, 3_000_000), voice(9_500_000, 400_000)];
  const spans = speechSpans({ duration_us: 0, markers: [], tracks: [{ kind: "voice", muted: false, clips: voiceClips }] } as unknown as Timeline);
  const duckTracks: unknown[] = [
    { kind: "music", params: {} },
    { kind: "sfx", params: {} },
    { kind: "voice", params: {} },
    { kind: "music", params: { duck: { on: false, depth_db: 12 } } },
    { kind: "music", params: { duck: { depth_db: 99 } } },
    { kind: "music", params: { duck: { depth_db: "x" } } },
  ];
  const corners = duckPoints(spans);
  const ducking = {
    voice: voiceClips,
    spans,
    points: corners,
    settings: duckTracks.map((track) => {
      const s = duckSettings(track as Track);
      return { track, on: s.on, depth_db: s.depthDb, floor: duckFloor(s) };
    }),
    curve: { floor: 0.2, start: 25, length: 600, rate: 50, gain: Array.from(duckCurve(corners, 0.2, 25, 600, 50) ?? []) },
  };
  const envelopePoints = [
    { at_us: 3_000_000, gain_db: -6 },
    { at_us: 1_000_000, gain_db: 0 },
    { at_us: 5_000_000, gain_db: -70 },
    { at_us: 5_000_000, gain_db: 6 },
    { at_us: 8_000_000, gain_db: -60 },
    { at_us: 9_000_000, gain_db: 20 },
  ];
  const envelopeCorners_ = envelopeCorners(envelopePoints, 500_000, 1.25);
  const envelope = {
    points: envelopePoints,
    in_us: 500_000,
    speed: 1.25,
    corners: envelopeCorners_,
    curve: { length: 500, rate: 50, gain: Array.from(envelopeCurve(envelopeCorners_, 500, 50) ?? []) },
  };
  return {
    ducking,
    envelope,
    transform: { cases: transformCases, windows: windowCases },
    viewRect: viewCases,
    motionRect: motionCases,
    mixAt: mixCases,
    slideOffsets: slideCases,
    filters: { cube, lut: lutCases, pixels: filterCases, grain: grainCases },
  };
}

/** Numbers rounded to 12 significant digits: `10 ** x` differs in the last bit between Windows and Linux. */
function rounded(value: unknown): unknown {
  if (typeof value === "number") return Number.isFinite(value) ? Number(value.toPrecision(12)) : value;
  if (Array.isArray(value)) return value.map(rounded);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rounded(v)]));
  return value;
}

describe("render parity fixture", () => {
  it("matches what the preview computes", () => {
    const current = build();
    if (process.env.UPDATE_RENDER_PARITY) writeFileSync(FIXTURE, JSON.stringify(current, null, 1) + "\n");
    const saved = JSON.parse(readFileSync(FIXTURE, "utf-8")) as unknown;
    expect(rounded(saved)).toEqual(rounded(JSON.parse(JSON.stringify(current))));
  });
});
