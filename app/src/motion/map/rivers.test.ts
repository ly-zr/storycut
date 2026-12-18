import { describe, expect, it } from "vitest";
import { countryFrame, isAreaRef, isRiverRef, riverIn, type Level } from "./data";

function level(): Level {
  // One river of two arcs: (0,0) → (10,0) → (10,10); a 20-unit course.
  const arcs = [new Float64Array([0, 0, 10, 0]), new Float64Array([10, 0, 10, 10])];
  const arcBounds = [
    { x0: 0, y0: 0, x1: 10, y1: 0 },
    { x0: 10, y0: 0, x1: 10, y1: 10 },
  ];
  return {
    arcs,
    arcBounds,
    arcUse: new Uint8Array(2),
    countries: new Map(),
    lakes: [],
    rivers: [{ arcs: [0, 1], bounds: { x0: 0, y0: 0, x1: 10, y1: 10 }, id: "r3" }],
  };
}

describe("rivers on maps", () => {
  it("tells rivers from areas", () => {
    expect(isRiverRef("r3")).toBe(true);
    expect(isRiverRef("a3")).toBe(false);
    expect(isAreaRef("r3")).toBe(true);
  });

  it("frames a river by its course", () => {
    expect(countryFrame(level(), "r3")).toEqual({ x0: 0, y0: 0, x1: 10, y1: 10 });
    expect(countryFrame(level(), "r4")).toBeNull();
  });

  it("draws a river from its source up to a share of its length", () => {
    const calls: number[][] = [];
    const original = globalThis.Path2D;
    class Recorder {
      moveTo(x: number, y: number) {
        calls.push([x, y]);
      }
      lineTo(x: number, y: number) {
        calls.push([x, y]);
      }
      addPath() {}
    }
    (globalThis as { Path2D?: unknown }).Path2D = Recorder;
    try {
      riverIn(level(), "r3", { x0: -5, y0: -5, x1: 15, y1: 15 }, 0.75);
    } finally {
      (globalThis as { Path2D?: unknown }).Path2D = original;
    }
    expect(calls).toEqual([
      [0, 0],
      [10, 0],
      [10, 5],
    ]);
  });
});
