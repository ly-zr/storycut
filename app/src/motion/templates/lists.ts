// List and "A versus B" templates (ADR 0084): the genre-agnostic patterns the AI director uses
// most (enumerations, steps of a process, two sides compared). Layout lives here; every shape,
// font, colour and motion comes from the theme (bullets are the theme's own place marker).

import { inOut } from "../keys";
import { DESIGN_W, drawText, fitText, isTallDesign, middleY, roomFor, safeTop, tallPx, type Layer } from "../scene";
import type { Template, TemplateParams } from "../types";
import { appear, text } from "./layout";

export const LIST_STYLES = ["bullets", "numbers"] as const;
const MAX_ITEMS = 7;

/** Lines of a multiline text, without empty ones and list marks the model may add. */
export function itemsOf(params: TemplateParams, key: string, max = MAX_ITEMS): string[] {
  return text(params, key)
    .split("\n")
    .map((line) => line.trim().replace(/^([-•*–]|\d+[.)])\s+/, ""))
    .filter(Boolean)
    .slice(0, max);
}

/**
 * When each item appears, template seconds: `times` ("0.4, 2.1, 3.8") holds the moments the
 * narrator names the items (filled by the AI director from word timings); missing or broken
 * values are spread evenly over the first two thirds of the clip.
 */
export function itemTimes(params: TemplateParams, count: number, duration: number, first = 0.6): number[] {
  const given = text(params, "times")
    .split(/[,;\s]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n >= 0);
  const last = Math.max(first, duration - 1.6);
  const step = count > 1 ? Math.min(1.4, (duration * 0.66 - first) / (count - 1)) : 0;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const even = first + i * Math.max(0.35, step);
    const at = given.length === count ? given[i]! : even;
    // Never earlier than the item before, never after the clip has to start leaving.
    out.push(Math.min(last, Math.max(i ? out[i - 1]! + 0.25 : first * 0.5, at)));
  }
  return out;
}

export const bulletList: Template = {
  id: "bullet_list",
  version: 1,
  category: "text",
  durationUs: 9_000_000,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "items", kind: "multiline", max: 420 },
    { key: "style", kind: "choice", max: 20, options: LIST_STYLES },
    { key: "times", kind: "text", max: 120 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const numbered = params.style === "numbers";
    const items = itemsOf(params, "items");
    const titleText = text(params, "title");
    // A Short's tall frame (ADR 0089): narrower, larger, up to three lines an item.
    const tall = isTallDesign();
    const x = tall ? 100 : 150;
    const textX = x + tallPx(64, 1.3);
    const title = titleText ? fitText(ctx, titleText, theme.text.label, lang, roomFor(1300, x), tall ? 2 : 1, tallPx(64, 1.2), 36) : null;
    const itemPx = tallPx(44, 1.35);
    const fitted = items.map((item) => fitText(ctx, item, theme.text.caption, lang, roomFor(1240 + (textX - x), x) - (textX - x), tall ? 3 : 2, itemPx, 26));
    const px = Math.min(itemPx, ...fitted.map((f) => f.px));
    const lineH = px * 1.3;
    const gap = px * 0.75;
    const heights = fitted.map((f) => lineH * f.lines.length);
    const titleH = title ? title.px * 1.9 + title.px * 1.1 * (title.lines.length - 1) : 0;
    const blockH = titleH + heights.reduce((a, b) => a + b, 0) + gap * Math.max(0, items.length - 1);
    const top = Math.max(110 + safeTop(), middleY() - blockH / 2);
    const end = duration;
    const times = itemTimes(params, items.length, duration);
    const width = Math.max(title ? Math.max(...title.widths) : 0, ...fitted.map((f) => Math.max(...f.widths) + (textX - x)));
    const layers: Layer[] = [
      {
        props: { reveal: inOut(0, end, 0.9, m.out, 0, 1, "out", "in") },
        draw: (c, p) => theme.plate(c, { x: x - 24, y: top - 28, w: width + 48, h: blockH + 56 }, p.reveal!),
      },
    ];
    if (title) {
      layers.push({
        props: appear(m, 0.2, end),
        draw: (c) => title.lines.forEach((line, k) => drawText(c, line, x, top + title.px * 0.85 + k * title.px * 1.1, theme.text.label, title.px)),
      });
    }
    let y = top + titleH;
    fitted.forEach((item, i) => {
      const baseline = y + px * 0.9;
      const start = times[i]!;
      const markY = baseline - px * 0.32;
      layers.push({
        props: { ...appear(m, start, end), mark: inOut(start, end, 0.5, m.out, 0, 1, "out", "in") },
        draw: (c, p) => {
          if (numbered) drawText(c, `${i + 1}.`, x, baseline, theme.text.number, px);
          else theme.marker(c, x + 14, markY, p.mark!);
          item.lines.forEach((line, k) => drawText(c, line, textX, baseline + k * lineH, theme.text.caption, px));
        },
      });
      y += heights[i]! + gap;
    });
    return { layers };
  },
};

export const versus: Template = {
  id: "versus",
  version: 1,
  category: "data",
  durationUs: 8_000_000,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "label_a", kind: "text", max: 60 },
    { key: "points_a", kind: "multiline", max: 240 },
    { key: "label_b", kind: "text", max: 60 },
    { key: "points_b", kind: "multiline", max: 240 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    // A Short's tall frame (ADR 0089) puts one side above the other.
    const tall = isTallDesign();
    const colW = tall ? DESIGN_W - 2 * 100 : 700;
    const left = tall ? 100 : DESIGN_W / 2 - 60 - colW;
    const right = tall ? 100 : DESIGN_W / 2 + 60;
    const titleText = text(params, "title");
    const title = titleText ? fitText(ctx, titleText, theme.text.label, lang, roomFor(1500), 1, tallPx(56, 1.2), 32) : null;
    const top = 190 + safeTop();
    const layers: Layer[] = [];
    if (title) {
      layers.push({
        props: appear(m, 0.2, end),
        draw: (c) => drawText(c, title.lines[0] ?? "", DESIGN_W / 2, top - 60, theme.text.label, title.px, { align: "center" }),
      });
    }
    const side = (x: number, top: number, labelKey: string, pointsKey: string, start: number): number => {
      const label = fitText(ctx, text(params, labelKey), theme.text.number, lang, colW, 1, tallPx(72, 1.2), 36);
      const pointPx = tallPx(36, 1.3);
      const points = itemsOf(params, pointsKey, tall ? 3 : 5).map((p) => fitText(ctx, p, theme.text.caption, lang, colW - 40, 2, pointPx, 22));
      const px = Math.min(pointPx, ...points.map((p) => p.px));
      const lineH = px * 1.3;
      let y = top + label.px * 1.9;
      const bottom = y + points.reduce((h, p) => h + lineH * p.lines.length + px * 0.6, 0);
      layers.push({
        props: { reveal: inOut(start, end, 0.9, m.out, 0, 1, "out", "in") },
        draw: (c, p) => theme.plate(c, { x: x - 20, y: top - 20, w: colW + 40, h: Math.max(bottom, top + label.px * 2) - top + 40 }, p.reveal!),
      });
      layers.push({
        props: appear(m, start + 0.15, end),
        draw: (c) => drawText(c, label.lines[0] ?? "", x, top + label.px * 0.85, theme.text.number, label.px),
      });
      points.forEach((point, i) => {
        const baseline = y + px * 0.9;
        layers.push({
          props: appear(m, start + 0.5 + i * m.stagger, end),
          draw: (c) => point.lines.forEach((line, k) => drawText(c, line, x + 2, baseline + k * lineH, theme.text.caption, px)),
        });
        y += lineH * point.lines.length + px * 0.6;
      });
      return Math.max(bottom, top + label.px * 2) + 20;
    };
    const firstEnd = side(left, top, "label_a", "points_a", 0.4);
    const gap = 90;
    side(right, tall ? firstEnd + gap : top, "label_b", "points_b", 0.4 + m.stagger * 2);
    // The theme's accent line between the sides: across in a tall frame, upright in a wide one.
    layers.push({
      props: { opacity: m.opacity(0.6, end), grow: inOut(0.6, end, 0.9, m.out, 0, 1, "out", "in") },
      draw: (c, p) => (tall ? theme.rule(c, DESIGN_W / 2 - 200, firstEnd + gap / 2, 400, p.grow!) : theme.rule(c, DESIGN_W / 2, top - 10, 520, p.grow!, true)),
    });
    return { layers };
  },
};
