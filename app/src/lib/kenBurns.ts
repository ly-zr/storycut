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
  | "drift";

export interface KenBurnsMotion {
  type: "ken_burns";
  pattern: KenBurnsPattern;
  from: Viewpoint;
  to: Viewpoint;
  /** Speed curve over the clip; linear keeps the motion going through transitions. */
  easing: "linear";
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

/** The window at `t` (0..1 of the clip). Zoom and centre move linearly. */
export function motionRect(motion: KenBurnsMotion, t: number, srcW: number, srcH: number, outAspect: number): Rect {
  const k = clamp(t, 0, 1);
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
  const centre = { cx: 0.5, cy: 0.5 };
  if (kind === "static") {
    // An almost still frame, yet never frozen: a slow push into the centre keeps archive photos alive.
    return { type: "ken_burns", pattern: "drift", from: { zoom: 1, ...centre }, to: { zoom: 1 + STILL_PUSH, ...centre }, easing: "linear" };
  }
  const aspect = srcW / srcH;
  const amount = ctx.lively ? livelyZoomAmount(durationUs) : zoomAmount(durationUs);
  const options: KenBurnsPattern[] = [];
  const zoomNext = ctx.lastZoom === "zoom_in" ? "zoom_out" : "zoom_in";
  if (aspect < outAspect * 0.85) {
    // Taller than the frame: there is room to travel up or down without zooming.
    options.push("pan_up", "pan_down", zoomNext);
  } else if (aspect > outAspect * 1.25) {
    options.push("pan_left", "pan_right", zoomNext);
  } else {
    options.push(zoomNext, zoomNext, "pan_left", "pan_right");
  }
  const allowed = options.filter((p) => p !== ctx.previous);
  const pattern = allowed[Math.floor(random() * allowed.length)] ?? zoomNext;
  const focus = FOCUS[Math.floor(random() * FOCUS.length)]!;

  switch (pattern) {
    case "zoom_in":
    case "zoom_out": {
      const wide = { zoom: 1, ...centre };
      const close = { zoom: 1 + amount, ...focus };
      return pattern === "zoom_in"
        ? { type: "ken_burns", pattern, from: wide, to: close, easing: "linear" }
        : { type: "ken_burns", pattern, from: close, to: wide, easing: "linear" };
    }
    case "pan_left":
    case "pan_right": {
      // A picture wider than the frame pans at zoom 1; a 16:9 one needs a little zoom first.
      const wanted = aspect > outAspect * 1.25 ? 1 : 1 + Math.max(0.12, amount * 0.8);
      const coverW = coverWidth(srcW, srcH, outAspect);
      // The window must have room to travel, or the frame would stand still.
      const zoom = Math.max(wanted, (coverW * (1 + MIN_TRAVEL)) / srcW);
      const [lo, hi] = centreRange(coverW / zoom, srcW);
      const cy = 0.5 + (random() - 0.5) * 0.1;
      // The centre goes from one reachable edge to the other, so the motion lasts the whole
      // clip instead of waiting against the border of the picture (roadmap 2026-12-16).
      const left = { zoom, cx: lo, cy };
      const right = { zoom, cx: hi, cy };
      // pan_left: the camera moves left (from the right edge to the left one).
      return pattern === "pan_left"
        ? { type: "ken_burns", pattern, from: right, to: left, easing: "linear" }
        : { type: "ken_burns", pattern, from: left, to: right, easing: "linear" };
    }
    default: {
      const coverH = coverWidth(srcW, srcH, outAspect) / outAspect;
      const zoom = Math.max(1, (coverH * (1 + MIN_TRAVEL)) / srcH);
      const h = coverH / zoom;
      const [lo, hi] = centreRange(h, srcH);
      // Vertical pans keep away from the very top and bottom (sky, captions of old photos)
      // while there is room for it; otherwise they use all the height there is.
      const calmLo = Math.max(lo, 0.25);
      const calmHi = Math.min(hi, 0.75);
      const calm = (calmHi - calmLo) * srcH >= MIN_TRAVEL * h;
      const top = { zoom, cx: 0.5, cy: calm ? calmLo : lo };
      const bottom = { zoom, cx: 0.5, cy: calm ? calmHi : hi };
      return pattern === "pan_up"
        ? { type: "ken_burns", pattern, from: bottom, to: top, easing: "linear" }
        : { type: "ken_burns", pattern, from: top, to: bottom, easing: "linear" };
    }
  }
}
