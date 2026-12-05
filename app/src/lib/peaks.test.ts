import { describe, expect, it } from "vitest";
import { decodePeaks, encodePeaks, mixDown, peakBetween, peaksFromSamples } from "./peaks";

describe("waveform peaks", () => {
  it("matches the engine: one byte per 1/rate second", () => {
    // The same case as engine/tests/test_preview_media.py::test_peaks_from_samples.
    const samples = new Float32Array([...new Array(80).fill(0), ...new Array(80).fill(0.5), ...new Array(40).fill(-1)]);
    expect([...peaksFromSamples(samples, 8000, 100)]).toEqual([0, 128, 255]);
    expect(peaksFromSamples(new Float32Array(0), 8000).length).toBe(0);
  });

  it("round-trips base64 and finds the peak of a range", () => {
    const peaks = new Uint8Array(100_000).map((_, i) => i % 256);
    expect(decodePeaks(encodePeaks(peaks))).toEqual(peaks);
    const small = new Uint8Array([0, 51, 255, 10]);
    expect(peakBetween(small, 100, 0, 20_000)).toBeCloseTo(0.2);
    expect(peakBetween(small, 100, 15_000, 25_000)).toBe(1);
    expect(peakBetween(small, 100, 90_000, 100_000)).toBe(0);
  });

  it("mixes channels down", () => {
    expect([...mixDown([new Float32Array([1, 0]), new Float32Array([0, 1])])]).toEqual([0.5, 0.5]);
  });
});
