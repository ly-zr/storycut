// Second batch of script inserts (ADR 0107): a tear-off calendar that leafs from one year to
// another, an era scale with a "we are here" dot, a field of people icons for scale, a chronicle
// of quick cards and a vessel that fills up to a share. Drawn by the same code in the preview,
// the web export and the frames baked for FFmpeg (ADR 0018).

import { clamp01, tween } from "../keys";
import { DESIGN_H, DESIGN_W, drawText, fitText, isTallDesign, middleY, roomFor, type Ctx2D, type Layer } from "../scene";
import type { Template } from "../types";
import { appear, backdropLayer, heading, shown, text } from "./layout";

/** "label — value" lines (also "label - value", "label: value"); lines without a value keep "". */
export function pairs(s: string): { label: string; value: string }[] {
  return s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = l.match(/^(.*?)\s*(?:—|–|-|:)\s+(.*)$/);
      return m ? { label: m[1]!.trim(), value: m[2]!.trim() } : { label: l, value: "" };
    });
}

/** The first whole number in a text (a year may be negative: "-44", "44 BC" stays 44). */
export function numberIn(s: string, fallback: number): number {
  const m = s.match(/-?\d+/);
  const n = m ? parseInt(m[0], 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

/** The years a calendar shows while leafing from `from` to `to`: at most `max` pages. */
export function leafYears(from: number, to: number, max = 12): number[] {
  const span = Math.abs(to - from);
  const steps = Math.max(1, Math.min(max - 1, span));
  const dir = to >= from ? 1 : -1;
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) out.push(from + dir * Math.round((span * i) / steps));
  return out.filter((y, i) => i === 0 || y !== out[i - 1]);
}

function sheet(c: Ctx2D, x: number, y: number, w: number, h: number, fill: string): void {
  c.save();
  c.shadowColor = "rgba(0,0,0,0.5)";
  c.shadowBlur = 30;
  c.shadowOffsetY = 12;
  c.fillStyle = fill;
  c.fillRect(x, y, w, h);
  c.restore();
}

export const calendarFlip: Template = {
  id: "calendar_flip",
  version: 1,
  category: "dates",
  durationUs: 5_000_000,
  params: [
    { key: "from", kind: "text", max: 20 },
    { key: "to", kind: "text", max: 20 },
    { key: "caption", kind: "multiline", max: 120 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const fromText = text(params, "from");
    const toText = text(params, "to");
    const years = leafYears(numberIn(fromText, 1900), numberIn(toText, numberIn(fromText, 1900) + 10));
    const label = (i: number): string => (i === 0 && fromText ? fromText : i === years.length - 1 && toText ? toText : String(years[i]));
    const w = 620;
    const h = 520;
    const x = DESIGN_W / 2 - w / 2;
    const y = middleY() - h / 2 - 40;
    const t0 = 0.6;
    const t1 = Math.max(t0 + 1, end - 1.6);
    const capText = text(params, "caption");
    const cap = capText ? fitText(ctx, capText, theme.text.caption, lang, roomFor(1100), 2, 38, 22) : null;
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        sound: "page",
        props: { ...appear(m, 0.2, end), run: tween(t0, t1, 0, years.length - 1, "inOut") },
        draw: (c, p) => {
          const run = p.run!;
          const page = Math.min(years.length - 1, Math.floor(run));
          const torn = run - page;
          // The pad, with its binding on top.
          sheet(c, x, y, w, h, "#f1ece2");
          c.fillStyle = theme.palette.accent;
          c.fillRect(x, y, w, 110);
          c.fillStyle = "#222";
          for (let i = 0; i < 6; i++) c.fillRect(x + 70 + i * ((w - 140) / 5) - 6, y - 26, 12, 52);
          const next = Math.min(years.length - 1, page + 1);
          const under = page === years.length - 1 ? page : next;
          drawText(c, label(under), DESIGN_W / 2, y + 110 + (h - 110) / 2 + 70, { ...theme.text.number, color: "#1d1d1d", shadow: undefined, halo: undefined }, 190, { align: "center" });
          if (page < years.length - 1) {
            // The page being torn off lifts and flies up.
            c.save();
            c.globalAlpha = 1 - clamp01(torn * 1.4);
            c.translate(DESIGN_W / 2, y + 110 - torn * 260);
            c.rotate(-torn * 0.5);
            c.fillStyle = "#f7f3ea";
            c.fillRect(-w / 2, 0, w, h - 110);
            drawText(c, label(page), 0, (h - 110) / 2 + 70, { ...theme.text.number, color: "#1d1d1d", shadow: undefined, halo: undefined }, 190, { align: "center" });
            c.restore();
          }
        },
      },
    ];
    if (cap) {
      const capY = y + h + 80 + cap.px;
      layers.push({
        props: appear(m, t1 - 0.2, end),
        draw: (c) => cap.lines.forEach((line, i) => drawText(c, line, DESIGN_W / 2, capY + i * cap.px * 1.35, theme.text.caption, cap.px, { align: "center" })),
      });
    }
    return { layers };
  },
};

export const eraScale: Template = {
  id: "era_scale",
  version: 1,
  category: "dates",
  durationUs: 6_000_000,
  params: [
    { key: "title", kind: "text", max: 60 },
    { key: "eras", kind: "multiline", max: 300 },
    { key: "here", kind: "text", max: 40 },
  ],
  tall: true,
  build(params, env) {
    const { theme, duration } = env;
    const m = theme.motion;
    const end = duration;
    const eras = pairs(text(params, "eras")).slice(0, 7);
    const here = text(params, "here").toLowerCase();
    const head = heading(env, text(params, "title"), "", end);
    const layers: Layer[] = [backdropLayer(theme, end), ...head.layers];
    const n = Math.max(1, eras.length);
    const at = eras.findIndex((e) => e.label.toLowerCase() === here || (here !== "" && e.label.toLowerCase().includes(here)));
    const mark = at >= 0 ? at : n - 1;
    const tall = isTallDesign();
    // A vertical scale in a Short, a horizontal one in a 16:9 frame.
    const x0 = tall ? DESIGN_W / 2 - 220 : 200;
    const y0 = tall ? 420 : middleY() + 30;
    const len = tall ? 1100 - 420 + 300 : DESIGN_W - 400;
    const step = len / n;
    const point = (i: number): [number, number] => (tall ? [x0, y0 + step * (i + 0.5)] : [x0 + step * (i + 0.5), y0]);
    const t0 = head.done + 0.2;
    layers.push({
      sound: "draw",
      props: { ...appear(m, t0, end), line: tween(t0, t0 + 1.2, 0, 1, "inOut") },
      draw: (c, p) => {
        c.save();
        c.strokeStyle = theme.palette.muted;
        c.lineWidth = 6;
        c.beginPath();
        if (tall) {
          c.moveTo(x0, y0);
          c.lineTo(x0, y0 + len * p.line!);
        } else {
          c.moveTo(x0, y0);
          c.lineTo(x0 + len * p.line!, y0);
        }
        c.stroke();
        c.restore();
      },
    });
    eras.forEach((e, i) => {
      const start = t0 + 0.3 + (i / n) * 1.2;
      const [px, py] = point(i);
      const on = i === mark;
      layers.push({
        props: appear(m, start, end),
        draw: (c) => {
          c.save();
          c.fillStyle = on ? theme.palette.accent : theme.palette.muted;
          c.beginPath();
          c.arc(px, py, on ? 0 : 12, 0, Math.PI * 2);
          c.fill();
          c.restore();
          const style = on ? { ...theme.text.label, color: theme.palette.accent } : theme.text.label;
          if (tall) {
            drawText(c, e.label, px + 50, py - 6, style, 34, { align: "left" });
            if (e.value) drawText(c, e.value, px + 50, py + 34, theme.text.caption, 26, { align: "left" });
          } else {
            drawText(c, e.label, px, py - 46, style, 30, { align: "center" });
            if (e.value) drawText(c, e.value, px, py + 66, theme.text.caption, 24, { align: "center" });
          }
        },
      });
    });
    // The "we are here" dot lands on its era and pulses.
    const hereAt = t0 + 1.7;
    const [hx, hy] = point(mark);
    layers.push({
      sound: "hit",
      props: { ...appear(m, hereAt, end), drop: tween(hereAt, hereAt + 0.5, 1, 0, "backOut") },
      draw: (c, p, f) => {
        const pulse = 1 + 0.15 * Math.sin((f.t - hereAt) * 5);
        c.save();
        c.fillStyle = theme.palette.accent;
        c.globalAlpha = 0.3;
        c.beginPath();
        c.arc(hx, hy - p.drop! * 120, 34 * pulse, 0, Math.PI * 2);
        c.fill();
        c.globalAlpha = 1;
        c.beginPath();
        c.arc(hx, hy - p.drop! * 120, 18, 0, Math.PI * 2);
        c.fill();
        c.restore();
      },
    });
    return { layers };
  },
};

/** One person icon (head and shoulders) with its feet at (x, y), `s` tall. */
function person(c: Ctx2D, x: number, y: number, s: number): void {
  c.beginPath();
  c.arc(x, y - s * 0.78, s * 0.17, 0, Math.PI * 2);
  c.fill();
  c.beginPath();
  c.moveTo(x - s * 0.26, y);
  c.lineTo(x - s * 0.26, y - s * 0.4);
  c.quadraticCurveTo(x - s * 0.26, y - s * 0.58, x, y - s * 0.58);
  c.quadraticCurveTo(x + s * 0.26, y - s * 0.58, x + s * 0.26, y - s * 0.4);
  c.lineTo(x + s * 0.26, y);
  c.closePath();
  c.fill();
}

/** How many icons a field draws for `total` people and how many of them stand out. */
export function fieldCounts(total: number, part: number): { icons: number; marked: number } {
  const icons = Math.max(1, Math.min(100, Math.round(total) || 1));
  const share = total > 0 ? clamp01(part / total) : 0;
  return { icons, marked: Math.round(icons * share) };
}

export const peopleField: Template = {
  id: "people_field",
  version: 1,
  category: "data",
  durationUs: 6_000_000,
  params: [
    { key: "title", kind: "text", max: 60 },
    { key: "total", kind: "text", max: 20 },
    { key: "part", kind: "text", max: 20 },
    { key: "caption", kind: "multiline", max: 120 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const { icons, marked } = fieldCounts(numberIn(text(params, "total"), 100), numberIn(text(params, "part"), 0));
    const count = [text(params, "part"), text(params, "total")].filter(Boolean).join(" / ");
    const head = heading(env, text(params, "title"), "", end);
    const layers: Layer[] = [backdropLayer(theme, end), ...head.layers];
    const cols = isTallDesign() ? 8 : Math.min(25, Math.max(5, Math.ceil(Math.sqrt(icons * 5))));
    const rows = Math.ceil(icons / cols);
    const cell = Math.min(isTallDesign() ? 100 : 70, (DESIGN_H * 0.42) / rows, (DESIGN_W * 0.75) / cols);
    const left = DESIGN_W / 2 - (cols * cell) / 2 + cell / 2;
    const top = middleY() - (rows * cell) / 2 + cell * 0.95 + 70;
    const t0 = head.done + 0.2;
    const fillEnd = t0 + 1.6;
    layers.push({
      sound: "draw",
      props: { ...appear(m, t0, end), grow: tween(t0, fillEnd, 0, icons, "out"), mark: tween(fillEnd + 0.2, fillEnd + 1.2, 0, marked, "inOut") },
      draw: (c, p) => {
        c.save();
        for (let i = 0; i < Math.round(p.grow!); i++) {
          c.fillStyle = i < Math.round(p.mark!) ? theme.palette.accent : theme.palette.muted;
          person(c, left + (i % cols) * cell, top + Math.floor(i / cols) * cell, cell * 0.85);
        }
        c.restore();
        if (count) drawText(c, count, DESIGN_W / 2, top - cell - 10, { ...theme.text.number, color: theme.palette.accent }, 64, { align: "center" });
      },
    });
    const capText = text(params, "caption");
    if (capText) {
      const cap = fitText(ctx, capText, theme.text.caption, lang, roomFor(1300), 2, 36, 22);
      const capY = top + (rows - 1) * cell + 30 + cap.px;
      layers.push({
        props: appear(m, fillEnd + 0.4, end),
        draw: (c) => cap.lines.forEach((line, i) => drawText(c, line, DESIGN_W / 2, capY + i * cap.px * 1.35, theme.text.caption, cap.px, { align: "center" })),
      });
    }
    return { layers };
  },
};

export const chronicle: Template = {
  id: "chronicle",
  version: 1,
  category: "dates",
  durationUs: 7_000_000,
  params: [{ key: "events", kind: "multiline", max: 400 }],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const end = duration;
    const events = pairs(text(params, "events")).slice(0, 8);
    const layers: Layer[] = [backdropLayer(theme, end)];
    const n = Math.max(1, events.length);
    const t0 = 0.4;
    const each = Math.max(0.5, (end - t0 - 0.8) / n);
    const w = isTallDesign() ? 860 : 1100;
    const h = 380;
    events.forEach((e, i) => {
      const at = t0 + i * each;
      const tilt = (i % 2 === 0 ? -1 : 1) * (0.03 + (i % 3) * 0.015);
      const fit = fitText(ctx, e.value || e.label, theme.text.display, lang, w - 120, 2, 64, 32);
      const date = e.value ? e.label : "";
      const last = i === n - 1;
      layers.push({
        sound: "paper",
        // Each card slaps down over the one before; all but the last leave with the next.
        props: { opacity: last ? [{ t: 0, v: 0 }, { t: at, v: 0 }, { t: at + 0.1, v: 1 }, { t: end - 0.4, v: 1 }, { t: end, v: 0 }] : [{ t: 0, v: 0 }, { t: at, v: 0 }, { t: at + 0.1, v: 1 }, { t: at + each + 0.3, v: 1 }, { t: at + each + 0.4, v: 0 }], s: tween(at, at + 0.25, 1.3, 1, "out") },
        draw: (c, p) => {
          const cx = DESIGN_W / 2;
          const cy = middleY();
          c.save();
          c.translate(cx, cy);
          c.rotate(tilt);
          c.scale(p.s!, p.s!);
          sheet(c, -w / 2, -h / 2, w, h, "#1a1f2b");
          c.fillStyle = theme.palette.accent;
          c.fillRect(-w / 2, -h / 2, 14, h);
          if (date) drawText(c, shown(date, theme.text.kicker.uppercase, lang), -w / 2 + 60, -h / 2 + 90, { ...theme.text.kicker, color: theme.palette.accent }, 40, { align: "left" });
          const base = date ? -h / 2 + 190 : -((fit.lines.length - 1) * fit.px * 1.15) / 2 + fit.px * 0.35;
          fit.lines.forEach((line, k) => drawText(c, line, -w / 2 + 60, base + k * fit.px * 1.15, theme.text.display, fit.px, { align: "left" }));
          c.restore();
        },
      });
    });
    return { layers };
  },
};

/** A share in per cent from "45%", "0.45" or "45 of 100". */
export function shareOf(s: string): number {
  const of = s.match(/(\d+(?:[.,]\d+)?)\s*(?:of|из|de|von)\s*(\d+(?:[.,]\d+)?)/i);
  if (of) return clamp01(parseFloat(of[1]!.replace(",", ".")) / parseFloat(of[2]!.replace(",", "."))) * 100;
  const n = parseFloat((s.match(/\d+(?:[.,]\d+)?/) ?? ["0"])[0].replace(",", "."));
  if (!Number.isFinite(n)) return 0;
  return n <= 1 && !s.includes("%") ? n * 100 : Math.min(100, n);
}

export const fillVessel: Template = {
  id: "fill_vessel",
  version: 1,
  category: "data",
  durationUs: 6_000_000,
  params: [
    { key: "value", kind: "text", max: 20 },
    { key: "caption", kind: "multiline", max: 120 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const share = shareOf(text(params, "value"));
    const label = text(params, "value") || `${Math.round(share)}%`;
    const w = 360;
    const h = isTallDesign() ? 620 : 520;
    const cx = DESIGN_W / 2;
    const top = middleY() - h / 2 - 30;
    const t0 = 0.6;
    const t1 = Math.max(t0 + 1, end - 1.8);
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        sound: "pour",
        props: { ...appear(m, 0.2, end), level: tween(t0, t1, 0, share / 100, "inOut") },
        draw: (c, p, f) => {
          const lvl = p.level!;
          c.save();
          // The glass: a jar with a rounded bottom (drawn twice: as a clip and as an outline).
          const jar = (): void => {
            c.beginPath();
            c.moveTo(cx - w / 2, top);
            c.lineTo(cx - w / 2, top + h - 60);
            c.quadraticCurveTo(cx - w / 2, top + h, cx - w / 2 + 60, top + h);
            c.lineTo(cx + w / 2 - 60, top + h);
            c.quadraticCurveTo(cx + w / 2, top + h, cx + w / 2, top + h - 60);
            c.lineTo(cx + w / 2, top);
          };
          jar();
          c.save();
          c.clip();
          const surface = top + h - lvl * h;
          c.fillStyle = theme.palette.accent;
          c.globalAlpha = 0.85;
          c.beginPath();
          c.moveTo(cx - w / 2, top + h);
          for (let x = 0; x <= w; x += 12) c.lineTo(cx - w / 2 + x, surface + Math.sin(x / 40 + f.t * 4) * 6 * (lvl > 0 && lvl < 1 ? 1 : 0));
          c.lineTo(cx + w / 2, top + h);
          c.closePath();
          c.fill();
          c.restore();
          jar();
          c.strokeStyle = theme.palette.text;
          c.globalAlpha = 0.8;
          c.lineWidth = 6;
          c.stroke();
          c.restore();
          drawText(c, label, cx, top - 50, theme.text.number, 90, { align: "center" });
        },
      },
    ];
    const capText = text(params, "caption");
    if (capText) {
      const cap = fitText(ctx, capText, theme.text.caption, lang, roomFor(1100), 2, 36, 22);
      layers.push({
        props: appear(m, t1 - 0.3, end),
        draw: (c) => cap.lines.forEach((line, i) => drawText(c, line, cx, top + h + 70 + cap.px + i * cap.px * 1.35, theme.text.caption, cap.px, { align: "center" })),
      });
    }
    return { layers };
  },
};

export const insertTemplates2: Template[] = [calendarFlip, eraScale, peopleField, chronicle, fillVessel];
