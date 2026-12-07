// Theme "Analytics" (docs/motion-design.md): the clean map of a think tank or a news agency —
// light ground, one typeface (Inter), precise and readable. Colours are the approved prototype
// ones. Shapes: white cards with a dark side bar that open sideways, a ringed dot as the place
// mark, a hairline rule led by a blue block; motion slides in from the left, titles are wiped.

import interUrl from "../../assets/fonts/Inter.ttf";
import { inOut } from "../keys";
import { DESIGN_H, DESIGN_W, type TextStyle } from "../scene";
import type { Box, Theme } from "../types";
import { clamp, oriented } from "./shared";

const SANS = `"SC Inter", "StoryCut Sans", sans-serif`;

const INK = "#1b1f24";
const BLUE = "#1f5fbf";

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

  // A clean picture: no texture at all.
  finish() {},
};
