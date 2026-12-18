// The tilted view of a map (ADR 0085): the flat map seen at an angle, near at the bottom and far
// at the top. The map's shapes are drawn flat on a scratch canvas and laid back row by row;
// markers, routes and names are placed through the same projection and stay upright. Both the
// preview and the render draw it this way, so they match.

import { DESIGN_H, DESIGN_W, type Ctx2D, type Layer } from "../scene";

export const MAP_VIEWS = ["flat", "tilt"] as const;
export type MapView = (typeof MAP_VIEWS)[number];

/** How many times larger the bottom row is than the top one (the usual tilt). */
export const TILT_ZOOM = 1.7;

/**
 * The tilt of a "Tilt" slider (ADR 0091), 0..100: 0 is flat, 50 the usual tilt, 100 steep.
 * As a zoom of the bottom row over the top one.
 */
export const tiltZoomOf = (amount: number): number => 1 + (1.4 * Math.max(0, Math.min(100, amount))) / 100;

/** Design px per strip the map is laid back in (about two device px at 1080p). */
const STRIP = 2;

/** Scale of the row at height v (0 top, 1 bottom): it grows linearly, as on a ground plane. */
const rowScale = (v: number, zoom: number): number => 1 + (zoom - 1) * v;

/** The flat row shown at height v of the frame (design units). */
const sourceRow = (v: number, zoom: number): number => (DESIGN_H * Math.log(rowScale(v, zoom))) / Math.log(zoom);

/** Where a point of the flat frame appears in the tilted one. */
export function tiltPoint(x: number, y: number, zoom = TILT_ZOOM): [number, number] {
  if (zoom <= 1.001) return [x, y];
  const s = zoom ** (y / DESIGN_H);
  const v = (s - 1) / (zoom - 1);
  return [DESIGN_W / 2 + (x - DESIGN_W / 2) * s, v * DESIGN_H];
}

/** The scale a point of the flat frame is shown at (sizes of signs near and far). */
export const tiltScale = (y: number, zoom = TILT_ZOOM): number => zoom ** (y / DESIGN_H);

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
let scratch: AnyCanvas | null = null;

function scratchFor(w: number, h: number): AnyCanvas {
  if (!scratch) scratch = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : document.createElement("canvas");
  if (scratch.width !== w || scratch.height !== h) {
    scratch.width = w;
    scratch.height = h;
  }
  return scratch;
}

/** Draws `draw` (flat, in design units) onto `ctx` laid back; `haze` darkens the far rows. */
export function drawTilted(ctx: Ctx2D, draw: (c: Ctx2D) => void, haze = 0, zoom = TILT_ZOOM): void {
  const t = ctx.getTransform();
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  if (!w || !h) return;
  const canvas = scratchFor(w, h);
  const s = canvas.getContext("2d") as Ctx2D | null;
  if (!s) return;
  s.setTransform(1, 0, 0, 1, 0, 0);
  s.clearRect(0, 0, w, h);
  s.setTransform(t);
  s.save();
  draw(s);
  s.restore();
  // Device px of a design point of the flat frame (the context only scales and moves).
  const dx = (x: number) => t.a * x + t.e;
  const dy = (y: number) => t.d * y + t.f;
  const rows = Math.ceil(DESIGN_H / STRIP);
  for (let i = 0; i < rows; i++) {
    const a = i * STRIP;
    const b = Math.min(DESIGN_H, a + STRIP);
    const y0 = sourceRow(a / DESIGN_H, zoom);
    const y1 = sourceRow(b / DESIGN_H, zoom);
    const half = DESIGN_W / (2 * rowScale((a + b) / (2 * DESIGN_H), zoom));
    const sx = dx(DESIGN_W / 2 - half);
    const sy = dy(y0);
    // A hair of overlap hides the seams between strips.
    ctx.drawImage(canvas, sx, sy, dx(DESIGN_W / 2 + half) - sx, Math.max(0.5, dy(y1) - sy), 0, a, DESIGN_W, b - a + 0.35);
  }
  if (haze > 0) {
    ctx.save();
    const g = ctx.createLinearGradient(0, 0, 0, DESIGN_H * 0.45);
    g.addColorStop(0, `rgba(0,0,0,${haze})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H * 0.45);
    ctx.restore();
  }
}

/** A layer of the map's shapes, laid back when the view is tilted. */
export const tiltedLayer = (layer: Layer, view: MapView, haze = 0, zoom = TILT_ZOOM): Layer =>
  view === "tilt" && zoom > 1.001 ? { ...layer, draw: (c, p, f) => drawTilted(c, (s) => layer.draw(s, p, f), haze, zoom) } : layer;
