// Sound sets of the six themes (docs/motion-design.md#звук-моушен-графики, ADR 0030). Every theme
// voices the same five moments of a graphic in its own way, as it draws every element in its
// own shape: an element appears, a line is drawn, something lands, a full-frame graphic opens,
// the graphic leaves. All sounds are synthesized here (no samples, no licences to track).

import type { CueKind } from "../scene";
import type { ThemeId } from "../types";
import { ad, biquad, buffer, crackle, harmonics, mixInto, noise, normalize, RATE, shape, sine, sum, swell, wobble } from "./dsp";

export type { CueKind };

export interface SoundSet {
  /** An element comes in. */
  appear(seed: number): Float32Array;
  /** A line, arrow or route is drawn for `seconds`. */
  draw(seed: number, seconds: number): Float32Array;
  /** Something lands: a stamp, a marker, a blow. */
  hit(seed: number): Float32Array;
  /** A full-frame graphic (a map, a chapter title) opens. */
  swell(seed: number): Float32Array;
  /** The graphic leaves. */
  out(seed: number): Float32Array;
}

/** A pitch factor near 1 that differs a little between cues, so repeats do not sound mechanical. */
export const detune = (seed: number, spread: number): number => 1 + (((seed * 7919) % 101) / 100 - 0.5) * 2 * spread;

const fadeTail = (buf: Float32Array, seconds = 0.04): Float32Array => {
  const n = Math.min(buf.length, Math.round(seconds * RATE));
  for (let i = 0; i < n; i++) buf[buf.length - 1 - i]! *= i / n;
  return buf;
};

const done = (buf: Float32Array): Float32Array => fadeTail(normalize(buf, 1));

/** A band of noise whose centre glides from f0 to f1 over the buffer. */
const sweep = (seconds: number, seed: number, f0: number, f1: number, q: number): Float32Array => {
  const n = buffer(seconds).length;
  return biquad(noise(n, seed), "bandpass", (t) => f0 * (f1 / f0) ** Math.min(1, t / seconds), q);
};

// -- Cinematic: low soft blows, gentle whooshes, swells --------------------------------------

const cinematic: SoundSet = {
  appear(seed) {
    const d = 0.55;
    const air = shape(sweep(d, seed, 350, 1500 * detune(seed, 0.08), 0.9), swell(0.22, 0.3, d));
    const sub = shape(sine(buffer(0.35).length, (t) => 62 - 20 * t), ad(0.01, 0.3));
    return done(sum([air, 1], [sub, 0.35]));
  },
  draw(seed, seconds) {
    const d = Math.max(0.5, seconds + 0.3);
    const air = shape(sweep(d, seed, 260, 1100, 0.7), swell(0.18, 0.35, d, 1.5));
    const glow = shape(sine(buffer(d).length, (t) => 440 + 120 * (t / d)), swell(0.3, 0.4, d));
    return done(sum([air, 1], [glow, 0.08]));
  },
  hit(seed) {
    const boom = shape(sine(buffer(1.4).length, (t) => 64 * detune(seed, 0.05) * (0.6 + 0.4 * Math.exp(-t * 6))), ad(0.004, 1.2));
    const knock = shape(biquad(noise(buffer(0.12).length, seed), "lowpass", 900), ad(0.001, 0.08));
    return done(sum([boom, 1], [knock, 0.35]));
  },
  swell(seed) {
    const d = 2.2;
    const drone = shape(sine(buffer(d).length, 46), swell(0.7, 1.3, d));
    const wash = shape(sweep(d, seed, 180, 900, 0.6), swell(0.9, 1.1, d));
    return done(sum([drone, 0.8], [wash, 0.6]));
  },
  out(seed) {
    const d = 0.5;
    return done(shape(sweep(d, seed, 1400, 380, 0.9), swell(0.12, 0.34, d)));
  },
};

// -- Staff map: pen, paper, typewriter, stamp ---------------------------------------------------

const staff: SoundSet = {
  appear(seed) {
    // A typewriter key: the click, the body of the type bar, a little thud.
    const click = shape(biquad(noise(buffer(0.02).length, seed), "highpass", 3500), ad(0.0005, 0.006));
    const bar = shape(biquad(noise(buffer(0.06).length, seed + 1), "bandpass", 1800 * detune(seed, 0.06), 4), ad(0.001, 0.03));
    const thud = shape(sine(buffer(0.08).length, 170), ad(0.001, 0.05));
    return done(sum([click, 0.7], [bar, 1], [thud, 0.4]));
  },
  draw(seed, seconds) {
    // A pen on paper: bright noise in strokes.
    const d = Math.max(0.3, seconds);
    const n = buffer(d).length;
    const strokes = wobble(seed, 22);
    const scratch = biquad(biquad(noise(n, seed), "highpass", 2200), "lowpass", 7000);
    return done(shape(scratch, (t) => (0.25 + 0.75 * strokes(t) ** 2) * swell(0.05, 0.12, d, 1)(t)));
  },
  hit(seed) {
    // A rubber stamp: a dull blow and the slap of paper.
    const blow = shape(sine(buffer(0.18).length, (t) => 95 - 40 * t), ad(0.002, 0.12));
    const slap = shape(biquad(noise(buffer(0.1).length, seed), "lowpass", 3200), ad(0.001, 0.05));
    return done(sum([blow, 1], [slap, 0.7]));
  },
  swell(seed) {
    // A map unfolded: rustling paper.
    const d = 1.0;
    const n = buffer(d).length;
    const rustle = biquad(noise(n, seed), "bandpass", 3200, 0.8);
    const w = wobble(seed + 3, 14);
    const crack = biquad(crackle(n, 40, seed + 5), "highpass", 1500);
    return done(sum([shape(rustle, (t) => w(t) * swell(0.15, 0.35, d)(t)), 1], [crack, 0.5]));
  },
  out(seed) {
    // A sheet slid away.
    const d = 0.35;
    return done(shape(sweep(d, seed, 3000, 1400, 0.7), swell(0.06, 0.25, d)));
  },
};

// -- Analytic: quiet clicks and ticks -----------------------------------------------------------

const analytic: SoundSet = {
  appear(seed) {
    const f = 1320 * detune(seed, 0.03);
    const n = buffer(0.09).length;
    return done(sum([shape(sine(n, f), ad(0.001, 0.05)), 1], [shape(sine(n, f * 2), ad(0.001, 0.02)), 0.3]));
  },
  draw(_seed, seconds) {
    const d = Math.max(0.3, seconds);
    const n = buffer(d).length;
    const glide = shape(sine(n, (t) => 520 + 260 * Math.min(1, t / d)), swell(0.08, 0.15, d, 1));
    // A soft tick every 0.12 s while the line runs.
    const ticks = new Float32Array(n);
    const tick = shape(sine(buffer(0.02).length, 2400), ad(0.0005, 0.012));
    for (let t = 0; t < d - 0.05; t += 0.12) mixInto(ticks, tick, Math.round(t * RATE));
    return done(sum([glide, 0.5], [ticks, 0.35]));
  },
  hit(seed) {
    const a = shape(sine(buffer(0.35).length, 880 * detune(seed, 0.02)), ad(0.002, 0.25));
    const b = shape(sine(buffer(0.35).length, 1175 * detune(seed, 0.02)), ad(0.002, 0.25));
    const out = new Float32Array(buffer(0.45).length);
    mixInto(out, a, 0);
    mixInto(out, b, Math.round(0.06 * RATE), 0.8);
    return done(out);
  },
  swell() {
    const d = 1.6;
    const n = buffer(d).length;
    return done(shape(sum([sine(n, 220), 1], [sine(n, 330), 0.7], [sine(n, 440), 0.4]), swell(0.45, 1.0, d)));
  },
  out(seed) {
    const n = buffer(0.14).length;
    return done(shape(sine(n, (t) => 990 * detune(seed, 0.02) - 2400 * t), ad(0.002, 0.1)));
  },
};

// -- Noir: shutter, marker, a low piano note, crackle ------------------------------------------

const noir: SoundSet = {
  appear(seed) {
    // A camera shutter: two short clicks.
    const click = (s: number) => shape(biquad(noise(buffer(0.025).length, s), "bandpass", 2600, 1.5), ad(0.0005, 0.012));
    const out = new Float32Array(buffer(0.1).length);
    mixInto(out, click(seed), 0);
    mixInto(out, click(seed + 1), Math.round(0.045 * RATE), 0.7);
    return done(out);
  },
  draw(seed, seconds) {
    // A felt marker: a dry squeak with a slow wobble.
    const d = Math.max(0.3, seconds);
    const n = buffer(d).length;
    const w = wobble(seed, 5);
    const squeak = biquad(noise(n, seed), "bandpass", (t) => 1300 + 500 * w(t), 3);
    return done(shape(squeak, (t) => (0.4 + 0.6 * w(t)) * swell(0.05, 0.12, d, 1)(t)));
  },
  hit(seed) {
    // A low, muted piano note.
    const f = 73.4 * detune(seed, 0.01);
    const n = buffer(1.6).length;
    const note = sum([shape(sine(n, f), ad(0.003, 1.4)), 1], [shape(sine(n, f * 2), ad(0.003, 0.9)), 0.5], [shape(sine(n, f * 3), ad(0.003, 0.5)), 0.25]);
    const hammer = shape(biquad(noise(buffer(0.03).length, seed), "lowpass", 1800), ad(0.001, 0.02));
    return done(sum([note, 1], [hammer, 0.2]));
  },
  swell(seed) {
    const d = 2.0;
    const n = buffer(d).length;
    const drone = shape(biquad(harmonics(n, 55, 8), "lowpass", 400), swell(0.6, 1.1, d));
    const crack = biquad(crackle(n, 18, seed), "highpass", 1200);
    return done(sum([drone, 1], [crack, 0.35]));
  },
  out(seed) {
    // A clipping torn off.
    const d = 0.3;
    const n = buffer(d).length;
    const w = wobble(seed, 60);
    return done(shape(biquad(noise(n, seed), "bandpass", 2200, 0.9), (t) => w(t) ** 2 * swell(0.02, 0.15, d, 1)(t)));
  },
};

// -- Science: chirps, hum, sonar ---------------------------------------------------------------

const science: SoundSet = {
  appear(seed) {
    const n = buffer(0.12).length;
    const k = detune(seed, 0.04);
    return done(shape(sine(n, (t) => (1800 + 8000 * Math.min(t, 0.06)) * k), ad(0.002, 0.08)));
  },
  draw(seed, seconds) {
    const d = Math.max(0.3, seconds);
    const n = buffer(d).length;
    const hum = sum([sine(n, 240), 1], [sine(n, 480), 0.4]);
    const bits = biquad(crackle(n, 30, seed), "bandpass", 5000, 2);
    return done(sum([shape(hum, (t) => (0.75 + 0.25 * Math.sin(2 * Math.PI * 14 * t)) * swell(0.1, 0.2, d, 1)(t)), 1], [bits, 0.25]));
  },
  hit(seed) {
    // A sonar ping with one echo.
    const ping = shape(sine(buffer(1.0).length, 1400 * detune(seed, 0.02)), ad(0.003, 0.9));
    const out = new Float32Array(buffer(1.3).length);
    mixInto(out, ping, 0);
    mixInto(out, ping, Math.round(0.26 * RATE), 0.3);
    return done(out);
  },
  swell(seed) {
    // Power up.
    const d = 1.3;
    const n = buffer(d).length;
    const rise = shape(sine(n, (t) => 80 + 240 * Math.min(1, t / 0.8)), swell(0.5, 0.6, d));
    const wash = shape(sweep(d, seed, 400, 2400, 0.8), swell(0.6, 0.5, d));
    return done(sum([rise, 1], [wash, 0.3]));
  },
  out(seed) {
    const n = buffer(0.2).length;
    return done(shape(sine(n, (t) => (900 - 3000 * t) * detune(seed, 0.02)), ad(0.002, 0.15)));
  },
};

// -- Legend: bells, quill on parchment, a frame drum, a warm drone ------------------------------

const bell = (f: number, decay: number): Float32Array => {
  const n = buffer(decay * 1.1).length;
  return sum(
    [shape(sine(n, f), ad(0.002, decay)), 1],
    [shape(sine(n, f * 2.76), ad(0.002, decay * 0.5)), 0.45],
    [shape(sine(n, f * 5.4), ad(0.002, decay * 0.25)), 0.2],
  );
};

const legend: SoundSet = {
  appear(seed) {
    return done(bell(660 * detune(seed, 0.03), 1.2));
  },
  draw(seed, seconds) {
    // A quill on parchment: softer and lower than the staff map's pen.
    const d = Math.max(0.3, seconds);
    const n = buffer(d).length;
    const w = wobble(seed, 7);
    const quill = biquad(noise(n, seed), "bandpass", 1500, 0.8);
    return done(shape(quill, (t) => (0.35 + 0.65 * w(t)) * swell(0.1, 0.2, d, 1)(t)));
  },
  hit(seed) {
    const drum = shape(sine(buffer(0.6).length, (t) => 72 * detune(seed, 0.03) - 25 * t), ad(0.003, 0.5));
    const skin = shape(biquad(noise(buffer(0.1).length, seed), "lowpass", 600), ad(0.001, 0.07));
    return done(sum([drum, 1], [skin, 0.5]));
  },
  swell() {
    const d = 2.4;
    const n = buffer(d).length;
    return done(shape(sum([harmonics(n, 110, 6), 1], [harmonics(n, 165, 4), 0.6]), swell(0.8, 1.3, d)));
  },
  out(seed) {
    return done(bell(440 * detune(seed, 0.02), 0.8));
  },
};

export const SOUND_SETS: Record<ThemeId, SoundSet> = { cinematic, staff, analytic, noir, science, legend };
