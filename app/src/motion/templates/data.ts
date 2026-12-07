// Templates of the "Data" category (ADR 0021): bar chart, line chart, pie chart, two numbers
// compared and a counter. The kind follows the meaning of the data: shares — a pie, change over
// time — a line, sizes side by side — bars, two numbers — a comparison, a toll or a total — a
// counter. Layout lives here; every shape, font, colour and motion comes from the theme.
//
// Charts lie over the theme's backdrop, so their texts use the styles made for it: values in
// `display`, labels and ticks in `quote` (the plate styles of some themes are dark on light).

import { eased, tween, type Ease } from "../keys";
import { DESIGN_H, DESIGN_W, drawText, fitText, measure, shownText, type Ctx2D, type Layer } from "../scene";
import type { BuildEnv, Template, TemplateParams, Theme, ThemeMotion } from "../types";
import { appear, backdropLayer, shown, text, titleBlock } from "./layout";

// -- numbers ------------------------------------------------------------------------------------

/** A number as written by the author, with what stands around it ("$", "%", "mln"). */
export interface Quantity {
  value: number;
  prefix: string;
  suffix: string;
  /** Digits after the decimal separator, as written. */
  decimals: number;
}

/**
 * Reads the first number in a text. Spaces, apostrophes and repeated separators group
 * thousands; a single "," or "." is decimal unless exactly three digits follow it ("1,600"
 * and "1.600" are thousands, "1,6" and "0,125" are fractions); with both, the last one is decimal.
 */
export function parseQuantity(s: string): Quantity | null {
  const m = /[-−+]?\d(?:[\d   .,']*\d)?/.exec(s);
  if (!m) return null;
  const negative = /^[-−]/.test(m[0]);
  const raw = m[0].replace(/^[-−+]/, "").replace(/[   ']/g, "");
  const lastDot = raw.lastIndexOf(".");
  const lastComma = raw.lastIndexOf(",");
  let whole = raw;
  let frac = "";
  if (lastDot >= 0 && lastComma >= 0) {
    const at = Math.max(lastDot, lastComma);
    whole = raw.slice(0, at);
    frac = raw.slice(at + 1);
  } else if (lastDot >= 0 || lastComma >= 0) {
    const parts = raw.split(lastDot >= 0 ? "." : ",");
    if (parts.length === 2 && !(parts[1]!.length === 3 && parts[0] !== "0")) {
      whole = parts[0]!;
      frac = parts[1]!;
    }
  }
  whole = whole.replace(/[.,]/g, "");
  const value = Number(`${whole || "0"}.${frac || "0"}`) * (negative ? -1 : 1);
  if (!Number.isFinite(value)) return null;
  return {
    value,
    prefix: s.slice(0, m.index).trimStart(),
    suffix: s.slice(m.index + m[0].length).trimEnd(),
    decimals: frac.length,
  };
}

const formats = new Map<string, Intl.NumberFormat>();

function numberFormat(lang: string, decimals: number, percent = false): Intl.NumberFormat {
  const key = `${lang}|${decimals}|${percent}`;
  let f = formats.get(key);
  if (!f) {
    const digits = Math.min(6, Math.max(0, decimals));
    f = new Intl.NumberFormat(lang, percent ? { style: "percent", maximumFractionDigits: digits } : { minimumFractionDigits: digits, maximumFractionDigits: digits });
    formats.set(key, f);
  }
  return f;
}

/** A number written in the project's language with `decimals` digits after the separator. */
export function formatNumber(v: number, decimals: number, lang: string): string {
  const f = numberFormat(lang, decimals);
  const s = f.format(v);
  // A count that starts from zero should not show "-0".
  return /^[-−]0(?:\D0*)?$/.test(s) ? f.format(0) : s;
}

/** A quantity at value `v`, written as the author wrote it (prefix, digits, suffix). */
export const formatQuantity = (q: Quantity, v: number, lang: string): string => `${q.prefix}${formatNumber(v, q.decimals, lang)}${q.suffix}`;

/** A share 0..1 as a percentage in the project's language (one decimal for small shares). */
export const formatShare = (share: number, lang: string): string => numberFormat(lang, share < 0.1 ? 1 : 0, true).format(share);

/** "Round" values for the scale of an axis from `lo` to `hi`, about `count` steps. */
export function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (!(hi > lo)) {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
    if (!(hi > lo)) hi = lo + 1;
  }
  const raw = (hi - lo) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const r = raw / mag;
  const step = Number(((r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * mag).toPrecision(12));
  const ticks: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= Math.ceil(hi / step) * step + step / 2; v += step) ticks.push(Number(v.toPrecision(12)));
  return ticks;
}

/** Digits after the separator a step of a scale needs (0.5 → 1, 2.5 → 1, 20 → 0). */
export const stepDecimals = (step: number): number => (String(Number(step.toPrecision(12))).split(".")[1] ?? "").length;

// -- data lines -------------------------------------------------------------------------------

export interface DataItem {
  label: string;
  q: Quantity;
}

/**
 * Items of a chart: one per line, "label — value" (also "label - value", "label: value",
 * "label = value"). The last separator counts, so a label may hold a dash ("1914 – 1918 — 9").
 * Lines without a number are left out.
 */
export function parseItems(s: string, max: number): DataItem[] {
  const out: DataItem[] = [];
  for (const raw of s.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(.*\S)\s+[-–—=]\s+(.*)$/.exec(line) ?? /^(.*?)\s*[:=\t]\s*(.*)$/.exec(line);
    const label = m ? m[1]!.trim() : "";
    const q = parseQuantity(m ? m[2]! : line);
    if (!q) continue;
    out.push({ label, q });
    if (out.length >= max) break;
  }
  return out;
}

/** A label that is a plain number (a year), or null: then a line chart spaces points by it. */
export function axisNumber(label: string): number | null {
  const m = /^\s*([-−]?\d+(?:[.,]\d+)?)\s*$/.exec(label);
  return m ? Number(m[1]!.replace("−", "-").replace(",", ".")) : null;
}

// -- layout pieces ------------------------------------------------------------------------------

/** How long a bar takes to grow, by the character of the theme's motion. */
const growSpan = (m: ThemeMotion): number => Math.min(1.6, Math.max(0.55, m.in * 1.6));

/** The time a property eased from t0 over `span` reaches share `f`. */
function timeOfShare(t0: number, span: number, ease: Ease, f: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (eased(ease, mid) < f) lo = mid;
    else hi = mid;
  }
  return t0 + span * hi;
}

/** Runs `draw` in the frame of a bar: from (x, y) growing right, or up when `upright`. */
function inBarFrame(ctx: Ctx2D, x: number, y: number, upright: boolean, draw: () => void): void {
  ctx.save();
  ctx.translate(x, y);
  if (upright) ctx.rotate(-Math.PI / 2);
  draw();
  ctx.restore();
}

/**
 * The heading of a chart: the title, appearing in the theme's way, and a line under it (units,
 * a source). Returns its layers and when the chart itself may begin.
 */
function heading(env: BuildEnv, title: string, sub: string, end: number): { layers: Layer[]; done: number } {
  const { theme, lang, ctx } = env;
  const m = theme.motion;
  const t0 = 0.3;
  if (!title && !sub) return { layers: [], done: t0 };
  const layers: Layer[] = [];
  let done = t0;
  const baseline = 182;
  if (title) {
    const fit = fitText(ctx, title, theme.text.display, lang, 1560, 1, 62, 32);
    const block = titleBlock(theme, fit, theme.text.display, DESIGN_W / 2, baseline, fit.px * 1.1, "center", t0, end);
    layers.push(block.layer);
    done = block.done;
  }
  if (sub) {
    const line = shown(sub, theme.text.kicker.uppercase, lang);
    const at = title ? done + m.stagger * 0.5 : t0;
    layers.push({
      props: appear(m, at, end),
      draw: (c) => drawText(c, line, DESIGN_W / 2, title ? baseline + 58 : baseline, theme.text.kicker, 26, { align: "center" }),
    });
    done = at;
  }
  return { layers, done: done + 0.2 };
}

/** One line of a label at a fixed size, upper-cased as its style asks. */
const labelOf = (theme: Theme, s: string, lang: string): string => shownText(s, theme.text.quote, lang);

const header = (params: TemplateParams, env: BuildEnv) => heading(env, text(params, "title"), text(params, "unit"), env.duration);

// -- templates ----------------------------------------------------------------------------------

export const MAX_BARS = 8;

export const barChart: Template = {
  id: "bar_chart",
  version: 1,
  category: "data",
  durationUs: 9_000_000,
  fullFrame: true,
  thumbAt: 5.5,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "items", kind: "multiline", max: 400 },
    { key: "unit", kind: "text", max: 40 },
  ],
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const head = header(params, env);
    const items = parseItems(text(params, "items"), MAX_BARS);
    const n = Math.max(1, items.length);
    const areaTop = 300;
    const areaBottom = 960;
    const rowH = Math.min(100, (areaBottom - areaTop) / n);
    const top = (areaTop + areaBottom) / 2 - (rowH * n) / 2;
    const thick = Math.round(rowH * 0.54);
    const label = theme.text.quote;
    const value = theme.text.display;
    const labelMax = Math.min(36, rowH * 0.4);
    const labelPx = Math.min(labelMax, ...items.map((it) => fitText(ctx, it.label || "·", label, lang, 470, 1, labelMax, 16).px));
    const valuePx = Math.min(44, rowH * 0.46);
    const values = items.map((it) => Math.max(0, it.q.value));
    const max = Math.max(0, ...values) || 1;
    const emphasis = values.indexOf(Math.max(...values));
    const finals = items.map((it) => formatQuantity(it.q, it.q.value, lang));
    const valueW = Math.max(0, ...finals.map((s) => measure(ctx, shownText(s, value, lang), value, valuePx)));
    const barX = 640;
    const barMax = Math.max(200, DESIGN_W - 150 - valueW - 28 - barX);
    const start = head.done + 0.15;
    const step = Math.min(0.3, 2.4 / n);
    const grow = growSpan(m);
    const layers: Layer[] = [backdropLayer(theme, end), ...head.layers];
    layers.push({
      props: { opacity: m.opacity(start - 0.2, end), reveal: tween(start - 0.2, start + 0.5, 0, 1, "out") },
      draw: (c, p) => theme.chart.grid(c, barX, top - 14, rowH * n + 28, p.reveal!, true, true),
    });
    items.forEach((it, i) => {
      const s = start + i * step;
      const y = top + rowH * (i + 0.5);
      const len = (barMax * values[i]!) / max;
      const name = labelOf(theme, it.label, lang);
      const growth = tween(s, s + grow, 0, 1, "out");
      layers.push({
        props: appear(m, s, end),
        draw: (c) => drawText(c, name, barX - 30, y + labelPx * 0.35, label, labelPx, { align: "right" }),
      });
      layers.push({
        props: { opacity: m.opacity(s, end), grow: growth },
        draw: (c, p) => inBarFrame(c, barX + 2, y, false, () => theme.chart.bar(c, len * p.grow!, thick, i, i === emphasis)),
      });
      layers.push({
        props: { opacity: m.opacity(s + 0.1, end), grow: growth },
        draw: (c, p) => drawText(c, formatQuantity(it.q, it.q.value * p.grow!, lang), barX + 2 + len * p.grow! + 24, y + valuePx * 0.36, value, valuePx),
      });
    });
    return { layers };
  },
};

export const MAX_POINTS = 12;

export const lineChart: Template = {
  id: "line_chart",
  version: 1,
  category: "data",
  durationUs: 9_000_000,
  fullFrame: true,
  thumbAt: 6,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "points", kind: "multiline", max: 400 },
    { key: "unit", kind: "text", max: 40 },
  ],
  build(params, env) {
    const { theme, lang, duration } = env;
    const m = theme.motion;
    const end = duration;
    const head = header(params, env);
    const items = parseItems(text(params, "points"), MAX_POINTS);
    const n = items.length;
    const left = 320;
    const right = 1640;
    const top = 330;
    const bottom = 850;
    // Years are spaced by time; other labels evenly.
    const at = items.map((it) => axisNumber(it.label));
    const numeric = n > 1 && at.every((v) => v !== null) && Math.max(...(at as number[])) > Math.min(...(at as number[]));
    const lo0 = numeric ? Math.min(...(at as number[])) : 0;
    const hi0 = numeric ? Math.max(...(at as number[])) : 0;
    const xOf = (i: number): number =>
      n < 2 ? (left + right) / 2 : numeric ? left + ((at[i]! - lo0) / (hi0 - lo0)) * (right - left) : left + ((right - left) * i) / (n - 1);
    const values = items.map((it) => it.q.value);
    const vMin = values.length ? Math.min(...values) : 0;
    const vMax = values.length ? Math.max(...values) : 1;
    const fromZero = vMin >= 0 && vMin <= vMax * 0.5;
    const ticks = niceTicks(fromZero ? 0 : vMin, vMax, 4);
    const t0 = ticks[0]!;
    const t1 = ticks[ticks.length - 1]!;
    const yOf = (v: number): number => bottom - ((v - t0) / (t1 - t0 || 1)) * (bottom - top);
    const tickDecimals = stepDecimals(ticks.length > 1 ? ticks[1]! - ticks[0]! : 1);
    const pts = items.map((it, i) => [xOf(i), yOf(it.q.value)] as const);
    const quote = theme.text.quote;
    const value = theme.text.display;
    const gridStart = head.done;
    const layers: Layer[] = [backdropLayer(theme, end), ...head.layers];
    ticks.forEach((tick, k) => {
      const y = yOf(tick);
      const s = gridStart + k * 0.08;
      layers.push({
        props: { opacity: m.opacity(s, end), reveal: tween(s, s + 0.7, 0, 1, "out") },
        draw: (c, p) => theme.chart.grid(c, left - 10, y, right - left + 20, p.reveal!, k === 0),
      });
      const tickText = formatNumber(tick, tickDecimals, lang);
      layers.push({
        props: appear(m, s, end),
        draw: (c) => {
          c.globalAlpha *= 0.7;
          drawText(c, tickText, left - 30, y + 8, quote, 22, { align: "right" });
        },
      });
    });
    // Axis labels: at most eight, the last always among them.
    const every = Math.ceil(n / 8);
    items.forEach((it, i) => {
      if (i % every && i !== n - 1) return;
      const name = labelOf(theme, it.label, lang);
      layers.push({
        props: appear(m, gridStart + 0.3, end),
        draw: (c) => drawText(c, name, pts[i]![0], bottom + 48, quote, 24, { align: "center" }),
      });
    });
    const lineStart = gridStart + 0.6;
    const span = Math.min(4.5, 1.2 + 0.35 * n);
    layers.push({
      props: { opacity: m.opacity(lineStart, end), share: tween(lineStart, lineStart + span, 0, 1, "inOut") },
      draw: (c, p) => theme.chart.line(c, pts, p.share!, bottom),
    });
    // The value of a point appears as the line reaches it (on long lines: first, last, highest).
    let total = 0;
    const reach = pts.map((pt, i) => (i ? (total += Math.hypot(pt[0] - pts[i - 1]![0], pt[1] - pts[i - 1]![1])) : 0));
    const highest = values.indexOf(vMax);
    items.forEach((it, i) => {
      if (n > 8 && i !== 0 && i !== n - 1 && i !== highest) return;
      const when = timeOfShare(lineStart, span, "inOut", total ? reach[i]! / total : 1);
      const shownValue = formatQuantity(it.q, it.q.value, lang);
      layers.push({
        props: appear(m, when, end),
        draw: (c) => drawText(c, shownValue, pts[i]![0], pts[i]![1] - 26, value, 28, { align: "center" }),
      });
    });
    return { layers };
  },
};

export const MAX_SECTORS = 6;

export const pieChart: Template = {
  id: "pie_chart",
  version: 1,
  category: "data",
  durationUs: 8_000_000,
  fullFrame: true,
  thumbAt: 5,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "items", kind: "multiline", max: 300 },
  ],
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const head = heading(env, text(params, "title"), "", end);
    const items = parseItems(text(params, "items"), MAX_SECTORS).filter((it) => it.q.value > 0);
    const sum = items.reduce((s, it) => s + it.q.value, 0) || 1;
    const shares = items.map((it) => it.q.value / sum);
    const cx = 620;
    const cy = 610;
    const r = 270;
    const start = head.done + 0.2;
    const span = Math.max(1.2, growSpan(m) * 1.5);
    const sweep = tween(start, start + span, 0, 1, "inOut");
    const layers: Layer[] = [backdropLayer(theme, end), ...head.layers];
    let cum = 0;
    const bounds = shares.map((sh) => {
      const a0 = cum;
      cum += sh;
      return [a0, cum] as const;
    });
    const top = -Math.PI / 2;
    layers.push({
      props: { opacity: m.opacity(start, end), sweep },
      draw: (c, p) => {
        const upto = p.sweep!;
        bounds.forEach(([f0, f1], i) => {
          if (upto <= f0) return;
          theme.chart.sector(c, cx, cy, r, top + f0 * Math.PI * 2, top + Math.min(f1, upto) * Math.PI * 2, i);
        });
      },
    });
    // The legend: a key, the label and the share, each row as its sector begins.
    const rowH = 88;
    const y0 = cy - ((items.length - 1) * rowH) / 2;
    const label = theme.text.quote;
    const value = theme.text.display;
    const percents = shares.map((sh) => formatShare(sh, lang));
    const valuePx = 44;
    const valueRight = 1790;
    const valueW = Math.max(0, ...percents.map((s) => measure(ctx, shownText(s, value, lang), value, valuePx)));
    const labelX = 1140;
    const labelMaxW = Math.max(200, valueRight - valueW - 36 - labelX);
    const labelPx = Math.min(34, ...items.map((it) => fitText(ctx, it.label || "·", label, lang, labelMaxW, 1, 34, 18).px));
    items.forEach((it, i) => {
      const y = y0 + i * rowH;
      const when = timeOfShare(start, span, "inOut", bounds[i]![0]) + 0.05;
      const name = labelOf(theme, it.label, lang);
      layers.push({
        props: { opacity: m.opacity(when, end), reveal: tween(when, when + 0.5, 0, 1, "out") },
        draw: (c, p) => theme.chart.swatch(c, 1096, y, i, p.reveal!),
      });
      layers.push({
        props: appear(m, when, end),
        draw: (c) => {
          drawText(c, name, labelX, y + labelPx * 0.35, label, labelPx);
          drawText(c, percents[i]!, valueRight, y + valuePx * 0.36, value, valuePx, { align: "right" });
        },
      });
    });
    return { layers };
  },
};

export const numberCompare: Template = {
  id: "number_compare",
  version: 1,
  category: "data",
  durationUs: 7_000_000,
  fullFrame: true,
  thumbAt: 4.5,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "label_a", kind: "text", max: 60 },
    { key: "value_a", kind: "text", max: 30 },
    { key: "label_b", kind: "text", max: 60 },
    { key: "value_b", kind: "text", max: 30 },
  ],
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const head = heading(env, text(params, "title"), "", end);
    const sides = (["a", "b"] as const).map((k) => ({ label: text(params, `label_${k}`), raw: text(params, `value_${k}`) }));
    const qs = sides.map((s) => parseQuantity(s.raw));
    const values = qs.map((q) => Math.max(0, q?.value ?? 0));
    const max = Math.max(...values) || 1;
    const emphasis = values[0]! >= values[1]! ? 0 : 1;
    const value = theme.text.display;
    const label = theme.text.quote;
    const finals = sides.map((s, i) => (qs[i] ? formatQuantity(qs[i]!, qs[i]!.value, lang) : s.raw) || "·");
    const valuePx = Math.min(...finals.map((f) => fitText(ctx, f, value, lang, 600, 1, 104, 40).px));
    const labelPx = Math.min(...sides.map((s) => fitText(ctx, s.label || "·", label, lang, 600, 2, 36, 20).px));
    const centers = [620, 1300];
    const baseline = 800;
    const maxH = 300;
    const barW = 160;
    const grow = growSpan(m) * 1.3;
    const start = head.done + 0.2;
    const layers: Layer[] = [backdropLayer(theme, end), ...head.layers];
    layers.push({
      props: { opacity: m.opacity(start - 0.2, end), reveal: tween(start - 0.2, start + 0.6, 0, 1, "out") },
      draw: (c, p) => theme.chart.grid(c, 380, baseline, 1160, p.reveal!, true),
    });
    sides.forEach((side, i) => {
      const s = start + i * (m.stagger + 0.35);
      const cx = centers[i]!;
      const h = (maxH * values[i]!) / max;
      const q = qs[i];
      const growth = tween(s, s + grow, 0, 1, "out");
      const fitted = fitText(ctx, side.label || "·", label, lang, 600, 2, labelPx, labelPx);
      layers.push({
        props: { opacity: m.opacity(s, end), grow: growth },
        draw: (c, p) => inBarFrame(c, cx, baseline - 2, true, () => theme.chart.bar(c, h * p.grow!, barW, i, i === emphasis)),
      });
      layers.push({
        props: { ...appear(m, s, end), grow: growth },
        draw: (c, p) => {
          const shownValue = q ? formatQuantity(q, q.value * p.grow!, lang) : side.raw;
          drawText(c, shownValue, cx, baseline - h * p.grow! - 34, value, valuePx, { align: "center" });
        },
      });
      if (side.label) {
        layers.push({
          props: appear(m, s + 0.1, end),
          draw: (c) => fitted.lines.forEach((line, k) => drawText(c, line, cx, baseline + 58 + k * labelPx * 1.3, label, labelPx, { align: "center" })),
        });
      }
    });
    return { layers };
  },
};

export const statCounter: Template = {
  id: "stat_counter",
  version: 1,
  category: "data",
  durationUs: 6_000_000,
  fullFrame: true,
  thumbAt: 4,
  params: [
    { key: "value", kind: "text", max: 30 },
    { key: "caption", kind: "multiline", max: 140 },
  ],
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const raw = text(params, "value");
    const q = parseQuantity(raw);
    const final = q ? formatQuantity(q, q.value, lang) : raw;
    const style = theme.text.display;
    const num = fitText(ctx, final || "·", style, lang, 1600, 1, 190, 64);
    const finalW = num.widths[0] ?? 0;
    const captionText = text(params, "caption");
    const cap = captionText ? fitText(ctx, captionText, theme.text.quote, lang, 1300, 2, 42, 24) : null;
    const capLineH = cap ? cap.px * 1.35 : 0;
    const blockH = num.px * 0.8 + 70 + (cap ? capLineH * cap.lines.length : 0);
    const numBaseline = (DESIGN_H - blockH) / 2 + num.px * 0.8;
    const ruleY = numBaseline + 44;
    // The count grows leftwards from a fixed right edge, as on a counter.
    const right = DESIGN_W / 2 + finalW / 2;
    const start = 0.3;
    const countSpan = q ? Math.min(3, 1.6 + 0.1 * Math.log10(Math.abs(q.value) + 1)) : 0;
    const ruleW = 220;
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        props: { ...appear(m, start, end), count: tween(start, start + countSpan, 0, 1, "out") },
        draw: (c, p) => drawText(c, q ? formatQuantity(q, q.value * p.count!, lang) : final, right, numBaseline, style, num.px, { align: "right" }),
      },
      {
        props: { opacity: m.opacity(start + 0.3, end), grow: tween(start + 0.3, start + countSpan + 0.3, 0, 1, "out") },
        draw: (c, p) => theme.rule(c, DESIGN_W / 2 - (ruleW * p.grow!) / 2, ruleY, ruleW, p.grow!),
      },
    ];
    if (cap) {
      layers.push({
        props: appear(m, start + m.stagger + 0.3, end),
        draw: (c) =>
          cap.lines.forEach((line, i) => drawText(c, line, DESIGN_W / 2, ruleY + 34 + cap.px + i * capLineH, theme.text.quote, cap.px, { align: "center" })),
      });
    }
    return { layers };
  },
};
