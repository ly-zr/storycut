// Drawing helpers the themes share: canvases for textures made once per page, seeded noise,
// vignettes and small path tools. Only mechanics live here; every look stays in its theme.

import { rng } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D } from "../scene";

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

export function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

const textures = new Map<string, AnyCanvas>();

/** A texture drawn once and kept for the page (deterministic: the same on every run). */
export function texture(key: string, w: number, h: number, paint: (g: Ctx2D) => void): AnyCanvas {
  let c = textures.get(key);
  if (!c) {
    c = makeCanvas(w, h);
    paint(c.getContext("2d") as Ctx2D);
    textures.set(key, c);
  }
  return c;
}

/** 256×256 of grey noise (seeded). */
export const noiseTile = (seed: number): AnyCanvas =>
  texture(`noise${seed}`, 256, 256, (g) => {
    const image = g.createImageData(256, 256);
    const r = rng(seed);
    for (let i = 0; i < image.data.length; i += 4) {
      const v = Math.floor(r() * 256);
      image.data[i] = image.data[i + 1] = image.data[i + 2] = v;
      image.data[i + 3] = 255;
    }
    g.putImageData(image, 0, 0);
  });

/** Moving film grain over the whole frame: a new offset every frame. */
export function grain(ctx: Ctx2D, frame: number, alpha: number, seed = 7, scale = 1.5): void {
  ctx.save();
  const r = rng(frame + 3);
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "overlay";
  const tile = noiseTile(seed);
  const size = 256 * scale;
  const ox = -Math.floor(r() * 256);
  const oy = -Math.floor(r() * 256);
  for (let y = oy; y < DESIGN_H; y += size) for (let x = ox; x < DESIGN_W; x += size) ctx.drawImage(tile, x, y, size, size);
  ctx.restore();
}

/** Darkens the corners: `color` is "r,g,b"; `inner`/`outer` are radii from the centre. */
export function vignette(ctx: Ctx2D, strength: number, color = "0,0,0", inner = 300, outer = 1150): void {
  if (strength <= 0) return;
  const v = ctx.createRadialGradient(DESIGN_W / 2, DESIGN_H / 2, inner, DESIGN_W / 2, DESIGN_H / 2, outer);
  v.addColorStop(0, `rgba(${color},0)`);
  v.addColorStop(1, `rgba(${color},${strength})`);
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
}

/** Runs `draw` with the horizontal drawing turned to run downwards from (x, y). */
export function oriented(ctx: Ctx2D, x: number, y: number, vertical: boolean, draw: () => void): void {
  if (!vertical) {
    draw();
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.PI / 2);
  ctx.translate(-x, -y);
  draw();
  ctx.restore();
}

/** A seed made from numbers (box sizes, positions), so jitter is stable for one element. */
export const seedOf = (...n: number[]): number => n.reduce((s, v) => (s * 31 + Math.round(v)) % 2147483647, 17);

export const clamp = (v: number, lo = 0, hi = 1): number => Math.max(lo, Math.min(hi, v));

/** Parallel lines at `angle` (radians) every `step` across a box (clip to the shape first). */
export function hatch(ctx: Ctx2D, x: number, y: number, w: number, h: number, angle: number, step: number): void {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const reach = Math.hypot(w, h) / 2 + step;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  ctx.beginPath();
  for (let d = -reach; d <= reach; d += step) {
    const px = cx - dy * d;
    const py = cy + dx * d;
    ctx.moveTo(px - dx * reach, py - dy * reach);
    ctx.lineTo(px + dx * reach, py + dy * reach);
  }
  ctx.stroke();
}

/** A pie wedge from the centre, angles in radians (clockwise from +x). */
export function wedge(ctx: Ctx2D, cx: number, cy: number, r: number, a0: number, a1: number): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, r, a0, a1);
  ctx.closePath();
}

/**
 * A polyline cut at `share` of its length: the points drawn (the last one may lie inside a
 * segment) and how many of the given points it has fully passed.
 */
export function polylineShare(pts: readonly (readonly [number, number])[], share: number): { path: [number, number][]; passed: number } {
  if (!pts.length) return { path: [], passed: 0 };
  const lens: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
    lens.push(l);
    total += l;
  }
  const s = clamp(share);
  if (total <= 0) return { path: [[pts[0]![0], pts[0]![1]]], passed: s > 0 ? pts.length : 0 };
  let left = total * s;
  const path: [number, number][] = [[pts[0]![0], pts[0]![1]]];
  let passed = s > 0 ? 1 : 0;
  for (let i = 1; i < pts.length; i++) {
    const l = lens[i - 1]!;
    if (left >= l - 1e-6) {
      path.push([pts[i]![0], pts[i]![1]]);
      passed = i + 1;
      left -= l;
    } else {
      const u = l > 0 ? left / l : 0;
      if (u > 0) path.push([pts[i - 1]![0] + (pts[i]![0] - pts[i - 1]![0]) * u, pts[i - 1]![1] + (pts[i]![1] - pts[i - 1]![1]) * u]);
      break;
    }
  }
  return { path, passed };
}

/**
 * The leading end of a path and the direction it travels there (a unit vector), or null for a
 * path too short to have one. Arrowheads are drawn in this frame.
 */
export function pathHead(path: readonly (readonly [number, number])[]): { x: number; y: number; dx: number; dy: number } | null {
  for (let i = path.length - 1; i > 0; i--) {
    const [x, y] = path[path.length - 1]!;
    const [px, py] = path[i - 1]!;
    const l = Math.hypot(x - px, y - py);
    if (l > 0.01) return { x, y, dx: (x - px) / l, dy: (y - py) / l };
  }
  return null;
}

/** Runs `draw` in the frame of an arrowhead: origin at the tip, +x pointing forward. */
export function atHead(ctx: Ctx2D, head: { x: number; y: number; dx: number; dy: number }, draw: () => void): void {
  ctx.save();
  ctx.translate(head.x, head.y);
  ctx.rotate(Math.atan2(head.dy, head.dx));
  draw();
  ctx.restore();
}

/** Strokes a path of points (a no-op for fewer than two). */
export function strokePath(ctx: Ctx2D, path: readonly (readonly [number, number])[]): void {
  if (path.length < 2) return;
  ctx.beginPath();
  path.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.stroke();
}

/**
 * Points round an ellipse centred at (cx, cy), from angle `a0` (radians, clockwise from +x)
 * through `sweep`; `wobble` (share of the radius) and `seed` make a hand-drawn line.
 */
export function ellipsePoints(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  a0: number,
  sweep: number,
  wobble = 0,
  seed = 1,
): [number, number][] {
  const steps = Math.max(8, Math.ceil(Math.abs(sweep) * 24));
  const r = rng(seed);
  const phase = r() * Math.PI * 2;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (sweep * i) / steps;
    const k = 1 + wobble * Math.sin(a * 3 + phase) + wobble * 0.5 * Math.sin(a * 7 + phase * 2);
    pts.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
  }
  return pts;
}

/** The outline of a box as a closed polyline, starting from the middle of its top edge. */
export function boxPoints(b: { x: number; y: number; w: number; h: number }): [number, number][] {
  const mx = b.x + b.w / 2;
  return [
    [mx, b.y],
    [b.x + b.w, b.y],
    [b.x + b.w, b.y + b.h],
    [b.x, b.y + b.h],
    [b.x, b.y],
    [mx, b.y],
  ];
}

/** The outline of a tapering arrow along a path (see `taper`). */
export interface Taper {
  /** The body: its left edge forwards, then its right edge back (a closed polygon). */
  left: [number, number][];
  right: [number, number][];
  /** Where the body ends and the head begins, the tip, and the way the head points. */
  base: [number, number];
  tip: [number, number];
  dx: number;
  dy: number;
}

/**
 * A body that widens from `w0` to `w1` along a path and stops `headL` short of its end, where
 * a head is drawn; null for a path too short to show. Widths follow the length drawn, so the
 * arrow keeps its look as it grows.
 */
export function taper(path: readonly (readonly [number, number])[], w0: number, w1: number, headL: number): Taper | null {
  const head = pathHead(path);
  if (!head) return null;
  let total = 0;
  for (let i = 1; i < path.length; i++) total += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]);
  if (total < 2) return null;
  const hl = Math.min(headL, total * 0.7);
  const body = polylineShare(path, (total - hl) / total).path;
  const n = body.length;
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  let walked = 0;
  for (let i = 0; i < n; i++) {
    if (i) walked += Math.hypot(body[i]![0] - body[i - 1]![0], body[i]![1] - body[i - 1]![1]);
    const a = body[Math.max(0, i - 1)]!;
    const b = body[Math.min(n - 1, i + 1)]!;
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    const d = Math.hypot(dx, dy);
    if (d < 1e-6) {
      dx = head.dx;
      dy = head.dy;
    } else {
      dx /= d;
      dy /= d;
    }
    const w = (w0 + (w1 - w0) * (total > hl ? walked / (total - hl) : 1)) / 2;
    left.push([body[i]![0] - dy * w, body[i]![1] + dx * w]);
    right.push([body[i]![0] + dy * w, body[i]![1] - dx * w]);
  }
  return { left, right, base: body[n - 1]!, tip: [head.x, head.y], dx: head.dx, dy: head.dy };
}

/** A hex colour ("#rrggbb") at an opacity, as rgba(). */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  return `rgba(${parseInt(m[1]!, 16)},${parseInt(m[2]!, 16)},${parseInt(m[3]!, 16)},${alpha})`;
}
