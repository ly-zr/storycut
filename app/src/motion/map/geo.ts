// Geometry of animated maps (ADR 0024): the projection, views of the map and the camera that
// moves between them. Pure arithmetic, so the preview and the baked frames match.
//
// Map units: x is the longitude in degrees; y is the Mercator ordinate in degrees, growing
// southwards (y = -mercator(lat)), so it runs the same way as the frame's y.

import { DESIGN_H, DESIGN_W, isTallDesign, safeBottom, safeTop } from "../scene";

export const MAX_LAT = 84;

const RAD = Math.PI / 180;

/** Map y of a latitude (degrees); poles are clamped to ±84°. */
export function mercY(lat: number): number {
  const phi = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * RAD;
  return -Math.log(Math.tan(Math.PI / 4 + phi / 2)) / RAD;
}

/** Latitude of a map y. */
export const latOf = (y: number): number => (2 * Math.atan(Math.exp(-y * RAD)) - Math.PI / 2) / RAD;

export const project = (lon: number, lat: number): [number, number] => [lon, mercY(lat)];

/** A box in map units. */
export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const emptyBounds = (): Bounds => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

export function extend(b: Bounds, x: number, y: number): void {
  if (x < b.x0) b.x0 = x;
  if (x > b.x1) b.x1 = x;
  if (y < b.y0) b.y0 = y;
  if (y > b.y1) b.y1 = y;
}

export function union(a: Bounds, b: Bounds): Bounds {
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

export const isEmpty = (b: Bounds): boolean => !(b.x1 >= b.x0 && b.y1 >= b.y0);

export const overlaps = (a: Bounds, b: Bounds): boolean => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

export const shifted = (b: Bounds, dx: number): Bounds => ({ x0: b.x0 + dx, y0: b.y0, x1: b.x1 + dx, y1: b.y1 });

// -- views ------------------------------------------------------------------------------------

/** What the frame shows: the centre of the frame and its width, in map units. */
export interface View {
  x: number;
  y: number;
  w: number;
}

/** The narrowest and the widest view a template may show. */
export const MIN_VIEW = 1.5;
export const MAX_VIEW = 340;

/** Height over width of the frame the map fills (the design space can be tall, ADR 0089). */
const aspect = (): number => DESIGN_H / DESIGN_W;

/**
 * Where the centre of a view lands on the frame (design units, from the top). In a Short's
 * tall frame it is the middle of the part graphics may use, above the captions (ADR 0089).
 */
export const focusY = (): number => (isTallDesign() ? (safeTop() + safeBottom()) / 2 : DESIGN_H / 2);

/** Height over width of the part a view is fitted into: the safe part of a tall frame. */
const fitAspect = (): number => (isTallDesign() ? (safeBottom() - safeTop()) / DESIGN_W : aspect());

/** Screen pixels (design units) per map unit. */
export const scaleOf = (v: View): number => DESIGN_W / v.w;

export function viewBounds(v: View): Bounds {
  const k = DESIGN_W / v.w;
  return { x0: v.x - v.w / 2, y0: v.y - focusY() / k, x1: v.x + v.w / 2, y1: v.y + (DESIGN_H - focusY()) / k };
}

/** Where a point of the map lands on the frame. */
export function toScreen(v: View, x: number, y: number): [number, number] {
  const k = scaleOf(v);
  return [DESIGN_W / 2 + (x - v.x) * k, focusY() + (y - v.y) * k];
}

/**
 * The view that shows a box with room around it: `pad` is the share of the frame left on
 * each side; the view is at least `minW` wide (and never below MIN_VIEW unless `minW` is).
 */
export function fitView(b: Bounds, pad = 0.12, minW = 6): View {
  if (isEmpty(b)) return { x: 0, y: mercY(20), w: MAX_VIEW };
  const usable = 1 - 2 * pad;
  const w = Math.max((b.x1 - b.x0) / usable, (b.y1 - b.y0) / fitAspect() / usable, minW);
  return keepInside({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, w: Math.min(MAX_VIEW, w) }, Math.min(MIN_VIEW, minW));
}

/**
 * Keeps a view off the clamped poles (the map has nothing there), and no narrower than
 * `narrowest` (a battlefield, ADR 0029, may be narrower than MIN_VIEW).
 */
export function keepInside(v: View, narrowest = MIN_VIEW): View {
  const w = Math.max(narrowest, Math.min(MAX_VIEW, v.w));
  const half = (w * aspect()) / 2;
  const top = mercY(MAX_LAT);
  const bottom = mercY(-MAX_LAT + 20); // Antarctica's coast is of no use to a story
  const y = half * 2 >= bottom - top ? (top + bottom) / 2 : Math.max(top + half, Math.min(bottom - half, v.y));
  return { x: v.x, y, w };
}

/** A view `factor` times wider round the same centre. */
export const widened = (v: View, factor: number): View => keepInside({ ...v, w: v.w * factor });

/**
 * The smooth zoom between two views (van Wijk and Nuij, "Smooth and efficient zooming and
 * panning"): far apart, the camera rises, pans and comes down. `u` is 0..1.
 */
export function zoomBetween(a: View, b: View, u: number): View {
  const rho = Math.SQRT2;
  const rho2 = 2;
  const rho4 = 4;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d2 = dx * dx + dy * dy;
  const w0 = a.w;
  const w1 = b.w;
  if (d2 < 1e-12) {
    const S = Math.log(w1 / w0) / rho;
    return { x: a.x + u * dx, y: a.y + u * dy, w: w0 * Math.exp(rho * u * S) };
  }
  const d1 = Math.sqrt(d2);
  const b0 = (w1 * w1 - w0 * w0 + rho4 * d2) / (2 * w0 * rho2 * d1);
  const b1 = (w1 * w1 - w0 * w0 - rho4 * d2) / (2 * w1 * rho2 * d1);
  const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
  const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
  const S = (r1 - r0) / rho;
  const s = u * S;
  const coshr0 = Math.cosh(r0);
  const k = (w0 / (rho2 * d1)) * (coshr0 * Math.tanh(rho * s + r0) - Math.sinh(r0));
  return { x: a.x + k * dx, y: a.y + k * dy, w: (w0 * coshr0) / Math.cosh(rho * s + r0) };
}

/** Kilometres per design pixel at the centre of a view. */
export function kmPerPixel(v: View): number {
  const lat = latOf(v.y);
  return (6371 * RAD * Math.cos(lat * RAD)) / scaleOf(v);
}

/** Every `step` degrees: meridians and parallels covering a box (a graticule). */
export function graticuleStep(w: number): number {
  for (const step of [1, 2, 5, 10, 15, 30]) if (w / step <= 14) return step;
  return 30;
}

/**
 * Longitudes moved by a turn where that keeps a group of places together: places on both
 * sides of the 180th meridian (Tokyo and Hawaii) are framed across the Pacific, not across
 * the whole world. The widest gap between the places is left outside the frame.
 */
export function unwrapLongitudes(xs: readonly number[]): number[] {
  if (xs.length < 2) return [...xs];
  const sorted = [...xs].sort((a, b) => a - b);
  // The gap round the back of the globe, from the last place to the first one.
  let gap = sorted[0]! + 360 - sorted[sorted.length - 1]!;
  let cut = -Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const g = sorted[i]! - sorted[i - 1]!;
    if (g > gap) {
      gap = g;
      cut = sorted[i]!;
    }
  }
  // Places west of the widest gap move a turn east, to follow the others.
  return cut === -Infinity ? [...xs] : xs.map((x) => (x < cut ? x + 360 : x));
}
