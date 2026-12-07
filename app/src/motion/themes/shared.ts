// Drawing helpers the themes share: canvases for textures made once per page, seeded noise,
// vignettes and small path tools. Only mechanics live here; every look stays in its theme.

import { rng } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D } from "../scene";

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

export function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

const textures = new Map<string, AnyCanvas>();

/** A texture drawn once and kept for the page (deterministic: the same on every run). */
export function texture(key: string, w: number, h: number, paint: (g: Ctx2D) => void): AnyCanvas {
  let c = textures.get(key);
  if (!c) {
    c = makeCanvas(w, h);
    paint(c.getContext("2d") as Ctx2D);
    textures.set(key, c);
  }
  return c;
}

/** 256×256 of grey noise (seeded). */
export const noiseTile = (seed: number): AnyCanvas =>
  texture(`noise${seed}`, 256, 256, (g) => {
    const image = g.createImageData(256, 256);
    const r = rng(seed);
    for (let i = 0; i < image.data.length; i += 4) {
      const v = Math.floor(r() * 256);
      image.data[i] = image.data[i + 1] = image.data[i + 2] = v;
      image.data[i + 3] = 255;
    }
    g.putImageData(image, 0, 0);
  });

/** Moving film grain over the whole frame: a new offset every frame. */
export function grain(ctx: Ctx2D, frame: number, alpha: number, seed = 7, scale = 1.5): void {
  ctx.save();
  const r = rng(frame + 3);
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "overlay";
  const tile = noiseTile(seed);
  const size = 256 * scale;
  const ox = -Math.floor(r() * 256);
  const oy = -Math.floor(r() * 256);
  for (let y = oy; y < DESIGN_H; y += size) for (let x = ox; x < DESIGN_W; x += size) ctx.drawImage(tile, x, y, size, size);
  ctx.restore();
}

/** Darkens the corners: `color` is "r,g,b"; `inner`/`outer` are radii from the centre. */
export function vignette(ctx: Ctx2D, strength: number, color = "0,0,0", inner = 300, outer = 1150): void {
  if (strength <= 0) return;
  const v = ctx.createRadialGradient(DESIGN_W / 2, DESIGN_H / 2, inner, DESIGN_W / 2, DESIGN_H / 2, outer);
  v.addColorStop(0, `rgba(${color},0)`);
  v.addColorStop(1, `rgba(${color},${strength})`);
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
}

/** Runs `draw` with the horizontal drawing turned to run downwards from (x, y). */
export function oriented(ctx: Ctx2D, x: number, y: number, vertical: boolean, draw: () => void): void {
  if (!vertical) {
    draw();
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.PI / 2);
  ctx.translate(-x, -y);
  draw();
  ctx.restore();
}

/** A seed made from numbers (box sizes, positions), so jitter is stable for one element. */
export const seedOf = (...n: number[]): number => n.reduce((s, v) => (s * 31 + Math.round(v)) % 2147483647, 17);

export const clamp = (v: number, lo = 0, hi = 1): number => Math.max(lo, Math.min(hi, v));
