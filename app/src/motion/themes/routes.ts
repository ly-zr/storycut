// How each theme draws a route on a map (ADR 0026), side by side so that no shape repeats: a
// tapering arrow of gold light (Cinematic), a tapering arrow of red ink with a barbed head
// (Staff map, as in the approved prototype), an even arrow with a flat head in a white casing
// (Analytic), a wobbling stroke of marker with an open head (Noir), a thin glowing track with
// chevrons and a hollow head (Science), and a dotted trail of gold ink ending in a leaf
// (Legend). A route's colour is the theme's chart colour `i`, so its key in a legend matches.

import type { Ctx2D } from "../scene";
import type { ChartPoint, RouteStyle, ThemeMap } from "../types";
import { rng } from "../keys";
import { atHead, pathHead, polylineShare, strokePath, taper, withAlpha, type Taper } from "./shared";

export type RouteDraw = ThemeMap["route"];

const colorOf = (colors: readonly string[], i: number): string => colors[((i % colors.length) + colors.length) % colors.length]!;

/** Traces the body of a tapering arrow, with `head` adding the points between its two edges. */
function arrowPath(ctx: Ctx2D, t: Taper, head: (base: [number, number], nx: number, ny: number) => [number, number][]): void {
  ctx.beginPath();
  t.left.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  // Normal of the head, to its left.
  for (const [x, y] of head(t.base, -t.dy, t.dx)) ctx.lineTo(x, y);
  for (let i = t.right.length - 1; i >= 0; i--) ctx.lineTo(t.right[i]![0], t.right[i]![1]);
  ctx.closePath();
}

const cut = (pts: readonly ChartPoint[], share: number) => polylineShare(pts, share).path;

/** Cinematic: a tapering arrow of light with a plain triangular head and a bright tip. */
export const cinematicRoute =
  (colors: readonly string[]): RouteDraw =>
  (ctx, pts, share, i, style?: RouteStyle) => {
    const t = taper(cut(pts, share), 7, 16, 30);
    if (!t) return;
    const color = style?.color ?? colorOf(colors, i);
    const hw = 16 * 1.05;
    ctx.save();
    ctx.shadowColor = withAlpha(color, 0.9);
    ctx.shadowBlur = 24;
    ctx.fillStyle = withAlpha(color, 0.95);
    arrowPath(ctx, t, style?.bare ? () => [] : ([bx, by], nx, ny) => [[bx + nx * hw, by + ny * hw], t.tip, [bx - nx * hw, by - ny * hw]]);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const [x, y] = t.tip;
    const g = ctx.createRadialGradient(x, y, 0, x, y, 40);
    g.addColorStop(0, "rgba(255,240,205,.8)");
    g.addColorStop(1, withAlpha(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x - 40, y - 40, 80, 80);
    ctx.restore();
  };

/** Staff map: a tapering arrow of ink with a dark edge and a heavy head barbed backwards. */
export const staffRoute =
  (colors: readonly string[]): RouteDraw =>
  (ctx, pts, share, i, style?: RouteStyle) => {
    const t = taper(cut(pts, share), 6, 15, 34);
    if (!t) return;
    const color = style?.color ?? colorOf(colors, i);
    const hw = 19;
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = "rgba(40,14,8,.8)";
    ctx.lineWidth = 1.2;
    ctx.lineJoin = "miter";
    arrowPath(ctx, t, style?.bare ? () => [] : ([bx, by], nx, ny) => {
      // The barbs reach back past the base; the head meets the body at a notch.
      const back = 9;
      return [
        [bx - t.dx * back + nx * hw, by - t.dy * back + ny * hw],
        t.tip,
        [bx - t.dx * back - nx * hw, by - t.dy * back - ny * hw],
      ];
    });
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

/** Analytic: an even band with a wide flat head, cased in white so it reads over any fill. */
export const analyticRoute =
  (colors: readonly string[]): RouteDraw =>
  (ctx, pts, share, i, style?: RouteStyle) => {
    const t = taper(cut(pts, share), 10, 10, 24);
    if (!t) return;
    const color = style?.color ?? colorOf(colors, i);
    const hw = 19;
    ctx.save();
    ctx.lineJoin = "round";
    arrowPath(ctx, t, style?.bare ? () => [] : ([bx, by], nx, ny) => [
      [bx + nx * hw, by + ny * hw],
      t.tip,
      [bx - nx * hw, by - ny * hw],
    ]);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  };

/**
 * Points of a path pushed off it by a slow, fixed wobble of `amp` px (a hand-drawn line); the
 * wobble follows the distance walked, so it does not change as the line grows.
 */
function wobbled(path: readonly (readonly [number, number])[], amp: number, seed: number): [number, number][] {
  const r = rng(seed);
  const p1 = r() * 6.28;
  const p2 = r() * 6.28;
  let walked = 0;
  return path.map(([x, y], i) => {
    const a = path[Math.max(0, i - 1)]!;
    const b = path[Math.min(path.length - 1, i + 1)]!;
    if (i) walked += Math.hypot(x - path[i - 1]![0], y - path[i - 1]![1]);
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const k = amp * (Math.sin(walked * 0.021 + p1) * 0.7 + Math.sin(walked * 0.057 + p2) * 0.3);
    return [x - ((b[1] - a[1]) / d) * k, y + ((b[0] - a[0]) / d) * k];
  });
}

/** Noir: a broad, wobbling stroke of marker that ends in an open head of two strokes. */
export const noirRoute =
  (colors: readonly string[]): RouteDraw =>
  (ctx, pts, share, i, style?: RouteStyle) => {
    const path = wobbled(cut(pts, share), 2.6, 11 + i * 7);
    const head = pathHead(path);
    if (!head) return;
    const color = style?.color ?? colorOf(colors, i);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha *= 0.9;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = "rgba(0,0,0,.6)";
    ctx.shadowBlur = 5;
    ctx.shadowOffsetY = 2;
    ctx.lineWidth = 9;
    strokePath(ctx, path);
    ctx.lineWidth = 7;
    // A unit sign goes where the head would be.
    if (style?.bare) return ctx.restore();
    atHead(ctx, head, () => {
      ctx.beginPath();
      ctx.moveTo(-30, -19);
      ctx.lineTo(2, 0);
      ctx.moveTo(-27, 21);
      ctx.lineTo(2, 0);
      ctx.stroke();
    });
    ctx.restore();
  };

/** Science: a thin glowing track with chevrons along it and a hollow triangle at its head. */
export const scienceRoute =
  (colors: readonly string[]): RouteDraw =>
  (ctx, pts, share, i, style?: RouteStyle) => {
    const path = cut(pts, share);
    const head = pathHead(path);
    if (!head) return;
    const color = style?.color ?? colorOf(colors, i);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.shadowColor = withAlpha(color, 0.7);
    ctx.shadowBlur = 12;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = "round";
    strokePath(ctx, path);
    ctx.beginPath();
    ctx.arc(path[0]![0], path[0]![1], 4, 0, Math.PI * 2);
    ctx.fill();
    // Chevrons every 38 px, pointing the way.
    ctx.lineWidth = 2;
    ctx.globalAlpha *= 0.85;
    let next = 30;
    let walked = 0;
    for (let k = 1; k < path.length; k++) {
      const [ax, ay] = path[k - 1]!;
      const [bx, by] = path[k]!;
      const l = Math.hypot(bx - ax, by - ay);
      while (l > 0 && walked + l >= next) {
        const u = (next - walked) / l;
        if (next < walked + l && Math.hypot(head.x - (ax + (bx - ax) * u), head.y - (ay + (by - ay) * u)) > 40)
          atHead(ctx, { x: ax + (bx - ax) * u, y: ay + (by - ay) * u, dx: (bx - ax) / l, dy: (by - ay) / l }, () => {
            ctx.beginPath();
            ctx.moveTo(-5, -7);
            ctx.lineTo(3, 0);
            ctx.lineTo(-5, 7);
            ctx.stroke();
          });
        next += 38;
      }
      walked += l;
    }
    ctx.globalAlpha /= 0.85;
    ctx.fillStyle = "rgba(2,8,18,.92)";
    ctx.lineWidth = 2;
    // A unit sign goes where the head would be.
    if (style?.bare) return ctx.restore();
    atHead(ctx, head, () => {
      ctx.beginPath();
      ctx.moveTo(2, 0);
      ctx.lineTo(-24, -13);
      ctx.lineTo(-24, 13);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();
  };

/** Legend: a trail of gold ink dots, as on an old map of a journey, ending in a slim leaf. */
export const legendRoute =
  (colors: readonly string[]): RouteDraw =>
  (ctx, pts, share, i, style?: RouteStyle) => {
    const path = cut(pts, share);
    const head = pathHead(path);
    if (!head) return;
    const color = style?.color ?? colorOf(colors, i);
    ctx.save();
    ctx.fillStyle = color;
    ctx.shadowColor = "rgba(20,10,0,.85)";
    ctx.shadowBlur = 8;
    let next = 0;
    let walked = 0;
    for (let k = 1; k < path.length; k++) {
      const [ax, ay] = path[k - 1]!;
      const [bx, by] = path[k]!;
      const l = Math.hypot(bx - ax, by - ay);
      while (l > 0 && walked + l >= next) {
        const u = (next - walked) / l;
        const x = ax + (bx - ax) * u;
        const y = ay + (by - ay) * u;
        // Dots stop short of the leaf.
        if (Math.hypot(head.x - x, head.y - y) > 30) {
          ctx.beginPath();
          ctx.arc(x, y, 3.6, 0, Math.PI * 2);
          ctx.fill();
        }
        next += 14;
      }
      walked += l;
    }
    // A unit sign goes where the head would be.
    if (style?.bare) return ctx.restore();
    atHead(ctx, head, () => {
      ctx.beginPath();
      ctx.moveTo(3, 0);
      ctx.quadraticCurveTo(-16, -13, -40, 0);
      ctx.quadraticCurveTo(-16, 13, 3, 0);
      ctx.fill();
    });
    ctx.restore();
  };
