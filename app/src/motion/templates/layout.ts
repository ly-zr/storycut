// Layout pieces the templates share: reading a text parameter, bringing an element in with the
// theme's motion, and a title block that appears in the theme's own way (reveal.ts).

import { clamp01, inOut, progress, type Prop } from "../keys";
import { drawRevealLine, lineStarts, revealSpan } from "../reveal";
import { DESIGN_W, drawText, fitText, isTallDesign, roomFor, safeTop, type FittedText, type Layer, type TextStyle } from "../scene";
import type { BuildEnv, TemplateParams, Theme, ThemeMotion } from "../types";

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
      // A title slammed down by a stamp sounds as a blow (ADR 0030).
      ...(m.titleReveal === "stamp" ? { sound: "hit" as const } : {}),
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

/**
 * The heading of a full-frame chart or scheme: the title, appearing in the theme's way, and a
 * line under it (units, a source). Returns its layers and when the chart itself may begin.
 */
export function heading(env: BuildEnv, title: string, sub: string, end: number): { layers: Layer[]; done: number } {
  const { theme, lang, ctx } = env;
  const m = theme.motion;
  const t0 = 0.3;
  if (!title && !sub) return { layers: [], done: t0 };
  const layers: Layer[] = [];
  let done = t0;
  const baseline = 182 + safeTop();
  let last = baseline;
  if (title) {
    // A Short's narrow frame lets the title take two lines (ADR 0089).
    const fit = fitText(ctx, title, theme.text.display, lang, roomFor(1560), isTallDesign() ? 2 : 1, 62, 32);
    const block = titleBlock(theme, fit, theme.text.display, DESIGN_W / 2, baseline, fit.px * 1.1, "center", t0, end);
    layers.push(block.layer);
    done = block.done;
    last = baseline + fit.px * 1.1 * (fit.lines.length - 1);
  }
  if (sub) {
    const line = shown(sub, theme.text.kicker.uppercase, lang);
    const at = title ? done + m.stagger * 0.5 : t0;
    layers.push({
      props: appear(m, at, end),
      draw: (c) => drawText(c, line, DESIGN_W / 2, title ? last + 58 : baseline, theme.text.kicker, 26, { align: "center" }),
    });
    done = at;
  }
  return { layers, done: done + 0.2 };
}
