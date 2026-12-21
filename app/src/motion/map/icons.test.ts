import { describe, expect, it } from "vitest";
import { parsePlaceLine } from "./data";
import { splitIcon } from "./icons";
import { flyOver, flyTimes } from "../templates/maps";

describe("map signs and fly-overs (ADR 0090)", () => {
  it("reads a sign in brackets before a place, in any content language", () => {
    expect(parsePlaceLine("[battle] Waterloo")).toEqual({ label: "Waterloo", query: "Waterloo", icon: "battle" });
    expect(parsePlaceLine("[Крепость] Измаил — Измаил")).toEqual({ label: "Измаил", query: "Измаил", icon: "fort" });
    expect(splitIcon("[hafen] Hamburg").icon).toBe("port");
    // An unknown word stays part of the name.
    expect(parsePlaceLine("[x] Paris")).toEqual({ label: "[x] Paris", query: "[x] Paris" });
  });

  it("flies to each place by its time and back to the whole map", () => {
    const whole = { x: 10, y: -50, w: 60 };
    const at: [number, number][] = [
      [0, -50],
      [30, -55],
    ];
    const arrive = flyTimes([undefined, undefined], 8);
    expect(arrive[0]).toBeLessThan(arrive[1]!);
    const cam = flyOver(whole, at, arrive, 8);
    expect(cam(arrive[0]!).x).toBeCloseTo(0);
    expect(cam(arrive[1]!).x).toBeCloseTo(30);
    expect(cam(arrive[1]!).w).toBeLessThan(whole.w);
    expect(cam(8).w).toBeCloseTo(whole.w);
    // Spoken times are kept.
    expect(flyTimes([1, 4], 8)).toEqual([1, 4]);
  });
});
