// Theme "Science and space" (docs/motion-design.md): thin technical lines and an instrument
// display — cold cyan on deep navy, Exo 2 for titles and numbers, JetBrains Mono for readouts.
// Shapes: translucent panels with corner brackets, a reticle as the place mark, a measuring
// line with ticks as the rule; motion flickers on like a display, titles decode.

import exoUrl from "../../assets/fonts/Exo2.ttf";
import monoUrl from "../../assets/fonts/JetBrainsMono.ttf";
import type { Key } from "../keys";
import { eased } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D, type TextStyle } from "../scene";
import type { Box, Theme } from "../types";
import { atHead, clamp, ellipsePoints, oriented, pathHead, polylineShare, strokePath, texture, vignette } from "./shared";
import { scienceMap } from "./maps";
import { scienceArmy } from "./army";
import { scienceRoute } from "./routes";

const TITLE = `"SC Exo 2", "StoryCut Sans", sans-serif`;
const MONO = `"SC JetBrains Mono", monospace`;

const CYAN = "#4fd1ff";
const ICE = "#e6f6ff";
const GLOW = { color: "rgba(79,209,255,.55)", blur: 18 };
/** Colours of sectors and series: cyan first, then the signal colours of an instrument. */
const CHART = [CYAN, "#ff6b4a", ICE, "#7cf2c0", "#8aa4ff", "#ffd36b"];

const display: TextStyle = { family: TITLE, weight: 300, color: ICE, tracking: 0.12, uppercase: true, shadow: GLOW };
const kicker: TextStyle = { family: MONO, weight: 400, color: CYAN, tracking: 0.22, uppercase: true };
const number: TextStyle = { family: TITLE, weight: 200, color: ICE, tracking: 0.04, uppercase: true, shadow: GLOW };
const caption: TextStyle = { family: MONO, weight: 400, color: "rgba(180,220,240,.88)", tracking: 0, uppercase: false };
const quote: TextStyle = { family: TITLE, weight: 300, color: ICE, tracking: 0.01, uppercase: false, shadow: { color: "rgba(0,10,20,.9)", blur: 10 } };
const label: TextStyle = { family: TITLE, weight: 500, color: ICE, tracking: 0.1, uppercase: true, shadow: { color: "rgba(0,10,20,.9)", blur: 8 } };

/** Flickers on like a display warming up, then fades out evenly. */
function flickerOn(start: number, end: number): Key[] {
  const out = Math.min(0.4, Math.max(0, (end - start) / 2));
  return [
    { t: start, v: 0 },
    { t: start + 0.06, v: 1, ease: "linear" },
    { t: start + 0.12, v: 0.25, ease: "linear" },
    { t: start + 0.2, v: 0.9, ease: "linear" },
    { t: start + 0.26, v: 0.55, ease: "linear" },
    { t: start + 0.38, v: 1, ease: "linear" },
    { t: Math.max(start + 0.38, end - out), v: 1, ease: "linear" },
    { t: Math.max(start + 0.38, end), v: 0, ease: "inOut" },
  ];
}

/** Fine scan lines of a display (made once). */
const scanlines = () =>
  texture("science-scan", 4, 4, (g) => {
    g.fillStyle = "rgba(160,220,255,.05)";
    g.fillRect(0, 0, 4, 1);
  });

function grid(ctx: Ctx2D, step: number, alpha: number): void {
  ctx.save();
  ctx.strokeStyle = `rgba(79,209,255,${alpha})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = (DESIGN_W / 2) % step; x < DESIGN_W; x += step) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, DESIGN_H);
  }
  for (let y = (DESIGN_H / 2) % step; y < DESIGN_H; y += step) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(DESIGN_W, y + 0.5);
  }
  ctx.stroke();
  ctx.restore();
}

/** Four corner brackets of a box, `arm` long. */
function brackets(ctx: Ctx2D, x: number, y: number, w: number, h: number, arm: number): void {
  ctx.beginPath();
  for (const [cx, cy, dx, dy] of [
    [x, y, 1, 1],
    [x + w, y, -1, 1],
    [x, y + h, 1, -1],
    [x + w, y + h, -1, -1],
  ] as const) {
    ctx.moveTo(cx + dx * arm, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * arm);
  }
  ctx.stroke();
}

export const science: Theme = {
  id: "science",
  version: 1,
  fonts: [
    { family: "SC Exo 2", url: exoUrl, weight: "100 900" },
    { family: "SC JetBrains Mono", url: monoUrl, weight: "100 800" },
  ],
  palette: {
    text: ICE,
    muted: "rgba(180,220,240,.88)",
    accent: CYAN,
    ally: CYAN,
    enemy: "#ff6b4a",
    land: "#0c1a2a",
    sea: "#02060c",
  },
  text: { display, kicker, number, caption, label, quote },
  motion: {
    in: 0.38,
    out: 0.4,
    stagger: 0.25,
    rise: 0,
    opacity: flickerOn,
    offset: () => [{ t: 0, v: 0 }],
    titleReveal: "decode",
  },

  // Deep navy with a faint measuring grid fading out to the edges.
  backdrop(ctx, amount) {
    if (amount <= 0) return;
    ctx.save();
    ctx.globalAlpha *= amount;
    ctx.fillStyle = "rgba(2,8,18,.74)";
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    grid(ctx, 80, 0.07);
    vignette(ctx, 0.85, "2,8,18", 200, 1000);
    ctx.restore();
  },

  // A thin measuring line with ticks and a bright dot at its leading end.
  rule(ctx, x, y, w, reveal, vertical = false) {
    if (reveal <= 0) return;
    const len = Math.max(0.5, w * reveal);
    oriented(ctx, x, y, vertical, () => {
      ctx.save();
      ctx.fillStyle = CYAN;
      ctx.fillRect(x, y - 0.75, len, 1.5);
      ctx.globalAlpha *= 0.7;
      for (let tx = 0; tx <= len; tx += 12) ctx.fillRect(x + tx - 0.5, y - (tx % 48 ? 4 : 8), 1, tx % 48 ? 4 : 8);
      ctx.globalAlpha /= 0.7;
      ctx.shadowColor = CYAN;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(x + len, y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  },

  // A translucent instrument panel: the corner brackets open out, then the panel fills in.
  plate(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const padX = 30;
    const padY = 22;
    const open = eased("expoOut", clamp(reveal * 1.6));
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const w = (box.w + padX * 2) * (0.35 + 0.65 * open);
    const h = box.h + padY * 2;
    const x = cx - w / 2;
    const y = cy - h / 2;
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 1.4);
    ctx.fillStyle = "rgba(4,14,26,.72)";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = ctx.createPattern(scanlines(), "repeat") ?? "transparent";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "rgba(79,209,255,.28)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.strokeStyle = CYAN;
    ctx.lineWidth = 2;
    brackets(ctx, x - 4, y - 4, w + 8, h + 8, 16);
    ctx.restore();
  },

  // A reticle: a thin ring with four ticks and a centre dot; a ring pulses out as it appears.
  marker(ctx, x, y, reveal) {
    if (reveal <= 0) return;
    const r = 7;
    ctx.save();
    ctx.strokeStyle = CYAN;
    ctx.fillStyle = ICE;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha *= clamp(reveal * 2);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      ctx.moveTo(x + dx * (r + 2), y + dy * (r + 2));
      ctx.lineTo(x + dx * (r + 6), y + dy * (r + 6));
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 2.2, 0, Math.PI * 2);
    ctx.fill();
    if (reveal < 1) {
      ctx.globalAlpha *= 1 - reveal;
      ctx.beginPath();
      ctx.arc(x, y, r + 20 * reveal, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  },

  // A received transmission: a waveform runs down the left of the text, a dot at each end.
  quote(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const x = box.x - 44;
    const top = box.y - 10;
    const h = box.h + 20;
    const shown = h * eased("expoOut", clamp(reveal * 1.4));
    ctx.save();
    ctx.strokeStyle = CYAN;
    ctx.fillStyle = CYAN;
    ctx.lineWidth = 1.5;
    ctx.shadowColor = CYAN;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    for (let dy = 0; dy <= shown; dy += 3) {
      const a = 3 + 9 * Math.abs(Math.sin(dy * 0.11) * Math.sin(dy * 0.037 + 1));
      const px = x + Math.sin(dy * 0.9) * a;
      if (dy === 0) ctx.moveTo(px, top + dy);
      else ctx.lineTo(px, top + dy);
    }
    ctx.stroke();
    for (const dy of [0, shown]) {
      ctx.beginPath();
      ctx.arc(x, top + dy, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  },

  chart: {
    colors: CHART,

    // A level meter: a row of lit cells (the last one partly lit) in a faint frame.
    bar(ctx, len, thick, _i, emphasis) {
      if (len <= 0.5) return;
      const cell = 10;
      const gap = 4;
      ctx.save();
      ctx.fillStyle = emphasis ? CYAN : "rgba(79,209,255,.42)";
      if (emphasis) {
        ctx.shadowColor = CYAN;
        ctx.shadowBlur = 10;
      }
      for (let x = 0; x < len; x += cell + gap) ctx.fillRect(x, -thick / 2, Math.min(cell, len - x), thick);
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = "rgba(79,209,255,.25)";
      ctx.lineWidth = 1;
      ctx.strokeRect(-3.5, -thick / 2 - 3.5, len + 7, thick + 7);
      ctx.restore();
    },

    // A dial: the sector is a band of radial ticks, inside a fine scale ring.
    sector(ctx, cx, cy, r, a0, a1, i) {
      if (a1 - a0 <= 0.001) return;
      const color = CHART[i % CHART.length]!;
      const step = (Math.PI * 2) / 180;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.2;
      ctx.shadowColor = color;
      ctx.shadowBlur = 8;
      ctx.beginPath();
      for (let a = a0 + step / 2; a < a1; a += step) {
        ctx.moveTo(cx + Math.cos(a) * r * 0.74, cy + Math.sin(a) * r * 0.74);
        ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.globalAlpha *= 0.5;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.68, a0, a1);
      ctx.stroke();
      ctx.restore();
    },

    // A small instrument cell: a frame with a lit core.
    swatch(ctx, x, y, i, reveal) {
      if (reveal <= 0) return;
      const color = CHART[i % CHART.length]!;
      ctx.save();
      ctx.globalAlpha *= clamp(reveal * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - 9, y - 9, 18, 18);
      ctx.fillStyle = color;
      ctx.fillRect(x - 5, y - 5, 10, 10);
      ctx.restore();
    },

    // An oscilloscope trace: a thin glowing line, small crosses at the samples, a cursor line
    // dropped from the leading point.
    line(ctx, pts, share, baseY) {
      const { path, passed } = polylineShare(pts, share);
      if (!path.length) return;
      ctx.save();
      ctx.strokeStyle = CYAN;
      ctx.lineWidth = 2.2;
      ctx.lineJoin = "round";
      ctx.shadowColor = CYAN;
      ctx.shadowBlur = 12;
      strokePath(ctx, path);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = ICE;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < passed; i++) {
        const [x, y] = pts[i]!;
        ctx.moveTo(x - 7, y);
        ctx.lineTo(x + 7, y);
        ctx.moveTo(x, y - 7);
        ctx.lineTo(x, y + 7);
      }
      ctx.stroke();
      if (share < 1) {
        const [hx, hy] = path[path.length - 1]!;
        ctx.strokeStyle = "rgba(79,209,255,.5)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(hx, baseY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = ICE;
        ctx.shadowColor = CYAN;
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.arc(hx, hy, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },

    // Faint cyan lines with a tick every 40 px; the axis is a bright measuring line.
    grid(ctx, x, y, w, reveal, base, vertical = false) {
      if (reveal <= 0) return;
      const len = Math.max(0.5, w * reveal);
      oriented(ctx, x, y, vertical, () => {
        ctx.save();
        ctx.fillStyle = base ? CYAN : "rgba(79,209,255,.14)";
        ctx.fillRect(x, y - (base ? 0.75 : 0.5), len, base ? 1.5 : 1);
        if (!base) {
          ctx.fillStyle = "rgba(79,209,255,.4)";
          for (let d = 0; d <= len; d += 40) ctx.fillRect(x + d - 0.5, y - 3, 1, 6);
        }
        ctx.restore();
      });
    },
  },

  scheme: {
    // A panel with cut corners, its outline running open from the middle; the main node glows
    // and carries a lit tab over its top edge.
    node(ctx, box: Box, reveal, emphasis) {
      if (reveal <= 0) return;
      const open = eased("expoOut", clamp(reveal * 1.4));
      const w = box.w * (0.3 + 0.7 * open);
      const x = box.x + (box.w - w) / 2;
      const cut = Math.min(12, box.h / 4);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x + cut, box.y);
      ctx.lineTo(x + w - cut, box.y);
      ctx.lineTo(x + w, box.y + cut);
      ctx.lineTo(x + w, box.y + box.h - cut);
      ctx.lineTo(x + w - cut, box.y + box.h);
      ctx.lineTo(x + cut, box.y + box.h);
      ctx.lineTo(x, box.y + box.h - cut);
      ctx.lineTo(x, box.y + cut);
      ctx.closePath();
      ctx.fillStyle = "rgba(4,14,26,.8)";
      ctx.fill();
      ctx.strokeStyle = emphasis ? CYAN : "rgba(79,209,255,.5)";
      ctx.lineWidth = emphasis ? 2 : 1.4;
      if (emphasis) {
        ctx.shadowColor = CYAN;
        ctx.shadowBlur = 14;
      }
      ctx.stroke();
      if (emphasis) {
        ctx.fillStyle = CYAN;
        ctx.fillRect(x + cut + 6, box.y - 5, Math.min(56, w / 3), 4);
      }
      ctx.restore();
    },

    // A thin data line, dash-dotted, from a small source dot; an arrow is solid and ends in a
    // hollow triangle.
    link(ctx, pts, share, arrow) {
      const { path } = polylineShare(pts, share);
      const head = pathHead(path);
      if (!head) return;
      ctx.save();
      ctx.strokeStyle = CYAN;
      ctx.fillStyle = CYAN;
      ctx.shadowColor = CYAN;
      ctx.shadowBlur = 8;
      ctx.lineWidth = arrow ? 2 : 1.5;
      if (!arrow) ctx.setLineDash([10, 4, 2, 4]);
      strokePath(ctx, path);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(path[0]![0], path[0]![1], 2.5, 0, Math.PI * 2);
      ctx.fill();
      if (arrow) {
        ctx.strokeStyle = ICE;
        ctx.fillStyle = "rgba(2,8,18,.9)";
        ctx.lineWidth = 1.6;
        atHead(ctx, head, () => {
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(-15, -8);
          ctx.lineTo(-15, 8);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        });
      }
      ctx.restore();
    },
  },

  // Scan lines, a cold vignette and a soft sweep of light running down the screen.
  map: { ...scienceMap, route: scienceRoute(CHART) },
  army: scienceArmy,
  accent: {
    dim: { color: "2,10,22", alpha: 0.58 },

    // A dashed tracking ellipse swept round the detail; ticks stand out at its four points as
    // the sweep passes them.
    ring(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const rx = box.w * 0.62 + 14;
      const ry = box.h * 0.62 + 14;
      const sweep = Math.PI * 2 * clamp(reveal);
      ctx.save();
      ctx.strokeStyle = CYAN;
      ctx.lineWidth = 3;
      ctx.shadowColor = "rgba(0,10,20,.8)";
      ctx.shadowBlur = 6;
      ctx.setLineDash([12, 7]);
      strokePath(ctx, ellipsePoints(cx, cy, rx, ry, -Math.PI / 2, sweep));
      ctx.setLineDash([]);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        if (sweep < (i * Math.PI) / 2) break;
        const a = -Math.PI / 2 + (i * Math.PI) / 2;
        ctx.moveTo(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
        ctx.lineTo(cx + Math.cos(a) * (rx + 16), cy + Math.sin(a) * (ry + 16));
      }
      ctx.stroke();
      ctx.restore();
    },

    // An instrument scope: a thin ring with a scale of ticks round it (longer every 30°), lit
    // tick by tick with a flicker, and a faint outer ring.
    lens(ctx, cx, cy, r, reveal) {
      if (reveal <= 0) return;
      const e = clamp(reveal);
      const flicker = e < 1 && Math.floor(e * 12) % 3 === 1 ? 0.45 : 1;
      ctx.save();
      ctx.globalAlpha *= flicker;
      ctx.strokeStyle = CYAN;
      ctx.shadowColor = GLOW.color;
      ctx.shadowBlur = GLOW.blur;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      const shown = Math.round(36 * e);
      ctx.beginPath();
      for (let i = 0; i < shown; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 18;
        const len = i % 3 === 0 ? 16 : 8;
        ctx.moveTo(cx + Math.cos(a) * (r + 4), cy + Math.sin(a) * (r + 4));
        ctx.lineTo(cx + Math.cos(a) * (r + 4 + len), cy + Math.sin(a) * (r + 4 + len));
      }
      ctx.stroke();
      ctx.globalAlpha *= 0.35 * e;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 28, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    },

    // A measured scan box: a thin cyan frame with rulers along its top and left edges, and a
    // scan line passing down the document while it appears.
    frame(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const e = clamp(reveal);
      const b = { x: box.x - 6, y: box.y - 6, w: box.w + 12, h: box.h + 12 };
      ctx.save();
      ctx.strokeStyle = "rgba(79,209,255,.85)";
      ctx.shadowColor = GLOW.color;
      ctx.shadowBlur = GLOW.blur;
      ctx.lineWidth = 1.5;
      ctx.globalAlpha *= clamp(e * 2);
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let k = 0, d = 0; d <= b.w * e; k++, d += 24) {
        ctx.moveTo(b.x + d, b.y - 4);
        ctx.lineTo(b.x + d, b.y - (k % 5 ? 10 : 18));
      }
      for (let k = 0, d = 0; d <= b.h * e; k++, d += 24) {
        ctx.moveTo(b.x - 4, b.y + d);
        ctx.lineTo(b.x - (k % 5 ? 10 : 18), b.y + d);
      }
      ctx.stroke();
      if (e < 1) {
        const y = b.y + b.h * e;
        const band = ctx.createLinearGradient(0, y - 60, 0, y);
        band.addColorStop(0, "rgba(79,209,255,0)");
        band.addColorStop(1, "rgba(79,209,255,.18)");
        ctx.fillStyle = band;
        ctx.fillRect(b.x, Math.max(b.y, y - 60), b.w, Math.min(60, y - b.y));
        ctx.strokeStyle = CYAN;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(b.x, y);
        ctx.lineTo(b.x + b.w, y);
        ctx.stroke();
      }
      ctx.restore();
    },
  },

  finish(ctx, env) {
    ctx.save();
    ctx.fillStyle = ctx.createPattern(scanlines(), "repeat") ?? "transparent";
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    vignette(ctx, 0.6, "2,8,18", 300, 1150);
    const period = 6.5;
    const y = ((env.t % period) / period) * (DESIGN_H + 300) - 150;
    const g = ctx.createLinearGradient(0, y - 150, 0, y + 150);
    g.addColorStop(0, "rgba(79,209,255,0)");
    g.addColorStop(0.5, "rgba(79,209,255,.035)");
    g.addColorStop(1, "rgba(79,209,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, y - 150, DESIGN_W, 300);
    ctx.restore();
  },
};
