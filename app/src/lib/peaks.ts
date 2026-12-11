// Audio waveforms for the timeline: one byte (0..255) of peak level per 1/rate second.
// peaksFromSamples is the twin of engine/storycut_engine/render/preview_media.py.

export const PEAKS_PER_SECOND = 100;

/** Peaks of mono samples (-1..1): the maximum magnitude of every 1/rate second. */
export function peaksFromSamples(samples: Float32Array, sampleRate: number, rate = PEAKS_PER_SECOND): Uint8Array<ArrayBuffer> {
  if (!samples.length || sampleRate <= 0) return new Uint8Array(0);
  const count = Math.ceil((samples.length * rate) / sampleRate);
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const start = Math.floor((i * sampleRate) / rate);
    const end = i === count - 1 ? samples.length : Math.floor(((i + 1) * sampleRate) / rate);
    let peak = 0;
    for (let j = start; j < end; j++) {
      const v = Math.abs(samples[j]!);
      if (v > peak) peak = v;
    }
    out[i] = Math.min(255, Math.max(0, Math.round(peak * 255)));
  }
  return out;
}

/** Mixes channels down to one (average), as the engine does. */
export function mixDown(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const length = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(length);
  for (const channel of channels) for (let i = 0; i < length; i++) out[i]! += channel[i]! / channels.length;
  return out;
}

export function decodePeaks(base64: string): Uint8Array {
  const text = atob(base64);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

export function encodePeaks(peaks: Uint8Array): string {
  let text = "";
  for (let i = 0; i < peaks.length; i += 0x8000) text += String.fromCharCode(...peaks.subarray(i, i + 0x8000));
  return btoa(text);
}

/** The highest peak between two source times (µs), as 0..1; 0 outside the audio. */
export function peakBetween(peaks: Uint8Array, rate: number, fromUs: number, toUs: number): number {
  const first = Math.max(0, Math.floor((fromUs * rate) / 1e6));
  const last = Math.min(peaks.length, Math.max(first + 1, Math.ceil((toUs * rate) / 1e6)));
  let peak = 0;
  for (let i = first; i < last; i++) if (peaks[i]! > peak) peak = peaks[i]!;
  return peak / 255;
}
