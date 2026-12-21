// Small deterministic sound synthesis for the sounds of motion graphics (ADR 0030): noise,
// oscillators, filters and envelopes over Float32Array buffers. Everything is plain arithmetic
// with a seeded generator, so the same cue always gives the same samples (the preview, the web
// export and the file written for the desktop render match).

import { rng } from "../keys";

export const RATE = 48_000;

/** A mono buffer of `seconds`. */
export const buffer = (seconds: number, rate = RATE): Float32Array => new Float32Array(Math.max(1, Math.round(seconds * rate)));

/** White noise in -1..1. */
export function noise(n: number, seed: number): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = r() * 2 - 1;
  return out;
}

/** A value that changes over the buffer: a constant or a function of time (seconds). */
export type Param = number | ((t: number) => number);
const at = (p: Param, t: number): number => (typeof p === "number" ? p : p(t));

/** A sine whose frequency (Hz) may glide; `phase` in cycles. */
export function sine(n: number, freq: Param, rate = RATE, phase = 0): Float32Array {
  const out = new Float32Array(n);
  let ph = phase;
  for (let i = 0; i < n; i++) {
    out[i] = Math.sin(2 * Math.PI * ph);
    ph += at(freq, i / rate) / rate;
  }
  return out;
}

/** A soft harmonic tone: partials 1..count at 1/k (a mellow saw), frequency may glide. */
export function harmonics(n: number, freq: Param, count: number, rate = RATE): Float32Array {
  const out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let k = 1; k <= count; k++) v += Math.sin(2 * Math.PI * ph * k) / k;
    out[i] = v * 0.6;
    ph += at(freq, i / rate) / rate;
  }
  return out;
}

/**
 * RBJ biquad filters with a cutoff (Hz) that may change over time; coefficients are updated
 * every 32 samples.
 */
export function biquad(input: Float32Array, type: "lowpass" | "highpass" | "bandpass", freq: Param, q = 0.707, rate = RATE): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let a1 = 0;
  let a2 = 0;
  for (let i = 0; i < input.length; i++) {
    if (i % 32 === 0) {
      const f = Math.min(rate * 0.45, Math.max(10, at(freq, i / rate)));
      const w = (2 * Math.PI * f) / rate;
      const cos = Math.cos(w);
      const alpha = Math.sin(w) / (2 * q);
      const a0 = 1 + alpha;
      if (type === "lowpass") {
        b0 = (1 - cos) / 2 / a0;
        b1 = (1 - cos) / a0;
        b2 = b0;
      } else if (type === "highpass") {
        b0 = (1 + cos) / 2 / a0;
        b1 = -(1 + cos) / a0;
        b2 = b0;
      } else {
        b0 = alpha / a0;
        b1 = 0;
        b2 = -alpha / a0;
      }
      a1 = (-2 * cos) / a0;
      a2 = (1 - alpha) / a0;
    }
    const x = input[i]!;
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}

/** Multiplies a buffer by an envelope of time (seconds), in place. */
export function shape(buf: Float32Array, env: (t: number) => number, rate = RATE): Float32Array {
  for (let i = 0; i < buf.length; i++) buf[i]! *= env(i / rate);
  return buf;
}

/** An attack–decay envelope: linear rise over `attack` s, then exponential fall (`decay` s to -60 dB). */
export const ad =
  (attack: number, decay: number) =>
  (t: number): number =>
    t < attack ? t / Math.max(1e-6, attack) : Math.exp((-6.9 * (t - attack)) / Math.max(1e-6, decay));

/** Rises over `attack`, holds, falls over `release` to the end at `length` (all seconds). */
export const swell =
  (attack: number, release: number, length: number, curve = 2) =>
  (t: number): number => {
    if (t < attack) return (t / attack) ** curve;
    const left = length - t;
    if (left < release) return Math.max(0, left / release) ** curve;
    return 1;
  };

/** Adds `src` times `gain` into `dst` from sample `offset`. */
export function mixInto(dst: Float32Array, src: Float32Array, offset: number, gain = 1): void {
  const from = Math.max(0, -offset);
  const to = Math.min(src.length, dst.length - offset);
  for (let i = from; i < to; i++) dst[offset + i]! += src[i]! * gain;
}

/** Sum of buffers with gains (the longest sets the length). */
export function sum(...parts: [Float32Array, number][]): Float32Array {
  const out = new Float32Array(Math.max(1, ...parts.map(([b]) => b.length)));
  for (const [b, g] of parts) mixInto(out, b, 0, g);
  return out;
}

/** Scales a buffer so that its peak is `peak` (a silent buffer stays silent). */
export function normalize(buf: Float32Array, peak: number): Float32Array {
  let max = 0;
  for (let i = 0; i < buf.length; i++) max = Math.max(max, Math.abs(buf[i]!));
  if (max < 1e-9) return buf;
  const k = peak / max;
  for (let i = 0; i < buf.length; i++) buf[i]! *= k;
  return buf;
}

/** Short clicks at random places with a rate (per second) and length; for crackle and paper. */
export function crackle(n: number, perSecond: number, seed: number, rate = RATE): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(n);
  const count = Math.round((n / rate) * perSecond);
  for (let k = 0; k < count; k++) {
    const start = Math.floor(r() * n);
    const len = Math.floor(rate * (0.002 + r() * 0.006));
    const amp = 0.3 + r() * 0.7;
    for (let i = 0; i < len && start + i < n; i++) out[start + i]! += (r() * 2 - 1) * amp * (1 - i / len);
  }
  return out;
}

/** A smooth random wobble 0..1 at about `hz` changes a second (for scratching and rustling). */
export function wobble(seed: number, hz: number): (t: number) => number {
  const r = rng(seed);
  const points = Array.from({ length: 512 }, () => r());
  return (t: number) => {
    const x = t * hz;
    const i = Math.floor(x);
    const f = x - i;
    const a = points[i % points.length]!;
    const b = points[(i + 1) % points.length]!;
    return a + (b - a) * (0.5 - Math.cos(Math.PI * f) / 2);
  };
}
