// Theme "Staff map" (docs/motion-design.md): archive war maps in the spirit of the Imperial War
// Museums — paper with folds, engraved type (Old Standard TT), typewritten labels (PT Mono),
// red ink and the obligatory red dashed line. Colours are the approved prototype ones.
// Shapes: rectangular paper labels with a double ink frame, a square-in-square place mark, a
// double red rule; motion is dry and quick, titles are stamped.

import monoUrl from "../../assets/fonts/PTMono.ttf";
import boldUrl from "../../assets/fonts/OldStandard-Bold.ttf";
import italicUrl from "../../assets/fonts/OldStandard-Italic.ttf";
import regularUrl from "../../assets/fonts/OldStandard-Regular.ttf";
import { inOut, rng } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D, type TextStyle } from "../scene";
import type { Box, Theme } from "../types";
import { atHead, boxPoints, clamp, ellipsePoints, hatch, oriented, pathHead, polylineShare, seedOf, strokePath, texture, vignette, wedge } from "./shared";
import { staffMap } from "./maps";
import { staffArmy } from "./army";
import { staffRoute } from "./routes";

const SERIF = `"SC Old Standard", "StoryCut Serif", serif`;
const MONO = `"SC PT Mono", monospace`;

const INK = "#2c261c";
const PAPER = "#ebe3cc";
const RED = "#a3261b";
/** Inks of sectors and series: red first, then the browns and greens of an old atlas. */
const CHART = [RED, INK, "#6b5d45", "#8c3a2a", "#4d5a4a", "#9a8a68"];

/**
 * Engraver's hatching of sector or series `i` over a clipped shape: every index its own
 * direction (and cross-hatching or stipple further on), so sectors part without colour.
 */
function hatchFill(ctx: Ctx2D, x: number, y: number, w: number, h: number, i: number): void {
  const color = CHART[i % CHART.length]!;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = i === 0 ? 2 : 1.4;
  const kind = i % 6;
  if (kind === 5) {
    for (let yy = y + 3; yy < y + h; yy += 7) for (let xx = x + ((yy - y) % 14 ? 3 : 6.5); xx < x + w; xx += 7) ctx.fillRect(xx, yy, 1.8, 1.8);
    return;
  }
  const angles = [Math.PI / 4, -Math.PI / 4, 0, Math.PI / 2, Math.PI / 4];
  hatch(ctx, x, y, w, h, angles[kind]!, i === 0 ? 6 : 8);
  if (kind === 4) hatch(ctx, x, y, w, h, -Math.PI / 4, 8);
}

const display: TextStyle = { family: SERIF, weight: 700, color: INK, tracking: 0.05, uppercase: true };
const kicker: TextStyle = { family: MONO, weight: 400, color: "#4a4236", tracking: 0.2, uppercase: true };
const number: TextStyle = { family: SERIF, weight: 700, color: RED, tracking: 0.04, uppercase: true };
const caption: TextStyle = { family: SERIF, weight: 400, italic: true, color: "#3a3226", tracking: 0, uppercase: false };
const quote: TextStyle = { family: SERIF, weight: 400, italic: true, color: INK, tracking: 0, uppercase: false };
const label: TextStyle = {
  family: SERIF,
  weight: 700,
  color: INK,
  tracking: 0.08,
  uppercase: true,
  halo: { color: "rgba(235,227,204,.85)", width: 0.18 },
};

/** Aged paper: stains, fibres and three folds (made once, 960×540, drawn at 2×). */
const paper = () =>
  texture("staff-paper", 960, 540, (p) => {
    const r = rng(11);
    p.fillStyle = "#fff";
    p.fillRect(0, 0, 960, 540);
    for (let i = 0; i < 90; i++) {
      const x = r() * 960;
      const y = r() * 540;
      const rad = 20 + r() * 160;
      const g = p.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, `rgba(150,120,70,${0.03 + r() * 0.06})`);
      g.addColorStop(1, "rgba(150,120,70,0)");
      p.fillStyle = g;
      p.fillRect(0, 0, 960, 540);
    }
    for (const [x0, x1, y0, y1] of [
      [320, 320, 0, 540],
      [640, 640, 0, 540],
      [0, 960, 270, 270],
    ] as const) {
      p.strokeStyle = "rgba(120,95,60,.35)";
      p.lineWidth = 1.2;
      p.beginPath();
      p.moveTo(x0, y0);
      p.lineTo(x1, y1);
      p.stroke();
      p.strokeStyle = "rgba(255,255,255,.6)";
      p.lineWidth = 1;
      p.beginPath();
      p.moveTo(x0 + 1.5, y0 + 1.5);
      p.lineTo(x1 + 1.5, y1 + 1.5);
      p.stroke();
    }
  });

/** Paper toned by the stains of the texture, over a box. */
function paperFill(ctx: Ctx2D, x: number, y: number, w: number, h: number, alpha: number): void {
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = PAPER;
  ctx.fillRect(x, y, w, h);
  ctx.globalCompositeOperation = "multiply";
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.drawImage(paper(), 0, 0, DESIGN_W, DESIGN_H);
  ctx.restore();
}

export const staff: Theme = {
  id: "staff",
  version: 1,
  fonts: [
    { family: "SC Old Standard", url: regularUrl, weight: "400" },
    { family: "SC Old Standard", url: italicUrl, weight: "400", style: "italic" },
    { family: "SC Old Standard", url: boldUrl, weight: "700" },
    { family: "SC PT Mono", url: monoUrl, weight: "400" },
  ],
  palette: {
    text: INK,
    muted: "#4a4236",
    accent: RED,
    ally: "#b02a1e",
    enemy: "#4a4236",
    land: "#ece2c6",
    sea: "#cfd6cf",
  },
  text: { display, kicker, number, caption, label, quote },
  motion: {
    in: 0.18,
    out: 0.4,
    stagger: 0.3,
    rise: 0,
    // Put down on the table: almost no fade, no travel.
    opacity: (start, end) => inOut(start, end, 0.18, 0.4, 0, 1, "linear", "in"),
    offset: () => [{ t: 0, v: 0 }],
    titleReveal: "stamp",
  },

  // A whole sheet of paper with a double frame: the title card of a map.
  backdrop(ctx, amount) {
    if (amount <= 0) return;
    paperFill(ctx, 0, 0, DESIGN_W, DESIGN_H, 0.97 * amount);
    ctx.save();
    ctx.globalAlpha *= amount;
    vignette(ctx, 0.28, "90,60,20", 400);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.strokeRect(56, 56, DESIGN_W - 112, DESIGN_H - 112);
    ctx.lineWidth = 1;
    ctx.strokeRect(66, 66, DESIGN_W - 132, DESIGN_H - 132);
    ctx.restore();
  },

  // A double red ink line: thick over thin.
  rule(ctx, x, y, w, reveal, vertical = false) {
    if (reveal <= 0) return;
    const len = Math.max(0.5, w * reveal);
    oriented(ctx, x, y, vertical, () => {
      ctx.save();
      ctx.fillStyle = RED;
      ctx.fillRect(x, y - 3, len, 3);
      ctx.fillRect(x, y + 3, len, 1.2);
      ctx.restore();
    });
  },

  // A paper label with a double ink frame, put down at once.
  plate(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const padX = 28;
    const padY = 20;
    const x = box.x - padX;
    const y = box.y - padY;
    const w = box.w + padX * 2;
    const h = box.h + padY * 2;
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 4);
    ctx.shadowColor = "rgba(40,30,15,.45)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = PAPER;
    ctx.fillRect(x, y, w, h);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 4);
    paperFill(ctx, x, y, w, h, 1);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);
    ctx.lineWidth = 0.8;
    ctx.strokeRect(x + 7, y + 7, w - 14, h - 14);
    ctx.restore();
  },

  // An ink square with a paper square inside.
  marker(ctx, x, y, reveal) {
    if (reveal <= 0) return;
    const s = 6 * Math.min(1.15, reveal);
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 2);
    ctx.fillStyle = INK;
    ctx.fillRect(x - s, y - s, s * 2, s * 2);
    ctx.fillStyle = PAPER;
    ctx.fillRect(x - s / 2, y - s / 2, s, s);
    ctx.restore();
  },

  // A ledger margin: a double red line down the left of the text, ruled at once from the top.
  quote(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const x = box.x - 40;
    const top = box.y - 14;
    const h = (box.h + 28) * clamp(reveal * 2.5);
    ctx.save();
    ctx.fillStyle = RED;
    ctx.fillRect(x, top, 3, h);
    ctx.fillRect(x + 7, top, 1.2, h);
    ctx.restore();
  },

  chart: {
    colors: CHART,

    // An inked outline filled with diagonal hatching: red for the bar that stands out.
    bar(ctx, len, thick, _i, emphasis) {
      if (len <= 0.5) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, -thick / 2, len, thick);
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = emphasis ? RED : INK;
      ctx.lineWidth = emphasis ? 2.2 : 1.4;
      hatch(ctx, 0, -thick / 2, len, thick, Math.PI / 4, emphasis ? 6 : 8);
      ctx.restore();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.strokeRect(0, -thick / 2, len, thick);
      ctx.restore();
    },

    // A whole pie: each wedge hatched its own way, ruled round in ink.
    sector(ctx, cx, cy, r, a0, a1, i) {
      if (a1 - a0 <= 0.001) return;
      ctx.save();
      wedge(ctx, cx, cy, r, a0, a1);
      ctx.save();
      ctx.clip();
      hatchFill(ctx, cx - r, cy - r, r * 2, r * 2, i);
      ctx.restore();
      // The hatching replaced the path: the wedge is traced again for its ink outline.
      wedge(ctx, cx, cy, r, a0, a1);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.lineJoin = "miter";
      ctx.stroke();
      ctx.restore();
    },

    // A small hatched label box in an ink frame.
    swatch(ctx, x, y, i, reveal) {
      if (reveal <= 0) return;
      ctx.save();
      ctx.globalAlpha *= clamp(reveal * 3);
      ctx.beginPath();
      ctx.rect(x - 14, y - 10, 28, 20);
      ctx.save();
      ctx.clip();
      hatchFill(ctx, x - 14, y - 10, 28, 20, i);
      ctx.restore();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - 14, y - 10, 28, 20);
      ctx.restore();
    },

    // The red dashed line of a staff map, with an ink square at every point it has reached.
    line(ctx, pts, share) {
      const { path, passed } = polylineShare(pts, share);
      ctx.save();
      ctx.strokeStyle = RED;
      ctx.lineWidth = 3.2;
      ctx.lineJoin = "round";
      ctx.setLineDash([16, 9]);
      strokePath(ctx, path);
      ctx.restore();
      for (let i = 0; i < passed; i++) staff.marker(ctx, pts[i]![0], pts[i]![1], 1);
    },

    // Dotted ink lines; the axis is a solid ink rule.
    grid(ctx, x, y, w, reveal, base, vertical = false) {
      if (reveal <= 0) return;
      const len = Math.max(0.5, w * reveal);
      oriented(ctx, x, y, vertical, () => {
        ctx.save();
        ctx.fillStyle = INK;
        if (base) ctx.fillRect(x, y - 1, len, 2);
        else {
          ctx.globalAlpha *= 0.45;
          for (let d = 0; d < len; d += 7) ctx.fillRect(x + d, y - 0.75, 2, 1.5);
        }
        ctx.restore();
      });
    },
  },

  scheme: {
    // A paper label in a double ink frame, put down at once; the main node is framed in red.
    node(ctx, box: Box, reveal, emphasis) {
      if (reveal <= 0) return;
      const a = clamp(reveal * 4);
      ctx.save();
      ctx.globalAlpha *= a;
      ctx.shadowColor = "rgba(40,30,15,.4)";
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 3;
      ctx.fillStyle = PAPER;
      ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.restore();
      ctx.save();
      ctx.globalAlpha *= a;
      paperFill(ctx, box.x, box.y, box.w, box.h, 1);
      ctx.strokeStyle = emphasis ? RED : INK;
      ctx.lineWidth = emphasis ? 3 : 2;
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      ctx.lineWidth = 0.8;
      ctx.strokeRect(box.x + 6, box.y + 6, box.w - 12, box.h - 12);
      ctx.restore();
    },

    // Lines of descent are ruled in ink; an arrow is the red dashed line of an advance with a
    // heavy barbed head.
    link(ctx, pts, share, arrow) {
      const { path } = polylineShare(pts, share);
      const head = pathHead(path);
      if (!head) return;
      ctx.save();
      if (!arrow) {
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.lineCap = "square";
        strokePath(ctx, path);
        ctx.restore();
        return;
      }
      ctx.strokeStyle = RED;
      ctx.lineWidth = 4;
      ctx.setLineDash([18, 10]);
      strokePath(ctx, path);
      ctx.setLineDash([]);
      ctx.fillStyle = RED;
      atHead(ctx, head, () => {
        ctx.beginPath();
        ctx.moveTo(4, 0);
        ctx.lineTo(-24, -14);
        ctx.lineTo(-16, 0);
        ctx.lineTo(-24, 14);
        ctx.closePath();
        ctx.fill();
      });
      ctx.restore();
    },
  },

  // Paper toning over a full-frame map and a light sepia vignette; paper does not flicker,
  // so there is no moving grain.
  map: { ...staffMap, route: staffRoute(CHART) },
  army: staffArmy,
  accent: {
    dim: { color: "40,32,18", alpha: 0.5 },

    // A loose circle of red pencil that overshoots its start, then a second, lighter pass.
    ring(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const seed = seedOf(box.x, box.y, box.w);
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const rx = box.w * 0.62 + 16;
      const ry = box.h * 0.62 + 16;
      ctx.save();
      ctx.strokeStyle = RED;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.globalAlpha *= 0.9;
      ctx.lineWidth = 3.2;
      strokePath(ctx, ellipsePoints(cx, cy, rx, ry, -2.2, Math.PI * 2.12 * clamp(reveal / 0.75), 0.025, seed));
      const second = clamp((reveal - 0.7) / 0.3);
      if (second > 0) {
        ctx.lineWidth = 1.6;
        strokePath(ctx, ellipsePoints(cx, cy, rx + 7, ry + 5, -1.6, Math.PI * 1.7 * second, 0.03, seed + 5));
      }
      ctx.restore();
    },

    // A surveyor's loupe stamped down: a heavy ink ring, a thin inner ring and four ticks
    // pointing in.
    lens(ctx, cx, cy, r, reveal) {
      if (reveal <= 0) return;
      const e = clamp(reveal * 2.2);
      const s = 1.08 - 0.08 * e;
      ctx.save();
      ctx.globalAlpha *= e;
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(0, 0, r + 3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, r - 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        ctx.moveTo(Math.cos(a) * (r - 9), Math.sin(a) * (r - 9));
        ctx.lineTo(Math.cos(a) * (r - 9 - Math.min(26, r * 0.18)), Math.sin(a) * (r - 9 - Math.min(26, r * 0.18)));
      }
      ctx.stroke();
      ctx.restore();
    },

    // A double ink rule drawn round the document, then the red dashed line outside it.
    frame(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const ink = clamp(reveal / 0.7);
      ctx.save();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.2;
      strokePath(ctx, polylineShare(boxPoints({ x: box.x - 9, y: box.y - 9, w: box.w + 18, h: box.h + 18 }), ink).path);
      ctx.lineWidth = 1;
      strokePath(ctx, polylineShare(boxPoints({ x: box.x - 4, y: box.y - 4, w: box.w + 8, h: box.h + 8 }), ink).path);
      const red = clamp((reveal - 0.55) / 0.45);
      if (red > 0) {
        ctx.globalAlpha *= red;
        ctx.strokeStyle = RED;
        ctx.lineWidth = 3.5;
        ctx.setLineDash([18, 10]);
        ctx.strokeRect(box.x - 22, box.y - 22, box.w + 44, box.h + 44);
      }
      ctx.restore();
    },
  },

  finish(ctx) {
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    ctx.drawImage(paper(), 0, 0, DESIGN_W, DESIGN_H);
    ctx.restore();
    ctx.save();
    vignette(ctx, 0.28, "90,60,20", 400);
    ctx.restore();
  },
};
