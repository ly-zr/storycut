// Templates of the "Dates" and "Text" categories that the graphics engine is checked on:
// chapter title, big date with a caption, "Place, year" caption. Layout lives here; every
// shape, font, colour and motion comes from the theme.

import { clamp01, inOut, progress, tween, type Prop } from "../keys";
import { drawRevealLine, lineStarts, revealSpan } from "../reveal";
import { DESIGN_H, DESIGN_W, drawText, fitText, type Layer } from "../scene";
import type { BuildEnv, Template, TemplateParams, ThemeMotion } from "../types";

const text = (params: TemplateParams, key: string): string => (params[key] ?? "").trim();

/** Opacity and offsets of an element that the theme brings in at `start` and out at `end`. */
const appear = (m: ThemeMotion, start: number, end: number): Record<string, Prop> => ({
  opacity: m.opacity(start, end),
  y: m.offset(start, end),
  ...(m.shift ? { x: m.shift(start, end) } : {}),
});

/** Letters revealed by a typewriter: share of `count` letters at time t. */
const typed = (t: number, start: number, count: number): number => {
  const span = Math.min(1.4, Math.max(0.4, count * 0.055));
  return progress(t, start, start + span, "linear");
};

export const chapterTitle: Template = {
  id: "chapter_title",
  version: 1,
  category: "text",
  durationUs: 5_000_000,
  params: [
    { key: "kicker", kind: "text", max: 80 },
    { key: "title", kind: "multiline", max: 160 },
  ],
  build(params, env: BuildEnv) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const kicker = text(params, "kicker");
    const title = fitText(ctx, text(params, "title"), theme.text.display, lang, 1560, 2, 120, 60);
    const kickerPx = 34;
    const lineH = title.px * 1.12;
    const blockH = (kicker ? kickerPx * 2.2 : 0) + lineH * title.lines.length + 70;
    let y = (DESIGN_H - blockH) / 2;
    const kickerY = y + kickerPx;
    if (kicker) y += kickerPx * 2.2;
    const firstBaseline = y + title.px * 0.88;
    const ruleY = firstBaseline + lineH * (title.lines.length - 1) + title.px * 0.42 + 30;
    const end = duration;
    const t0 = 0.25;
    const titleStart = kicker ? t0 + m.stagger : t0;
    const letters = title.lines.reduce((n, l) => n + [...l].length, 0);
    const layers: Layer[] = [
      {
        props: { amount: inOut(0, end, 0.8, m.out, 0, 1, "out", "in") },
        draw: (c, p) => theme.backdrop(c, p.amount!),
      },
    ];
    if (kicker) {
      layers.push({
        props: appear(m, t0, end),
        draw: (c) => drawText(c, shown(kicker, theme.text.kicker.uppercase, lang), DESIGN_W / 2, kickerY, theme.text.kicker, kickerPx, { align: "center" }),
      });
    }
    let ruleStart = titleStart + 0.5;
    if (m.titleReveal === "type") {
      layers.push({
        props: { opacity: inOut(titleStart, end, 0.05, m.out, 0, 1, "linear", "in"), y: 0 },
        draw: (c, _p, f) => {
          const share = typed(f.t, titleStart, letters);
          let left = Math.round(share * letters);
          title.lines.forEach((line, i) => {
            const n = [...line].length;
            const reveal = Math.max(0, Math.min(1, left / n));
            left -= n;
            drawText(c, line, DESIGN_W / 2, firstBaseline + i * lineH, theme.text.display, title.px, { align: "center", reveal });
          });
        },
      });
    } else {
      // The theme's own reveal, line after line (stamp, wipe, cut, decode, sweep).
      const starts = lineStarts(m.titleReveal, title.lines, titleStart);
      const lastLine = title.lines[title.lines.length - 1] ?? "";
      ruleStart = (starts[starts.length - 1] ?? titleStart) + revealSpan(m.titleReveal, lastLine) * 0.6;
      layers.push({
        props: { ...appear(m, titleStart, end), opacity: inOut(titleStart, end, 0.05, m.out, 0, 1, "linear", "in") },
        draw: (c, _p, f) =>
          title.lines.forEach((line, i) => {
            const p = clamp01((f.t - starts[i]!) / revealSpan(m.titleReveal, line));
            drawRevealLine(c, theme, line, DESIGN_W / 2, firstBaseline + i * lineH, theme.text.display, title.px, "center", p, f.frame);
          }),
      });
    }
    const ruleW = Math.min(420, Math.max(120, Math.max(...title.widths) * 0.25));
    layers.push({
      props: { opacity: m.opacity(ruleStart, end), grow: tween(ruleStart, ruleStart + 0.9, 0, 1, "expoOut") },
      draw: (c, p) => theme.rule(c, DESIGN_W / 2 - ruleW / 2 + (ruleW * (1 - p.grow!)) / 2, ruleY, ruleW, p.grow!),
    });
    return { layers };
  },
};

const shown = (s: string, upper: boolean, lang: string): string => (upper ? s.toLocaleUpperCase(lang) : s);

export const bigDate: Template = {
  id: "big_date",
  version: 1,
  category: "dates",
  durationUs: 6_000_000,
  params: [
    { key: "date", kind: "text", max: 60 },
    { key: "caption", kind: "multiline", max: 160 },
  ],
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const x = 96;
    const date = fitText(ctx, text(params, "date"), theme.text.number, lang, 1180, 1, 64, 40);
    const captionText = text(params, "caption");
    const cap = captionText ? fitText(ctx, captionText, theme.text.caption, lang, 900, 2, 24, 20) : null;
    const capLineH = cap ? cap.px * 1.35 : 0;
    const bottom = DESIGN_H - 68;
    const capBaseline = cap ? bottom - capLineH * (cap.lines.length - 1) : bottom;
    const dateBaseline = cap ? capBaseline - cap.px * 2.1 : bottom;
    const ruleY = dateBaseline - date.px - 6;
    const width = Math.max(date.widths[0] ?? 0, ...(cap?.widths ?? [0]));
    const end = duration;
    const t0 = 0.2;
    const layers: Layer[] = [
      {
        props: { reveal: inOut(0, end, 0.9, m.out, 0, 1, "out", "in") },
        draw: (c, p) => theme.plate(c, { x, y: ruleY - 10, w: width, h: bottom + 14 - (ruleY - 10) }, p.reveal!),
      },
      {
        props: { opacity: m.opacity(t0, end), grow: tween(t0, t0 + 0.8, 0, 1, "expoOut") },
        draw: (c, p) => theme.rule(c, x, ruleY, 60, p.grow!),
      },
      {
        props: appear(m, t0 + m.stagger * 0.6, end),
        draw: (c) => drawText(c, date.lines[0] ?? "", x, dateBaseline, theme.text.number, date.px),
      },
    ];
    if (cap) {
      const start = t0 + m.stagger * 1.6;
      layers.push({
        props: appear(m, start, end),
        draw: (c) => cap.lines.forEach((line, i) => drawText(c, line, x + 2, capBaseline + i * capLineH, theme.text.caption, cap.px)),
      });
    }
    return { layers };
  },
};

export const placeCaption: Template = {
  id: "place_caption",
  version: 1,
  category: "text",
  durationUs: 5_000_000,
  params: [
    { key: "place", kind: "text", max: 80 },
    { key: "year", kind: "text", max: 40 },
  ],
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const x = 120;
    const top = 96;
    const place = fitText(ctx, text(params, "place"), theme.text.label, lang, 1100, 1, 40, 26);
    const yearText = text(params, "year");
    const year = yearText ? fitText(ctx, yearText, theme.text.kicker, lang, 700, 1, 28, 20) : null;
    const placeBaseline = top + place.px;
    const yearBaseline = placeBaseline + (year ? year.px * 1.7 : 0);
    const width = Math.max(place.widths[0] ?? 0, year?.widths[0] ?? 0);
    const end = duration;
    const t0 = 0.2;
    const layers: Layer[] = [
      {
        props: { reveal: inOut(0, end, 0.9, m.out, 0, 1, "out", "in") },
        draw: (c, p) => theme.plate(c, { x: x - 30, y: top - 6, w: width + 30, h: yearBaseline - top + 18 }, p.reveal!),
      },
      {
        props: { opacity: m.opacity(t0, end), reveal: tween(t0, t0 + 0.6, 0, 1, "backOut") },
        draw: (c, p) => theme.marker(c, x - 22, placeBaseline - place.px * 0.36, p.reveal!),
      },
      {
        props: appear(m, t0 + m.stagger * 0.5, end),
        draw: (c) => drawText(c, place.lines[0] ?? "", x, placeBaseline, theme.text.label, place.px),
      },
    ];
    if (year) {
      const start = t0 + m.stagger * 1.3;
      layers.push({
        props: appear(m, start, end),
        draw: (c) => drawText(c, year.lines[0] ?? "", x, yearBaseline, theme.text.kicker, year.px),
      });
    }
    return { layers };
  },
};
