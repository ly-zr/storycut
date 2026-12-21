// Unit signs of every theme (docs/motion-design.md#обозначения-армий), side by side so that no
// form repeats, as in the approved prototype: a "stained glass" silhouette of light standing in
// a pool of light (Cinematic), a paper counter of a staff board, hatched in the side's colour
// with the figure in ink (Staff map), a white disc in a ring of the side's colour with a flat
// pictogram (Analytic), a figure cut out of newsprint and pinned askew with a red pin (Noir), an
// instrument hexagon with a glowing wireframe and scan lines (Science), and a heraldic shield
// with a gilt figure (Legend). Each theme also has its own gait along a route.

import { rng } from "../keys";
import { fitSilhouette, traceFitted, type Silhouette } from "../army/silhouettes";
import type { Ctx2D } from "../scene";
import type { ThemeArmy } from "../types";
import { clamp, withAlpha } from "./shared";

const cubicInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const sineInOut = (t: number): number => -(Math.cos(Math.PI * t) - 1) / 2;

/** A hex colour scaled towards black by `k` (0 black, 1 as is). */
function shade(hex: string, k: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  const c = (s: string) => Math.round(parseInt(s, 16) * k);
  return `rgb(${c(m[1]!)},${c(m[2]!)},${c(m[3]!)})`;
}

const path = (ctx: Ctx2D, sil: Silhouette, cx: number, cy: number, w: number, h: number, flip: boolean): void => {
  ctx.beginPath();
  traceFitted(ctx, sil, cx, cy, w, h, flip);
};

/** Cinematic: no frame; the silhouette, filled with the side's light and outlined bright, glows over a pool of light. */
export const cinematicArmy: ThemeArmy = {
  sides: ["#ffd27a", "#ff5a50"],
  unit(ctx, sil, x, y, size, s) {
    const k = size / 92;
    ctx.save();
    const py = y + size * 0.42;
    const pool = ctx.createRadialGradient(x, py, 0, x, py, size * 0.6);
    pool.addColorStop(0, withAlpha(s.color, 0.42));
    pool.addColorStop(1, withAlpha(s.color, 0));
    ctx.fillStyle = pool;
    ctx.beginPath();
    ctx.ellipse(x, py, size * 0.62, size * 0.13, 0, 0, Math.PI * 2);
    ctx.fill();
    path(ctx, sil, x, y - size * 0.06, size * 1.15, size * 0.9, s.flip);
    const g = ctx.createLinearGradient(0, y - size * 0.5, 0, y + size * 0.4);
    g.addColorStop(0, withAlpha(s.color, 0.95));
    g.addColorStop(1, withAlpha(s.color, 0.25));
    ctx.shadowColor = withAlpha(s.color, 0.85);
    ctx.shadowBlur = size * 0.22;
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.6 * k;
    ctx.strokeStyle = "rgba(255,246,225,.95)";
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#0b111a";
    ctx.fill();
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
  },
  travel: cubicInOut,
  lift: () => 0,
};

const STAFF_INK = "#2c261c";
const STAFF_HOPS = 4;

/** Staff map: a paper counter in a double frame, hatched in the side's colour, the figure in ink; moved by hand in hops. */
export const staffArmy: ThemeArmy = {
  sides: ["#a3261b", "#4a4236"],
  unit(ctx, sil, x, y, size, s) {
    const k = size / 92;
    const w = size * 1.18;
    const h = size * 0.8;
    const lift = clamp(s.lift);
    ctx.save();
    ctx.fillStyle = `rgba(44,38,28,${0.35 - lift * 0.15})`;
    ctx.fillRect(x - w / 2 + (3 + lift * 6) * k, y - h / 2 + (4 + lift * 9) * k, w, h);
    ctx.translate(x, y - lift * 6 * k);
    ctx.fillStyle = "#f4ecd6";
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(-w / 2, -h / 2, w, h);
    ctx.clip();
    ctx.strokeStyle = withAlpha(s.color, 0.32);
    ctx.lineWidth = 1.4 * k;
    for (let d = -w; d < w; d += 5 * k) {
      ctx.beginPath();
      ctx.moveTo(d, h / 2);
      ctx.lineTo(d + h, -h / 2);
      ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = s.color;
    ctx.fillRect(-w / 2, -h / 2, w, h * 0.14);
    ctx.strokeStyle = STAFF_INK;
    ctx.lineWidth = 1.6 * k;
    ctx.strokeRect(-w / 2, -h / 2, w, h);
    ctx.lineWidth = 0.8 * k;
    ctx.strokeRect(-w / 2 + 3.5 * k, -h / 2 + 3.5 * k, w - 7 * k, h - 7 * k);
    path(ctx, sil, 0, h * 0.07, w * 0.8, h * 0.66, s.flip);
    ctx.fillStyle = STAFF_INK;
    ctx.fill();
    ctx.restore();
  },
  travel(u) {
    const hop = Math.min(STAFF_HOPS - 1, Math.floor(clamp(u) * STAFF_HOPS));
    return (hop + cubicInOut(clamp((clamp(u) * STAFF_HOPS - hop) / 0.55))) / STAFF_HOPS;
  },
  lift(u) {
    if (u <= 0 || u >= 1) return 0;
    const f = (u * STAFF_HOPS) % 1;
    return f < 0.55 ? Math.sin((f / 0.55) * Math.PI) : 0;
  },
};

/** Analytic: a white disc with a soft shadow in a ring of the side's colour, a flat pictogram. */
export const analyticArmy: ThemeArmy = {
  sides: ["#1f5fbf", "#cd2d28"],
  unit(ctx, sil, x, y, size, s) {
    const r = size * 0.46;
    ctx.save();
    ctx.shadowColor = "rgba(20,30,45,.28)";
    ctx.shadowBlur = size * 0.11;
    ctx.shadowOffsetY = size * 0.033;
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.lineWidth = r * 0.14;
    ctx.strokeStyle = s.color;
    ctx.beginPath();
    ctx.arc(x, y, r - ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.stroke();
    path(ctx, sil, x, y + r * 0.04, r * 1.25, r * 1.05, s.flip);
    ctx.fillStyle = s.color;
    ctx.fill();
    ctx.restore();
  },
  travel: cubicInOut,
  lift: () => 0,
};

const NOIR_CUTS = 6;

/** Noir: a figure cut out of newsprint (or red paper) with a white edge, pinned askew; jumps in hard cuts. */
export const noirArmy: ThemeArmy = {
  sides: ["#e9e5db", "#c8102e"],
  unit(ctx, sil, x, y, size, s) {
    const k = size / 92;
    const rot = (rng(Math.abs(s.seed) * 977 + 3)() - 0.5) * 0.16;
    const w = size * 1.1;
    const h = size * 0.86;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    path(ctx, sil, 0, 0, w, h, s.flip);
    ctx.shadowColor = "rgba(0,0,0,.7)";
    ctx.shadowBlur = 8 * k;
    ctx.shadowOffsetX = 3 * k;
    ctx.shadowOffsetY = 5 * k;
    ctx.lineJoin = "round";
    ctx.lineWidth = size * 0.09;
    ctx.strokeStyle = "#f7f4ec";
    ctx.stroke();
    ctx.shadowColor = "transparent";
    ctx.fillStyle = s.color;
    ctx.fill();
    if (!s.enemy) {
      // Newsprint: lines of a halftone.
      ctx.save();
      ctx.clip();
      ctx.fillStyle = "rgba(20,20,20,.22)";
      for (let d = -size; d < size; d += 4 * k) ctx.fillRect(-size, d, size * 2, 1.3 * k);
      ctx.restore();
    }
    // The pin goes through the back of the figure, near its top.
    const f = fitSilhouette(sil, 0, 0, w, h, s.flip);
    const [l, t, r] = sil.box;
    const back = l + (r - l) * 0.3;
    const px = f.x + (s.flip ? -back : back) * f.scale;
    const py = f.y + t * f.scale * 0.72;
    ctx.fillStyle = "rgba(0,0,0,.5)";
    ctx.beginPath();
    ctx.ellipse(px + 3 * k, py + 4 * k, 6 * k, 5 * k, 0, 0, Math.PI * 2);
    ctx.fill();
    const g = ctx.createRadialGradient(px - 2 * k, py - 2 * k, k, px, py, 7 * k);
    g.addColorStop(0, "#ff6b6b");
    g.addColorStop(1, "#8a0016");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(px, py, 6.5 * k, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },
  travel: (u) => (u >= 1 ? 1 : Math.min(1, Math.floor(clamp(u) * NOIR_CUTS) / (NOIR_CUTS - 1))),
  lift: () => 0,
};

/** Science: an instrument hexagon with ticks at its corners; the figure a glowing wireframe with scan lines. */
export const scienceArmy: ThemeArmy = {
  sides: ["#4fd1ff", "#ff6b4a"],
  unit(ctx, sil, x, y, size, s) {
    const k = size / 92;
    const r = size * 0.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i;
      if (i) ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      else ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fillStyle = withAlpha(s.color, 0.08);
    ctx.fill();
    ctx.shadowColor = s.color;
    ctx.shadowBlur = 10 * k;
    ctx.strokeStyle = withAlpha(s.color, 0.9);
    ctx.lineWidth = 1.4 * k;
    ctx.stroke();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (r + 3 * k), Math.sin(a) * (r + 3 * k));
      ctx.lineTo(Math.cos(a) * (r + 9 * k), Math.sin(a) * (r + 9 * k));
      ctx.stroke();
    }
    path(ctx, sil, 0, 0, r * 1.45, r * 1.15, s.flip);
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.4 * k;
    ctx.strokeStyle = withAlpha(s.color, 0.6 + 0.4 * Math.abs(Math.sin(s.t * 9 + s.seed)));
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#03101c";
    ctx.fill();
    ctx.fillStyle = withAlpha(s.color, 0.22);
    ctx.fill();
    ctx.clip();
    ctx.fillStyle = withAlpha(s.color, 0.45);
    for (let d = -r; d < r; d += 3 * k) ctx.fillRect(-r, d, r * 2, 0.8 * k);
    const scan = ((s.t * 40 * k) % (r * 2)) - r;
    ctx.fillStyle = "rgba(230,246,255,.6)";
    ctx.fillRect(-r, scan, r * 2, 2 * k);
    ctx.restore();
  },
  travel: (u) => clamp(u),
  lift: () => 0,
};

/** Legend: a heraldic shield in a double gold border, the figure laid in gilt; the enemy's field is vermilion. */
export const legendArmy: ThemeArmy = {
  sides: ["#d9b46a", "#a8392a"],
  unit(ctx, sil, x, y, size, s) {
    const k = size / 92;
    const w = size * 0.82;
    const h = size * 0.98;
    const shield = (inset: number): void => {
      const ww = w / 2 - inset;
      const top = -h / 2 + inset;
      const bottom = h / 2 - inset * 1.4;
      ctx.beginPath();
      ctx.moveTo(-ww, top);
      ctx.lineTo(ww, top);
      ctx.lineTo(ww, top + h * 0.42);
      ctx.quadraticCurveTo(ww, bottom - h * 0.12, 0, bottom);
      ctx.quadraticCurveTo(-ww, bottom - h * 0.12, -ww, top + h * 0.42);
      ctx.closePath();
    };
    ctx.save();
    ctx.translate(x, y);
    ctx.shadowColor = "rgba(0,0,0,.6)";
    ctx.shadowBlur = 12 * k;
    ctx.shadowOffsetY = 4 * k;
    shield(0);
    const field = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
    if (s.enemy) {
      field.addColorStop(0, "#8e2a1e");
      field.addColorStop(1, "#6e1f16");
    } else {
      field.addColorStop(0, shade(s.color, 0.34));
      field.addColorStop(1, shade(s.color, 0.26));
    }
    ctx.fillStyle = field;
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.strokeStyle = "#d9b46a";
    ctx.lineWidth = 2.2 * k;
    ctx.stroke();
    shield(5 * k);
    ctx.lineWidth = 0.9 * k;
    ctx.stroke();
    path(ctx, sil, 0, -h * 0.04, w * 0.72, h * 0.58, s.flip);
    const gold = ctx.createLinearGradient(0, -h * 0.35, 0, h * 0.3);
    gold.addColorStop(0, "#f6e2a8");
    gold.addColorStop(0.5, "#d9b46a");
    gold.addColorStop(1, "#9c7633");
    ctx.fillStyle = gold;
    ctx.fill();
    ctx.restore();
  },
  travel: sineInOut,
  lift: () => 0,
};
