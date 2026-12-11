// Theme "Noir / true crime" (docs/motion-design.md): black and white with one red, newspaper
// clippings, typewritten case notes, a red marker. Headlines in Playfair Display, notes in IBM
// Plex Mono. Shapes: torn newsprint clippings pasted slightly askew, a hand-drawn red circle as
// the place mark, a rough red marker stroke as the rule; motion cuts hard, word by word.

import monoBoldUrl from "../../assets/fonts/IBMPlexMono-SemiBold.ttf";
import monoUrl from "../../assets/fonts/IBMPlexMono-Regular.ttf";
import playfairUrl from "../../assets/fonts/PlayfairDisplay.ttf";
import type { Key } from "../keys";
import { rng } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D, type TextStyle } from "../scene";
import type { Box, Theme } from "../types";
import { atHead, clamp, ellipsePoints, grain, oriented, pathHead, polylineShare, seedOf, strokePath, texture, vignette, wedge } from "./shared";
import { noirMap } from "./maps";
import { noirArmy } from "./army";
import { noirRoute } from "./routes";

const HEAD = `"SC Playfair", "StoryCut Serif", serif`;
const MONO = `"SC Plex Mono", monospace`;

const RED = "#c8102e";
const NEWSPRINT = "#e9e5db";
const BLACK = "#141414";
/** Colours of sectors and series: the red first, then the greys of newsprint and ink. */
const CHART = [RED, NEWSPRINT, "#8a8680", "#4a4844", "#c9c4b8", "#2a2a2a"];

/** A push pin seen from above: a round head with a shadow and a glint. */
function pin(ctx: Ctx2D, x: number, y: number, color = "#d9d4c8"): void {
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,.7)";
  ctx.shadowBlur = 6;
  ctx.shadowOffsetX = 2;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.fillStyle = "#6e6a62";
  ctx.beginPath();
  ctx.arc(x + 1, y + 1, 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,.8)";
  ctx.beginPath();
  ctx.arc(x - 3, y - 3, 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

const display: TextStyle = {
  family: HEAD,
  weight: 900,
  color: "#f4f1ea",
  tracking: -0.005,
  uppercase: false,
  shadow: { color: "rgba(0,0,0,.9)", blur: 24 },
};
const kicker: TextStyle = {
  family: MONO,
  weight: 600,
  color: "#e8283f",
  tracking: 0.18,
  uppercase: true,
  shadow: { color: "rgba(0,0,0,.9)", blur: 10 },
};
const number: TextStyle = { family: HEAD, weight: 900, color: BLACK, tracking: 0, uppercase: false };
const caption: TextStyle = { family: MONO, weight: 400, color: "#2b2b2b", tracking: 0, uppercase: false };
const label: TextStyle = { family: MONO, weight: 600, color: BLACK, tracking: 0.06, uppercase: true };
const quote: TextStyle = {
  family: MONO,
  weight: 400,
  color: "#f4f1ea",
  tracking: 0,
  uppercase: false,
  shadow: { color: "rgba(0,0,0,.9)", blur: 12 },
};

/** Hard cut in, short fade out: the keys of an element shown from start to end. */
function cutIn(start: number, end: number): Key[] {
  const out = Math.min(0.25, Math.max(0, (end - start) / 2));
  return [
    { t: start, v: 0 },
    { t: start + 1 / 30, v: 1, ease: "hold" },
    { t: end - out, v: 1, ease: "linear" },
    { t: end, v: 0, ease: "in" },
  ];
}

/** Halftone dots of newsprint (made once). */
const halftone = () =>
  texture("noir-halftone", 64, 64, (g) => {
    g.fillStyle = "rgba(0,0,0,.07)";
    for (let y = 0; y < 64; y += 8) for (let x = (y / 8) % 2 ? 4 : 0; x < 64; x += 8) g.fillRect(x, y, 2, 2);
  });

/** A clipping's outline: straight cut on top and left, torn on the right and bottom. */
function tornPath(ctx: Ctx2D, x: number, y: number, w: number, h: number, seed: number): void {
  const r = rng(seed);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  for (let yy = y + 6; yy < y + h; yy += 6) ctx.lineTo(x + w + (r() - 0.5) * 7, yy);
  ctx.lineTo(x + w, y + h);
  for (let xx = x + w - 6; xx > x; xx -= 6) ctx.lineTo(xx, y + h + (r() - 0.5) * 7);
  ctx.lineTo(x, y + h);
  ctx.closePath();
}

export const noir: Theme = {
  id: "noir",
  version: 1,
  fonts: [
    { family: "SC Playfair", url: playfairUrl, weight: "400 900" },
    { family: "SC Plex Mono", url: monoUrl, weight: "400" },
    { family: "SC Plex Mono", url: monoBoldUrl, weight: "600" },
  ],
  palette: {
    text: "#f4f1ea",
    muted: "#a9a59c",
    accent: RED,
    ally: "#e9e5db",
    enemy: RED,
    land: "#2a2a2a",
    sea: "#0d0d0d",
  },
  text: { display, kicker, number, caption, label, quote },
  motion: {
    in: 0,
    out: 0.25,
    stagger: 0.45,
    rise: 0,
    opacity: cutIn,
    offset: () => [{ t: 0, v: 0 }],
    titleReveal: "cut",
  },

  // Near-black with a hard spotlight in the middle.
  backdrop(ctx, amount) {
    if (amount <= 0) return;
    ctx.save();
    ctx.globalAlpha *= amount;
    ctx.fillStyle = "rgba(0,0,0,.62)";
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    vignette(ctx, 0.9, "0,0,0", 260, 900);
    ctx.restore();
  },

  // A rough red marker stroke, slightly rising, thicker in the middle.
  rule(ctx, x, y, w, reveal, vertical = false) {
    if (reveal <= 0) return;
    const len = Math.max(1, w * reveal);
    const r = rng(seedOf(w, 3));
    oriented(ctx, x, y, vertical, () => {
      ctx.save();
      ctx.fillStyle = RED;
      ctx.globalAlpha *= 0.92;
      ctx.beginPath();
      const steps = Math.max(2, Math.round(len / 8));
      const top: [number, number][] = [];
      const bottom: [number, number][] = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const cx = x + len * u;
        const cy = y - u * len * 0.03;
        const half = 2 + 3.2 * Math.sin(Math.PI * Math.min(1, (u * len) / Math.max(w, 1))) + (r() - 0.5) * 1.2;
        top.push([cx, cy - half]);
        bottom.push([cx, cy + half]);
      }
      top.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
      for (let i = bottom.length - 1; i >= 0; i--) ctx.lineTo(bottom[i]![0], bottom[i]![1]);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });
  },

  // A newspaper clipping, pasted a little askew; it is there at once.
  plate(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const padX = 30;
    const padY = 24;
    const x = box.x - padX;
    const y = box.y - padY;
    const w = box.w + padX * 2;
    const h = box.h + padY * 2;
    const seed = seedOf(box.w, box.h);
    const land = clamp(reveal * 5);
    ctx.save();
    ctx.globalAlpha *= land;
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(-0.012);
    const s = 1.04 - 0.04 * land;
    ctx.scale(s, s);
    ctx.translate(-(x + w / 2), -(y + h / 2));
    ctx.shadowColor = "rgba(0,0,0,.6)";
    ctx.shadowBlur = 16;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 6;
    tornPath(ctx, x, y, w, h, seed);
    ctx.fillStyle = NEWSPRINT;
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.clip();
    const dots = ctx.createPattern(halftone(), "repeat");
    if (dots) {
      ctx.fillStyle = dots;
      ctx.fillRect(x, y, w + 8, h + 8);
    }
    ctx.restore();
  },

  // A red circle drawn by hand around the place (two loose passes), and a black dot.
  marker(ctx, x, y, reveal) {
    if (reveal <= 0) return;
    const r = rng(seedOf(x, y));
    const sweep = Math.min(1, reveal) * Math.PI * 2.3;
    ctx.save();
    ctx.strokeStyle = RED;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    const rx = 12 + r() * 2;
    const ry = 9 + r() * 2;
    const tilt = -0.3 + r() * 0.2;
    for (let a = 0; a <= sweep; a += 0.12) {
      const k = 1 + 0.08 * (a / (Math.PI * 2));
      const px = x + Math.cos(a + tilt) * rx * k;
      const py = y + Math.sin(a + tilt) * ry * k;
      if (a === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.fillStyle = BLACK;
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },

  // Red marker ticks scrawled by hand: a pair before the text, a pair after it.
  quote(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const strokes: [number, number][] = [
      [box.x - 70, box.y + 2],
      [box.x - 48, box.y + 2],
      [box.x + box.w + 26, box.y + box.h - 30],
      [box.x + box.w + 48, box.y + box.h - 30],
    ];
    const r = rng(seedOf(box.w, box.h, 7));
    ctx.save();
    ctx.strokeStyle = RED;
    ctx.lineCap = "round";
    ctx.lineWidth = 6;
    strokes.forEach(([x, y], i) => {
      const p = clamp(reveal * 4 - i * 0.6);
      if (p <= 0) return;
      const dx = 9 + r() * 3;
      const dy = 30 + r() * 4;
      ctx.beginPath();
      ctx.moveTo(x + dx, y);
      ctx.lineTo(x + dx - dx * p, y + dy * p);
      ctx.stroke();
    });
    ctx.restore();
  },

  chart: {
    colors: CHART,

    // A torn strip of newsprint; the one that stands out is red.
    bar(ctx, len, thick, i, emphasis) {
      if (len <= 0.5) return;
      ctx.save();
      ctx.rotate(((i % 3) - 1) * 0.004);
      ctx.shadowColor = "rgba(0,0,0,.6)";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetX = 3;
      ctx.shadowOffsetY = 4;
      tornPath(ctx, 0, -thick / 2, len, thick, seedOf(i, thick, 5));
      ctx.fillStyle = emphasis ? RED : NEWSPRINT;
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.clip();
      const dots = ctx.createPattern(halftone(), "repeat");
      if (dots) {
        ctx.fillStyle = dots;
        ctx.fillRect(0, -thick / 2, len + 8, thick + 8);
      }
      ctx.restore();
    },

    // A solid wedge ruled round with a rough black marker line.
    sector(ctx, cx, cy, r, a0, a1, i) {
      if (a1 - a0 <= 0.001) return;
      ctx.save();
      wedge(ctx, cx, cy, r, a0, a1);
      ctx.fillStyle = CHART[i % CHART.length]!;
      ctx.fill();
      ctx.strokeStyle = BLACK;
      ctx.lineWidth = 5;
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.restore();
    },

    // A short, thick marker stroke of the sector's colour.
    swatch(ctx, x, y, i, reveal) {
      if (reveal <= 0) return;
      ctx.save();
      ctx.strokeStyle = CHART[i % CHART.length]!;
      ctx.lineWidth = 12;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x - 12, y + 3);
      ctx.lineTo(x - 12 + 24 * clamp(reveal * 3), y - 3);
      ctx.stroke();
      ctx.restore();
    },

    // A red thread stretched from pin to pin, as on an investigation board.
    line(ctx, pts, share) {
      const { path, passed } = polylineShare(pts, share);
      ctx.save();
      ctx.strokeStyle = RED;
      ctx.lineWidth = 2.4;
      ctx.shadowColor = "rgba(0,0,0,.7)";
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 3;
      strokePath(ctx, path);
      ctx.restore();
      for (let i = 0; i < passed; i++) pin(ctx, pts[i]![0], pts[i]![1]);
    },

    // Thin chalk lines of a board; the axis is a firm newsprint line.
    grid(ctx, x, y, w, reveal, base, vertical = false) {
      if (reveal <= 0) return;
      oriented(ctx, x, y, vertical, () => {
        ctx.save();
        ctx.fillStyle = base ? "rgba(233,229,219,.85)" : "rgba(233,229,219,.12)";
        ctx.fillRect(x, y - (base ? 1.25 : 0.5), Math.max(0.5, w * reveal), base ? 2.5 : 1);
        ctx.restore();
      });
    },
  },

  scheme: {
    // A case card pinned to the board, a little askew, with a red line ruled under its top edge;
    // the main card is circled with red marker and pinned with a red pin. It is there at once.
    node(ctx, box: Box, reveal, emphasis) {
      if (reveal <= 0) return;
      const seed = seedOf(box.x, box.y);
      const land = clamp(reveal * 5);
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      ctx.save();
      ctx.globalAlpha *= land;
      ctx.translate(cx, cy);
      ctx.rotate((rng(seed)() - 0.5) * 0.03);
      const s = 1.04 - 0.04 * land;
      ctx.scale(s, s);
      ctx.translate(-cx, -cy);
      ctx.shadowColor = "rgba(0,0,0,.6)";
      ctx.shadowBlur = 14;
      ctx.shadowOffsetX = 3;
      ctx.shadowOffsetY = 5;
      ctx.fillStyle = "#f1ede4";
      ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.shadowColor = "transparent";
      ctx.fillStyle = "rgba(200,16,46,.55)";
      ctx.fillRect(box.x + 6, box.y + 7, box.w - 12, 1.5);
      pin(ctx, cx, box.y + 2, emphasis ? RED : undefined);
      ctx.restore();
      if (emphasis) {
        // Two loose passes of a marker round the card, drawn as the card lands.
        const r = rng(seed + 1);
        const sweep = clamp(reveal * 1.6) * Math.PI * 2.2;
        ctx.save();
        ctx.strokeStyle = RED;
        ctx.lineWidth = 3.5;
        ctx.lineCap = "round";
        ctx.globalAlpha *= 0.9;
        ctx.beginPath();
        const rx = box.w / 2 + 26 + r() * 6;
        const ry = box.h / 2 + 22 + r() * 6;
        const tilt = -0.05 + r() * 0.1;
        for (let a = 0; a <= sweep; a += 0.05) {
          const k = 1 + 0.05 * (a / (Math.PI * 2));
          const px = cx + Math.cos(a + tilt - 2.4) * rx * k;
          const py = cy + Math.sin(a + tilt - 2.4) * ry * k;
          if (a === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();
      }
    },

    // Cards of a tree are tied with red thread; an arrow is a thick red marker stroke with an
    // open head of two quick strokes.
    link(ctx, pts, share, arrow) {
      const { path } = polylineShare(pts, share);
      const head = pathHead(path);
      if (!head) return;
      ctx.save();
      ctx.strokeStyle = RED;
      if (!arrow) {
        ctx.lineWidth = 2.4;
        ctx.shadowColor = "rgba(0,0,0,.7)";
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 3;
        strokePath(ctx, path);
        ctx.restore();
        return;
      }
      ctx.globalAlpha *= 0.92;
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      strokePath(ctx, path);
      atHead(ctx, head, () => {
        ctx.beginPath();
        ctx.moveTo(-22, -13);
        ctx.lineTo(1, 0);
        ctx.moveTo(-19, 15);
        ctx.lineTo(1, 0);
        ctx.stroke();
      });
      ctx.restore();
    },
  },

  // Heavy grain, deep vignette and a few dust specks that change every frame.
  map: { ...noirMap, route: noirRoute(CHART) },
  army: noirArmy,
  accent: {
    dim: { color: "8,8,8", alpha: 0.62 },

    // Two quick, loose passes of red marker round the detail.
    ring(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const seed = seedOf(box.x, box.y, box.h);
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const rx = box.w * 0.6 + 20;
      const ry = box.h * 0.6 + 18;
      const sweep = Math.PI * 4.2 * clamp(reveal);
      const first = Math.min(sweep, Math.PI * 2.1);
      ctx.save();
      ctx.strokeStyle = RED;
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.globalAlpha *= 0.9;
      strokePath(ctx, ellipsePoints(cx, cy, rx, ry, -2.4, first, 0.035, seed));
      if (sweep > first) strokePath(ctx, ellipsePoints(cx, cy, rx * 1.05, ry * 1.07, -2.4 + first, sweep - first, 0.04, seed + 3));
      ctx.restore();
    },

    // A detective's magnifying glass laid over the detail: a black rim with a glint and a turned
    // handle; it slides in from the lower right.
    lens(ctx, cx, cy, r, reveal) {
      if (reveal <= 0) return;
      const e = clamp(reveal * 1.4);
      const off = (1 - e) ** 2 * 90;
      // The handle goes out to the right, clear of a label under the lens.
      const a = Math.PI / 6;
      const h0 = r + 10;
      const h1 = h0 + clamp(r * 0.9, 80, 260);
      ctx.save();
      ctx.globalAlpha *= clamp(e * 2);
      ctx.translate(cx + off, cy + off);
      ctx.shadowColor = "rgba(0,0,0,.7)";
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 6;
      ctx.strokeStyle = BLACK;
      ctx.lineCap = "round";
      ctx.lineWidth = 22;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (h0 + 22), Math.sin(a) * (h0 + 22));
      ctx.lineTo(Math.cos(a) * h1, Math.sin(a) * h1);
      ctx.stroke();
      ctx.lineCap = "butt";
      ctx.lineWidth = 28;
      ctx.strokeStyle = "#2c2c2c";
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * h0, Math.sin(a) * h0);
      ctx.lineTo(Math.cos(a) * (h0 + 24), Math.sin(a) * (h0 + 24));
      ctx.stroke();
      ctx.strokeStyle = BLACK;
      ctx.lineWidth = 12;
      ctx.beginPath();
      ctx.arc(0, 0, r + 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = "rgba(255,255,255,.4)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r + 2, Math.PI * 1.15, Math.PI * 1.45);
      ctx.stroke();
      // Grooves of the grip.
      ctx.strokeStyle = "#3a3a3a";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let d = h0 + 50; d < h1 - 12; d += 16) {
        const x = Math.cos(a) * d;
        const y = Math.sin(a) * d;
        ctx.moveTo(x - Math.sin(a) * 9, y + Math.cos(a) * 9);
        ctx.lineTo(x + Math.sin(a) * 9, y - Math.cos(a) * 9);
      }
      ctx.stroke();
      ctx.restore();
    },

    // The document is pinned up like a photo: a white border, then strips of tape slapped on
    // its corners one after another.
    frame(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const seed = seedOf(box.x, box.y, box.w);
      const r = rng(seed);
      ctx.save();
      ctx.globalAlpha *= clamp(reveal * 4);
      ctx.shadowColor = "rgba(0,0,0,.6)";
      ctx.shadowBlur = 16;
      ctx.shadowOffsetY = 5;
      ctx.strokeStyle = "#f1ede4";
      ctx.lineWidth = 12;
      ctx.strokeRect(box.x - 6, box.y - 6, box.w + 12, box.h + 12);
      ctx.restore();
      const corners: [number, number, number][] = [
        [box.x, box.y, -0.7],
        [box.x + box.w, box.y, 0.7],
        [box.x + box.w, box.y + box.h, -0.7],
        [box.x, box.y + box.h, 0.7],
      ];
      corners.forEach(([x, y, turn], i) => {
        const tilt = (r() - 0.5) * 0.3;
        const land = clamp((reveal - 0.15 - i * 0.14) * 6);
        if (land <= 0) return;
        ctx.save();
        ctx.globalAlpha *= land;
        ctx.translate(x, y);
        ctx.rotate(turn + tilt);
        const s = 1.1 - 0.1 * land;
        ctx.scale(s, s);
        ctx.fillStyle = "rgba(224,214,182,.82)";
        ctx.shadowColor = "rgba(0,0,0,.35)";
        ctx.shadowBlur = 6;
        ctx.beginPath();
        // A strip with torn, zigzag ends.
        ctx.moveTo(-58, -17);
        ctx.lineTo(58, -17);
        for (let k = 0; k <= 4; k++) ctx.lineTo(58 + (k % 2 ? -5 : 0), -17 + (34 * k) / 4);
        ctx.lineTo(-58, 17);
        for (let k = 4; k >= 0; k--) ctx.lineTo(-58 + (k % 2 ? 5 : 0), -17 + (34 * k) / 4);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      });
    },
  },

  finish(ctx, env) {
    ctx.save();
    vignette(ctx, 0.85, "0,0,0", 260, 1100);
    ctx.restore();
    grain(ctx, env.frame, 0.16, 29, 1.2);
    const r = rng(env.frame * 13 + 5);
    ctx.save();
    ctx.fillStyle = "rgba(240,236,228,.5)";
    for (let i = 0; i < 5; i++) {
      const s = 1 + r() * 2.5;
      ctx.fillRect(r() * DESIGN_W, r() * DESIGN_H, s, s * (1 + r() * 3));
    }
    ctx.restore();
  },
};
