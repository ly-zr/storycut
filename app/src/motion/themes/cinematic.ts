// Theme "Cinematic" — the default (docs/motion-design.md): dark "satellite" look, glowing
// routes and coasts, vignette, film grain, large letter-spaced type (Oswald, Inter). Colours
// are the ones approved on the map prototype; they are not to be changed.

import interUrl from "../../assets/fonts/Inter.ttf";
import oswaldUrl from "../../assets/fonts/Oswald.ttf";
import { clamp01, inOut } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D, type FrameEnv, type TextStyle } from "../scene";
import type { Box, Theme } from "../types";
import { atHead, boxPoints, ellipsePoints, grain, oriented, pathHead, polylineShare, strokePath, vignette } from "./shared";
import { cinematicMap } from "./maps";
import { cinematicArmy } from "./army";
import { cinematicRoute } from "./routes";

const DISPLAY = `"SC Oswald", "StoryCut Sans", sans-serif`;
const TEXT = `"SC Inter", "StoryCut Sans", sans-serif`;

const GOLD = "#ffd27a";
const GLOW = "#ffb347";
const WHITE = "#f2f4f7";
/** Colours of sectors and series: gold first, then cold and warm tones of a night picture. */
const CHART = [GOLD, "#9fd8ff", "#e6e9ee", "#e0895c", "#7f93ad", "#c8b48a"];

const display: TextStyle = {
  family: DISPLAY,
  weight: 500,
  color: "#ffffff",
  tracking: 0.15,
  uppercase: true,
  shadow: { color: "rgba(0,0,0,.8)", blur: 30 },
};
const kicker: TextStyle = {
  family: DISPLAY,
  weight: 300,
  color: "rgba(220,230,240,.85)",
  tracking: 0.24,
  uppercase: true,
  shadow: { color: "rgba(0,0,0,.8)", blur: 16 },
};
const number: TextStyle = {
  family: DISPLAY,
  weight: 500,
  color: "#ffffff",
  tracking: 0.094,
  uppercase: true,
  shadow: { color: "#000", blur: 20 },
};
const caption: TextStyle = {
  family: TEXT,
  weight: 400,
  color: "rgba(220,230,240,.8)",
  tracking: 0,
  uppercase: false,
  shadow: { color: "rgba(0,0,0,.85)", blur: 10 },
};
const quote: TextStyle = {
  family: TEXT,
  weight: 300,
  color: WHITE,
  tracking: 0,
  uppercase: false,
  shadow: { color: "rgba(0,0,0,.85)", blur: 18 },
};
const label: TextStyle = {
  family: DISPLAY,
  weight: 500,
  color: WHITE,
  tracking: 0.083,
  uppercase: true,
  shadow: { color: "rgba(0,0,0,.9)", blur: 8 },
};

/** A filled "66" quote mark: a round head at (cx, cy) with a tail rising to the right. */
function commaMark(ctx: Ctx2D, cx: number, cy: number, r: number): void {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.moveTo(cx - r, cy);
  ctx.quadraticCurveTo(cx - r * 1.15, cy - r * 2.5, cx + r * 0.95, cy - r * 3.1);
  ctx.lineTo(cx + r * 1.05, cy - r * 2.7);
  ctx.quadraticCurveTo(cx - r * 0.15, cy - r * 2.1, cx + r * 0.1, cy - r * 0.6);
  ctx.closePath();
  ctx.fill();
}

/** A box with round ends: a capsule when it is low, a softly rounded box when it is tall. */
function capsule(ctx: Ctx2D, b: Box): void {
  const r = Math.min(b.h / 2, b.w / 2, 32);
  ctx.beginPath();
  ctx.moveTo(b.x + r, b.y);
  ctx.arcTo(b.x + b.w, b.y, b.x + b.w, b.y + b.h, r);
  ctx.arcTo(b.x + b.w, b.y + b.h, b.x, b.y + b.h, r);
  ctx.arcTo(b.x, b.y + b.h, b.x, b.y, r);
  ctx.arcTo(b.x, b.y, b.x + b.w, b.y, r);
  ctx.closePath();
}

export const cinematic: Theme = {
  id: "cinematic",
  version: 1,
  fonts: [
    { family: "SC Oswald", url: oswaldUrl, weight: "200 700" },
    { family: "SC Inter", url: interUrl, weight: "100 900" },
  ],
  palette: {
    text: WHITE,
    muted: "rgba(220,230,240,.8)",
    accent: GOLD,
    ally: GOLD,
    enemy: "rgba(255,90,80,.7)",
    land: "#18202c",
    sea: "#060a11",
  },
  text: { display, kicker, number, caption, label, quote },
  motion: {
    in: 0.9,
    out: 0.6,
    stagger: 0.35,
    rise: 14,
    opacity: (start, end) => inOut(start, end, 0.9, 0.6, 0, 1, "out", "in"),
    offset: (start, end) => [
      { t: start, v: 14 },
      { t: start + 1.2, v: 0, ease: "expoOut" },
      { t: Math.max(start + 1.2, end), v: 0, ease: "linear" },
    ],
    titleReveal: "type",
  },

  backdrop(ctx, amount) {
    if (amount <= 0) return;
    ctx.save();
    ctx.fillStyle = `rgba(4,7,12,${0.5 * amount})`;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    vignette(ctx, 0.75 * amount);
    ctx.restore();
  },

  // A thin glowing gold bar that grows from its start.
  rule(ctx, x, y, w, reveal, vertical = false) {
    if (reveal <= 0) return;
    const len = Math.max(0.5, w * reveal);
    ctx.save();
    ctx.shadowColor = GLOW;
    ctx.shadowBlur = 14;
    ctx.fillStyle = GOLD;
    if (vertical) ctx.fillRect(x - 2, y, 4, len);
    else ctx.fillRect(x, y - 2, len, 4);
    ctx.restore();
  },

  // No hard plate: a soft oval shade that opens from the left and keeps the text readable.
  plate(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const r = Math.min(1, reveal);
    const rx = (box.w * 0.75 + 140) * (0.55 + 0.45 * r);
    const ry = box.h * 0.75 + 50;
    ctx.save();
    ctx.globalAlpha *= r;
    ctx.translate(box.x + box.w * 0.3, box.y + box.h / 2);
    ctx.scale(rx / ry, 1);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
    g.addColorStop(0, "rgba(0,0,0,.6)");
    g.addColorStop(0.5, "rgba(0,0,0,.42)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(-ry, -ry, ry * 2, ry * 2);
    ctx.restore();
  },

  // A white dot with a cold glow.
  marker(ctx, x, y, reveal) {
    if (reveal <= 0) return;
    ctx.save();
    ctx.globalAlpha *= Math.min(1, reveal);
    ctx.fillStyle = "#fff";
    ctx.shadowColor = "#9fd8ff";
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(x, y, 5 * (0.6 + 0.4 * reveal), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },

  // A large, soft gold opening quote mark that glows above the text's corner.
  quote(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const r = 15;
    ctx.save();
    ctx.globalAlpha *= 0.9 * clamp01(reveal);
    ctx.shadowColor = GLOW;
    ctx.shadowBlur = 26;
    ctx.fillStyle = GOLD;
    const x = box.x - 92;
    const y = box.y + 30 - 10 * (1 - clamp01(reveal));
    commaMark(ctx, x, y, r);
    commaMark(ctx, x + r * 2.9, y, r);
    ctx.restore();
  },

  chart: {
    colors: CHART,

    // A beam of light: faint at its root, bright towards a glowing tip.
    bar(ctx, len, thick, _i, emphasis) {
      if (len <= 0.5) return;
      const rgb = emphasis ? "255,210,122" : "190,208,230";
      ctx.save();
      const g = ctx.createLinearGradient(0, 0, len, 0);
      g.addColorStop(0, `rgba(${rgb},.04)`);
      g.addColorStop(1, `rgba(${rgb},${emphasis ? 0.7 : 0.45})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, -thick / 2, len, thick);
      ctx.shadowColor = emphasis ? GLOW : "#9fd8ff";
      ctx.shadowBlur = 18;
      ctx.fillStyle = emphasis ? "#fff1d0" : "#e8f2ff";
      ctx.fillRect(Math.max(0, len - 3), -thick / 2, Math.min(3, len), thick);
      ctx.restore();
    },

    // A thin glowing arc of a ring, with a dark gap between sectors.
    sector(ctx, cx, cy, r, a0, a1, i) {
      const gap = Math.min(0.025, (a1 - a0) / 4);
      if (a1 - a0 - gap * 2 <= 0) return;
      const color = CHART[i % CHART.length]!;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = r * 0.16;
      ctx.lineCap = "butt";
      ctx.shadowColor = color;
      ctx.shadowBlur = 22;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.9, a0 + gap, a1 - gap);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.globalAlpha *= 0.35;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.72, a0 + gap, a1 - gap);
      ctx.stroke();
      ctx.restore();
    },

    // A glowing dot of the sector's colour.
    swatch(ctx, x, y, i, reveal) {
      if (reveal <= 0) return;
      const color = CHART[i % CHART.length]!;
      ctx.save();
      ctx.globalAlpha *= clamp01(reveal);
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },

    // A glowing gold route over a soft gold haze; passed points are white sparks.
    line(ctx, pts, share, baseY) {
      const { path, passed } = polylineShare(pts, share);
      if (path.length < 2) return;
      ctx.save();
      const top = Math.min(...path.map((p) => p[1]));
      const haze = ctx.createLinearGradient(0, top, 0, baseY);
      haze.addColorStop(0, "rgba(255,210,122,.22)");
      haze.addColorStop(1, "rgba(255,210,122,0)");
      ctx.fillStyle = haze;
      ctx.beginPath();
      ctx.moveTo(path[0]![0], baseY);
      path.forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.lineTo(path[path.length - 1]![0], baseY);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 4;
      ctx.lineJoin = "round";
      ctx.shadowColor = GLOW;
      ctx.shadowBlur = 16;
      strokePath(ctx, path);
      ctx.fillStyle = "#fff";
      ctx.shadowColor = "#9fd8ff";
      ctx.shadowBlur = 12;
      for (let i = 0; i < passed; i++) {
        ctx.beginPath();
        ctx.arc(pts[i]![0], pts[i]![1], 5, 0, Math.PI * 2);
        ctx.fill();
      }
      const [hx, hy] = path[path.length - 1]!;
      ctx.shadowColor = GLOW;
      ctx.shadowBlur = 26;
      ctx.beginPath();
      ctx.arc(hx, hy, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },

    // Faint cold hairlines; the axis is a little brighter.
    grid(ctx, x, y, w, reveal, base, vertical = false) {
      if (reveal <= 0) return;
      oriented(ctx, x, y, vertical, () => {
        ctx.save();
        ctx.fillStyle = base ? "rgba(220,230,240,.5)" : "rgba(220,230,240,.13)";
        ctx.fillRect(x, y - (base ? 1 : 0.5), Math.max(0.5, w * reveal), base ? 2 : 1);
        ctx.restore();
      });
    },
  },

  scheme: {
    // A dark glass capsule with a cold hairline; the main node is ringed with gold light. It
    // brightens in, settling from a little smaller.
    node(ctx, box: Box, reveal, emphasis) {
      if (reveal <= 0) return;
      const e = clamp01(reveal);
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const s = 0.94 + 0.06 * e;
      ctx.save();
      ctx.globalAlpha *= e;
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      ctx.translate(-cx, -cy);
      capsule(ctx, box);
      ctx.fillStyle = "rgba(6,10,16,.74)";
      ctx.fill();
      ctx.strokeStyle = emphasis ? GOLD : "rgba(159,216,255,.42)";
      ctx.lineWidth = emphasis ? 2 : 1.2;
      ctx.shadowColor = emphasis ? GLOW : "#9fd8ff";
      ctx.shadowBlur = emphasis ? 20 : 8;
      ctx.stroke();
      ctx.restore();
    },

    // A thin line of light; an arrow is gold and ends in a slim chevron of light round a bright
    // point, which travels with the line as it is drawn.
    link(ctx, pts, share, arrow) {
      const { path } = polylineShare(pts, share);
      const head = pathHead(path);
      if (!head) return;
      ctx.save();
      ctx.strokeStyle = arrow ? GOLD : "rgba(200,225,245,.7)";
      ctx.lineWidth = arrow ? 3 : 2;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.shadowColor = arrow ? GLOW : "#9fd8ff";
      ctx.shadowBlur = 12;
      strokePath(ctx, path);
      ctx.fillStyle = "#fff";
      atHead(ctx, head, () => {
        if (arrow) {
          ctx.beginPath();
          ctx.moveTo(-17, -10);
          ctx.lineTo(0, 0);
          ctx.lineTo(-17, 10);
          ctx.stroke();
        }
        if (arrow || share < 1) {
          ctx.beginPath();
          ctx.arc(0, 0, arrow ? 3.5 : 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      });
      ctx.restore();
    },
  },

  map: { ...cinematicMap, route: cinematicRoute(CHART) },
  army: cinematicArmy,
  accent: {
    dim: { color: "4,7,12", alpha: 0.55 },

    // A gold ellipse of light traced round the detail; a white spark rides its head.
    ring(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const pts = ellipsePoints(cx, cy, box.w * 0.62 + 16, box.h * 0.62 + 16, -Math.PI / 2, Math.PI * 2 * clamp01(reveal));
      ctx.save();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 3;
      ctx.lineCap = "round";
      ctx.shadowColor = GLOW;
      ctx.shadowBlur = 16;
      strokePath(ctx, pts);
      if (reveal < 1) {
        const [hx, hy] = pts[pts.length - 1]!;
        ctx.fillStyle = "#fff";
        ctx.shadowBlur = 24;
        ctx.beginPath();
        ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },

    // A glass disc with a soft cold sheen and a cold hairline rim; a gold glint runs along its
    // upper left. It brightens in, settling from a little smaller.
    lens(ctx, cx, cy, r, reveal) {
      if (reveal <= 0) return;
      const e = clamp01(reveal);
      const s = 0.92 + 0.08 * e;
      ctx.save();
      ctx.globalAlpha *= e;
      ctx.translate(cx, cy);
      ctx.scale(s, s);
      const sheen = ctx.createRadialGradient(-r * 0.35, -r * 0.4, 0, 0, 0, r);
      sheen.addColorStop(0, "rgba(200,230,255,.13)");
      sheen.addColorStop(0.6, "rgba(200,230,255,0)");
      ctx.fillStyle = sheen;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(159,216,255,.75)";
      ctx.lineWidth = 2;
      ctx.shadowColor = "#9fd8ff";
      ctx.shadowBlur = 12;
      ctx.stroke();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.shadowColor = GLOW;
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.arc(0, 0, r, Math.PI * 1.08, Math.PI * (1.08 + 0.36 * e));
      ctx.stroke();
      ctx.restore();
    },

    // A cold hairline drawn from the middle of the top edge both ways round, meeting below; gold
    // points of light settle on the corners.
    frame(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const b = { x: box.x - 12, y: box.y - 12, w: box.w + 24, h: box.h + 24 };
      const pts = boxPoints(b);
      ctx.save();
      ctx.strokeStyle = "rgba(210,232,250,.85)";
      ctx.lineWidth = 1.5;
      ctx.shadowColor = "#9fd8ff";
      ctx.shadowBlur = 10;
      strokePath(ctx, polylineShare(pts, reveal * 0.5).path);
      strokePath(ctx, polylineShare([...pts].reverse(), reveal * 0.5).path);
      const dots = clamp01((reveal - 0.6) / 0.4);
      if (dots > 0) {
        ctx.globalAlpha *= dots;
        ctx.fillStyle = GOLD;
        ctx.shadowColor = GLOW;
        ctx.shadowBlur = 16;
        for (const [x, y] of [
          [b.x, b.y],
          [b.x + b.w, b.y],
          [b.x + b.w, b.y + b.h],
          [b.x, b.y + b.h],
        ] as const) {
          ctx.beginPath();
          ctx.arc(x, y, 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    },
  },

  finish(ctx, env: FrameEnv) {
    ctx.save();
    vignette(ctx, 0.75);
    ctx.restore();
    grain(ctx, env.frame, 0.09);
  },
};
