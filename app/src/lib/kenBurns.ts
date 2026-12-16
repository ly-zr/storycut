// Motion of still pictures: the Ken Burns effect (docs/motion-design.md, ADR 0007).
// A motion is a 16:9 window moving over the picture from `from` to `to`. The window is given
// by its zoom (1 = the largest output-shaped window that fits the picture, "cover") and its
// centre in normalised picture coordinates. The same formulas drive the canvas preview and
// the FFmpeg render, so both show the same frames.

export interface Viewpoint {
  /** 1 = the whole picture as it covers the frame; 1.2 = 20% closer. */
  zoom: number;
  /** Centre of the window, 0..1 of the picture's width and height. */
  cx: number;
  cy: number;
}

export type KenBurnsPattern =
  | "zoom_in"
  | "zoom_out"
  | "pan_left"
  | "pan_right"
  | "pan_up"
  | "pan_down"
  | "diagonal"
  | "pan_zoom"
  | "drift"
  /** Start and end frames set by hand in the inspector. */
  | "custom";

/** Speed curve of a motion: even, or a soft start and stop (ease in and out). */
export type Easing = "linear" | "ease";
export const EASINGS: Easing[] = ["linear", "ease"];

export interface KenBurnsMotion {
  type: "ken_burns";
  pattern: KenBurnsPattern;
  from: Viewpoint;
  to: Viewpoint;
  /** Speed curve over the clip; linear (the default) keeps the motion going through transitions. */
  easing: Easing;
  /** Set in the inspector: the strength and focus the motion was built with. */
  strength?: number;
  focus?: { cx: number; cy: number };
}

/** Share of the motion done at `k` (0..1): even, or smoothstep for a soft start and stop. */
export function eased(easing: string | undefined, k: number): number {
  const t = clamp(k, 0, 1);
  return easing === "ease" ? t * t * (3 - 2 * t) : t;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The cover window's width: the largest rectangle of the output's shape inside the picture. */
export const coverWidth = (srcW: number, srcH: number, outAspect: number): number =>
  srcW / srcH > outAspect ? srcH * outAspect : srcW;

/** The window centres (0..1) along one axis that keep a window of `size` inside `srcSize`. */
export function centreRange(size: number, srcSize: number): [number, number] {
  const half = size / 2 / srcSize;
  return half >= 0.5 ? [0.5, 0.5] : [half, 1 - half];
}

/** The least travel of a pan, as a share of the window: a pan never looks frozen. */
export const MIN_TRAVEL = 0.08;
/** The push of an "almost still" picture: calm, but always visible (roadmap 2026-12-16). */
export const STILL_PUSH = 0.06;

/** The window of the picture shown at `view`, in picture pixels, kept inside the picture. */
export function viewRect(view: Viewpoint, srcW: number, srcH: number, outAspect: number): Rect {
  const coverW = coverWidth(srcW, srcH, outAspect);
  const zoom = Math.max(1, view.zoom);
  const w = coverW / zoom;
  const h = w / outAspect;
  const x = clamp(view.cx * srcW - w / 2, 0, srcW - w);
  const y = clamp(view.cy * srcH - h / 2, 0, srcH - h);
  return { x, y, w, h };
}

/** The window at `t` (0..1 of the clip). Zoom and centre move along the motion's easing. */
export function motionRect(motion: KenBurnsMotion, t: number, srcW: number, srcH: number, outAspect: number): Rect {
  const k = eased(motion.easing, t);
  const lerp = (a: number, b: number) => a + (b - a) * k;
  return viewRect(
    { zoom: lerp(motion.from.zoom, motion.to.zoom), cx: lerp(motion.from.cx, motion.to.cx), cy: lerp(motion.from.cy, motion.to.cy) },
    srcW,
    srcH,
    outAspect,
  );
}

export const isKenBurns = (motion: unknown): motion is KenBurnsMotion =>
  !!motion &&
  typeof motion === "object" &&
  (motion as { type?: unknown }).type === "ken_burns" &&
  typeof (motion as KenBurnsMotion).from?.zoom === "number" &&
  typeof (motion as KenBurnsMotion).to?.zoom === "number";

/**
 * A motion that would leave the picture frozen gets a slow push instead: a still picture is
 * never static (roadmap 2026-12-16).
 */
export function ensureMoving(motion: KenBurnsMotion): KenBurnsMotion {
  const { from, to } = motion;
  const moves = Math.abs(to.zoom - from.zoom) >= 0.02 || Math.hypot(to.cx - from.cx, to.cy - from.cy) >= 0.02;
  return moves ? motion : { ...motion, to: { ...to, zoom: Math.max(1, from.zoom) + STILL_PUSH } };
}

// -- choosing motions -----------------------------------------------------------------------

/** A small deterministic random generator, so re-assembling gives the same motions. */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Zoom change of a clip: noticeable but calm, about 3% a second, 10–22% in all. */
export const zoomAmount = (durationUs: number): number => clamp((durationUs / 1e6) * 0.03, 0.1, 0.22);
/** A Short keeps moving (ADR 0089): about 8% a second, 14–28% in all. */
export const livelyZoomAmount = (durationUs: number): number => clamp((durationUs / 1e6) * 0.08, 0.14, 0.28);

/** Points worth moving towards when nothing better is known: the thirds of the frame. */
const FOCUS = [
  { cx: 0.5, cy: 0.45 },
  { cx: 0.38, cy: 0.4 },
  { cx: 0.62, cy: 0.4 },
  { cx: 0.42, cy: 0.55 },
  { cx: 0.58, cy: 0.55 },
];

export interface MotionContext {
  /** The motion of the previous still on the track, if any. */
  previous: KenBurnsPattern | null;
  /** The last zoom direction used ("zoom_in" or "zoom_out"), to alternate them. */
  lastZoom: "zoom_in" | "zoom_out" | null;
  /** A Short: stronger motion. */
  lively?: boolean;
}

/** What the inspector lets one set by hand; everything else follows from the picture. */
export interface MotionSpec {
  pattern: KenBurnsPattern;
  /** 1 = the usual amount; 0.5 calmer, 2 twice as much. */
  strength?: number;
  /** The point the camera moves towards (zooms) or keeps level with (pans), 0..1. */
  focus?: { cx: number; cy: number };
  easing?: Easing;
  /** A Short: stronger motion. */
  lively?: boolean;
}

/** Strengths offered in the inspector. */
export const MOTION_STRENGTHS = [0.5, 1, 1.5, 2] as const;
/** Patterns one can pick in the inspector ("custom" comes from editing the frames). */
export const PICKABLE_PATTERNS: KenBurnsPattern[] = [
  "zoom_in",
  "zoom_out",
  "pan_left",
  "pan_right",
  "pan_up",
  "pan_down",
  "diagonal",
  "pan_zoom",
  "drift",
];

/** The least zoom that gives a window of the output's shape `travel` room along each axis. */
function zoomForTravel(srcW: number, srcH: number, outAspect: number, x: boolean, y: boolean): number {
  const coverW = coverWidth(srcW, srcH, outAspect);
  const coverH = coverW / outAspect;
  const room = 1 + 2 * MIN_TRAVEL;
  return Math.max(1, x ? (coverW * room) / srcW : 1, y ? (coverH * room) / srcH : 1);
}

/** The reachable centres of a window at `zoom` along x and y. */
function ranges(zoom: number, srcW: number, srcH: number, outAspect: number): { x: [number, number]; y: [number, number] } {
  const w = coverWidth(srcW, srcH, outAspect) / zoom;
  return { x: centreRange(w, srcW), y: centreRange(w / outAspect, srcH) };
}

/**
 * A part of [lo, hi] of `share` of its length, as close to `around` as fits, never shorter
 * than `least` (a calm pan still travels).
 */
function span([lo, hi]: [number, number], share: number, around: number, least = 0): [number, number] {
  const len = Math.min(hi - lo, Math.max((hi - lo) * clamp(share, 0, 1), least));
  const start = clamp(around - len / 2, lo, hi - len);
  return [start, start + len];
}

/**
 * Builds the motion of a pattern for a picture: the same formulas serve the automatic choice
 * and the inspector, so a hand-picked "pan left" moves exactly like an automatic one.
 * `random` decides only what the spec leaves open (the focus, a pan's height, a diagonal's
 * corner).
 */
export function buildMotion(
  spec: MotionSpec,
  durationUs: number,
  srcW: number,
  srcH: number,
  outAspect: number,
  random: () => number = () => 0.5,
): KenBurnsMotion {
  const strength = clamp(spec.strength ?? 1, 0.25, 3);
  const easing: Easing = spec.easing ?? "linear";
  const extra = { easing, ...(spec.strength !== undefined && spec.strength !== 1 ? { strength } : {}), ...(spec.focus ? { focus: spec.focus } : {}) };
  const make = (pattern: KenBurnsPattern, from: Viewpoint, to: Viewpoint): KenBurnsMotion => ({ type: "ken_burns", pattern, from, to, ...extra });
  const aspect = srcW / srcH;
  const amount = (spec.lively ? livelyZoomAmount(durationUs) : zoomAmount(durationUs)) * strength;
  const pickedFocus = spec.focus ?? FOCUS[Math.floor(random() * FOCUS.length)]!;
  const centre = { cx: 0.5, cy: 0.5 };
  const pattern = spec.pattern;

  switch (pattern) {
    case "drift":
    case "custom": {
      // An almost still frame, yet never frozen: a slow push keeps archive photos alive.
      const at = spec.focus ?? centre;
      return make("drift", { zoom: 1, ...at }, { zoom: 1 + STILL_PUSH * Math.max(1, strength), ...at });
    }
    case "zoom_in":
    case "zoom_out": {
      const wide = { zoom: 1, ...centre };
      const close = { zoom: 1 + amount, ...pickedFocus };
      return pattern === "zoom_in" ? make(pattern, wide, close) : make(pattern, close, wide);
    }
    case "pan_left":
    case "pan_right": {
      // A picture wider than the frame pans at zoom 1; a 16:9 one needs a little zoom first.
      const base = aspect > outAspect * 1.25 ? 1 : 1 + Math.max(0.12, (amount / strength) * 0.8);
      // More strength: a closer window, so a longer way to travel.
      const wanted = base + Math.max(0, strength - 1) * 0.1;
      // The window must have room to travel, or the frame would stand still.
      const zoom = Math.max(wanted, zoomForTravel(srcW, srcH, outAspect, true, false));
      const jitter = 0.5 + (random() - 0.5) * 0.1;
      const cy = spec.focus?.cy ?? jitter;
      // The centre goes from one reachable edge to the other, so the motion lasts the whole
      // clip instead of waiting against the border of the picture (roadmap 2026-12-16).
      const w = coverWidth(srcW, srcH, outAspect) / zoom;
      const least = (2 * MIN_TRAVEL * w) / srcW;
      const [lo, hi] = span(ranges(zoom, srcW, srcH, outAspect).x, Math.max(0.35, Math.min(1, strength)), spec.focus?.cx ?? 0.5, least);
      const left = { zoom, cx: lo, cy };
      const right = { zoom, cx: hi, cy };
      // pan_left: the camera moves left (from the right edge to the left one).
      return pattern === "pan_left" ? make(pattern, right, left) : make(pattern, left, right);
    }
    case "pan_up":
    case "pan_down": {
      const zoom = Math.max(1 + Math.max(0, strength - 1) * 0.1, zoomForTravel(srcW, srcH, outAspect, false, true));
      const h = coverWidth(srcW, srcH, outAspect) / outAspect / zoom;
      const [lo, hi] = ranges(zoom, srcW, srcH, outAspect).y;
      // Vertical pans keep away from the very top and bottom (sky, captions of old photos)
      // while there is room for it; otherwise they use all the height there is.
      const calmLo = Math.max(lo, 0.25);
      const calmHi = Math.min(hi, 0.75);
      const calm = (calmHi - calmLo) * srcH >= MIN_TRAVEL * h;
      const [a, b] = span(calm ? [calmLo, calmHi] : [lo, hi], Math.max(0.35, Math.min(1, strength)), spec.focus?.cy ?? 0.5, (2 * MIN_TRAVEL * h) / srcH);
      const cx = spec.focus?.cx ?? 0.5;
      const top = { zoom, cx, cy: a };
      const bottom = { zoom, cx, cy: b };
      return pattern === "pan_up" ? make(pattern, bottom, top) : make(pattern, top, bottom);
    }
    case "diagonal": {
      // From one corner of the reachable area to the opposite one.
      const wanted = 1 + Math.max(0.14, (amount / strength) * 0.9) + Math.max(0, strength - 1) * 0.1;
      const zoom = Math.max(wanted, zoomForTravel(srcW, srcH, outAspect, true, true));
      const r = ranges(zoom, srcW, srcH, outAspect);
      const share = Math.max(0.35, Math.min(1, strength));
      const w = coverWidth(srcW, srcH, outAspect) / zoom;
      const [x0, x1] = span(r.x, share, spec.focus?.cx ?? 0.5, (2 * MIN_TRAVEL * w) / srcW);
      const [y0, y1] = span(r.y, share, spec.focus?.cy ?? 0.5, (2 * MIN_TRAVEL * w) / outAspect / srcH);
      const corner = Math.floor(random() * 4);
      const from = { zoom, cx: corner & 1 ? x1 : x0, cy: corner & 2 ? y1 : y0 };
      const to = { zoom, cx: corner & 1 ? x0 : x1, cy: corner & 2 ? y0 : y1 };
      return make(pattern, from, to);
    }
    case "pan_zoom": {
      // A pan that comes closer as it goes: edge to edge, the window shrinking on the way.
      const start = Math.max(1 + 0.08, zoomForTravel(srcW, srcH, outAspect, true, false));
      const end = start + amount;
      const leftward = random() < 0.5;
      const a = ranges(start, srcW, srcH, outAspect).x;
      const b = ranges(end, srcW, srcH, outAspect).x;
      const cy = spec.focus?.cy ?? 0.5;
      return leftward
        ? make(pattern, { zoom: start, cx: a[1], cy }, { zoom: end, cx: b[0], cy })
        : make(pattern, { zoom: start, cx: a[0], cy }, { zoom: end, cx: b[1], cy });
    }
  }
}

/**
 * Picks a Ken Burns motion for a picture. Patterns alternate: never the same one twice in a
 * row, zoom in and zoom out take turns, and a picture taller than the frame is panned
 * vertically, a much wider one horizontally (docs/motion-design.md).
 */
export function chooseMotion(
  seed: string,
  durationUs: number,
  srcW: number,
  srcH: number,
  outAspect: number,
  ctx: MotionContext,
  kind: "ken_burns" | "static" = "ken_burns",
): KenBurnsMotion {
  const random = seededRandom(seed);
  if (kind === "static") return buildMotion({ pattern: "drift" }, durationUs, srcW, srcH, outAspect, random);
  const aspect = srcW / srcH;
  const options: KenBurnsPattern[] = [];
  const zoomNext = ctx.lastZoom === "zoom_in" ? "zoom_out" : "zoom_in";
  if (aspect < outAspect * 0.85) {
    // Taller than the frame: there is room to travel up or down without zooming.
    options.push("pan_up", "pan_down", zoomNext);
  } else if (aspect > outAspect * 1.25) {
    options.push("pan_left", "pan_right", zoomNext, "pan_zoom");
  } else {
    options.push(zoomNext, zoomNext, "pan_left", "pan_right", "diagonal", "pan_zoom");
  }
  const allowed = options.filter((p) => p !== ctx.previous);
  const pattern = allowed[Math.floor(random() * allowed.length)] ?? zoomNext;
  return buildMotion({ pattern, lively: ctx.lively }, durationUs, srcW, srcH, outAspect, random);
}
