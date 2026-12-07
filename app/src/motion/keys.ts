// Keyframes of motion graphics (ADR 0018). A property of a layer is a number that changes
// over the template's time through keys; between two keys it follows the easing of the later
// key. Everything here is pure arithmetic, so the preview and the baked render frames match.

export type Ease = "linear" | "in" | "out" | "inOut" | "expoOut" | "expoInOut" | "backOut" | "hold";

export interface Key {
  /** Seconds of template time. */
  t: number;
  v: number;
  /** How the value travels from the previous key to this one (default "inOut"). */
  ease?: Ease;
}

/** A property: a constant or keys sorted by time. */
export type Prop = number | Key[];

export const clamp01 = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x);

export function eased(ease: Ease, x: number): number {
  const u = clamp01(x);
  switch (ease) {
    case "linear":
      return u;
    case "in":
      return u * u * u;
    case "out":
      return 1 - (1 - u) ** 3;
    case "inOut":
      return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
    case "expoOut":
      return u >= 1 ? 1 : 1 - 2 ** (-10 * u);
    case "expoInOut":
      if (u <= 0 || u >= 1) return u;
      return u < 0.5 ? 2 ** (20 * u - 10) / 2 : (2 - 2 ** (-20 * u + 10)) / 2;
    case "backOut": {
      const c = 1.4;
      return 1 + (c + 1) * (u - 1) ** 3 + c * (u - 1) ** 2;
    }
    case "hold":
      return u >= 1 ? 1 : 0;
  }
}

/** The value of a property at template time `t`; before the first key and after the last it holds. */
export function valueAt(prop: Prop, t: number): number {
  if (typeof prop === "number") return prop;
  const n = prop.length;
  if (!n) return 0;
  if (t <= prop[0]!.t) return prop[0]!.v;
  if (t >= prop[n - 1]!.t) return prop[n - 1]!.v;
  let i = 1;
  while (prop[i]!.t < t) i++;
  const a = prop[i - 1]!;
  const b = prop[i]!;
  const span = b.t - a.t;
  if (span <= 0) return b.v;
  return a.v + (b.v - a.v) * eased(b.ease ?? "inOut", (t - a.t) / span);
}

/** Keys going from `from` to `to` between t0 and t1. */
export const tween = (t0: number, t1: number, from: number, to: number, ease: Ease = "inOut"): Key[] => [
  { t: t0, v: from },
  { t: Math.max(t0, t1), v: to, ease },
];

/** Keys that rise from `from` to `to` at the start and come back at the end (in / hold / out). */
export function inOut(
  start: number,
  end: number,
  inS: number,
  outS: number,
  from: number,
  to: number,
  easeIn: Ease = "out",
  easeOut: Ease = "in",
): Key[] {
  const len = Math.max(0, end - start);
  const a = Math.min(inS, len / 2);
  const b = Math.min(outS, len / 2);
  return [
    { t: start, v: from },
    { t: start + a, v: to, ease: easeIn },
    { t: end - b, v: to, ease: "linear" },
    { t: end, v: from, ease: easeOut },
  ];
}

/** Progress 0..1 of a span of time, eased. */
export const progress = (t: number, t0: number, t1: number, ease: Ease = "inOut"): number =>
  t1 <= t0 ? (t >= t1 ? 1 : 0) : eased(ease, (t - t0) / (t1 - t0));

/** A small deterministic random generator (Park–Miller), for grain and jitter that must repeat. */
export function rng(seed: number): () => number {
  let s = Math.abs(Math.floor(seed)) % 2147483647 || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}
