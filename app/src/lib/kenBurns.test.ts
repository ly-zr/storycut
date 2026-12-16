import { describe, expect, it } from "vitest";
import { chooseMotion, ensureMoving, motionRect, type KenBurnsMotion, type MotionContext } from "./kenBurns";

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
    expect(change / a.w, `${motion.pattern} ${w}x${h} step ${i}`).toBeGreaterThan(0.002);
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
