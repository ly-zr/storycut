// Layout pieces the templates share: reading a text parameter, bringing an element in with the
// theme's motion, and a title block that appears in the theme's own way (reveal.ts).

import { clamp01, inOut, progress, type Prop } from "../keys";
import { drawRevealLine, lineStarts, revealSpan } from "../reveal";
import { drawText, type FittedText, type Layer, type TextStyle } from "../scene";
import type { TemplateParams, Theme, ThemeMotion } from "../types";

export const text = (params: TemplateParams, key: string): string => (params[key] ?? "").trim();

/** Opacity and offsets of an element that the theme brings in at `start` and out at `end`. */
export const appear = (m: ThemeMotion, start: number, end: number): Record<string, Prop> => ({
  opacity: m.opacity(start, end),
  y: m.offset(start, end),
  ...(m.shift ? { x: m.shift(start, end) } : {}),
});

/** Letters revealed by a typewriter: share of `count` letters at time t. */
export const typed = (t: number, start: number, count: number): number => {
  const span = Math.min(1.4, Math.max(0.4, count * 0.055));
  return progress(t, start, start + span, "linear");
};

/** Text upper-cased by the language's rules when the style asks for it. */
export const shown = (s: string, upper: boolean, lang: string): string => (upper ? s.toLocaleUpperCase(lang) : s);

/**
 * A block of title lines that appears in the theme's way from `start` and leaves at `end`.
 * Returns the layer and the time the last line has (mostly) appeared.
 */
export function titleBlock(
  theme: Theme,
  fit: FittedText,
  style: TextStyle,
  x: number,
  firstBaseline: number,
  lineH: number,
  align: CanvasTextAlign,
  start: number,
  end: number,
): { layer: Layer; done: number } {
  const m = theme.motion;
  if (m.titleReveal === "type") {
    const letters = fit.lines.reduce((n, l) => n + [...l].length, 0);
    return {
      done: start + 0.5,
      layer: {
        props: { opacity: inOut(start, end, 0.05, m.out, 0, 1, "linear", "in"), y: 0 },
        draw: (c, _p, f) => {
          let left = Math.round(typed(f.t, start, letters) * letters);
          fit.lines.forEach((line, i) => {
            const n = [...line].length;
            const reveal = Math.max(0, Math.min(1, left / n));
            left -= n;
            drawText(c, line, x, firstBaseline + i * lineH, style, fit.px, { align, reveal });
          });
        },
      },
    };
  }
  const starts = lineStarts(m.titleReveal, fit.lines, start);
  const lastLine = fit.lines[fit.lines.length - 1] ?? "";
  return {
    done: (starts[starts.length - 1] ?? start) + revealSpan(m.titleReveal, lastLine) * 0.6,
    layer: {
      props: { ...appear(m, start, end), opacity: inOut(start, end, 0.05, m.out, 0, 1, "linear", "in") },
      draw: (c, _p, f) =>
        fit.lines.forEach((line, i) => {
          const p = clamp01((f.t - starts[i]!) / revealSpan(m.titleReveal, line));
          drawRevealLine(c, theme, line, x, firstBaseline + i * lineH, style, fit.px, align, p, f.frame);
        }),
    },
  };
}

/** The darkened (or papered) frame behind full-frame text, in and out with the clip. */
export const backdropLayer = (theme: Theme, end: number): Layer => ({
  props: { amount: inOut(0, end, 0.8, theme.motion.out, 0, 1, "out", "in") },
  draw: (c, p) => theme.backdrop(c, p.amount!),
});
