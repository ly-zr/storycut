// Scale, position, rotation and crop of a picture clip (docs/timeline.md, ADR 0014).
//
// A clip's picture is made in four steps, the same in the WebGL and canvas previews and the
// Python render:
//   1. crop: `crop` = [left, top, right, bottom] fractions of the source are cut away;
//   2. window: the Ken Burns window (or the centred cover window) is taken from what is left
//      and scaled to the output size — the clip frame;
//   3. filters and the fade, in the clip frame's pixels;
//   4. placement: the clip frame is scaled by `scale` around its centre, rotated by
//      `rotation` degrees clockwise and moved by `x`, `y` (fractions of the output width and
//      height). What it does not cover is black.
// Placement is an affine map; drawing goes through its inverse (output pixel → clip frame).

import type { Clip, Transform } from "../engine/types";
import { handheldRect, isKenBurns, motionRect, viewRect, type Rect } from "./kenBurns";

export const IDENTITY_TRANSFORM: Transform = { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] };

/** Ranges of the values; anything outside is clamped when drawn and when edited. */
export const TRANSFORM_LIMITS = {
  scale: { min: 0.05, max: 8 },
  x: { min: -2, max: 2 },
  y: { min: -2, max: 2 },
  rotation: { min: -180, max: 180 },
  /** Each side; together at most 90% of the source stays cut away. */
  crop: { min: 0, max: 0.45 },
} as const;

/** out.x = xx·in.x + xy·in.y + x0; out.y = yx·in.x + yy·in.y + y0 (continuous pixel coordinates). */
export interface Affine {
  xx: number;
  xy: number;
  x0: number;
  yx: number;
  yy: number;
  y0: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** Rotation in (-180, 180]. */
export function wrapDegrees(deg: number): number {
  const r = ((deg % 360) + 360) % 360;
  return r > 180 ? r - 360 : r;
}

/** A transform with every value present and inside its range (old or hand-edited projects). */
export function normalizeTransform(tr: Partial<Transform> | null | undefined): Transform {
  const L = TRANSFORM_LIMITS;
  const crop = Array.isArray(tr?.crop) ? tr.crop : [];
  return {
    scale: clamp(num(tr?.scale, 1), L.scale.min, L.scale.max),
    x: clamp(num(tr?.x, 0), L.x.min, L.x.max),
    y: clamp(num(tr?.y, 0), L.y.min, L.y.max),
    rotation: wrapDegrees(num(tr?.rotation, 0)),
    crop: [0, 1, 2, 3].map((i) => clamp(num(crop[i], 0), L.crop.min, L.crop.max)) as Transform["crop"],
  };
}

/** True when the placement step changes nothing (crop may still be set). */
export function isPlacementIdentity(tr: Transform): boolean {
  return tr.scale === 1 && tr.x === 0 && tr.y === 0 && tr.rotation === 0;
}

export const isTransformIdentity = (tr: Transform): boolean => isPlacementIdentity(tr) && tr.crop.every((v) => v === 0);

/** The part of the source left after cropping, in source pixels. */
export function cropRegion(tr: Transform, srcW: number, srcH: number): Rect {
  const [l, t, r, b] = tr.crop;
  return { x: l * srcW, y: t * srcH, w: (1 - l - r) * srcW, h: (1 - t - b) * srcH };
}

/** The window of the source a clip shows at `t`: crop, then the Ken Burns or cover window. */
export function clipWindow(clip: Clip, t: number, source: { width: number; height: number }, aspect: number): Rect {
  const region = cropRegion(normalizeTransform(clip.transform), source.width, source.height);
  const length = Math.round((clip.out_us - clip.in_us) / clip.speed); // clipLength (compositor.ts)
  const u = (t - clip.start_us) / Math.max(1, length);
  const motion = isKenBurns(clip.motion) ? clip.motion : null;
  const moved = motion ? motionRect(motion, u, region.w, region.h, aspect) : viewRect({ zoom: 1, cx: 0.5, cy: 0.5 }, region.w, region.h, aspect);
  const r = motion?.handheld ? handheldRect(moved, region.w, region.h, (t - clip.start_us) / 1e6, motion.handheld) : moved;
  return { x: region.x + r.x, y: region.y + r.y, w: r.w, h: r.h };
}

/** Clip frame → output: p = C + scale·R(rotation)·(q − centre). */
export function forwardPlacement(tr: Transform, w: number, h: number): Affine {
  const rad = (tr.rotation * Math.PI) / 180;
  const cos = Math.cos(rad) * tr.scale;
  const sin = Math.sin(rad) * tr.scale;
  const cx = w / 2 + tr.x * w;
  const cy = h / 2 + tr.y * h;
  return { xx: cos, xy: -sin, x0: cx - (cos * w) / 2 + (sin * h) / 2, yx: sin, yy: cos, y0: cy - (sin * w) / 2 - (cos * h) / 2 };
}

/** Output → clip frame: q = centre + R(−rotation)·(p − C) / scale. */
export function inversePlacement(tr: Transform, w: number, h: number): Affine {
  const rad = (tr.rotation * Math.PI) / 180;
  const cos = Math.cos(rad) / tr.scale;
  const sin = Math.sin(rad) / tr.scale;
  const cx = w / 2 + tr.x * w;
  const cy = h / 2 + tr.y * h;
  return { xx: cos, xy: sin, x0: w / 2 - cos * cx - sin * cy, yx: -sin, yy: cos, y0: h / 2 + sin * cx - cos * cy };
}

export const applyAffine = (m: Affine, x: number, y: number): [number, number] => [m.xx * x + m.xy * y + m.x0, m.yx * x + m.yy * y + m.y0];

/** Corners of the placed clip frame in the output (top-left, top-right, bottom-right, bottom-left). */
export function placedCorners(tr: Transform, w: number, h: number): [number, number][] {
  const m = forwardPlacement(tr, w, h);
  return [
    applyAffine(m, 0, 0),
    applyAffine(m, w, 0),
    applyAffine(m, w, h),
    applyAffine(m, 0, h),
  ];
}
