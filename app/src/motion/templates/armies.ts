// "Army strengths" (ADR 0028): the strengths of up to four sides as rows of unit signs, an
// isotype chart. One sign stands for a round number of men (ships, guns…), the last one is cut
// to the remainder, and a key under the rows says what a sign is worth. The signs are those of
// the theme (`Theme.army.unit`) with the silhouettes of the era, so the chart matches the
// route template and the theme's other units; the first side is ours, the second the enemy.

import { tween } from "../keys";
import { ERA_CHOICE, resolveEra } from "../army/era";
import { ARMS, silhouette, type Arm } from "../army/silhouettes";
import { drawText, fitText, measure, shownText, type Layer } from "../scene";
import type { Template, TemplateParams } from "../types";
import { formatQuantity, parseItems, type Quantity } from "./data";
import { appear, backdropLayer, heading, text } from "./layout";
import { unitColor } from "./maps";

export const MAX_SIDES = 4;

/** A choice parameter: its value when it is one of `options`, else the first (the default). */
const choiceOf = (params: TemplateParams, key: string, options: readonly string[]): string => {
  const v = (params[key] ?? "").trim();
  return options.includes(v) ? v : options[0]!;
};

/**
 * What one sign is worth: the smallest round number (1, 2, 2.5, 5 × 10ⁿ, at least 1) at which
 * `max` takes no more than `capacity` signs.
 */
export function signWorth(max: number, capacity: number): number {
  if (!(max > 0)) return 1;
  const raw = max / Math.max(1, capacity);
  let mag = 10 ** Math.floor(Math.log10(raw));
  for (;;) {
    for (const r of [1, 2, 2.5, 5]) {
      const w = Math.max(1, Number((r * mag).toPrecision(12)));
      if (Math.ceil(max / w - 1e-9) <= capacity) return w;
    }
    mag *= 10;
  }
}

/**
 * The signs of a strength: whole ones, then the share 0..1 of the last cut one (0 when none).
 * A side that has anyone at all shows at least a sliver.
 */
export function signsOf(value: number, worth: number): { whole: number; part: number } {
  if (!(value > 0)) return { whole: 0, part: 0 };
  const n = value / worth;
  const whole = Math.floor(n + 1e-9);
  let part = n - whole;
  if (part < 0.08) part = whole ? 0 : 0.2;
  return { whole, part: Math.min(1, part) };
}

export const armyCompare: Template = {
  id: "army_compare",
  version: 1,
  category: "data",
  durationUs: 9_000_000,
  fullFrame: true,
  thumbAt: 6.5,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "forces", kind: "multiline", max: 300 },
    { key: "arm", kind: "choice", max: 20, options: ARMS },
    { key: "era", kind: "choice", max: 20, options: ERA_CHOICE },
  ],
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const title = text(params, "title");
    const head = heading(env, title, "", end);
    const sides = parseItems(text(params, "forces"), MAX_SIDES);
    const arm = choiceOf(params, "arm", ARMS) as Arm;
    const era = resolveEra(choiceOf(params, "era", ERA_CHOICE), [title]);
    const sil = silhouette(arm, era);
    const n = Math.max(1, sides.length);

    // Rows of signs to the right of the names; two lines of signs a side when there are few sides.
    const areaTop = 290;
    const areaBottom = 900;
    const rowH = Math.min(270, (areaBottom - areaTop) / n);
    const top = (areaTop + areaBottom) / 2 - (rowH * n) / 2;
    const lines = n <= 2 ? 2 : 1;
    const cols = n <= 2 ? 10 : 13;
    const signsLeft = 680;
    const signsRight = 1800;
    const pitch = (signsRight - signsLeft) / cols;
    const lineH = rowH / lines;
    const size = Math.min(pitch / 1.38, lineH * 0.78);
    const values = sides.map((s) => Math.max(0, s.q.value));
    const max = Math.max(0, ...values);
    const worth = signWorth(max, cols * lines);
    const counts = values.map((v) => signsOf(v, worth));

    const label = theme.text.quote;
    const value = theme.text.display;
    const nameW = signsLeft - 150 - 40;
    const labelPx = Math.min(40, rowH * 0.2, ...sides.map((s) => fitText(ctx, s.label || "·", label, lang, nameW, 1, 40, 18).px));
    const finals = sides.map((s) => formatQuantity(s.q, s.q.value, lang));
    const valuePx = Math.min(64, rowH * 0.3, ...finals.map((f) => fitText(ctx, f, value, lang, nameW, 1, 64, 28).px));

    const start = head.done + 0.2;
    const span = Math.min(2.2, 4.6 / n);
    const gap = span * 0.75;
    const layers: Layer[] = [backdropLayer(theme, end), ...head.layers];
    sides.forEach((side, i) => {
      const s0 = start + i * gap;
      const y = top + rowH * (i + 0.5);
      const name = shownText(side.label, label, lang);
      const color = unitColor(theme, i);
      const { whole, part } = counts[i]!;
      const total = whole + (part ? 1 : 0);
      // The lines a side fills are centred on its name.
      const used = Math.max(1, Math.ceil(total / cols));
      const at = (k: number): number => s0 + (total > 1 ? (span * k) / (total - 1) : 0);
      layers.push({
        props: appear(m, s0, end),
        draw: (c) => drawText(c, name, 150, y - valuePx * 0.62, label, labelPx),
      });
      // The number counts up as the signs come in.
      layers.push({
        props: { ...appear(m, s0, end), count: tween(s0, at(total - 1) + 0.25, 0, 1, "out") },
        draw: (c, p) => drawText(c, formatQuantity(side.q, side.q.value * p.count!, lang), 150, y + valuePx * 0.55, value, valuePx),
      });
      for (let k = 0; k < total; k++) {
        const line = Math.floor(k / cols);
        const x = signsLeft + pitch * ((k % cols) + 0.5);
        const sy = y + lineH * (line - (used - 1) / 2);
        const cut = k === whole ? part : 1;
        const t0 = at(k);
        layers.push({
          props: { ...appear(m, t0, end), lift: tween(t0, t0 + 0.35, 1, 0, "out") },
          draw: (c, p, f) => {
            c.save();
            if (cut < 1) {
              // The last sign is cut to the remainder; the rest of it stays as a faint ghost.
              c.save();
              c.globalAlpha *= 0.16;
              c.beginPath();
              c.rect(x - pitch / 2 + pitch * cut, sy - lineH / 2, pitch, lineH);
              c.clip();
              theme.army.unit(c, sil, x, sy, size, { color, enemy: i === 1, flip: false, t: f.t, seed: i * 31 + k + 1, lift: 0 });
              c.restore();
              c.beginPath();
              c.rect(x - pitch / 2, sy - lineH / 2, pitch * cut, lineH);
              c.clip();
            }
            theme.army.unit(c, sil, x, sy, size, { color, enemy: i === 1, flip: false, t: f.t, seed: i * 31 + k + 1, lift: p.lift! });
            c.restore();
          },
        });
      }
    });

    // The key: one sign = what it is worth, in the units of the largest side.
    if (sides.length) {
      const biggest = sides[values.indexOf(max)]!.q;
      const q: Quantity = { ...biggest, decimals: 0 };
      const worthText = `= ${formatQuantity(q, worth, lang)}`;
      const keyPx = 30;
      const keySize = Math.min(64, size * 0.8);
      const keyY = Math.min(1010, top + rowH * n + 60);
      const w = measure(ctx, shownText(worthText, label, lang), label, keyPx);
      const keyX = signsRight - w - keySize * 0.8;
      const when = start + (sides.length - 1) * gap + span + 0.3;
      layers.push({
        props: appear(m, when, end),
        draw: (c, _p, f) => {
          theme.army.unit(c, sil, keyX - keySize * 0.2, keyY, keySize, { color: unitColor(theme, 0), enemy: false, flip: false, t: f.t, seed: 99, lift: 0 });
          drawText(c, shownText(worthText, label, lang), keyX + keySize * 0.55, keyY + keyPx * 0.35, label, keyPx);
        },
      });
    }
    return { layers };
  },
};
