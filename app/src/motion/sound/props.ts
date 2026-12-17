// Sounds of props (ADR 0112): an insert that shows a real object sounds like it, the same in every
// theme — paper rustles, a pen scratches, a stamp thumps, a counter ticks, a typewriter clacks,
// pages flip, liquid pours. A layer names its prop sound (`Layer.sound`); everything is
// synthesized here, quietly, like the theme sounds (no samples, no licences).

import { ad, biquad, buffer, mixInto, noise, normalize, RATE, shape, sine, sum, swell } from "./dsp";

export type PropSound = "paper" | "pen" | "stamp" | "tick" | "type" | "page" | "pour";
export const PROP_SOUNDS: readonly PropSound[] = ["paper", "pen", "stamp", "tick", "type", "page", "pour"];
/** Prop sounds that last as long as the motion they follow (the others are one blow). */
export const LASTING: ReadonlySet<string> = new Set<PropSound>(["pen", "tick", "type", "page", "pour"]);

export const isPropSound = (kind: string): kind is PropSound => (PROP_SOUNDS as readonly string[]).includes(kind);

/** A small seeded random generator (0..1). */
function rand(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

const finish = (buf: Float32Array): Float32Array => {
  normalize(buf, 1);
  const n = Math.min(buf.length, Math.round(0.03 * RATE));
  for (let i = 0; i < n; i++) buf[buf.length - 1 - i]! *= i / n;
  return buf;
};

/** Short events laid every `every` seconds (± jitter) over `seconds`. */
function repeat(seconds: number, every: number, jitter: number, seed: number, one: (i: number) => Float32Array): Float32Array {
  const out = buffer(seconds + 0.4);
  const r = rand(seed);
  let i = 0;
  for (let t = 0; t < seconds && i < 400; t += every * (1 + (r() - 0.5) * 2 * jitter), i++) mixInto(out, one(i), Math.round(t * RATE), 0.75 + 0.25 * r());
  return out;
}

function paper(seed: number): Float32Array {
  const d = 0.5;
  const rustle = shape(biquad(noise(buffer(d).length, seed), "bandpass", (t) => 2600 + 1800 * Math.sin(t * 40), 1.2), swell(0.05, 0.3, d));
  const grit = shape(biquad(noise(buffer(d).length, seed + 7), "highpass", 5000), (t) => (Math.sin(t * 90 + seed) > 0.6 ? 1 : 0.2) * swell(0.05, 0.3, d)(t));
  return finish(sum([rustle, 1], [grit, 0.35]));
}

function pen(seed: number, seconds: number): Float32Array {
  const d = Math.max(0.4, seconds);
  const r = rand(seed);
  // Strokes: the nib presses and lifts a few times a second.
  const strokes: number[] = [];
  for (let t = 0; t < d; t += 0.12 + 0.18 * r()) strokes.push(t);
  const press = (t: number): number => {
    let v = 0;
    for (const s of strokes) if (t >= s && t < s + 0.14) v = Math.max(v, Math.sin(((t - s) / 0.14) * Math.PI));
    return v;
  };
  const scratch = shape(biquad(noise(buffer(d).length, seed), "bandpass", (t) => 3800 + 900 * press(t), 2.5), (t) => press(t) * swell(0.05, 0.15, d)(t));
  return finish(scratch);
}

function stamp(seed: number): Float32Array {
  const thump = shape(sine(buffer(0.35).length, (t) => 95 - 50 * Math.min(1, t * 8)), ad(0.002, 0.22));
  const slap = shape(biquad(noise(buffer(0.08).length, seed), "lowpass", 2200), ad(0.001, 0.05));
  return finish(sum([thump, 1], [slap, 0.6]));
}

const click = (seed: number, f: number, decay: number): Float32Array => shape(biquad(noise(buffer(decay * 1.5).length, seed), "bandpass", f, 5), ad(0.0005, decay));

const tick = (seed: number, seconds: number): Float32Array =>
  finish(repeat(Math.max(0.3, seconds), 0.16, 0.05, seed, (i) => click(seed + i, i % 2 ? 3400 : 2900, 0.025)));

const type = (seed: number, seconds: number): Float32Array =>
  finish(
    repeat(Math.max(0.3, seconds), 0.085, 0.35, seed, (i) =>
      sum([click(seed + i, 2200 + (i % 3) * 300, 0.02), 1], [shape(sine(buffer(0.06).length, 140), ad(0.001, 0.04)), 0.4]),
    ),
  );

const page = (seed: number, seconds: number): Float32Array =>
  finish(
    repeat(Math.max(0.35, seconds), 0.32, 0.15, seed, (i) => {
      const d = 0.22;
      return shape(biquad(noise(buffer(d).length, seed + i), "bandpass", (t) => 1200 + 4000 * (t / d), 0.9), swell(0.03, 0.15, d));
    }),
  );

function pour(seed: number, seconds: number): Float32Array {
  const d = Math.max(0.5, seconds);
  const flow = shape(biquad(noise(buffer(d).length, seed), "lowpass", 700), swell(0.15, 0.3, d));
  const r = rand(seed + 3);
  // Bubbles: short rising blips.
  const bubbles = repeat(d - 0.1, 0.07, 0.6, seed, () => {
    const f = 300 + 500 * r();
    return shape(sine(buffer(0.05).length, (t) => f * (1 + t * 12)), ad(0.002, 0.035));
  });
  return finish(sum([flow, 0.6], [bubbles.subarray(0, flow.length), 0.5]));
}

/** The sound of a prop; `seconds` is how long a lasting one goes on. */
export function propSound(kind: PropSound, seed: number, seconds: number): Float32Array {
  switch (kind) {
    case "paper":
      return paper(seed);
    case "pen":
      return pen(seed, seconds);
    case "stamp":
      return stamp(seed);
    case "tick":
      return tick(seed, seconds);
    case "type":
      return type(seed, seconds);
    case "page":
      return page(seed, seconds);
    case "pour":
      return pour(seed, seconds);
  }
}
