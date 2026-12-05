import { describe, expect, it } from "vitest";
import { frameCount, frameTime, safeName } from "./export";
import { integratedLoudness, LoudnessMeter } from "./loudness";

describe("web export", () => {
  it("names files like the desktop export", () => {
    expect(safeName('  Rome: the "Fall"  ')).toBe("Rome the Fall");
    expect(safeName("CON")).toBe("_CON");
    expect(safeName("...")).toBe("video");
  });

  it("counts frames like the desktop export", () => {
    expect(frameCount(1_000_000, 30)).toBe(30);
    expect(frameCount(1_000_001, 30)).toBe(31);
    expect(frameTime(1, 30)).toBe(33_333);
  });
});

describe("loudness", () => {
  const sine = (amplitude: number, seconds: number) => {
    const out = new Float32Array(48_000 * seconds);
    for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 997 * i) / 48_000);
    return out;
  };

  it("measures a full-scale 1 kHz sine in both channels at about 0 LUFS", () => {
    const meter = new LoudnessMeter(48_000);
    const s = sine(1, 5);
    meter.add(s, s);
    expect(integratedLoudness(meter.energies())).toBeCloseTo(0, 0);
  });

  it("follows the level and treats silence as -Infinity", () => {
    const meter = new LoudnessMeter(48_000);
    const s = sine(0.1, 5);
    meter.add(s, s);
    expect(integratedLoudness(meter.energies())).toBeCloseTo(-20, 0);
    const silent = new LoudnessMeter(48_000);
    silent.add(new Float32Array(48_000), new Float32Array(48_000));
    expect(integratedLoudness(silent.energies())).toBe(-Infinity);
  });
});
