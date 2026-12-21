// Inserts drawn as objects (ADR 0106): an old letter written in ink and sealed, a newspaper
// page that spins in, a dossier on a person, a museum label of an artefact, a key phrase with
// its main word in colour, and a countdown with a clock. Paper objects keep a paper look in
// every theme (they are props, not plates), but take the theme's fonts, accent and motion.

import { clamp01, inOut, progress, tween } from "../keys";
import { DESIGN_W, drawText, fitText, isTallDesign, middleY, roomFor, safeBottom, type Ctx2D, type Layer, type TextStyle } from "../scene";
import type { Template, Theme } from "../types";
import { appear, backdropLayer, shown, text } from "./layout";

const PAPER = "#e9dcc0";
const PAPER_EDGE = "#c9b48a";
const INK = "#2a2118";

/** A theme's text style turned into dark ink on paper. */
export const inked = (style: TextStyle, color = INK): TextStyle => ({ ...style, color, shadow: undefined, halo: undefined });

/** An aged sheet of paper centred at (cx, cy), with a darker edge and a few stains. */
function paper(c: Ctx2D, cx: number, cy: number, w: number, h: number, seed: number): void {
  c.save();
  c.shadowColor = "rgba(0,0,0,0.55)";
  c.shadowBlur = 40;
  c.shadowOffsetY = 18;
  c.fillStyle = PAPER;
  c.fillRect(cx - w / 2, cy - h / 2, w, h);
  c.restore();
  c.save();
  c.strokeStyle = PAPER_EDGE;
  c.lineWidth = 10;
  c.globalAlpha = 0.6;
  c.strokeRect(cx - w / 2 + 5, cy - h / 2 + 5, w - 10, h - 10);
  c.globalAlpha = 0.12;
  c.fillStyle = "#7a5a2a";
  for (let i = 0; i < 4; i++) {
    const a = Math.sin(seed * 12.9 + i * 78.2) * 0.5 + 0.5;
    const b = Math.sin(seed * 4.1 + i * 31.7) * 0.5 + 0.5;
    c.beginPath();
    c.arc(cx - w / 2 + a * w, cy - h / 2 + b * h, 30 + 50 * a * b, 0, Math.PI * 2);
    c.fill();
  }
  c.restore();
}

/** Draws `draw` turned by `angle` and scaled by `scale` round (cx, cy). */
function around(c: Ctx2D, cx: number, cy: number, angle: number, scale: number, draw: () => void): void {
  c.save();
  c.translate(cx, cy);
  c.rotate(angle);
  c.scale(scale, scale);
  c.translate(-cx, -cy);
  draw();
  c.restore();
}

/** A wax seal (or a stamp) in the theme's accent, pressed down by `p` 0..1. */
function seal(c: Ctx2D, theme: Theme, x: number, y: number, r: number, p: number): void {
  if (p <= 0) return;
  const s = 1 + (1 - p) * 1.6;
  c.save();
  c.globalAlpha = clamp01(p * 2);
  c.translate(x, y);
  c.scale(s, s);
  c.fillStyle = theme.palette.accent;
  c.beginPath();
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const rr = r * (i % 2 ? 0.93 : 1);
    if (i === 0) c.moveTo(rr, 0);
    else c.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  c.fill();
  c.strokeStyle = "rgba(0,0,0,0.35)";
  c.lineWidth = 3;
  c.beginPath();
  c.arc(0, 0, r * 0.68, 0, Math.PI * 2);
  c.stroke();
  c.restore();
}

export const oldLetter: Template = {
  id: "old_letter",
  version: 1,
  category: "text",
  durationUs: 9_000_000,
  thumbAt: 5,
  params: [
    { key: "heading", kind: "text", max: 80 },
    { key: "body", kind: "multiline", max: 360 },
    { key: "signature", kind: "text", max: 60 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const end = duration;
    const ink = inked(theme.text.quote);
    const w = isTallDesign() ? 900 : 1040;
    const inner = w - 160;
    const head = text(params, "heading");
    const headFit = head ? fitText(ctx, head, inked(theme.text.label), lang, inner, 1, 54, 28) : null;
    const body = fitText(ctx, text(params, "body"), ink, lang, inner, isTallDesign() ? 12 : 7, 40, 22);
    const lineH = body.px * 1.45;
    const sign = text(params, "signature");
    const h = 150 + (headFit ? headFit.px * 2 : 0) + lineH * body.lines.length + (sign ? 110 : 40);
    const cx = DESIGN_W / 2;
    const cy = middleY();
    const left = cx - inner / 2;
    let y = cy - h / 2 + 90;
    const headY = y + (headFit?.px ?? 0);
    if (headFit) y += headFit.px * 2;
    const bodyY = y + body.px;
    const signY = bodyY + lineH * (body.lines.length - 1) + 90;
    const letters = body.lines.reduce((n, l) => n + [...l].length, 0);
    const writeFrom = 1.1;
    const writeTo = Math.min(end - 2.2, writeFrom + Math.max(1.5, letters * 0.03));
    const sealAt = writeTo + 0.3;
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        sound: "paper",
        props: { opacity: inOut(0.1, end, 0.6, theme.motion.out, 0, 1, "out", "in"), lift: tween(0.1, 0.9, 1, 0, "expoOut") },
        draw: (c, p) => around(c, cx, cy + p.lift! * 120, -0.02 - p.lift! * 0.06, 1, () => paper(c, cx, cy + p.lift! * 120, w, h, 1)),
      },
    ];
    if (headFit) {
      layers.push({
        props: appear(theme.motion, 0.8, end),
        draw: (c) => drawText(c, headFit.lines[0] ?? "", cx, headY, inked(theme.text.label), headFit.px, { align: "center" }),
      });
    }
    layers.push({
      sound: "pen",
      props: { opacity: inOut(writeFrom, end, 0.05, theme.motion.out, 0, 1, "linear", "in"), write: tween(writeFrom, writeTo, 0, 1, "linear") },
      draw: (c, p) => {
        let left2 = Math.round(p.write! * letters);
        body.lines.forEach((line, i) => {
          const n = [...line].length;
          const reveal = clamp01(left2 / n);
          left2 -= n;
          drawText(c, line, left, bodyY + i * lineH, ink, body.px, { reveal });
        });
      },
    });
    if (sign) {
      layers.push({
        props: { opacity: inOut(writeTo, end, 0.05, theme.motion.out, 0, 1, "linear", "in"), write: tween(writeTo - 0.2, writeTo + 0.4, 0, 1, "linear") },
        draw: (c, p) => drawText(c, sign, left + inner - 150, signY, { ...ink, italic: true }, body.px * 1.1, { align: "right", reveal: p.write! }),
      });
    }
    layers.push({
      sound: "stamp",
      props: { opacity: inOut(sealAt, end, 0.01, theme.motion.out, 0, 1, "linear", "in"), press: tween(sealAt, sealAt + 0.35, 0, 1, "in") },
      draw: (c, p) => seal(c, theme, left + inner - 50, signY - 20, 52, p.press!),
    });
    return { layers };
  },
};

export const newspaper: Template = {
  id: "newspaper",
  version: 1,
  category: "text",
  durationUs: 7_000_000,
  thumbAt: 3,
  params: [
    { key: "name", kind: "text", max: 60 },
    { key: "headline", kind: "multiline", max: 140 },
    { key: "date", kind: "text", max: 60 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const end = duration;
    const w = isTallDesign() ? 880 : 1100;
    const inner = w - 120;
    const nameText = text(params, "name") || "—";
    const nameStyle = inked(theme.text.display);
    const nameFit = fitText(ctx, nameText, nameStyle, lang, inner, 1, 78, 34);
    const headStyle = inked(theme.text.label);
    const head = fitText(ctx, text(params, "headline"), headStyle, lang, inner, 3, 72, 32);
    const date = text(params, "date");
    const headLineH = head.px * 1.1;
    const h = 150 + nameFit.px + 70 + headLineH * head.lines.length + 260;
    const cx = DESIGN_W / 2;
    const cy = middleY();
    const top = cy - h / 2;
    const nameY = top + 60 + nameFit.px * 0.85;
    const ruleY = nameY + 30;
    const headY = ruleY + (date ? 70 : 40) + head.px * 0.9;
    const colY = headY + headLineH * (head.lines.length - 1) + 50;
    const spin = tween(0.15, 1.3, 1, 0, "expoOut");
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        sound: "paper",
        props: { opacity: inOut(0.15, end, 0.2, theme.motion.out, 0, 1, "out", "in"), spin },
        draw: (c, p) =>
          around(c, cx, cy, -0.04 + p.spin! * Math.PI * 4, 1 - p.spin! * 0.92, () => {
            paper(c, cx, cy, w, h, 2);
            drawText(c, nameFit.lines[0] ?? "", cx, nameY, nameStyle, nameFit.px, { align: "center" });
            c.fillStyle = INK;
            c.fillRect(cx - inner / 2, ruleY, inner, 4);
            c.fillRect(cx - inner / 2, ruleY + 9, inner, 1.5);
            if (date) drawText(c, shown(date, true, lang), cx, ruleY + 30, inked(theme.text.kicker), 20, { align: "center" });
            head.lines.forEach((line, i) => drawText(c, line, cx, headY + 12 + i * headLineH, headStyle, head.px, { align: "center" }));
            // Columns of grey "text" under the headline.
            c.fillStyle = "rgba(42,33,24,0.28)";
            const cols = 3;
            const gap = 30;
            const colW = (inner - gap * (cols - 1)) / cols;
            for (let k = 0; k < cols; k++) {
              for (let r = 0; r < 9; r++) {
                const lw = colW * (r === 8 ? 0.55 : 0.92 + 0.08 * Math.sin(k * 7 + r * 3));
                c.fillRect(cx - inner / 2 + k * (colW + gap), colY + 30 + r * 22, Math.min(colW, lw), 8);
              }
            }
          }),
      },
    ];
    return { layers };
  },
};

export const dossier: Template = {
  id: "dossier",
  version: 1,
  category: "text",
  durationUs: 9_000_000,
  thumbAt: 4,
  params: [
    { key: "name", kind: "text", max: 80 },
    { key: "years", kind: "text", max: 40 },
    { key: "role", kind: "text", max: 100 },
    { key: "facts", kind: "multiline", max: 300 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const tall = isTallDesign();
    const w = tall ? 920 : 1320;
    const photoW = tall ? 300 : 340;
    const photoH = photoW * 1.25;
    const textW = tall ? w - 120 : w - photoW - 180;
    const label = inked(theme.text.label);
    const cap = inked(theme.text.caption);
    const name = fitText(ctx, text(params, "name"), label, lang, textW, 2, 60, 30);
    const facts = text(params, "facts")
      .split("\n")
      .map((s) => s.replace(/^[-•*\s]+/, "").trim())
      .filter(Boolean)
      .slice(0, 5);
    const factFits = facts.map((f) => fitText(ctx, `•  ${f}`, cap, lang, textW, 2, 32, 20));
    const textH = name.px * 1.1 * name.lines.length + 110 + factFits.reduce((n, f) => n + f.px * 1.35 * f.lines.length + 14, 0);
    const h = tall ? photoH + textH + 160 : Math.max(photoH, textH) + 140;
    const cx = DESIGN_W / 2;
    const cy = middleY();
    const left = cx - w / 2;
    const top = cy - h / 2;
    const photoX = tall ? cx - photoW / 2 : left + 60;
    const photoY = top + 70;
    const tx = tall ? left + 60 : photoX + photoW + 60;
    let y = tall ? photoY + photoH + 60 : top + 80;
    const nameY = y + name.px * 0.85;
    y = nameY + name.px * 1.1 * (name.lines.length - 1);
    const metaY = y + 50;
    y = metaY + 40;
    const years = text(params, "years");
    const role = text(params, "role");
    const meta = [years, role].filter(Boolean).join("  ·  ");
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        sound: "paper",
        props: { opacity: inOut(0.1, end, 0.5, m.out, 0, 1, "out", "in"), slide: tween(0.1, 0.8, 1, 0, "expoOut") },
        draw: (c, p) =>
          around(c, cx - p.slide! * 400, cy, 0.015, 1, () => {
            c.save();
            c.translate(-p.slide! * 400, 0);
            paper(c, cx, cy, w, h, 3);
            // The folder tab and a paper clip.
            c.fillStyle = PAPER_EDGE;
            c.fillRect(left + 40, top - 34, 220, 38);
            c.restore();
          }),
      },
      {
        props: appear(m, 0.7, end),
        draw: (c) => {
          c.save();
          c.fillStyle = "#b9a682";
          c.fillRect(photoX, photoY, photoW, photoH);
          // A head-and-shoulders silhouette in place of a portrait.
          c.fillStyle = "#8d7a58";
          c.beginPath();
          c.arc(photoX + photoW / 2, photoY + photoH * 0.38, photoW * 0.2, 0, Math.PI * 2);
          c.fill();
          c.beginPath();
          c.ellipse(photoX + photoW / 2, photoY + photoH * 0.95, photoW * 0.4, photoH * 0.3, 0, Math.PI, 0);
          c.fill();
          c.strokeStyle = INK;
          c.lineWidth = 2;
          c.strokeRect(photoX, photoY, photoW, photoH);
          c.restore();
        },
      },
      {
        props: appear(m, 0.9, end),
        draw: (c) => name.lines.forEach((line, i) => drawText(c, line, tx, nameY + i * name.px * 1.1, label, name.px)),
      },
    ];
    if (meta) {
      layers.push({ props: appear(m, 0.9 + m.stagger, end), draw: (c) => drawText(c, shown(meta, true, lang), tx, metaY, inked(theme.text.kicker), 24) });
    }
    let fy = y;
    factFits.forEach((fit, i) => {
      const at = 1.3 + i * m.stagger * 1.4;
      const base = fy + fit.px;
      layers.push({ props: appear(m, at, end), draw: (c) => fit.lines.forEach((line, k) => drawText(c, line, tx, base + k * fit.px * 1.35, cap, fit.px)) });
      fy += fit.px * 1.35 * fit.lines.length + 14;
    });
    const stampAt = 1.3 + factFits.length * m.stagger * 1.4 + 0.3;
    layers.push({
      sound: "stamp",
      props: { opacity: inOut(stampAt, end, 0.01, m.out, 0, 1, "linear", "in"), press: tween(stampAt, stampAt + 0.3, 0, 1, "in") },
      draw: (c, p) => seal(c, theme, left + w - 90, top + 90, 46, p.press!),
    });
    return { layers };
  },
};

export const artifactCard: Template = {
  id: "artifact_card",
  version: 1,
  category: "text",
  durationUs: 6_000_000,
  params: [
    { key: "name", kind: "text", max: 80 },
    { key: "date", kind: "text", max: 60 },
    { key: "material", kind: "text", max: 80 },
    { key: "location", kind: "text", max: 100 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const w = isTallDesign() ? 760 : 620;
    const pad = 40;
    const label = inked(theme.text.label, "#1d1d1d");
    const cap = inked(theme.text.caption, "#3a3a3a");
    const name = fitText(ctx, text(params, "name"), label, lang, w - pad * 2, 2, 44, 24);
    const rows = [text(params, "date"), text(params, "material"), text(params, "location")].filter(Boolean);
    const rowFits = rows.map((r) => fitText(ctx, r, cap, lang, w - pad * 2, 1, 26, 18));
    const h = pad * 2 + name.px * 1.15 * name.lines.length + 26 + rowFits.reduce((n, r) => n + r.px * 1.6, 0);
    const right = DESIGN_W - 90;
    const bottom = Math.min(1080 - 90, safeBottom());
    const x = right - w;
    const y = bottom - h;
    const nameY = y + pad + name.px * 0.85;
    const ruleY = nameY + name.px * 1.15 * (name.lines.length - 1) + 22;
    const layers: Layer[] = [
      {
        props: { opacity: inOut(0.1, end, 0.4, m.out, 0, 1, "out", "in"), grow: tween(0.1, 0.6, 0, 1, "expoOut") },
        draw: (c, p) => {
          c.save();
          c.shadowColor = "rgba(0,0,0,0.5)";
          c.shadowBlur = 24;
          c.shadowOffsetY = 8;
          c.fillStyle = "#f3f0ea";
          c.fillRect(x, y + h * (1 - p.grow!), w, h * p.grow!);
          c.restore();
        },
      },
      { props: appear(m, 0.5, end), draw: (c) => name.lines.forEach((line, i) => drawText(c, line, x + pad, nameY + i * name.px * 1.15, label, name.px)) },
      {
        props: { opacity: m.opacity(0.6, end), grow: tween(0.6, 1.2, 0, 1, "expoOut") },
        draw: (c, p) => {
          c.fillStyle = theme.palette.accent;
          c.fillRect(x + pad, ruleY, 90 * p.grow!, 4);
        },
      },
    ];
    let ry = ruleY + 20;
    rowFits.forEach((fit, i) => {
      const base = ry + fit.px * 1.1;
      layers.push({ props: appear(m, 0.8 + i * m.stagger, end), draw: (c) => drawText(c, fit.lines[0] ?? "", x + pad, base, cap, fit.px) });
      ry += fit.px * 1.6;
    });
    return { layers };
  },
};

/** The words of a phrase with the ones that match `accent` (case ignored) marked. */
export function accentWords(phrase: string, accent: string): { word: string; on: boolean }[] {
  const want = accent
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
  return phrase
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => ({ word, on: want.includes(word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")) }));
}

export const keyPhrase: Template = {
  id: "key_phrase",
  version: 1,
  category: "text",
  durationUs: 5_000_000,
  params: [
    { key: "phrase", kind: "multiline", max: 120 },
    { key: "accent", kind: "text", max: 40 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const style = theme.text.display;
    const fit = fitText(ctx, text(params, "phrase"), style, lang, roomFor(1500), isTallDesign() ? 5 : 3, 110, 48);
    const lineH = fit.px * 1.15;
    const first = middleY() - (lineH * (fit.lines.length - 1)) / 2 + fit.px * 0.35;
    const accent = text(params, "accent");
    const layers: Layer[] = [backdropLayer(theme, end)];
    let k = 0;
    fit.lines.forEach((line, i) => {
      const words = accentWords(line, accent);
      ctx.save();
      ctx.font = `${style.italic ? "italic " : ""}${style.weight} ${fit.px}px "${style.family}"`;
      const space = ctx.measureText(" ").width;
      const widths = words.map((wd) => ctx.measureText(wd.word).width);
      ctx.restore();
      const total = widths.reduce((a, b) => a + b, 0) + space * Math.max(0, words.length - 1);
      let x = DESIGN_W / 2 - total / 2;
      words.forEach((wd, j) => {
        const at = 0.25 + k * 0.12;
        const wx = x;
        const s = wd.on ? { ...style, color: theme.palette.accent } : style;
        layers.push({
          props: { ...appear(m, at, end), pop: wd.on ? tween(at + 0.3, at + 0.7, 1.25, 1, "backOut") : [{ t: 0, v: 1 }] },
          draw: (c, p) => around(c, wx + widths[j]! / 2, first + i * lineH - fit.px * 0.35, 0, p.pop!, () => drawText(c, wd.word, wx, first + i * lineH, s, fit.px)),
        });
        x += widths[j]! + space;
        k++;
      });
    });
    return { layers };
  },
};

/** The whole number a countdown starts from (at least 1, at most 999). */
export function countFrom(s: string): number {
  const n = parseInt((s.match(/\d+/) ?? ["10"])[0], 10);
  return Math.max(1, Math.min(999, Number.isFinite(n) ? n : 10));
}

export const countdown: Template = {
  id: "countdown",
  version: 1,
  category: "dates",
  durationUs: 6_000_000,
  params: [
    { key: "from", kind: "text", max: 10 },
    { key: "unit", kind: "text", max: 30 },
    { key: "caption", kind: "multiline", max: 120 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const from = countFrom(text(params, "from"));
    const unit = text(params, "unit");
    const capText = text(params, "caption");
    const cap = capText ? fitText(ctx, capText, theme.text.caption, lang, roomFor(1000), 2, 36, 22) : null;
    const cx = DESIGN_W / 2;
    const cy = middleY() - 40;
    const r = isTallDesign() ? 260 : 230;
    const runFrom = 0.5;
    const runTo = Math.max(runFrom + 1, end - 1.2);
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        props: { opacity: m.opacity(0.2, end), run: tween(runFrom, runTo, 0, 1, "linear") },
        draw: (c, p) => {
          c.save();
          c.strokeStyle = theme.palette.muted;
          c.lineWidth = 3;
          for (let i = 0; i < 60; i++) {
            const a = (i / 60) * Math.PI * 2;
            const l = i % 5 === 0 ? 24 : 10;
            c.beginPath();
            c.moveTo(cx + Math.sin(a) * (r - l), cy - Math.cos(a) * (r - l));
            c.lineTo(cx + Math.sin(a) * r, cy - Math.cos(a) * r);
            c.stroke();
          }
          // The ring that empties as time runs out.
          c.strokeStyle = theme.palette.accent;
          c.lineWidth = 10;
          c.beginPath();
          c.arc(cx, cy, r + 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - p.run!));
          c.stroke();
          // The hand ticks round once.
          const a = Math.floor(p.run! * 60) / 60 * Math.PI * 2;
          c.strokeStyle = theme.palette.text;
          c.lineWidth = 5;
          c.beginPath();
          c.moveTo(cx, cy);
          c.lineTo(cx + Math.sin(a) * (r - 40), cy - Math.cos(a) * (r - 40));
          c.stroke();
          c.restore();
        },
      },
      {
        sound: "tick",
        props: { ...appear(m, 0.3, end), run: tween(runFrom, runTo, 0, 1, "linear") },
        draw: (c, p) => {
          const n = Math.max(0, Math.ceil(from * (1 - progress(p.run!, 0, 1, "linear"))));
          drawText(c, String(n), cx, cy + r * 0.2, theme.text.number, r * 0.62, { align: "center" });
          if (unit) drawText(c, shown(unit, theme.text.kicker.uppercase, lang), cx, cy + r * 0.2 + 56, theme.text.kicker, 28, { align: "center" });
        },
      },
    ];
    if (cap) {
      const capY = cy + r + 90 + cap.px;
      layers.push({
        props: appear(m, 0.6, end),
        draw: (c) => cap.lines.forEach((line, i) => drawText(c, line, cx, capY + i * cap.px * 1.35, theme.text.caption, cap.px, { align: "center" })),
      });
    }
    return { layers };
  },
};

export const insertTemplates: Template[] = [oldLetter, newspaper, dossier, artifactCard, keyPhrase, countdown];
