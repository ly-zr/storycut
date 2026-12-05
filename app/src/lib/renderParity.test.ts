// The render (engine/storycut_engine/render) re-implements the preview's formulas in Python.
// This test writes down what the TypeScript code computes; the engine's tests check the
// Python code against the same file. After changing kenBurns.ts or transitions.ts, update it:
//   UPDATE_RENDER_PARITY=1 npx vitest run src/lib/renderParity.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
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
  return { viewRect: viewCases, motionRect: motionCases, mixAt: mixCases, slideOffsets: slideCases };
}

describe("render parity fixture", () => {
  it("matches what the preview computes", () => {
    const current = build();
    if (process.env.UPDATE_RENDER_PARITY) writeFileSync(FIXTURE, JSON.stringify(current, null, 1) + "\n");
    const saved = JSON.parse(readFileSync(FIXTURE, "utf-8")) as unknown;
    expect(saved).toEqual(JSON.parse(JSON.stringify(current)));
  });
});
