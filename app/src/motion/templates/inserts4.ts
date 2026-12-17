// Fourth batch of script inserts (ADR 0110): inserts drawn over a picture of the project's
// media library. A magnifier that glides to a detail and enlarges it, "then and now" with a
// wipe between an old and a new picture, and a portrait that comes alive (a 2.5D turn, a glow,
// a name plate). The picture is a "picture" parameter (its path in the project); until it has
// arrived, and when none is chosen, a toned placeholder stands in.

import { clamp01, inOut, tween } from "../keys";
import { coverRect, pictureOf } from "../pictures";
import { DESIGN_H, DESIGN_W, drawText, fitText, isTallDesign, middleY, roomFor, type Ctx2D, type Layer } from "../scene";
import type { Template, Theme } from "../types";
import { besideBox, callout, parsePoint } from "./accents";
import { appear, text } from "./layout";

/** Draws `path` covering the box, looking at (fx, fy) of the picture, zoomed; a placeholder when absent. */
export function drawPicture(c: Ctx2D, theme: Theme, path: string, x: number, y: number, w: number, h: number, fx = 0.5, fy = 0.5, zoom = 1): boolean {
  const img = pictureOf(path);
  if (img) {
    const [sx, sy, sw, sh] = coverRect(img.width, img.height, w, h, fx, fy, zoom);
    c.drawImage(img, sx, sy, sw, sh, x, y, w, h);
    return true;
  }
  // A placeholder: an old-paper tone with a soft vignette, so the layout still reads.
  c.save();
  const g = c.createRadialGradient(x + w / 2, y + h / 2, Math.min(w, h) * 0.1, x + w / 2, y + h / 2, Math.max(w, h) * 0.7);
  g.addColorStop(0, "#6b5a44");
  g.addColorStop(1, "#1d1812");
  c.fillStyle = g;
  c.fillRect(x, y, w, h);
  c.strokeStyle = theme.palette.muted;
  c.globalAlpha = 0.25;
  c.lineWidth = 2;
  c.strokeRect(x + 12, y + 12, w - 24, h - 24);
  c.restore();
  return false;
}

/** Where the wipe of "then and now" stands at time t: 0 shows only then, 1 only now. */
export function wipeAt(t: number, start: number, end: number): number {
  if (end <= start) return t >= end ? 1 : 0;
  const x = clamp01((t - start) / (end - start));
  // Slows down in the middle so both halves are seen side by side.
  const s = x < 0.5 ? 0.5 * Math.pow(x * 2, 0.6) : 1 - 0.5 * Math.pow((1 - x) * 2, 0.6);
  return s;
}

/** Turn of a living portrait at time t (radians around the vertical axis): a slow look aside and back. */
export const portraitTurn = (t: number, duration: number): number => 0.16 * Math.sin((Math.PI * 2 * t) / Math.max(3, duration));

// -- magnifier on a picture ---------------------------------------------------------------------

export const pictureMagnifier: Template = {
  id: "picture_magnifier",
  version: 1,
  category: "accents",
  durationUs: 6_000_000,
  params: [
    { key: "picture", kind: "picture", max: 400 },
    { key: "point", kind: "point", max: 40 },
    { key: "label", kind: "text", max: 80 },
    { key: "power", kind: "range", max: 4, range: [2, 5] },
  ],
  tall: true,
  build(params, env) {
    const { theme, duration: end } = env;
    const m = theme.motion;
    const path = text(params, "picture");
    const target = parsePoint(text(params, "point"));
    const power = Math.max(2, Math.min(5, Number(text(params, "power")) || 2.5));
    const r = isTallDesign() ? 230 : 200;
    // The lens comes in from the middle of the frame and glides to the detail.
    const sx = DESIGN_W / 2;
    const sy = middleY();
    const t0 = 0.4;
    const t1 = Math.min(2.2, end * 0.45);
    const layers: Layer[] = [
      {
        sound: "none",
        props: { amount: inOut(0, end, 0.5, m.out, 0, 1, "out", "in"), dim: tween(t1 - 0.3, t1 + 0.6, 0, 0.55, "inOut") },
        draw: (c, p) => {
          c.save();
          c.globalAlpha = p.amount!;
          drawPicture(c, theme, path, 0, 0, DESIGN_W, DESIGN_H);
          c.fillStyle = "#000";
          c.globalAlpha = p.amount! * p.dim!;
          c.fillRect(0, 0, DESIGN_W, DESIGN_H);
          c.restore();
        },
      },
      {
        sound: "appear",
        props: { ...appear(m, t0, end), k: tween(t0, t1, 0, 1, "inOut"), grow: tween(t0, t0 + 0.6, 0.6, 1, "backOut") },
        draw: (c, p) => {
          const k = p.k!;
          const lx = sx + (target.x - sx) * k;
          const ly = sy + (target.y - sy) * k;
          const R = r * p.grow!;
          const zoom = 1 + (power - 1) * k;
          c.save();
          c.beginPath();
          c.arc(lx, ly, R, 0, Math.PI * 2);
          c.clip();
          // Inside the lens: the picture around the lens's centre, `zoom` times larger.
          const img = pictureOf(path);
          if (img) {
            const scale = Math.max(DESIGN_W / img.width, DESIGN_H / img.height);
            const ox = (DESIGN_W - img.width * scale) / 2;
            const oy = (DESIGN_H - img.height * scale) / 2;
            const px = (lx - ox) / scale;
            const py = (ly - oy) / scale;
            const half = R / (scale * zoom);
            c.drawImage(img, px - half, py - half, half * 2, half * 2, lx - R, ly - R, R * 2, R * 2);
          } else {
            drawPicture(c, theme, "", lx - R, ly - R, R * 2, R * 2);
          }
          // Glass: a highlight at the top left.
          const g = c.createRadialGradient(lx - R * 0.4, ly - R * 0.45, R * 0.05, lx - R * 0.2, ly - R * 0.2, R);
          g.addColorStop(0, "rgba(255,255,255,0.28)");
          g.addColorStop(0.4, "rgba(255,255,255,0.04)");
          g.addColorStop(1, "rgba(0,0,0,0.25)");
          c.fillStyle = g;
          c.fillRect(lx - R, ly - R, R * 2, R * 2);
          c.restore();
          // Rim and handle.
          c.save();
          c.strokeStyle = theme.palette.accent;
          c.lineWidth = 12;
          c.shadowColor = "rgba(0,0,0,0.6)";
          c.shadowBlur = 24;
          c.beginPath();
          c.arc(lx, ly, R, 0, Math.PI * 2);
          c.stroke();
          c.lineWidth = 26;
          c.lineCap = "round";
          c.beginPath();
          c.moveTo(lx + R * 0.74, ly + R * 0.74);
          c.lineTo(lx + R * 1.3, ly + R * 1.3);
          c.stroke();
          c.restore();
        },
      },
    ];
    const label = callout(env, text(params, "label"), "", besideBox({ x: target.x - r, y: target.y - r - 16, w: r * 2, h: r * 2 + 60 }, 20));
    if (label) layers.push(...label.layers(t1 + 0.3, end));
    return { layers };
  },
};

// -- then and now ---------------------------------------------------------------------------------

export const thenAndNow: Template = {
  id: "then_now",
  version: 1,
  category: "accents",
  durationUs: 7_000_000,
  params: [
    { key: "picture", kind: "picture", max: 400 },
    { key: "picture_now", kind: "picture", max: 400 },
    { key: "then_label", kind: "text", max: 40 },
    { key: "now_label", kind: "text", max: 40 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, ctx, duration: end } = env;
    const m = theme.motion;
    const then = text(params, "picture");
    const now = text(params, "picture_now");
    const w0 = Math.min(1.2, end * 0.2);
    const w1 = Math.max(w0 + 0.5, end - 1.2);
    const fitLabel = (s: string) => (s ? fitText(ctx, s, theme.text.label, lang, roomFor(700), 1, 44, 24) : null);
    const a = fitLabel(text(params, "then_label"));
    const b = fitLabel(text(params, "now_label"));
    const labelY = isTallDesign() ? 330 : 110;
    const layers: Layer[] = [
      {
        sound: "swell",
        props: { amount: inOut(0, end, 0.5, m.out, 0, 1, "out", "in") },
        draw: (c, p, f) => {
          const s = wipeAt(f.t, w0, w1);
          const edge = DESIGN_W * s;
          c.save();
          c.globalAlpha = p.amount!;
          // The old picture is sepia-toned and pushed in a little; the new one fills the left.
          c.save();
          c.filter = "sepia(0.75) contrast(1.05)";
          drawPicture(c, theme, then, 0, 0, DESIGN_W, DESIGN_H, 0.5, 0.5, 1.04);
          c.restore();
          c.beginPath();
          c.rect(0, 0, edge, DESIGN_H);
          c.clip();
          drawPicture(c, theme, now || then, 0, 0, DESIGN_W, DESIGN_H);
          c.restore();
          if (s > 0.001 && s < 0.999) {
            // The wipe's line with a round grip.
            c.save();
            c.globalAlpha = p.amount!;
            c.fillStyle = theme.palette.text;
            c.shadowColor = "rgba(0,0,0,0.6)";
            c.shadowBlur = 16;
            c.fillRect(edge - 3, 0, 6, DESIGN_H);
            c.beginPath();
            c.arc(edge, middleY(), 34, 0, Math.PI * 2);
            c.fill();
            c.shadowBlur = 0;
            c.fillStyle = "#111";
            c.beginPath();
            c.moveTo(edge - 18, middleY());
            c.lineTo(edge - 6, middleY() - 11);
            c.lineTo(edge - 6, middleY() + 11);
            c.moveTo(edge + 18, middleY());
            c.lineTo(edge + 6, middleY() - 11);
            c.lineTo(edge + 6, middleY() + 11);
            c.fill();
            c.restore();
          }
        },
      },
    ];
    if (a) {
      layers.push({
        props: { ...appear(m, 0.3, w1) },
        draw: (c) => drawText(c, a.lines[0] ?? "", DESIGN_W - 90, labelY, theme.text.label, a.px, { align: "right" }),
      });
    }
    if (b) {
      layers.push({
        props: { ...appear(m, (w0 + w1) / 2, end) },
        draw: (c) => drawText(c, b.lines[0] ?? "", 90, labelY, theme.text.label, b.px, { align: "left" }),
      });
    }
    return { layers };
  },
};

// -- a portrait comes alive -------------------------------------------------------------------------

export const portraitAlive: Template = {
  id: "portrait_alive",
  version: 1,
  category: "text",
  durationUs: 6_000_000,
  params: [
    { key: "picture", kind: "picture", max: 400 },
    { key: "author", kind: "text", max: 60 },
    { key: "years", kind: "text", max: 40 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, ctx, duration: end } = env;
    const m = theme.motion;
    const path = text(params, "picture");
    const tall = isTallDesign();
    const h = tall ? 860 : 760;
    const w = Math.round(h * 0.78);
    const cx = tall ? DESIGN_W / 2 : DESIGN_W * 0.36;
    const cy = tall ? 300 + h / 2 : middleY();
    const name = text(params, "author");
    const years = text(params, "years");
    const fitName = name ? fitText(ctx, name, theme.text.display, lang, tall ? roomFor(900) : 720, 2, 70, 34) : null;
    const fitYears = years ? fitText(ctx, years, theme.text.caption, lang, tall ? roomFor(900) : 720, 1, 38, 22) : null;
    const layers: Layer[] = [
      {
        sound: "swell",
        props: { amount: inOut(0, end, 0.7, m.out, 0, 1, "out", "in") },
        draw: (c, p) => {
          c.save();
          c.globalAlpha = p.amount!;
          // The same picture, blurred and dark, as the ground.
          c.filter = "blur(28px) brightness(0.35)";
          drawPicture(c, theme, path, -40, -40, DESIGN_W + 80, DESIGN_H + 80);
          c.restore();
        },
      },
      {
        sound: "appear",
        props: { ...appear(m, 0.2, end), glow: tween(0.6, 2.2, 0, 1, "inOut"), push: tween(0, end, 1, 1.08, "linear") },
        draw: (c, p, f) => {
          const turn = portraitTurn(f.t, end);
          // 2.5D: the portrait is drawn in vertical strips, each a little taller towards the side
          // that turns to us, so the face seems to turn in depth.
          const strips = 24;
          const sw = w / strips;
          const zoom = p.push!;
          // A glow behind the frame.
          c.save();
          c.globalAlpha = 0.55 * p.glow!;
          const g = c.createRadialGradient(cx, cy, Math.min(w, h) * 0.3, cx, cy, Math.max(w, h) * 0.8);
          g.addColorStop(0, theme.palette.accent);
          g.addColorStop(1, "rgba(0,0,0,0)");
          c.fillStyle = g;
          c.fillRect(cx - w, cy - h, w * 2, h * 2);
          c.restore();
          const img = pictureOf(path);
          const scratch = img ? coverRect(img.width, img.height, w, h, 0.5, 0.4, zoom) : null;
          for (let i = 0; i < strips; i++) {
            const u = (i + 0.5) / strips - 0.5; // −0.5..0.5 across the portrait
            const depth = 1 + turn * u * 0.9;
            const x = cx - w / 2 + i * sw + Math.sin(turn) * w * 0.12 * (0.5 - Math.abs(u));
            const hh = h * depth;
            if (img && scratch) {
              const [sx, sy, sW, sH] = scratch;
              c.drawImage(img, sx + (sW * i) / strips, sy, sW / strips + 0.5, sH, x, cy - hh / 2, sw + 0.6, hh);
            } else {
              c.save();
              c.beginPath();
              c.rect(x, cy - hh / 2, sw + 0.6, hh);
              c.clip();
              drawPicture(c, theme, "", cx - w / 2, cy - hh / 2, w, hh);
              c.restore();
            }
          }
          // Frame.
          c.save();
          c.strokeStyle = theme.palette.accent;
          c.lineWidth = 10;
          c.shadowColor = "rgba(0,0,0,0.6)";
          c.shadowBlur = 30;
          c.strokeRect(cx - w / 2 - 8, cy - h / 2 - 8, w + 16, h + 16);
          c.restore();
        },
      },
    ];
    // The name plate: beside the portrait in 16:9, under it in a Short.
    const nx = tall ? DESIGN_W / 2 : cx + w / 2 + 90;
    const align = tall ? "center" : "left";
    let ny = tall ? cy + h / 2 + 110 : cy - 10;
    if (fitName) {
      const top = ny;
      layers.push({
        props: { ...appear(m, 0.9, end) },
        draw: (c) => fitName.lines.forEach((l, i) => drawText(c, l, nx, top + i * fitName.px * 1.1, theme.text.display, fitName.px, { align })),
      });
      ny += fitName.lines.length * fitName.px * 1.1 + 6;
    }
    if (fitYears) {
      const top = ny;
      layers.push({
        props: { ...appear(m, 1.1, end), line: tween(1.1, 1.9, 0, 1, "out") },
        draw: (c, p) => {
          drawText(c, fitYears.lines[0] ?? "", nx, top + fitYears.px, theme.text.caption, fitYears.px, { align });
          c.save();
          c.fillStyle = theme.palette.accent;
          const lw = 260 * p.line!;
          c.fillRect(align === "center" ? nx - lw / 2 : nx, top - fitYears.px * 0.6, lw, 5);
          c.restore();
        },
      });
    }
    return { layers };
  },
};

export const insertTemplates4: Template[] = [pictureMagnifier, thenAndNow, portraitAlive];
