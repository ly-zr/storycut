// Templates of the "Accents" category (ADR 0023): they mark a detail of the picture under the
// graphics — a ring round it, a lens over it, an arrow pointing at it, a frame round a
// document. Where the detail lies is a parameter in per cent of the frame, so it does not
// depend on the export size. Shapes come from the theme (`Theme.accent`, `scheme.link`).

import { inOut, tween } from "../keys";
import { DESIGN_H, DESIGN_W, drawText, fitText, type Ctx2D, type FittedText, type Layer } from "../scene";
import type { BuildEnv, Box, Template, TemplateParams, Theme } from "../types";
import { appear, text } from "./layout";

// -- places on the frame ------------------------------------------------------------------------

/** Numbers of a position parameter: "62 40", "62, 40", "62% 40%"; decimal commas allowed. */
function numbers(s: string): number[] {
  return (s.match(/-?\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(",", ".")));
}

const clampTo = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** A point "x y" (per cent of the frame) in design units; the centre when it cannot be read. */
export function parsePoint(s: string): { x: number; y: number } {
  const [x, y] = numbers(s);
  return {
    x: (clampTo(x ?? 50, 0, 100) / 100) * DESIGN_W,
    y: (clampTo(y ?? 50, 0, 100) / 100) * DESIGN_H,
  };
}

/**
 * A box "x y w h" (per cent: left, top, width, height) in design units, kept inside the
 * frame and never smaller than 2 % a side; a centred box when it cannot be read.
 */
export function parseArea(s: string): Box {
  const n = numbers(s);
  if (n.length < 4) return { x: DESIGN_W * 0.3, y: DESIGN_H * 0.3, w: DESIGN_W * 0.4, h: DESIGN_H * 0.4 };
  const w = clampTo(n[2]!, 2, 100);
  const h = clampTo(n[3]!, 2, 100);
  const x = clampTo(n[0]!, 0, 100 - w);
  const y = clampTo(n[1]!, 0, 100 - h);
  return { x: (x / 100) * DESIGN_W, y: (y / 100) * DESIGN_H, w: (w / 100) * DESIGN_W, h: (h / 100) * DESIGN_H };
}

/** Writes a position back as its parameter, rounded to tenths of a per cent. */
export function formatPosition(values: number[]): string {
  return values.map((v) => String(Math.round(v * 10) / 10)).join(" ");
}

/** The numbers of a position parameter in per cent (for the inspector's fields). */
export function positionValues(kind: "point" | "area", s: string): number[] {
  if (kind === "point") {
    const p = parsePoint(s);
    return [(p.x / DESIGN_W) * 100, (p.y / DESIGN_H) * 100];
  }
  const b = parseArea(s);
  return [(b.x / DESIGN_W) * 100, (b.y / DESIGN_H) * 100, (b.w / DESIGN_W) * 100, (b.h / DESIGN_H) * 100];
}

// -- a label on the frame -----------------------------------------------------------------------

const MARGIN = 56;

interface Callout {
  /** The box of the label's ground. */
  box: Box;
  layers: (start: number, end: number) => Layer[];
}

/**
 * A label of one or two lines (its main text in the theme's `label` style, a note under it in
 * `caption`) on the theme's plate. `place` gets the size of the block and returns its top-left.
 */
export function callout(env: BuildEnv, main: string, note: string, place: (w: number, h: number) => { x: number; y: number }): Callout | null {
  const { theme, lang, ctx } = env;
  if (!main && !note) return null;
  const fitMain: FittedText | null = main ? fitText(ctx, main, theme.text.label, lang, 640, 2, 34, 22) : null;
  const fitNote: FittedText | null = note ? fitText(ctx, note, theme.text.caption, lang, 640, 2, 24, 18) : null;
  const mainH = fitMain ? fitMain.px * 1.2 * fitMain.lines.length : 0;
  const noteH = fitNote ? fitNote.px * 1.35 * fitNote.lines.length : 0;
  const gap = fitMain && fitNote ? 10 : 0;
  const w = Math.max(0, ...(fitMain?.widths ?? []), ...(fitNote?.widths ?? []));
  const h = mainH + gap + noteH;
  const pad = 22;
  const at = place(w + pad * 2, h + pad * 2);
  const box: Box = { x: at.x, y: at.y, w: w + pad * 2, h: h + pad * 2 };
  const cx = box.x + box.w / 2;
  return {
    box,
    layers: (start, end) => {
      const m = theme.motion;
      const out: Layer[] = [
        {
          props: { reveal: inOut(start, end, 0.7, m.out, 0, 1, "out", "in") },
          draw: (c, p) => theme.plate(c, { x: box.x + pad * 0.5, y: box.y + pad * 0.5, w: box.w - pad, h: box.h - pad }, p.reveal!),
        },
      ];
      if (fitMain) {
        out.push({
          props: appear(m, start + 0.1, end),
          draw: (c) =>
            fitMain.lines.forEach((line, i) => drawText(c, line, cx, box.y + pad + fitMain.px * (0.9 + 1.2 * i), theme.text.label, fitMain.px, { align: "center" })),
        });
      }
      if (fitNote) {
        const top = box.y + pad + mainH + gap;
        out.push({
          props: appear(m, start + 0.1 + (fitMain ? m.stagger * 0.6 : 0), end),
          draw: (c) =>
            fitNote.lines.forEach((line, i) => drawText(c, line, cx, top + fitNote.px * (0.95 + 1.35 * i), theme.text.caption, fitNote.px, { align: "center" })),
        });
      }
      return out;
    },
  };
}

/** A block w×h under `box` (or over it, when there is no room below), centred on it. */
export function besideBox(box: Box, gap: number): (w: number, h: number) => { x: number; y: number } {
  return (w, h) => {
    const x = clampTo(box.x + box.w / 2 - w / 2, MARGIN, DESIGN_W - MARGIN - w);
    const below = box.y + box.h + gap;
    if (below + h <= DESIGN_H - MARGIN) return { x, y: below };
    const above = box.y - gap - h;
    if (above >= MARGIN) return { x, y: above };
    // No room on either side: over the lower part of the box.
    return { x, y: DESIGN_H - MARGIN - h };
  };
}

/** The picture dimmed outside a hole (a lens or a document), in and out with the clip. */
function dimLayer(theme: Theme, end: number, hole: (c: Ctx2D) => void): Layer {
  return {
    props: { amount: inOut(0, end, 0.7, theme.motion.out, 0, 1, "out", "in") },
    draw: (c, p) => {
      const { color, alpha } = theme.accent.dim;
      c.save();
      c.beginPath();
      c.rect(0, 0, DESIGN_W, DESIGN_H);
      hole(c);
      c.fillStyle = `rgba(${color},${alpha * p.amount!})`;
      c.fill("evenodd");
      c.restore();
    },
  };
}

/** A shape drawn in over `span` seconds from `start` that leaves at `end` with the theme. */
const drawnIn = (theme: Theme, start: number, span: number, end: number) => ({
  opacity: inOut(start, end, 0.05, theme.motion.out, 0, 1, "linear", "in"),
  reveal: tween(start, start + span, 0, 1, "inOut"),
});

// -- templates ----------------------------------------------------------------------------------

export const detailOutline: Template = {
  id: "detail_outline",
  version: 1,
  category: "accents",
  durationUs: 5_000_000,
  params: [
    { key: "area", kind: "area", max: 40 },
    { key: "label", kind: "text", max: 80 },
  ],
  build(params: TemplateParams, env: BuildEnv) {
    const { theme, duration: end } = env;
    const box = parseArea(text(params, "area"));
    const t0 = 0.3;
    const layers: Layer[] = [{ props: drawnIn(theme, t0, 1.1, end), draw: (c, p) => theme.accent.ring(c, box, p.reveal!) }];
    // The ring stands a little outside the box; the label keeps clear of it.
    const label = callout(env, text(params, "label"), "", besideBox({ x: box.x, y: box.y - 30, w: box.w, h: box.h + 60 }, 18));
    if (label) layers.push(...label.layers(t0 + 0.9, end));
    return { layers };
  },
};

export const magnifier: Template = {
  id: "magnifier",
  version: 1,
  category: "accents",
  durationUs: 5_000_000,
  params: [
    { key: "area", kind: "area", max: 40 },
    { key: "label", kind: "text", max: 80 },
  ],
  build(params, env) {
    const { theme, duration: end } = env;
    const box = parseArea(text(params, "area"));
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const r = Math.max(40, Math.max(box.w, box.h) / 2);
    const t0 = 0.3;
    const layers: Layer[] = [
      dimLayer(theme, end, (c) => {
        c.moveTo(cx + r, cy);
        c.arc(cx, cy, r, 0, Math.PI * 2);
      }),
      { props: drawnIn(theme, t0, 0.9, end), draw: (c, p) => theme.accent.lens(c, cx, cy, r, p.reveal!) },
    ];
    const label = callout(env, text(params, "label"), "", besideBox({ x: cx - r, y: cy - r - 16, w: r * 2, h: r * 2 + 32 }, 16));
    if (label) layers.push(...label.layers(t0 + 0.8, end));
    return { layers };
  },
};

/**
 * Where the label of a pointer goes: from the target towards the middle of the frame (where
 * there is room), with an arrow of about 170 units, kept inside the frame.
 */
export function pointerLayout(target: { x: number; y: number }, w: number, h: number): { x: number; y: number } {
  let dx = DESIGN_W / 2 - target.x;
  let dy = DESIGN_H / 2 - target.y;
  let len = Math.hypot(dx, dy);
  if (len < 160) {
    // Near the middle: the label goes up and to the right.
    dx = 0.8;
    dy = -0.6;
    len = 1;
  }
  const ux = dx / len;
  const uy = dy / len;
  // The arrow is about 170 units long whatever the size of the label: its centre goes that far
  // plus the half of the label that lies along the way.
  const reach = 170 + Math.abs(ux) * (w / 2) + Math.abs(uy) * (h / 2);
  const cx = target.x + ux * reach;
  const cy = target.y + uy * reach;
  return {
    x: clampTo(cx - w / 2, MARGIN, DESIGN_W - MARGIN - w),
    y: clampTo(cy - h / 2, MARGIN, DESIGN_H - MARGIN - h),
  };
}

/** Where a ray from the centre of `box` towards (tx, ty) leaves the box, `gap` further on. */
export function boxExit(box: Box, tx: number, ty: number, gap: number): [number, number] {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  const len = Math.hypot(dx, dy) || 1;
  const sx = dx ? box.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy ? box.h / 2 / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return [cx + dx * s + (dx / len) * gap, cy + dy * s + (dy / len) * gap];
}

export const pointer: Template = {
  id: "pointer",
  version: 1,
  category: "accents",
  durationUs: 5_000_000,
  params: [
    { key: "point", kind: "point", max: 24 },
    { key: "label", kind: "text", max: 80 },
  ],
  build(params, env) {
    const { theme, duration: end } = env;
    const target = parsePoint(text(params, "point"));
    const t0 = 0.3;
    const label = callout(env, text(params, "label"), "", (w, h) => pointerLayout(target, w, h));
    const layers: Layer[] = [];
    const box: Box = label?.box ?? { ...pointerLayout(target, 0, 0), w: 0, h: 0 };
    if (label) layers.push(...label.layers(t0, end));
    // The arrow leaves the label after it has appeared and stops just short of the detail.
    const from = boxExit(box, target.x, target.y, 6);
    const len = Math.hypot(target.x - from[0], target.y - from[1]) || 1;
    const stop = Math.min(14, len / 3);
    const to: [number, number] = [target.x - ((target.x - from[0]) / len) * stop, target.y - ((target.y - from[1]) / len) * stop];
    const start = label ? t0 + theme.motion.stagger * 1.4 : t0;
    layers.push({
      props: { opacity: inOut(start, end, 0.05, theme.motion.out, 0, 1, "linear", "in"), share: tween(start, start + 0.7, 0, 1, "inOut") },
      draw: (c, p) => theme.scheme.link(c, [from, to], p.share!, true),
    });
    return { layers };
  },
};

export const documentFrame: Template = {
  id: "document_frame",
  version: 1,
  category: "accents",
  durationUs: 6_000_000,
  params: [
    { key: "area", kind: "area", max: 40 },
    { key: "caption", kind: "text", max: 120 },
    { key: "source", kind: "text", max: 80 },
  ],
  build(params, env) {
    const { theme, duration: end } = env;
    const box = parseArea(text(params, "area"));
    const t0 = 0.3;
    const layers: Layer[] = [
      dimLayer(theme, end, (c) => c.rect(box.x, box.y, box.w, box.h)),
      { props: drawnIn(theme, t0, 1.0, end), draw: (c, p) => theme.accent.frame(c, box, p.reveal!) },
    ];
    // Frames reach up to 24 units outside the box; the caption keeps clear of them.
    const label = callout(env, text(params, "caption"), text(params, "source"), besideBox({ x: box.x, y: box.y - 26, w: box.w, h: box.h + 52 }, 14));
    if (label) layers.push(...label.layers(t0 + 0.8, end));
    return { layers };
  },
};
