import { describe, expect, it } from "vitest";
import { frameCount, frameTime, PRESETS, safeName } from "./export";
import { wavHeader } from "./wav";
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

describe("stem files", () => {
  it("writes a float WAV header that counts the samples", () => {
    const view = new DataView(wavHeader(48_000, 2, 48_000));
    const text = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
    expect([text(0), text(8), text(12), text(38), text(50)]).toEqual(["RIFF", "WAVE", "fmt ", "fact", "data"]);
    expect(view.getUint16(20, true)).toBe(3); // IEEE float
    expect(view.getUint16(34, true)).toBe(32);
    expect(view.getUint32(54, true)).toBe(48_000 * 2 * 4);
    expect(view.getUint32(4, true)).toBe(58 - 8 + 48_000 * 2 * 4);
  });

  it("offers the desktop presets but the master copy", () => {
    expect(Object.keys(PRESETS)).toEqual(["youtube_1080p", "youtube_1440p", "youtube_4k", "draft_720p"]);
    expect(PRESETS.youtube_4k!.suffix).toBe("_4k");
  });
});
