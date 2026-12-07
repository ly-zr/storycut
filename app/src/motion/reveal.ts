// How a title line appears, per theme (types.ts, TitleReveal). Every mode is a pure function
// of the line's progress and the frame number, so baked frames match the preview.

import { clamp01, eased, rng } from "./keys";
import { drawText, measure, type Ctx2D, type TextStyle } from "./scene";
import type { Theme, TitleReveal } from "./types";

/** Seconds a line takes to appear in a mode (the "type" mode is timed by its template). */
export function revealSpan(mode: TitleReveal, line: string): number {
  const letters = [...line].length;
  switch (mode) {
    case "type":
      return Math.min(1.4, Math.max(0.4, letters * 0.055));
    case "stamp":
      return 0.22;
    case "wipe":
      return 0.8;
    case "cut":
      return Math.min(1.4, Math.max(0.3, line.split(/\s+/).filter(Boolean).length * 0.16));
    case "decode":
      return Math.min(1.5, Math.max(0.6, letters * 0.045));
    case "sweep":
      return 1.8;
  }
}

/** When each line of a title starts to appear. */
export function lineStarts(mode: TitleReveal, lines: string[], t0: number): number[] {
  const starts: number[] = [];
  let t = t0;
  for (const line of lines) {
    starts.push(t);
    const span = revealSpan(mode, line);
    // Stamps land one after another with a beat between; soft reveals overlap.
    t += mode === "stamp" ? span + 0.28 : mode === "sweep" ? span * 0.55 : span;
  }
  return starts;
}

const SCRAMBLE = "ABCDEFGHJKLMNPRSTUVXYZ0123456789#/<>+=";

/** Left edge of a line drawn at x with an alignment. */
const leftOf = (x: number, w: number, align: CanvasTextAlign): number =>
  align === "center" ? x - w / 2 : align === "right" || align === "end" ? x - w : x;

/**
 * Draws one title line at progress `p` (0..1 of its own span) in the theme's mode.
 * `frame` seeds the modes that flicker.
 */
export function drawRevealLine(
  ctx: Ctx2D,
  theme: Theme,
  line: string,
  x: number,
  y: number,
  style: TextStyle,
  px: number,
  align: CanvasTextAlign,
  p: number,
  frame: number,
): void {
  if (p <= 0 || !line) return;
  const mode = theme.motion.titleReveal;
  const done = p >= 1;
  switch (mode) {
    case "type":
      drawText(ctx, line, x, y, style, px, { align, reveal: p });
      return;
    case "stamp": {
      // Falls from above the paper and lands with a slight, lasting tilt.
      const u = eased("in", p);
      const scale = 1.32 - 0.32 * u;
      ctx.save();
      ctx.globalAlpha *= clamp01(p * 3);
      const cy = y - px * 0.35;
      ctx.translate(x, cy);
      ctx.rotate(-0.012);
      ctx.scale(scale, scale);
      ctx.translate(-x, -cy);
      drawText(ctx, line, x, y, style, px, { align });
      ctx.restore();
      return;
    }
    case "wipe": {
      const w = measure(ctx, line, style, px);
      const left = leftOf(x, w, align);
      const e = eased("expoOut", p);
      ctx.save();
      ctx.beginPath();
      ctx.rect(left - 8, y - px * 1.3, (w + 16) * e, px * 1.8);
      ctx.clip();
      drawText(ctx, line, x, y, style, px, { align });
      ctx.restore();
      if (!done) {
        ctx.save();
        ctx.globalAlpha *= 1 - eased("in", p);
        ctx.fillStyle = theme.palette.accent;
        ctx.fillRect(left - 8 + (w + 16) * e - 6, y - px * 0.95, 6, px * 1.2);
        ctx.restore();
      }
      return;
    }
    case "cut": {
      if (done) {
        drawText(ctx, line, x, y, style, px, { align });
        return;
      }
      const words = line.split(" ");
      const shown = Math.min(words.length, Math.floor(p * words.length) + 1);
      const prefix = words.slice(0, shown).join(" ");
      drawText(ctx, line, x, y, style, px, { align, reveal: prefix.length / line.length });
      return;
    }
    case "decode": {
      if (done) {
        drawText(ctx, line, x, y, style, px, { align });
        return;
      }
      const chars = [...line];
      const settled = Math.floor(p * chars.length);
      const r = rng(frame * 7919 + chars.length);
      const out = chars.slice(0, Math.min(chars.length, settled + 3)).map((ch, i) =>
        i < settled || ch === " " ? ch : SCRAMBLE[Math.floor(r() * SCRAMBLE.length)]!,
      );
      const w = measure(ctx, line, style, px);
      drawText(ctx, out.join(""), leftOf(x, w, align), y, style, px, { align: "left" });
      return;
    }
    case "sweep": {
      if (done) {
        drawText(ctx, line, x, y, style, px, { align });
        return;
      }
      const w = measure(ctx, line, style, px);
      const left = leftOf(x, w, align);
      const soft = px * 1.4;
      const edge = left - 10 + (w + 20 + soft) * eased("inOut", p);
      const top = y - px * 1.3;
      const h = px * 1.8;
      const bands = 6;
      for (let i = -1; i < bands; i++) {
        // Band -1 is everything already soaked in; the others fade towards the edge.
        const a = i < 0 ? 1 : 1 - (i + 0.5) / bands;
        const x0 = i < 0 ? left - 20 : edge - soft + (soft * i) / bands;
        const x1 = i < 0 ? edge - soft : edge - soft + (soft * (i + 1)) / bands;
        if (x1 <= x0) continue;
        ctx.save();
        ctx.globalAlpha *= a;
        ctx.beginPath();
        ctx.rect(x0, top, x1 - x0, h);
        ctx.clip();
        drawText(ctx, line, x, y, style, px, { align });
        ctx.restore();
      }
      return;
    }
  }
}
