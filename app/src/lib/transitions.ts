// Transitions between clips of the main video track (docs/timeline.md#переходы, ADR 0007).
// Every transition is an FFmpeg `xfade` transition. `mixAt` mirrors xfade's own per-pixel
// formulas (libavfilter/vf_xfade.c), and the canvas preview is drawn from the same functions,
// so the preview and the render agree. A transition without both implementations is not
// listed here (CLAUDE.md, rule of parity).

export type TransitionType =
  | "fade"
  | "fadeblack"
  | "fadewhite"
  | "wipeleft"
  | "wiperight"
  | "slideleft"
  | "slideright"
  | "smoothleft"
  | "smoothright"
  | "circleopen"
  | "circleclose";

export const TRANSITION_TYPES: TransitionType[] = [
  "fade",
  "fadeblack",
  "fadewhite",
  "wipeleft",
  "wiperight",
  "slideleft",
  "slideright",
  "smoothleft",
  "smoothright",
  "circleopen",
  "circleclose",
];

/** How clips are stored: `transition_in.type` is "xfade:<name>". */
export const toClipType = (type: TransitionType): string => `xfade:${type}`;
export const fromClipType = (type: string | undefined | null): TransitionType | null => {
  const name = type?.startsWith("xfade:") ? type.slice(6) : null;
  return name && (TRANSITION_TYPES as string[]).includes(name) ? (name as TransitionType) : null;
};

/** Weights of the transition sets. "cut" means no transition at all. */
export type Pool = Partial<Record<TransitionType | "cut", number>>;

/** Inside a chapter: short and soft. */
export const SOFT_POOL: Pool = { cut: 3, fade: 4, smoothleft: 1, smoothright: 1, fadeblack: 1 };
/** Between chapters: noticeable. */
export const CHAPTER_POOL: Pool = {
  fadeblack: 4,
  fadewhite: 1,
  circleopen: 1,
  circleclose: 1,
  wipeleft: 1,
  wiperight: 1,
  slideleft: 1,
  slideright: 1,
};

export const SOFT_US: [number, number] = [300_000, 600_000];
export const CHAPTER_US: [number, number] = [800_000, 1_500_000];
/** A transition shorter than this becomes a cut. */
export const MIN_US = 200_000;

/** The transition sets of an assembly, and (when not the usual ones) their lengths. */
export interface Pools {
  soft: Pool;
  chapter: Pool;
  softUs?: [number, number];
  chapterUs?: [number, number];
  minUs?: number;
}

/** A Short (ADR 0089): mostly cuts, the rest quick pushes and wipes. */
export const SHORT_POOLS: Pools = {
  soft: { cut: 6, slideleft: 1, slideright: 1, smoothleft: 1, smoothright: 1, wipeleft: 0.5, circleopen: 0.5 },
  chapter: { cut: 2, slideleft: 1, slideright: 1, fadewhite: 1 },
  softUs: [150_000, 250_000],
  chapterUs: [200_000, 300_000],
  minUs: 120_000,
};
/** One transition type does not come back within this many joints. */
export const NO_REPEAT_JOINTS = 3;
/** A transition takes at most this share of the shorter of its two clips. */
export const MAX_SHARE = 0.4;

export interface Joint {
  /** The clips' own time on screen around the joint (without the transition). */
  beforeUs: number;
  afterUs: number;
  chapterBreak: boolean;
}

export interface Pick {
  type: TransitionType;
  duration_us: number;
}

/**
 * Picks the transition of every joint. Weighted choice from the soft or the chapter set; a
 * type used in the last NO_REPEAT_JOINTS joints is skipped (cuts do not count), and a
 * transition is never longer than MAX_SHARE of either clip.
 */
export function pickTransitions(
  joints: Joint[],
  random: (index: number) => () => number,
  pools: Pools = { soft: SOFT_POOL, chapter: CHAPTER_POOL },
): (Pick | null)[] {
  const recent: (TransitionType | null)[] = [];
  return joints.map((joint, index) => {
    const next = random(index);
    const draw = next();
    const pool = joint.chapterBreak ? pools.chapter : pools.soft;
    const blocked = new Set(recent.slice(-NO_REPEAT_JOINTS));
    const all = Object.entries(pool) as [TransitionType | "cut", number][];
    const free = all.filter(([name]) => name === "cut" || !blocked.has(name));
    // A small set may have every type used recently: then the oldest repeats.
    const other = all.filter(([name]) => name !== recent[recent.length - 1]);
    const entries = free.length ? free : other.length ? other.slice(0, 1) : all;
    const total = entries.reduce((s, [, w]) => s + w, 0);
    let at = draw * total;
    let chosen: TransitionType | "cut" = entries[entries.length - 1]![0];
    for (const [name, weight] of entries) {
      if (at < weight) {
        chosen = name;
        break;
      }
      at -= weight;
    }
    if (chosen === "cut") {
      recent.push(null);
      return null;
    }
    const [lo, hi] = joint.chapterBreak ? (pools.chapterUs ?? CHAPTER_US) : (pools.softUs ?? SOFT_US);
    const fraction = next();
    const wanted = Math.round((lo + (hi - lo) * fraction) / 50_000) * 50_000;
    const limit = Math.floor((Math.min(joint.beforeUs, joint.afterUs) * MAX_SHARE) / 10_000) * 10_000;
    const duration = Math.min(wanted, limit);
    if (duration < (pools.minUs ?? MIN_US)) {
      recent.push(null);
      return null;
    }
    recent.push(chosen);
    return { type: chosen, duration_us: duration };
  });
}

// -- what a pixel shows during a transition --------------------------------------------------

/** GLSL / xfade smoothstep. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * The pixel at (x, y) of a w×h frame, `t` (0..1) into the transition from clip A to clip B,
 * as `a·A + b·B + c` with the colour c in 0..1 (black or white in the dips) — xfade's formulas.
 * Slides move pixels; their result is `shiftA`/`shiftB` in frame widths instead.
 */
export interface Mix {
  a: number;
  b: number;
  c: number;
}

export function mixAt(type: TransitionType, t: number, x: number, y: number, w: number, h: number): Mix {
  // xfade counts progress down from 1 to 0.
  const p = 1 - Math.min(1, Math.max(0, t));
  switch (type) {
    case "fade":
      return { a: p, b: 1 - p, c: 0 };
    case "fadeblack":
    case "fadewhite": {
      const s1 = smoothstep(0.8, 1, p);
      const s2 = smoothstep(0.2, 1, p);
      const white = type === "fadewhite" ? (1 - s1) * p + s2 * (1 - p) : 0;
      return { a: s1 * p, b: (1 - s2) * (1 - p), c: white };
    }
    case "wipeleft":
      return x > w * p ? { a: 0, b: 1, c: 0 } : { a: 1, b: 0, c: 0 };
    case "wiperight":
      return x > w * (1 - p) ? { a: 1, b: 0, c: 0 } : { a: 0, b: 1, c: 0 };
    case "smoothleft":
    case "smoothright": {
      const u = type === "smoothleft" ? x / (w - 1) : (w - 1 - x) / (w - 1);
      const b = smoothstep(0, 1, 1 + u - p * 2);
      return { a: 1 - b, b, c: 0 };
    }
    case "circleopen":
    case "circleclose": {
      const z = Math.hypot(w / 2, h / 2);
      const d = Math.hypot(x - w / 2, y - h / 2) / z;
      const q = (p - 0.5) * 3;
      const a = smoothstep(0, 1, type === "circleopen" ? d + q : 1 - d + q);
      return { a, b: 1 - a, c: 0 };
    }
    case "slideleft":
    case "slideright":
      // Pixels move rather than mix: see slideOffsets.
      return { a: 0, b: 0, c: 0 };
  }
}

/** Horizontal offsets of A and B in frame widths during a slide (xfade slideleft/right). */
export function slideOffsets(type: "slideleft" | "slideright", t: number): { a: number; b: number } {
  const p = 1 - Math.min(1, Math.max(0, t));
  // slideleft: B comes in from the right, A leaves to the left; slideright mirrors it.
  return type === "slideleft" ? { a: -(1 - p), b: p } : { a: 1 - p, b: -p };
}

/** What varies across the frame, for drawing the mix with a gradient. */
export function maskShape(type: TransitionType): "none" | "horizontal" | "radial" | "slide" {
  switch (type) {
    case "wipeleft":
    case "wiperight":
    case "smoothleft":
    case "smoothright":
      return "horizontal";
    case "circleopen":
    case "circleclose":
      return "radial";
    case "slideleft":
    case "slideright":
      return "slide";
    default:
      return "none";
  }
}
