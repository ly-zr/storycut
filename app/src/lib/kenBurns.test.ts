import { describe, expect, it } from "vitest";
import { buildMotion, chooseMotion, eased, ensureMoving, motionRect, MOTION_STRENGTHS, PICKABLE_PATTERNS, seededRandom, type KenBurnsMotion, type MotionContext } from "./kenBurns";

const OUT = 16 / 9;
const SIZES: [number, number][] = [
  [1920, 1080],
  [1600, 1200],
  [1200, 1600],
  [3000, 1000],
  [1500, 1000],
  [1000, 1000],
  [1080, 1920],
];

/** Every tenth of the clip the window moves: no part of a clip stands still. */
function expectAlwaysMoving(motion: KenBurnsMotion, w: number, h: number) {
  const steps = 10;
  for (let i = 0; i < steps; i++) {
    const a = motionRect(motion, i / steps, w, h, OUT);
    const b = motionRect(motion, (i + 1) / steps, w, h, OUT);
    const change = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w));
    // An eased motion starts and stops softly; it still never stands.
    const soft = motion.easing === "ease" && (i === 0 || i === steps - 1);
    expect(change / a.w, `${motion.pattern} ${w}x${h} step ${i}`).toBeGreaterThan(soft ? 0.001 : 0.002);
  }
}

describe("chooseMotion", () => {
  it("never leaves a picture standing still, at any moment of the clip", () => {
    for (const [w, h] of SIZES) {
      for (const lively of [false, true]) {
        const ctx: MotionContext = { previous: null, lastZoom: null, lively };
        for (let i = 0; i < 40; i++) {
          const motion = chooseMotion(`seed:${i}`, 6_000_000, w, h, OUT, ctx);
          expectAlwaysMoving(motion, w, h);
          ctx.previous = motion.pattern;
          if (motion.pattern === "zoom_in" || motion.pattern === "zoom_out") ctx.lastZoom = motion.pattern;
        }
        expectAlwaysMoving(chooseMotion("still", 6_000_000, w, h, OUT, ctx, "static"), w, h);
      }
    }
  });

  it("pans from edge to edge of the reachable range", () => {
    const ctx: MotionContext = { previous: null, lastZoom: null };
    for (let i = 0; i < 60; i++) {
      const m = chooseMotion(`pan:${i}`, 6_000_000, 1920, 1080, OUT, ctx);
      if (m.pattern !== "pan_left" && m.pattern !== "pan_right") continue;
      const start = motionRect(m, 0, 1920, 1080, OUT);
      const end = motionRect(m, 1, 1920, 1080, OUT);
      const [first, last] = m.pattern === "pan_right" ? [start, end] : [end, start];
      expect(first.x).toBeCloseTo(0, 6);
      expect(last.x + last.w).toBeCloseTo(1920, 6);
      return;
    }
    throw new Error("no horizontal pan chosen");
  });
});

describe("buildMotion", () => {
  it("keeps every pattern, strength and easing moving for the whole clip", () => {
    for (const [w, h] of SIZES)
      for (const pattern of PICKABLE_PATTERNS)
        for (const strength of MOTION_STRENGTHS)
          for (const easing of ["linear", "ease"] as const) {
            const m = buildMotion({ pattern, strength, easing }, 7_000_000, w, h, OUT, seededRandom(`${pattern}${w}`));
            expect(m.easing).toBe(easing);
            expectAlwaysMoving(m, w, h);
          }
  });

  it("moves towards a chosen focus point", () => {
    const m = buildMotion({ pattern: "zoom_in", focus: { cx: 0.3, cy: 0.6 } }, 6_000_000, 1920, 1080, OUT);
    expect(m.to).toMatchObject({ cx: 0.3, cy: 0.6 });
    expect(m.focus).toEqual({ cx: 0.3, cy: 0.6 });
  });

  it("moves more when stronger", () => {
    const calm = buildMotion({ pattern: "zoom_in", strength: 0.5 }, 6_000_000, 1920, 1080, OUT);
    const strong = buildMotion({ pattern: "zoom_in", strength: 2 }, 6_000_000, 1920, 1080, OUT);
    expect(strong.to.zoom - 1).toBeGreaterThan((calm.to.zoom - 1) * 3);
  });
});

describe("eased", () => {
  it("starts and ends softly but covers the same way", () => {
    expect(eased("ease", 0)).toBe(0);
    expect(eased("ease", 1)).toBe(1);
    expect(eased("ease", 0.5)).toBeCloseTo(0.5, 9);
    expect(eased("ease", 0.1)).toBeLessThan(0.1);
    expect(eased("linear", 0.1)).toBe(0.1);
  });
});

describe("ensureMoving", () => {
  it("gives a frozen motion a slow push and keeps a moving one", () => {
    const frozen: KenBurnsMotion = {
      type: "ken_burns",
      pattern: "drift",
      from: { zoom: 1.1, cx: 0.4, cy: 0.5 },
      to: { zoom: 1.1, cx: 0.4, cy: 0.5 },
      easing: "linear",
    };
    expect(ensureMoving(frozen).to.zoom).toBeGreaterThan(1.15);
    const moving = { ...frozen, to: { zoom: 1.2, cx: 0.5, cy: 0.5 } };
    expect(ensureMoving(moving)).toBe(moving);
  });
});
