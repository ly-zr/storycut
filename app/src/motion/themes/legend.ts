// Theme "Legend / tale" (docs/motion-design.md): an old book by candlelight, engraving rather
// than children's illustration — warm dark ground, antique gold, Cormorant. Shapes: a dark
// cartouche with cut-in corners and a double gold frame, a four-pointed compass star as the
// place mark, an ornamental divider with a lozenge as the rule; motion is slow, titles soak in
// like ink.

import italicUrl from "../../assets/fonts/Cormorant-Italic.ttf";
import romanUrl from "../../assets/fonts/Cormorant.ttf";
import { eased, inOut } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D, type TextStyle } from "../scene";
import type { Box, Theme } from "../types";
import { clamp, grain, oriented, vignette } from "./shared";

const SERIF = `"SC Cormorant", "StoryCut Serif", serif`;

const GOLD = "#d9b46a";
const PARCHMENT = "#f3e6c8";
const WARM_SHADOW = { color: "rgba(20,10,0,.85)", blur: 22 };

const display: TextStyle = { family: SERIF, weight: 600, color: PARCHMENT, tracking: 0.1, uppercase: true, shadow: WARM_SHADOW };
const kicker: TextStyle = { family: SERIF, weight: 600, italic: true, color: "#e6c47e", tracking: 0.02, uppercase: false, shadow: WARM_SHADOW };
const number: TextStyle = { family: SERIF, weight: 600, color: PARCHMENT, tracking: 0.06, uppercase: false, shadow: WARM_SHADOW };
const caption: TextStyle = { family: SERIF, weight: 500, italic: true, color: "#eadcbc", tracking: 0, uppercase: false, shadow: WARM_SHADOW };
const quote: TextStyle = { family: SERIF, weight: 500, italic: true, color: PARCHMENT, tracking: 0, uppercase: false, shadow: WARM_SHADOW };
const label: TextStyle = { family: SERIF, weight: 700, color: PARCHMENT, tracking: 0.12, uppercase: true, shadow: WARM_SHADOW };

/** A rectangle with quarter-circle notches cut into its corners. */
function cartouche(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w, y, r, Math.PI, Math.PI / 2, true);
  ctx.lineTo(x + w, y + h - r);
  ctx.arc(x + w, y + h, r, -Math.PI / 2, Math.PI, true);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x, y + h, r, 0, -Math.PI / 2, true);
  ctx.lineTo(x, y + r);
  ctx.arc(x, y, r, Math.PI / 2, 0, true);
  ctx.closePath();
}

/** A lozenge (diamond) centred at (x, y). */
function lozenge(ctx: Ctx2D, x: number, y: number, rx: number, ry: number): void {
  ctx.beginPath();
  ctx.moveTo(x - rx, y);
  ctx.lineTo(x, y - ry);
  ctx.lineTo(x + rx, y);
  ctx.lineTo(x, y + ry);
  ctx.closePath();
}

/** A corner flourish at (x, y): arms of a bracket that end in small spirals; `dir` turns it. */
function flourish(ctx: Ctx2D, x: number, y: number, dir: 1 | -1, reveal: number): void {
  const pts: [number, number][] = [];
  const arm = (dx: number, dy: number, len: number) => {
    for (let i = 0; i <= 20; i++) pts.push([x + dx * len * (i / 20), y + dy * len * (i / 20)]);
    const ex = x + dx * len;
    const ey = y + dy * len;
    // The curl turns inwards, towards the text.
    for (let i = 1; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 1.7;
      const rad = 11 * (1 - i / 30);
      const ox = dx ? ex + dx * Math.sin(a) * rad : ex + dir * (rad - Math.cos(a) * rad);
      const oy = dy ? ey + dy * Math.sin(a) * rad : ey + dir * (rad - Math.cos(a) * rad);
      pts.push([ox, oy]);
    }
  };
  ctx.beginPath();
  arm(dir, 0, 130);
  const first = pts.length;
  arm(0, dir, 56);
  const draw = (from: number, to: number) => {
    const n = Math.round((to - from) * clamp(reveal));
    for (let i = from; i < from + n; i++) (i === from ? ctx.moveTo : ctx.lineTo).call(ctx, pts[i]![0], pts[i]![1]);
  };
  draw(0, first);
  draw(first, pts.length);
  ctx.stroke();
  ctx.beginPath();
  ctx.fillStyle = GOLD;
  lozenge(ctx, x, y, 5 * clamp(reveal * 2), 5 * clamp(reveal * 2));
  ctx.fill();
}

export const legend: Theme = {
  id: "legend",
  version: 1,
  fonts: [
    { family: "SC Cormorant", url: romanUrl, weight: "300 700" },
    { family: "SC Cormorant", url: italicUrl, weight: "300 700", style: "italic" },
  ],
  palette: {
    text: PARCHMENT,
    muted: "#eadcbc",
    accent: GOLD,
    ally: GOLD,
    enemy: "#8e2a1e",
    land: "#3a2a18",
    sea: "#140d07",
  },
  text: { display, kicker, number, caption, label, quote },
  motion: {
    in: 1.4,
    out: 1.0,
    stagger: 0.6,
    rise: -10,
    opacity: (start, end) => inOut(start, end, 1.4, 1.0, 0, 1, "inOut", "inOut"),
    // Settles slowly from above, like a page turned into the light.
    offset: (start, end) => [
      { t: start, v: -10 },
      { t: start + 1.8, v: 0, ease: "inOut" },
      { t: Math.max(start + 1.8, end), v: 0, ease: "linear" },
    ],
    titleReveal: "sweep",
  },

  // Warm darkness with candlelight in the middle.
  backdrop(ctx, amount) {
    if (amount <= 0) return;
    ctx.save();
    ctx.globalAlpha *= amount;
    ctx.fillStyle = "rgba(18,10,4,.66)";
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    const g = ctx.createRadialGradient(DESIGN_W / 2, DESIGN_H / 2, 0, DESIGN_W / 2, DESIGN_H / 2, 700);
    g.addColorStop(0, "rgba(255,170,80,.12)");
    g.addColorStop(1, "rgba(255,170,80,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    vignette(ctx, 0.8, "12,6,2", 320, 1100);
    ctx.restore();
  },

  // An ornamental divider: hairlines tapering out from a lozenge, with a dot at each end.
  rule(ctx, x, y, w, reveal, vertical = false) {
    if (reveal <= 0) return;
    const len = Math.max(1, w * reveal);
    const mid = x + len / 2;
    oriented(ctx, x, y, vertical, () => {
      ctx.save();
      ctx.fillStyle = GOLD;
      ctx.shadowColor = "rgba(20,10,0,.8)";
      ctx.shadowBlur = 8;
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(mid + dir * 9, y - 1.6);
        ctx.lineTo(mid + (dir * len) / 2, y);
        ctx.lineTo(mid + dir * 9, y + 1.6);
        ctx.closePath();
        ctx.fill();
        if (len > 40) {
          ctx.beginPath();
          ctx.arc(mid + (dir * len) / 2, y, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      lozenge(ctx, mid, y, 7, 5);
      ctx.fill();
      ctx.restore();
    });
  },

  // A dark cartouche with notched corners and a double gold frame; it unrolls sideways.
  plate(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const padX = 34;
    const padY = 24;
    const open = eased("inOut", clamp(reveal));
    const full = box.w + padX * 2;
    const w = full * (0.6 + 0.4 * open);
    const x = box.x - padX + (full - w) / 2;
    const y = box.y - padY;
    const h = box.h + padY * 2;
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 1.2);
    ctx.shadowColor = "rgba(0,0,0,.6)";
    ctx.shadowBlur = 30;
    cartouche(ctx, x, y, w, h, 14);
    ctx.fillStyle = "rgba(26,16,8,.8)";
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha *= 0.6;
    ctx.lineWidth = 0.8;
    cartouche(ctx, x + 6, y + 6, w - 12, h - 12, 9);
    ctx.stroke();
    ctx.restore();
  },

  // A slim four-pointed compass star.
  marker(ctx, x, y, reveal) {
    if (reveal <= 0) return;
    const s = 13 * Math.min(1.1, reveal);
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 1.5);
    ctx.translate(x, y);
    ctx.rotate((1 - Math.min(1, reveal)) * 0.8);
    ctx.fillStyle = GOLD;
    ctx.shadowColor = "rgba(255,190,100,.6)";
    ctx.shadowBlur = 10;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 - Math.PI / 2;
      const r = i % 2 ? s * 0.22 : s;
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  },

  // Gold corner flourishes: an arm along the top and the side that ends in a curl, at the
  // top-left and (turned round) the bottom-right corner; they are drawn as by a pen.
  quote(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    ctx.save();
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    ctx.shadowColor = "rgba(20,10,0,.8)";
    ctx.shadowBlur = 8;
    flourish(ctx, box.x - 46, box.y - 30, 1, reveal);
    flourish(ctx, box.x + box.w + 46, box.y + box.h + 26, -1, reveal);
    ctx.restore();
  },

  // A warm, brown vignette and a slow, fine grain like old paper under candlelight.
  finish(ctx, env) {
    ctx.save();
    vignette(ctx, 0.7, "30,16,4", 300, 1100);
    ctx.restore();
    grain(ctx, Math.floor(env.frame / 3), 0.06, 41, 1.2);
  },
};
