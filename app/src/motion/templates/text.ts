// Templates of the "Text" category and the big date: chapter title, big date with a caption,
// "Place, year" caption, quote with its author, key term, lower third. Layout lives here;
// every shape, font, colour and motion comes from the theme.

import { clamp01, inOut, tween } from "../keys";
import { drawRevealLine, lineStarts, revealSpan } from "../reveal";
import { DESIGN_H, DESIGN_W, drawText, fitText, isTallDesign, middleY, roomFor, safeBottom, safeTop, tallPx, type Layer } from "../scene";
import type { BuildEnv, Template } from "../types";
import { appear, backdropLayer, shown, text, typed } from "./layout";

export const chapterTitle: Template = {
  id: "chapter_title",
  version: 1,
  category: "text",
  durationUs: 5_000_000,
  params: [
    { key: "kicker", kind: "text", max: 80 },
    { key: "title", kind: "multiline", max: 160 },
  ],
  tall: true,
  build(params, env: BuildEnv) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const kicker = text(params, "kicker");
    const title = fitText(ctx, text(params, "title"), theme.text.display, lang, roomFor(1560), isTallDesign() ? 4 : 2, 120, 60);
    const kickerPx = 34;
    const lineH = title.px * 1.12;
    const blockH = (kicker ? kickerPx * 2.2 : 0) + lineH * title.lines.length + 70;
    let y = middleY() - blockH / 2;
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

export const bigDate: Template = {
  id: "big_date",
  version: 1,
  category: "dates",
  durationUs: 6_000_000,
  params: [
    { key: "date", kind: "text", max: 60 },
    { key: "caption", kind: "multiline", max: 160 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const x = 96;
    const date = fitText(ctx, text(params, "date"), theme.text.number, lang, roomFor(1180, x), 1, tallPx(64, 1.7), 40);
    const captionText = text(params, "caption");
    const cap = captionText ? fitText(ctx, captionText, theme.text.caption, lang, roomFor(900, x), isTallDesign() ? 3 : 2, tallPx(24), 20) : null;
    const capLineH = cap ? cap.px * 1.35 : 0;
    // A Short keeps it above the captions (ADR 0089).
    const bottom = Math.min(DESIGN_H - 68, safeBottom());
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
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const x = 120;
    const top = 96 + safeTop();
    const place = fitText(ctx, text(params, "place"), theme.text.label, lang, roomFor(1100, x), 1, tallPx(40), 26);
    const yearText = text(params, "year");
    const year = yearText ? fitText(ctx, yearText, theme.text.kicker, lang, roomFor(700, x), 1, tallPx(28), 20) : null;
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

export const quote: Template = {
  id: "quote",
  version: 1,
  category: "text",
  durationUs: 8_000_000,
  thumbAt: 3.2,
  params: [
    { key: "quote", kind: "multiline", max: 320 },
    { key: "author", kind: "text", max: 80 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const fit = fitText(ctx, text(params, "quote"), theme.text.quote, lang, roomFor(1240, 100), isTallDesign() ? 9 : 6, 76, 32);
    const lineH = fit.px * 1.42;
    const authorText = text(params, "author");
    const authorPx = 26;
    const author = authorText ? shown(`— ${authorText}`, theme.text.kicker.uppercase, lang) : "";
    const blockH = lineH * fit.lines.length + (author ? authorPx * 2.8 : 0);
    const width = Math.max(...fit.widths);
    const left = (DESIGN_W - width) / 2;
    const top = middleY() - blockH / 2;
    const firstBaseline = top + fit.px * 0.9;
    const authorBaseline = firstBaseline + lineH * (fit.lines.length - 1) + authorPx * 2.8;
    const box = { x: left, y: top, w: width, h: (author ? authorBaseline + 8 : firstBaseline + lineH * (fit.lines.length - 1) + fit.px * 0.3) - top };
    const end = duration;
    const t0 = 0.3;
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        props: { opacity: m.opacity(t0, end), reveal: tween(t0, t0 + 1.2, 0, 1, "out") },
        draw: (c, p) => theme.quote(c, box, p.reveal!),
      },
    ];
    fit.lines.forEach((line, i) => {
      layers.push({
        props: appear(m, t0 + 0.25 + i * m.stagger * 0.5, end),
        draw: (c) => drawText(c, line, left, firstBaseline + i * lineH, theme.text.quote, fit.px),
      });
    });
    if (author) {
      const start = t0 + 0.25 + fit.lines.length * m.stagger * 0.5 + m.stagger;
      layers.push({
        props: appear(m, start, end),
        draw: (c) => drawText(c, author, left + width, authorBaseline, theme.text.kicker, authorPx, { align: "right" }),
      });
    }
    return { layers };
  },
};

export const keyTerm: Template = {
  id: "key_term",
  version: 1,
  category: "text",
  durationUs: 7_000_000,
  params: [
    { key: "term", kind: "text", max: 60 },
    { key: "definition", kind: "multiline", max: 220 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const x = isTallDesign() ? 90 : 140;
    const top = 150 + safeTop();
    const term = fitText(ctx, text(params, "term"), theme.text.label, lang, roomFor(960, x), 2, tallPx(92, 1.3), 40);
    const termLineH = term.px * 1.1;
    const termBaseline = top + term.px * 0.85;
    const lastTerm = termBaseline + termLineH * (term.lines.length - 1);
    const ruleY = lastTerm + term.px * 0.42 + 4;
    const defText = text(params, "definition");
    const def = defText ? fitText(ctx, defText, theme.text.caption, lang, roomFor(780, x), isTallDesign() ? 6 : 4, tallPx(34, 1.4), 22) : null;
    const defLineH = def ? def.px * 1.4 : 0;
    const defBaseline = ruleY + 26 + (def?.px ?? 0);
    const bottom = def ? defBaseline + defLineH * (def.lines.length - 1) + 10 : ruleY + 6;
    const width = Math.max(...term.widths, ...(def?.widths ?? [0]));
    const end = duration;
    const t0 = 0.2;
    const layers: Layer[] = [
      {
        props: { reveal: inOut(0, end, 0.9, m.out, 0, 1, "out", "in") },
        draw: (c, p) => theme.plate(c, { x, y: top - 8, w: width, h: bottom - top + 8 }, p.reveal!),
      },
      {
        props: appear(m, t0 + m.stagger * 0.4, end),
        draw: (c) => term.lines.forEach((line, i) => drawText(c, line, x, termBaseline + i * termLineH, theme.text.label, term.px)),
      },
      {
        props: { opacity: m.opacity(t0 + m.stagger, end), grow: tween(t0 + m.stagger, t0 + m.stagger + 0.8, 0, 1, "expoOut") },
        draw: (c, p) => theme.rule(c, x, ruleY, Math.min(240, Math.max(80, (term.widths[0] ?? 0) * 0.5)), p.grow!),
      },
    ];
    if (def) {
      layers.push({
        props: appear(m, t0 + m.stagger * 2, end),
        draw: (c) => def.lines.forEach((line, i) => drawText(c, line, x, defBaseline + i * defLineH, theme.text.caption, def.px)),
      });
    }
    return { layers };
  },
};

export const lowerThird: Template = {
  id: "lower_third",
  version: 1,
  category: "text",
  durationUs: 5_000_000,
  params: [
    { key: "name", kind: "text", max: 80 },
    { key: "role", kind: "multiline", max: 140 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const x = isTallDesign() ? 110 : 170;
    const bottom = Math.min(DESIGN_H - 120, safeBottom());
    const name = fitText(ctx, text(params, "name"), theme.text.label, lang, roomFor(920, x), 1, tallPx(52), 30);
    const roleText = text(params, "role");
    const role = roleText ? fitText(ctx, roleText, theme.text.caption, lang, roomFor(920, x), isTallDesign() ? 3 : 2, tallPx(30), 20) : null;
    const roleLineH = role ? role.px * 1.35 : 0;
    const roleBaseline = role ? bottom - roleLineH * (role.lines.length - 1) : bottom;
    const nameBaseline = role ? roleBaseline - role.px * 1.9 : bottom;
    const top = nameBaseline - name.px * 0.85;
    const width = Math.max(name.widths[0] ?? 0, ...(role?.widths ?? [0]));
    const end = duration;
    const t0 = 0.15;
    const layers: Layer[] = [
      {
        props: { reveal: inOut(0, end, 0.8, m.out, 0, 1, "out", "in") },
        draw: (c, p) => theme.plate(c, { x, y: top - 6, w: width, h: bottom + 12 - top }, p.reveal!),
      },
      {
        props: { opacity: m.opacity(t0, end), grow: tween(t0, t0 + 0.7, 0, 1, "expoOut") },
        draw: (c, p) => theme.rule(c, x - 22, top - 4, bottom + 10 - top, p.grow!, true),
      },
      {
        props: appear(m, t0 + m.stagger * 0.5, end),
        draw: (c) => drawText(c, name.lines[0] ?? "", x, nameBaseline, theme.text.label, name.px),
      },
    ];
    if (role) {
      layers.push({
        props: appear(m, t0 + m.stagger * 1.3, end),
        draw: (c) => role.lines.forEach((line, i) => drawText(c, line, x, roleBaseline + i * roleLineH, theme.text.caption, role.px)),
      });
    }
    return { layers };
  },
};
