// Theme "Analytics" (docs/motion-design.md): the clean map of a think tank or a news agency —
// light ground, one typeface (Inter), precise and readable. Colours are the approved prototype
// ones. Shapes: white cards with a dark side bar that open sideways, a ringed dot as the place
// mark, a hairline rule led by a blue block; motion slides in from the left, titles are wiped.

import interUrl from "../../assets/fonts/Inter.ttf";
import { inOut } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D, type TextStyle } from "../scene";
import type { Box, Theme } from "../types";
import { atHead, clamp, oriented, pathHead, polylineShare, strokePath } from "./shared";
import { analyticMap } from "./maps";
import { analyticArmy } from "./army";
import { analyticRoute } from "./routes";

const SANS = `"SC Inter", "StoryCut Sans", sans-serif`;

const INK = "#1b1f24";
const BLUE = "#1f5fbf";
/** Colours of sectors and series: the blue first, then calm report tones. */
const CHART = [BLUE, "#8a97a6", "#cd2d28", "#2a8c7e", "#d9982b", "#c3ccd6"];

/** A box with rounded corners. */
function rounded(ctx: Ctx2D, b: Box, r: number): void {
  ctx.beginPath();
  ctx.moveTo(b.x + r, b.y);
  ctx.arcTo(b.x + b.w, b.y, b.x + b.w, b.y + b.h, r);
  ctx.arcTo(b.x + b.w, b.y + b.h, b.x, b.y + b.h, r);
  ctx.arcTo(b.x, b.y + b.h, b.x, b.y, r);
  ctx.arcTo(b.x, b.y, b.x + b.w, b.y, r);
  ctx.closePath();
}

const display: TextStyle = { family: SANS, weight: 700, color: INK, tracking: -0.015, uppercase: false };
const kicker: TextStyle = { family: SANS, weight: 600, color: BLUE, tracking: 0.12, uppercase: true };
const number: TextStyle = { family: SANS, weight: 700, color: INK, tracking: -0.02, uppercase: false };
const caption: TextStyle = { family: SANS, weight: 400, color: "#4a525c", tracking: 0, uppercase: false };
const label: TextStyle = { family: SANS, weight: 700, color: INK, tracking: 0, uppercase: false };
const quote: TextStyle = { family: SANS, weight: 500, color: INK, tracking: -0.01, uppercase: false };

export const analytic: Theme = {
  id: "analytic",
  version: 1,
  fonts: [{ family: "SC Inter", url: interUrl, weight: "100 900" }],
  palette: {
    text: INK,
    muted: "#4a525c",
    accent: BLUE,
    ally: BLUE,
    enemy: "#cd2d28",
    land: "#f3f1ec",
    sea: "#cdd8e0",
  },
  text: { display, kicker, number, caption, label, quote },
  motion: {
    in: 0.5,
    out: 0.35,
    stagger: 0.2,
    rise: 0,
    opacity: (start, end) => inOut(start, end, 0.35, 0.35, 0, 1, "out", "in"),
    offset: () => [{ t: 0, v: 0 }],
    // Slides in from the left and stops precisely.
    shift: (start, end) => [
      { t: start, v: -28 },
      { t: start + 0.6, v: 0, ease: "expoOut" },
      { t: Math.max(start + 0.6, end), v: 0, ease: "linear" },
    ],
    titleReveal: "wipe",
  },

  // A light, almost opaque sheet with a thin dark band at the top, like a report page.
  backdrop(ctx, amount) {
    if (amount <= 0) return;
    ctx.save();
    ctx.globalAlpha *= amount;
    ctx.fillStyle = "rgba(243,241,236,.95)";
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    ctx.fillStyle = INK;
    ctx.fillRect(0, 0, DESIGN_W, 10);
    ctx.restore();
  },

  // A hairline led by a small blue block.
  rule(ctx, x, y, w, reveal, vertical = false) {
    if (reveal <= 0) return;
    const len = Math.max(0.5, w * reveal);
    oriented(ctx, x, y, vertical, () => {
      ctx.save();
      ctx.fillStyle = "rgba(27,31,36,.55)";
      ctx.fillRect(x, y - 1, len, 2);
      ctx.fillStyle = BLUE;
      ctx.fillRect(x, y - 5, Math.min(len, 22), 10);
      ctx.restore();
    });
  },

  // A white card with a dark bar on its left edge; it opens from the bar.
  plate(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const padX = 30;
    const padY = 22;
    const x = box.x - padX;
    const y = box.y - padY;
    const w = (box.w + padX * 2) * (0.15 + 0.85 * clamp(reveal));
    const h = box.h + padY * 2;
    ctx.save();
    ctx.shadowColor = "rgba(20,30,45,.18)";
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = "rgba(255,255,255,.95)";
    ctx.fillRect(x, y, w, h);
    ctx.shadowColor = "transparent";
    ctx.fillStyle = INK;
    ctx.fillRect(x, y, 8, h);
    ctx.restore();
  },

  // A dark dot in a white ring.
  marker(ctx, x, y, reveal) {
    if (reveal <= 0) return;
    const r = 6 * Math.min(1.1, reveal);
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 2);
    ctx.fillStyle = INK;
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  },

  // Two blue blocks with slanted tails (a geometric quote mark) and a hairline under the text.
  quote(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const e = clamp(reveal);
    const x = box.x - 78;
    const y = box.y - 6;
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 2);
    ctx.fillStyle = BLUE;
    for (const dx of [0, 30]) {
      ctx.beginPath();
      ctx.moveTo(x + dx, y);
      ctx.lineTo(x + dx + 22, y);
      ctx.lineTo(x + dx + 22, y + 22);
      ctx.lineTo(x + dx + 8, y + 38);
      ctx.lineTo(x + dx + 8, y + 22);
      ctx.lineTo(x + dx, y + 22);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = "rgba(27,31,36,.35)";
    ctx.fillRect(box.x, box.y + box.h + 22, box.w * e, 1.5);
    ctx.restore();
  },

  chart: {
    colors: CHART,

    // A flat bar: blue for the one that stands out, grey for the rest, a dark notch at its root.
    bar(ctx, len, thick, _i, emphasis) {
      if (len <= 0.5) return;
      ctx.save();
      ctx.fillStyle = emphasis ? BLUE : "#a9b3be";
      ctx.fillRect(0, -thick / 2, len, thick);
      ctx.fillStyle = INK;
      ctx.fillRect(0, -thick / 2, Math.min(len, 4), thick);
      ctx.restore();
    },

    // A thick flat donut, sectors parted by white seams.
    sector(ctx, cx, cy, r, a0, a1, i) {
      if (a1 - a0 <= 0.001) return;
      const inner = r * 0.56;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, a0, a1);
      ctx.arc(cx, cy, inner, a1, a0, true);
      ctx.closePath();
      ctx.fillStyle = CHART[i % CHART.length]!;
      ctx.fill();
      ctx.strokeStyle = "#f3f1ec";
      ctx.lineWidth = 4;
      ctx.lineJoin = "miter";
      ctx.stroke();
      ctx.restore();
    },

    // A flat square.
    swatch(ctx, x, y, i, reveal) {
      if (reveal <= 0) return;
      ctx.save();
      ctx.globalAlpha *= clamp(reveal * 2);
      ctx.fillStyle = CHART[i % CHART.length]!;
      ctx.fillRect(x - 10, y - 10, 20, 20);
      ctx.restore();
    },

    // A firm blue line; points are white dots in a blue ring.
    line(ctx, pts, share) {
      const { path, passed } = polylineShare(pts, share);
      ctx.save();
      ctx.strokeStyle = BLUE;
      ctx.lineWidth = 4;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      strokePath(ctx, path);
      ctx.fillStyle = "#fff";
      ctx.lineWidth = 3.5;
      for (let i = 0; i < passed; i++) {
        ctx.beginPath();
        ctx.arc(pts[i]![0], pts[i]![1], 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    },

    // Light grey rules; the axis is dark.
    grid(ctx, x, y, w, reveal, base, vertical = false) {
      if (reveal <= 0) return;
      oriented(ctx, x, y, vertical, () => {
        ctx.save();
        ctx.fillStyle = base ? INK : "rgba(27,31,36,.12)";
        ctx.fillRect(x, y - (base ? 1 : 0.75), Math.max(0.5, w * reveal), base ? 2 : 1.5);
        ctx.restore();
      });
    },
  },

  scheme: {
    // A white card with a dark bar down its left edge, opening from the bar; the main node has a
    // wider blue bar and a blue outline.
    node(ctx, box: Box, reveal, emphasis) {
      if (reveal <= 0) return;
      const w = box.w * (0.15 + 0.85 * clamp(reveal));
      ctx.save();
      ctx.globalAlpha *= clamp(reveal * 2);
      ctx.shadowColor = "rgba(20,30,45,.16)";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 2;
      ctx.fillStyle = "#fff";
      ctx.fillRect(box.x, box.y, w, box.h);
      ctx.shadowColor = "transparent";
      if (emphasis) {
        ctx.strokeStyle = BLUE;
        ctx.lineWidth = 2;
        ctx.strokeRect(box.x + 1, box.y + 1, w - 2, box.h - 2);
      }
      ctx.fillStyle = emphasis ? BLUE : INK;
      ctx.fillRect(box.x, box.y, emphasis ? 10 : 6, box.h);
      ctx.restore();
    },

    // A firm grey connector; an arrow is blue with a small flat triangular head.
    link(ctx, pts, share, arrow) {
      const { path } = polylineShare(pts, share);
      const head = pathHead(path);
      if (!head) return;
      ctx.save();
      ctx.strokeStyle = arrow ? BLUE : "rgba(27,31,36,.42)";
      ctx.lineWidth = arrow ? 3 : 2.5;
      ctx.lineCap = "butt";
      strokePath(ctx, path);
      if (arrow) {
        ctx.fillStyle = BLUE;
        atHead(ctx, head, () => {
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(-16, -8);
          ctx.lineTo(-16, 8);
          ctx.closePath();
          ctx.fill();
        });
      }
      ctx.restore();
    },
  },

  // A clean picture: no texture at all.
  map: { ...analyticMap, route: analyticRoute(CHART) },
  army: analyticArmy,
  accent: {
    dim: { color: "18,24,32", alpha: 0.5 },

    // A selection box: a blue rounded rectangle over a faint blue tint, with white handles on
    // its corners, as in a design tool. It opens from its middle.
    ring(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const e = clamp(reveal * 1.4);
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const b = { x: box.x - 10, y: box.y - 10, w: box.w + 20, h: box.h + 20 };
      ctx.save();
      ctx.globalAlpha *= e;
      ctx.translate(cx, cy);
      ctx.scale(0.96 + 0.04 * e, 0.96 + 0.04 * e);
      ctx.translate(-cx, -cy);
      rounded(ctx, b, 10);
      ctx.fillStyle = "rgba(31,95,191,.08)";
      ctx.fill();
      ctx.strokeStyle = BLUE;
      ctx.lineWidth = 3;
      ctx.stroke();
      const handles = clamp((reveal - 0.55) / 0.3);
      if (handles > 0) {
        ctx.globalAlpha *= handles;
        ctx.fillStyle = "#fff";
        ctx.lineWidth = 2;
        for (const [x, y] of [
          [b.x, b.y],
          [b.x + b.w, b.y],
          [b.x + b.w, b.y + b.h],
          [b.x, b.y + b.h],
        ] as const) {
          ctx.fillRect(x - 6, y - 6, 12, 12);
          ctx.strokeRect(x - 6, y - 6, 12, 12);
        }
      }
      ctx.restore();
    },

    // A clean white rim with a soft shadow and a blue hairline inside; it grows from its centre.
    lens(ctx, cx, cy, r, reveal) {
      if (reveal <= 0) return;
      const e = clamp(reveal);
      const s = 0.85 + 0.15 * (1 - (1 - e) ** 3);
      ctx.save();
      ctx.globalAlpha *= clamp(e * 2);
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      ctx.shadowColor = "rgba(0,0,0,.35)";
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 6;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(0, 0, r + 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = BLUE;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r - 1, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    },

    // A white hairline frame with a shadow; a blue bar runs along its top from the left.
    frame(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const e = clamp(reveal * 1.6);
      const bar = 1 - (1 - clamp(reveal)) ** 3;
      const b = { x: box.x - 6, y: box.y - 6, w: box.w + 12, h: box.h + 12 };
      ctx.save();
      ctx.globalAlpha *= e;
      ctx.shadowColor = "rgba(0,0,0,.4)";
      ctx.shadowBlur = 20;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 3;
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.shadowColor = "transparent";
      ctx.fillStyle = BLUE;
      ctx.fillRect(b.x - 1.5, b.y - 10, (b.w + 3) * bar, 8);
      ctx.restore();
    },
  },

  finish() {},
};
