// Atmosphere layers (ADR 0103): dust in the light, embers, smoke, light leaks, fog and snow,
// drawn by the app itself over the picture (no stock footage). They live on their own graphics
// track under the other graphics. Every layer is a seamless loop of LOOP_S seconds, so the
// frames baked for the desktop render are drawn once per kind, amount and frame size and serve
// every clip; the preview and the web export draw the same frames through the same code.
//
// A layer draws straight into the W×H frame (a Short's tall frame included), not through the
// 1920×1080 design space: it covers the whole picture whatever its shape.

import { rng } from "../keys";
import type { Ctx2D, Scene } from "../scene";
import type { Template, TemplateParams } from "../types";

/** Length of the loop, seconds. */
export const LOOP_S = 8;
/** Slow layers (smoke, fog, light leaks) change this many times a second: fewer frames to bake. */
const SLOW_RATE = 10;

export type AtmosphereKind = "dust" | "embers" | "smoke" | "glints" | "fog" | "snow" | "night";
export const ATMOSPHERE_KINDS: readonly AtmosphereKind[] = ["dust", "embers", "smoke", "glints", "fog", "snow", "night"];
const SLOW = new Set<AtmosphereKind>(["smoke", "glints", "fog", "night"]);

/** Amount of a new layer, per cent. */
export const DEFAULT_AMOUNT = 60;
export const AMOUNT_RANGE: readonly [number, number] = [10, 100];

/** Frames in one loop at `fps`. */
export const loopFrames = (fps: number): number => Math.max(1, Math.round(LOOP_S * fps));

/**
 * The frame of the loop that template frame `frame` shows (0..loopFrames-1). Slow layers hold
 * each picture for a few frames; the held frames are equal, so baking keeps one picture.
 */
export function loopFrame(kind: AtmosphereKind, frame: number, fps: number): number {
  const loop = loopFrames(fps);
  const n = ((Math.round(frame) % loop) + loop) % loop;
  if (!SLOW.has(kind)) return n;
  const step = Math.max(1, Math.round(fps / SLOW_RATE));
  return Math.floor(n / step) * step;
}

export const amountOf = (params: TemplateParams): number => {
  const v = Number(params.amount);
  const [lo, hi] = AMOUNT_RANGE;
  return Number.isFinite(v) && String(params.amount ?? "").trim() !== "" ? Math.min(hi, Math.max(lo, v)) / 100 : DEFAULT_AMOUNT / 100;
};

const TAU = Math.PI * 2;
const frac = (x: number): number => x - Math.floor(x);

/** A soft round spot of colour "r,g,b" with its peak opacity at the centre. */
function spot(ctx: Ctx2D, x: number, y: number, r: number, rgb: string, alpha: number, core = 0): void {
  if (alpha <= 0.002 || r <= 0.1) return;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${rgb},${alpha})`);
  if (core > 0) g.addColorStop(core, `rgba(${rgb},${alpha * 0.85})`);
  g.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/** A soft blob stretched `sx` times along x (fog banks, smoke). */
function blob(ctx: Ctx2D, x: number, y: number, r: number, sx: number, rgb: string, alpha: number): void {
  if (alpha <= 0.002) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sx, 1);
  spot(ctx, 0, 0, r, rgb, alpha, 0.25);
  ctx.restore();
}

/**
 * The life of an element that drifts and fades: 0..1 over its cycle, and its opacity, zero at
 * both ends, so the jump back to the start is never seen. `cycles` is a whole number per loop.
 */
function life(phase: number, cycles: number, offset: number): { u: number; fade: number } {
  const u = frac(phase * cycles + offset);
  const s = Math.sin(Math.PI * u);
  return { u, fade: s * s };
}

/** Motes of dust floating in the light, a few large and out of focus. */
function dust(ctx: Ctx2D, W: number, H: number, phase: number, a: number, s: number): void {
  // A soft shaft of light falling from the upper left, slowly breathing.
  const breath = 0.8 + 0.2 * Math.sin(TAU * phase);
  ctx.save();
  ctx.translate(W * 0.28, -H * 0.1);
  ctx.rotate(-0.45);
  const beam = ctx.createLinearGradient(-W * 0.16, 0, W * 0.16, 0);
  beam.addColorStop(0, "rgba(255,236,200,0)");
  beam.addColorStop(0.5, `rgba(255,236,200,${(0.05 + 0.07 * a) * breath})`);
  beam.addColorStop(1, "rgba(255,236,200,0)");
  ctx.fillStyle = beam;
  ctx.fillRect(-W * 0.16, 0, W * 0.32, Math.hypot(W, H) * 1.2);
  ctx.restore();
  const r = rng(1103);
  const n = Math.round(50 + 110 * a);
  for (let i = 0; i < n; i++) {
    const x0 = r();
    const y0 = r();
    const near = r() < 0.12;
    const size = (near ? 7 + 12 * r() : 1 + 2.6 * r() * r()) * s;
    const drift = r() < 0.5 ? 1 : r() < 0.5 ? -1 : 0;
    const swayX = 0.01 + 0.025 * r();
    const swayY = 0.02 + 0.04 * r();
    const m = 1 + Math.floor(r() * 2);
    const p = r();
    const tw = 1 + Math.floor(r() * 3);
    const tp = r();
    const x = frac(x0 + drift * phase + swayX * Math.sin(TAU * (m * phase + p))) * (W + 100 * s) - 50 * s;
    const y = frac(y0 + swayY * Math.sin(TAU * (m * phase + p + 0.25)) + 0.02 * Math.sin(TAU * phase)) * (H + 100 * s) - 50 * s;
    const twinkle = 0.55 + 0.45 * Math.sin(TAU * (tw * phase + tp));
    const alpha = Math.min(1, (near ? 0.12 + 0.1 * r() : 0.5 + 0.5 * r()) * twinkle * (0.6 + 0.4 * a));
    spot(ctx, x, y, near ? size : size * 2.2, "255,238,210", alpha, near ? 0.5 : 0.3);
  }
}

/** Sparks rising from below, glowing and flickering. */
function embers(ctx: Ctx2D, W: number, H: number, phase: number, a: number, s: number): void {
  const r = rng(2207);
  const n = Math.round(24 + 70 * a);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < n; i++) {
    const x0 = r();
    const cycles = 1 + Math.floor(r() * 2);
    const offset = r();
    const size = (1.2 + 2.8 * r() * r()) * s;
    const sway = 0.01 + 0.03 * r();
    const m = 2 + Math.floor(r() * 3);
    const p = r();
    const fl = 5 + Math.floor(r() * 6);
    const { u } = life(phase, cycles, offset);
    // Rises from below the frame to about a third from its top, fading as it cools.
    const y = H * (1.04 - u * (0.55 + 0.25 * x0));
    const x = (x0 + sway * Math.sin(TAU * (m * phase + p)) + 0.04 * u) * W;
    const cool = Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 0.8;
    const flicker = 0.7 + 0.3 * Math.sin(TAU * (fl * phase + p));
    const alpha = Math.min(1, cool * flicker * (0.5 + 0.5 * a));
    spot(ctx, x, y, size * 5, "255,120,40", alpha * 0.35);
    spot(ctx, x, y, size * 1.6, "255,200,130", alpha, 0.4);
  }
  ctx.restore();
}

/** Grey smoke drifting up from the lower part of the frame. */
function smoke(ctx: Ctx2D, W: number, H: number, phase: number, a: number, s: number): void {
  const r = rng(3301);
  const n = Math.round(10 + 12 * a);
  for (let i = 0; i < n; i++) {
    const x0 = r() * 1.2 - 0.1;
    const y0 = 0.75 + 0.4 * r();
    const offset = r();
    const r0 = (150 + 200 * r()) * s;
    const dx = (r() - 0.3) * 0.18;
    const grey = 105 + Math.floor(40 * r());
    const { u, fade } = life(phase, 1, offset);
    const x = (x0 + dx * u + 0.02 * Math.sin(TAU * (phase + offset))) * W;
    const y = (y0 - 0.35 * u) * H;
    blob(ctx, x, y, r0 * (0.6 + 0.8 * u), 0.9 + 0.5 * u, `${grey},${grey - 2},${grey - 4}`, fade * (0.12 + 0.14 * a));
  }
}

/** Warm light leaks drifting along the edges of the frame. */
function glints(ctx: Ctx2D, W: number, H: number, phase: number, a: number, s: number): void {
  const r = rng(4409);
  const colors = ["255,160,70", "255,110,80", "255,205,130", "255,140,60"];
  const n = 4;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < n; i++) {
    const left = i % 2 === 0;
    const offset = i / n + 0.1 * r();
    const y0 = 0.15 + 0.7 * r();
    const rad = (0.32 + 0.22 * r()) * Math.max(W, H);
    const { u, fade } = life(phase, 1, offset);
    const x = (left ? -0.05 + 0.12 * u : 1.05 - 0.12 * u) * W;
    const y = (y0 + (r() - 0.5) * 0.3 * u) * H;
    blob(ctx, x, y, rad, 0.7, colors[i % colors.length]!, fade * (0.14 + 0.2 * a));
  }
  // A thin streak of light that crosses once a loop, low and soft.
  const streak = life(phase, 1, 0.55);
  const sx = (-0.3 + 1.6 * streak.u) * W;
  const g = ctx.createLinearGradient(sx - 0.25 * W, 0, sx + 0.25 * W, H);
  g.addColorStop(0, "rgba(255,220,170,0)");
  g.addColorStop(0.5, `rgba(255,220,170,${streak.fade * 0.07 * (0.5 + a)})`);
  g.addColorStop(1, "rgba(255,220,170,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  void s;
}

/** Banks of fog drifting slowly sideways, thicker near the ground. */
function fog(ctx: Ctx2D, W: number, H: number, phase: number, a: number, s: number): void {
  const ground = ctx.createLinearGradient(0, H * 0.45, 0, H);
  ground.addColorStop(0, "rgba(214,220,228,0)");
  ground.addColorStop(1, `rgba(214,220,228,${0.08 + 0.12 * a})`);
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, W, H);
  const r = rng(5501);
  const n = Math.round(14 + 10 * a);
  for (let i = 0; i < n; i++) {
    const x0 = r() * 1.3 - 0.15;
    const y0 = 0.4 + 0.65 * r() ** 0.7;
    const offset = r();
    const dir = r() < 0.75 ? 1 : -1;
    const r0 = (160 + 200 * r()) * s;
    const { u, fade } = life(phase, 1, offset);
    const x = (x0 + dir * 0.22 * u) * W;
    const y = (y0 + 0.015 * Math.sin(TAU * (phase + offset))) * H;
    blob(ctx, x, y, r0, 2.6 + r(), "218,224,232", fade * (0.08 + 0.12 * a));
  }
}

/** Snow falling at three depths, the near flakes larger and faster. */
function snow(ctx: Ctx2D, W: number, H: number, phase: number, a: number, s: number): void {
  const r = rng(6607);
  const n = Math.round(60 + 160 * a);
  for (let i = 0; i < n; i++) {
    const depth = r();
    const x0 = r();
    const y0 = r();
    const fall = depth < 0.5 ? 1 : depth < 0.85 ? 2 : 3;
    const drift = r() < 0.6 ? 0 : 1;
    const sway = 0.006 + 0.018 * r();
    const m = 1 + Math.floor(r() * 3);
    const p = r();
    const size = (0.9 + depth * depth * 4.5) * s;
    const x = frac(x0 + drift * phase + sway * Math.sin(TAU * (m * phase + p))) * (W + 30 * s) - 15 * s;
    const y = frac(y0 + fall * phase) * (H + 30 * s) - 15 * s;
    const alpha = (0.35 + 0.5 * depth) * (0.6 + 0.4 * a);
    spot(ctx, x, y, size * 1.8, "250,252,255", alpha, 0.45);
  }
}

/**
 * Night: the picture darkens and turns cold blue towards the edges, with a faint moonlight
 * from above that slowly breathes (ADR 0111).
 */
function night(ctx: Ctx2D, W: number, H: number, phase: number, a: number): void {
  ctx.fillStyle = `rgba(6,12,32,${0.22 + 0.3 * a})`;
  ctx.fillRect(0, 0, W, H);
  const edge = ctx.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.25, W / 2, H * 0.45, Math.hypot(W, H) * 0.6);
  edge.addColorStop(0, "rgba(2,4,14,0)");
  edge.addColorStop(1, `rgba(2,4,14,${0.3 + 0.4 * a})`);
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, W, H);
  const breath = 0.85 + 0.15 * Math.sin(TAU * phase);
  const moon = ctx.createLinearGradient(0, 0, 0, H * 0.6);
  moon.addColorStop(0, `rgba(150,175,230,${(0.05 + 0.07 * a) * breath})`);
  moon.addColorStop(1, "rgba(150,175,230,0)");
  ctx.fillStyle = moon;
  ctx.fillRect(0, 0, W, H);
}

const DRAW: Record<AtmosphereKind, (ctx: Ctx2D, W: number, H: number, phase: number, a: number, s: number) => void> = {
  dust,
  embers,
  smoke,
  glints,
  fog,
  snow,
  night,
};

/** Draws a layer at template frame `frame` over a transparent W×H context. */
export function drawAtmosphere(ctx: Ctx2D, kind: AtmosphereKind, params: TemplateParams, frame: number, fps: number, W: number, H: number): void {
  const phase = loopFrame(kind, frame, fps) / loopFrames(fps);
  const s = Math.min(W, H) / 1080;
  ctx.save();
  DRAW[kind](ctx, W, H, phase, amountOf(params), s);
  ctx.restore();
}

const EMPTY: Scene = { layers: [] };

function layer(kind: AtmosphereKind): Template {
  return {
    id: `atmo_${kind}`,
    version: 1,
    category: "atmosphere",
    durationUs: LOOP_S * 1_000_000,
    params: [{ key: "amount", kind: "range", max: 3, range: AMOUNT_RANGE }],
    atmosphere: kind,
    thumbAt: 1.3,
    build: () => EMPTY,
  };
}

export const atmosphereTemplates: Template[] = ATMOSPHERE_KINDS.map(layer);
