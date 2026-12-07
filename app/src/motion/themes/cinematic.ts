// Theme "Cinematic" — the default (docs/motion-design.md): dark "satellite" look, glowing
// routes and coasts, vignette, film grain, large letter-spaced type (Oswald, Inter). Colours
// are the ones approved on the map prototype; they are not to be changed.

import interUrl from "../../assets/fonts/Inter.ttf";
import oswaldUrl from "../../assets/fonts/Oswald.ttf";
import { inOut, rng } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D, type FrameEnv, type TextStyle } from "../scene";
import type { Box, Theme } from "../types";

const DISPLAY = `"SC Oswald", "StoryCut Sans", sans-serif`;
const TEXT = `"SC Inter", "StoryCut Sans", sans-serif`;

const GOLD = "#ffd27a";
const GLOW = "#ffb347";
const WHITE = "#f2f4f7";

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
const label: TextStyle = {
  family: DISPLAY,
  weight: 500,
  color: WHITE,
  tracking: 0.083,
  uppercase: true,
  shadow: { color: "rgba(0,0,0,.9)", blur: 8 },
};

// -- textures (made once per page) -----------------------------------------------------------

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

let grainTile: AnyCanvas | null = null;

/** 256×256 of grey noise; the same on every run (seeded). */
function grain(): AnyCanvas {
  if (!grainTile) {
    const c = makeCanvas(256, 256);
    const g = c.getContext("2d") as Ctx2D;
    const image = g.createImageData(256, 256);
    const r = rng(7);
    for (let i = 0; i < image.data.length; i += 4) {
      const v = Math.floor(r() * 256);
      image.data[i] = image.data[i + 1] = image.data[i + 2] = v;
      image.data[i + 3] = 255;
    }
    g.putImageData(image, 0, 0);
    grainTile = c;
  }
  return grainTile;
}

function vignette(ctx: Ctx2D, strength: number): void {
  const v = ctx.createRadialGradient(DESIGN_W / 2, DESIGN_H / 2, 300, DESIGN_W / 2, DESIGN_H / 2, 1150);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, `rgba(0,0,0,${0.75 * strength})`);
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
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
  text: { display, kicker, number, caption, label },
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
    vignette(ctx, amount);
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

  finish(ctx, env: FrameEnv) {
    ctx.save();
    vignette(ctx, 1);
    const r = rng(env.frame + 3);
    ctx.globalAlpha = 0.09;
    ctx.globalCompositeOperation = "overlay";
    const tile = grain();
    const ox = -Math.floor(r() * 256);
    const oy = -Math.floor(r() * 256);
    for (let y = oy; y < DESIGN_H; y += 384) for (let x = ox; x < DESIGN_W; x += 384) ctx.drawImage(tile, x, y, 384, 384);
    ctx.restore();
  },
};
