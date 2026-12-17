import { describe, expect, it } from "vitest";
import { tween } from "../keys";
import type { Layer } from "../scene";
import { layerCue } from "./cues";
import { RATE } from "./dsp";
import { LASTING, PROP_SOUNDS, propSound } from "./props";
import { renderCues } from "./sound";

describe("prop sounds", () => {
  it("every prop sounds, finite and within full scale", () => {
    for (const kind of PROP_SOUNDS) {
      const buf = propSound(kind, 7, 1.5);
      expect(buf.length).toBeGreaterThan(RATE * 0.05);
      let peak = 0;
      for (const x of buf) {
        expect(Number.isFinite(x)).toBe(true);
        peak = Math.max(peak, Math.abs(x));
      }
      expect(peak).toBeGreaterThan(0.1);
      expect(peak).toBeLessThanOrEqual(1.0001);
    }
  });

  it("a lasting prop follows the layer's motion or soundFor", () => {
    const pen: Layer = { sound: "pen", props: { opacity: tween(0.9, 1, 0, 1, "linear"), write: tween(1, 4, 0, 1, "linear") }, draw: () => {} };
    const cue = layerCue(pen, false)!;
    expect(cue).toMatchObject({ kind: "pen", t: 1, dur: 3 });
    const typed: Layer = { sound: "type", soundFor: 2, props: { opacity: tween(0.5, 0.6, 0, 1, "linear") }, draw: () => {} };
    expect(layerCue(typed, false)).toMatchObject({ kind: "type", t: 0.5, dur: 2 });
    expect(LASTING.has("stamp")).toBe(false);
  });

  it("is the same in every theme", () => {
    const cues = [{ t: 0.2, kind: "stamp" as const, dur: 0, gain: 0.8 }];
    expect(renderCues(cues, "cinematic", 1_000_000)).toEqual(renderCues(cues, "staff", 1_000_000));
  });
});
