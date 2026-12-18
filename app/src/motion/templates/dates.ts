// Templates of the "Dates" category besides the big date: "X years later", a counter of years
// and a timeline of events. Layout lives here; every shape, font, colour and motion comes from
// the theme.

import { eased, inOut, progress, tween } from "../keys";
import { DESIGN_H, DESIGN_W, drawText, fitText, isTallDesign, measure, middleY, roomFor, safeBottom, tallPx, type FittedText, type Layer } from "../scene";
import type { Template } from "../types";
import { appear, backdropLayer, shown, text, titleBlock } from "./layout";

export const yearsLater: Template = {
  id: "years_later",
  version: 1,
  category: "dates",
  durationUs: 4_500_000,
  params: [
    { key: "text", kind: "multiline", max: 80 },
    { key: "caption", kind: "text", max: 60 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const title = fitText(ctx, text(params, "text"), theme.text.display, lang, roomFor(1500), isTallDesign() ? 4 : 2, 104, 56);
    const captionText = text(params, "caption");
    const capPx = 30;
    const lineH = title.px * 1.12;
    const blockH = lineH * title.lines.length + (captionText ? 60 + capPx * 1.4 : 40);
    const firstBaseline = middleY() - blockH / 2 + title.px * 0.88;
    const ruleY = firstBaseline + lineH * (title.lines.length - 1) + title.px * 0.42 + 26;
    const end = duration;
    const t0 = 0.2;
    const block = titleBlock(theme, title, theme.text.display, DESIGN_W / 2, firstBaseline, lineH, "center", t0, end);
    const ruleW = 160;
    const layers: Layer[] = [
      backdropLayer(theme, end),
      block.layer,
      {
        props: { opacity: m.opacity(block.done, end), grow: tween(block.done, block.done + 0.8, 0, 1, "expoOut") },
        draw: (c, p) => theme.rule(c, DESIGN_W / 2 - (ruleW * p.grow!) / 2, ruleY, ruleW, p.grow!),
      },
    ];
    if (captionText) {
      const caption = shown(captionText, theme.text.kicker.uppercase, lang);
      layers.push({
        props: appear(m, block.done + m.stagger, end),
        draw: (c) => drawText(c, caption, DESIGN_W / 2, ruleY + 30 + capPx, theme.text.kicker, capPx, { align: "center" }),
      });
    }
    return { layers };
  },
};

/** A whole year (negative for BC), or null. */
export function yearOf(s: string): number | null {
  const m = /^\s*([-−]?\d{1,6})\s*$/.exec(s);
  return m ? Number(m[1]!.replace("−", "-")) : null;
}

export const yearCounter: Template = {
  id: "year_counter",
  version: 1,
  category: "dates",
  durationUs: 6_000_000,
  thumbAt: 4,
  params: [
    { key: "from", kind: "text", max: 12 },
    { key: "to", kind: "text", max: 12 },
    { key: "caption", kind: "multiline", max: 140 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const x = 96;
    const from = yearOf(text(params, "from"));
    const toText = text(params, "to");
    const to = yearOf(toText);
    const counting = from !== null && to !== null;
    // The size is fitted to the widest number the counter passes (all digits are about as wide).
    const widest = counting ? String(Math.abs(from) > Math.abs(to) ? from : to) : toText;
    const num = fitText(ctx, widest || "0", theme.text.number, lang, roomFor(1100, x), 1, tallPx(120, 1.6), 56);
    const numW = (s: string) => measure(ctx, s, theme.text.number, num.px);
    const width0 = counting ? Math.max(numW(String(from)), numW(String(to))) : numW(toText);
    const captionText = text(params, "caption");
    const cap = captionText ? fitText(ctx, captionText, theme.text.caption, lang, roomFor(900, x), isTallDesign() ? 3 : 2, tallPx(26), 20) : null;
    const capLineH = cap ? cap.px * 1.35 : 0;
    const bottom = Math.min(DESIGN_H - 68, safeBottom());
    const capBaseline = cap ? bottom - capLineH * (cap.lines.length - 1) : bottom;
    const numBaseline = cap ? capBaseline - cap.px * 2.1 : bottom;
    const ruleY = numBaseline - num.px * 0.86 - 10;
    const width = Math.max(width0, ...(cap?.widths ?? [0]));
    const end = duration;
    const t0 = 0.2;
    const countFrom = t0 + 0.8;
    const countSpan = counting ? Math.min(3.2, Math.max(1.6, Math.abs(to - from) * 0.012)) : 0;
    const valueAtT = (t: number): string => {
      if (!counting) return toText;
      const share = eased("inOut", progress(t, countFrom, countFrom + countSpan, "linear"));
      return String(Math.round(from + (to - from) * share));
    };
    const layers: Layer[] = [
      {
        props: { reveal: inOut(0, end, 0.9, m.out, 0, 1, "out", "in") },
        draw: (c, p) => theme.plate(c, { x, y: ruleY - 10, w: width, h: bottom + 14 - (ruleY - 10) }, p.reveal!),
      },
      {
        props: { opacity: m.opacity(t0, end), grow: tween(countFrom, countFrom + Math.max(0.8, countSpan), 0, 1, "inOut") },
        draw: (c, p) => theme.rule(c, x, ruleY, Math.max(60, width0), p.grow!),
      },
      {
        props: appear(m, t0 + m.stagger * 0.4, end),
        draw: (c, _p, f) => drawText(c, valueAtT(f.t), x, numBaseline, theme.text.number, num.px),
      },
    ];
    if (cap) {
      layers.push({
        props: appear(m, t0 + m.stagger * 1.4, end),
        draw: (c) => cap.lines.forEach((line, i) => drawText(c, line, x + 2, capBaseline + i * capLineH, theme.text.caption, cap.px)),
      });
    }
    return { layers };
  },
};

export interface TimelineEvent {
  when: string;
  what: string;
}

export const MAX_EVENTS = 6;

/** Events of a timeline: one per line, "date — event" (also "date - event" or "date: event"). */
export function parseEvents(s: string): TimelineEvent[] {
  return s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, MAX_EVENTS)
    .map((line) => {
      const m = /^(.*?)\s+[-–—]\s+(.*)$/.exec(line) ?? /^(.*?):\s+(.*)$/.exec(line) ?? /^(.*?)\s*—\s*(.*)$/.exec(line);
      return m && m[1]!.trim() && m[2]!.trim() ? { when: m[1]!.trim(), what: m[2]!.trim() } : { when: line, what: "" };
    });
}

export const timelineEvents: Template = {
  id: "timeline_events",
  version: 1,
  category: "dates",
  durationUs: 10_000_000,
  thumbAt: 6,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "events", kind: "multiline", max: 480 },
  ],
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const events = parseEvents(text(params, "events"));
    const n = Math.max(1, events.length);
    const x0 = 170;
    const x1 = DESIGN_W - 170;
    const slot = (x1 - x0) / n;
    const axisY = 560;
    const end = duration;
    const t0 = 0.4;
    const titleText = text(params, "title");
    const titlePx = 30;
    const axisStart = t0 + (titleText ? m.stagger * 1.5 : 0);
    const axisSpan = Math.min(5, 0.6 + 0.9 * n);
    const layers: Layer[] = [backdropLayer(theme, end)];
    if (titleText) {
      const title = shown(titleText, theme.text.kicker.uppercase, lang);
      layers.push({
        props: appear(m, t0, end),
        draw: (c) => drawText(c, title, DESIGN_W / 2, 250, theme.text.kicker, titlePx, { align: "center" }),
      });
    }
    layers.push({
      props: { opacity: m.opacity(axisStart, end), grow: tween(axisStart, axisStart + axisSpan, 0, 1, "linear") },
      draw: (c, p) => theme.rule(c, x0, axisY, x1 - x0, p.grow!),
    });
    events.forEach((ev, i) => {
      const cx = x0 + slot * (i + 0.5);
      const at = axisStart + axisSpan * ((cx - x0) / (x1 - x0));
      const when: FittedText = fitText(ctx, ev.when, theme.text.display, lang, slot - 24, 1, 64, 24);
      const what = ev.what ? fitText(ctx, ev.what, theme.text.quote, lang, slot - 36, 3, 34, 20) : null;
      layers.push({
        props: { opacity: m.opacity(at, end), reveal: tween(at, at + 0.5, 0, 1, "backOut") },
        draw: (c, p) => theme.marker(c, cx, axisY, p.reveal!),
      });
      layers.push({
        props: appear(m, at + 0.1, end),
        draw: (c) => drawText(c, when.lines[0] ?? "", cx, axisY - 38, theme.text.display, when.px, { align: "center" }),
      });
      if (what) {
        const lineH = what.px * 1.35;
        layers.push({
          props: appear(m, at + 0.1 + m.stagger * 0.6, end),
          draw: (c) => what.lines.forEach((line, k) => drawText(c, line, cx, axisY + 50 + what.px * 0.8 + k * lineH, theme.text.quote, what.px, { align: "center" })),
        });
      }
    });
    return { layers };
  },
};
