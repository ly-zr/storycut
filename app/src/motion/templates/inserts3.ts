// Third batch of script inserts (ADR 0108): a globe that turns to a place with a typewriter
// caption, a quotation with a portrait medallion of its author and a battle with army arrows,
// flags and a moving front line. Drawn by the same code in the preview, the web export and the
// frames baked for FFmpeg (ADR 0018); none of them needs a picture.

import { clamp01, tween } from "../keys";
import { DESIGN_W, drawText, fitText, isTallDesign, middleY, roomFor, type Ctx2D, type Layer } from "../scene";
import type { Template } from "../types";
import { appear, backdropLayer, heading, text, typed } from "./layout";

/** Latitude and longitude from "lat lon" or "lat, lon"; null when the text has no pair. */
export function latLon(s: string): [number, number] | null {
  const m = s.match(/(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const lat = parseFloat(m[1]!);
  const lon = parseFloat(m[2]!);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon] : null;
}

/** Initials of a name for the medallion: "Gaius Julius Caesar" → "GC". */
export function initials(name: string): string {
  const words = name.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  if (words.length === 0) return "";
  const first = words[0]!;
  const last = words[words.length - 1]!;
  return (first[0]! + (words.length > 1 ? last[0]! : "")).toLocaleUpperCase();
}

/** Where the front line stands at time share x (0..1): `shift` −1..1, the side that advances. */
export const frontAt = (x: number, shift: number): number => 0.5 + 0.22 * shift * clamp01(x);

/** "a", "b" or "" from a text naming who wins (the side's name or a/b/1/2). */
export function winner(s: string, a: string, b: string): "a" | "b" | "" {
  const w = s.trim().toLowerCase();
  if (!w) return "";
  if (w === "a" || w === "1" || (a && a.toLowerCase().includes(w)) || (a && w.includes(a.toLowerCase()))) return "a";
  if (w === "b" || w === "2" || (b && b.toLowerCase().includes(w)) || (b && w.includes(b.toLowerCase()))) return "b";
  return "";
}

// -- globe -----------------------------------------------------------------------------------

export const globePlace: Template = {
  id: "globe_place",
  version: 1,
  category: "maps",
  durationUs: 5_000_000,
  params: [
    { key: "place", kind: "text", max: 40 },
    { key: "date", kind: "text", max: 40 },
    { key: "coords", kind: "place", max: 40 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const [lat, lon] = latLon(text(params, "coords")) ?? [41.9, 12.5];
    const r = isTallDesign() ? 380 : 330;
    const cx = DESIGN_W / 2;
    const cy = middleY() - 70;
    const t1 = Math.min(2.6, end * 0.55);
    const rad = Math.PI / 180;
    const line = [text(params, "place"), text(params, "date")].filter(Boolean).join(", ");
    const cap = line ? fitText(ctx, line, theme.text.display, lang, roomFor(1500), 1, 72, 34) : null;
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        sound: "swell",
        // The globe turns from 140° west of the place to it, tilting to its latitude.
        props: { ...appear(m, 0.1, end), turn: tween(0.2, t1, -140, 0, "expoInOut"), zoom: tween(t1 - 0.4, end, 1, 1.12, "inOut") },
        draw: (c, p, f) => {
          const k = p.zoom!;
          const R = r * k;
          const lon0 = lon + p.turn!;
          const tilt = lat * 0.8 * rad;
          // Orthographic projection centred on (tilt, lon0).
          const proj = (la: number, lo: number): [number, number, boolean] => {
            const a = la * rad;
            const b = (lo - lon0) * rad;
            const x = Math.cos(a) * Math.sin(b);
            const y = Math.cos(tilt) * Math.sin(a) - Math.sin(tilt) * Math.cos(a) * Math.cos(b);
            const z = Math.sin(tilt) * Math.sin(a) + Math.cos(tilt) * Math.cos(a) * Math.cos(b);
            return [cx + x * R, cy - y * R, z >= 0];
          };
          c.save();
          const g = c.createRadialGradient(cx - R * 0.35, cy - R * 0.35, R * 0.1, cx, cy, R);
          g.addColorStop(0, theme.palette.sea ?? "#2a4a6a");
          g.addColorStop(1, "#0b1622");
          c.fillStyle = g;
          c.beginPath();
          c.arc(cx, cy, R, 0, Math.PI * 2);
          c.fill();
          // Graticule every 20°: only the near half is drawn.
          c.strokeStyle = theme.palette.text;
          c.globalAlpha = 0.22;
          c.lineWidth = 2;
          const path = (pts: [number, number, boolean][]): void => {
            c.beginPath();
            let pen = false;
            for (const [x, y, v] of pts) {
              if (!v) {
                pen = false;
                continue;
              }
              if (pen) c.lineTo(x, y);
              else c.moveTo(x, y);
              pen = true;
            }
            c.stroke();
          };
          for (let lo = -180; lo < 180; lo += 20) {
            const pts: [number, number, boolean][] = [];
            for (let la = -90; la <= 90; la += 5) pts.push(proj(la, lo));
            path(pts);
          }
          for (let la = -60; la <= 60; la += 20) {
            const pts: [number, number, boolean][] = [];
            for (let lo = -180; lo <= 180; lo += 5) pts.push(proj(la, lo));
            path(pts);
          }
          c.globalAlpha = 1;
          c.strokeStyle = theme.palette.text;
          c.lineWidth = 3;
          c.beginPath();
          c.arc(cx, cy, R, 0, Math.PI * 2);
          c.stroke();
          // The place: a dot that pulses once the globe has stopped.
          const [px, py, vis] = proj(lat, lon);
          if (vis) {
            const pulse = f.t > t1 ? (f.t - t1) % 1.2 : 0;
            c.fillStyle = theme.palette.accent;
            c.beginPath();
            c.arc(px, py, 14, 0, Math.PI * 2);
            c.fill();
            if (pulse > 0) {
              c.strokeStyle = theme.palette.accent;
              c.globalAlpha = 1 - pulse / 1.2;
              c.lineWidth = 4;
              c.beginPath();
              c.arc(px, py, 14 + pulse * 60, 0, Math.PI * 2);
              c.stroke();
            }
          }
          c.restore();
        },
      },
    ];
    if (cap) {
      const y = cy + r * 1.12 + 70 + cap.px;
      const all = cap.lines[0] ?? "";
      layers.push({
        sound: "type",
        soundFor: Math.min(4, all.length * 0.07),
        props: { ...appear(m, t1 - 0.1, end) },
        draw: (c, _p, f) => {
          // A typewriter: letters come one by one, a caret blinks after the last one.
          const n = Math.round(all.length * typed(f.t, t1, all.length));
          const s = all.slice(0, n);
          drawText(c, s + (Math.floor(f.t * 2.5) % 2 === 0 || n < all.length ? "▌" : " "), DESIGN_W / 2, y, { ...theme.text.display, family: "'Courier New', monospace" }, cap.px, { align: "center" });
        },
      });
    }
    return { layers };
  },
};

// -- portrait quote ----------------------------------------------------------------------------

function medallion(c: Ctx2D, x: number, y: number, r: number, ring: string, face: string, letters: string, px: number): void {
  c.save();
  c.shadowColor = "rgba(0,0,0,0.5)";
  c.shadowBlur = 30;
  c.fillStyle = "#1a1a1a";
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
  c.shadowBlur = 0;
  c.clip();
  // A bust silhouette: head and shoulders.
  c.fillStyle = face;
  c.beginPath();
  c.arc(x, y - r * 0.18, r * 0.36, 0, Math.PI * 2);
  c.fill();
  c.beginPath();
  c.ellipse(x, y + r * 0.85, r * 0.75, r * 0.6, 0, 0, Math.PI * 2);
  c.fill();
  c.restore();
  c.save();
  c.strokeStyle = ring;
  c.lineWidth = 8;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.stroke();
  c.restore();
  if (letters) {
    c.save();
    c.fillStyle = ring;
    c.font = `700 ${px}px Georgia, serif`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(letters, x, y + r + px * 0.9);
    c.restore();
  }
}

export const portraitQuote: Template = {
  id: "portrait_quote",
  version: 1,
  category: "text",
  durationUs: 7_000_000,
  params: [
    { key: "quote", kind: "multiline", max: 220 },
    { key: "author", kind: "text", max: 60 },
    { key: "years", kind: "text", max: 30 },
  ],
  tall: true,
  build(params, env) {
    const { theme, lang, duration, ctx } = env;
    const m = theme.motion;
    const end = duration;
    const tall = isTallDesign();
    const author = text(params, "author");
    const years = text(params, "years");
    const r = tall ? 170 : 190;
    // Medallion on the left in 16:9, on top in a Short.
    const mx = tall ? DESIGN_W / 2 : 420;
    const my = tall ? 470 : middleY() - 30;
    const qx = tall ? DESIGN_W / 2 : 700;
    const qw = tall ? roomFor(940) : DESIGN_W - qx - 160;
    const q = fitText(ctx, `«${text(params, "quote")}»`, theme.text.quote, lang, qw, tall ? 7 : 5, 58, 28);
    const lh = q.px * 1.35;
    const blockH = q.lines.length * lh;
    const qy = tall ? my + r + 160 : middleY() - blockH / 2 + q.px * 0.6;
    const align = tall ? "center" : "left";
    const letters = initials(author);
    const layers: Layer[] = [
      backdropLayer(theme, end),
      {
        sound: "appear",
        // The medallion swings in a little and settles with a soft glow.
        props: { ...appear(m, 0.2, end), s: tween(0.2, 1.0, 0.85, 1, "backOut"), glow: tween(0.6, 2, 0, 1, "inOut") },
        draw: (c, p) => {
          c.save();
          c.translate(mx, my);
          c.scale(p.s!, p.s!);
          c.translate(-mx, -my);
          c.save();
          c.globalAlpha = 0.35 * p.glow!;
          const g = c.createRadialGradient(mx, my, r * 0.8, mx, my, r * 1.5);
          g.addColorStop(0, theme.palette.accent);
          g.addColorStop(1, "rgba(0,0,0,0)");
          c.fillStyle = g;
          c.fillRect(mx - r * 1.6, my - r * 1.6, r * 3.2, r * 3.2);
          c.restore();
          medallion(c, mx, my, r, theme.palette.accent, theme.palette.muted, "", 0);
          c.restore();
          if (letters) drawText(c, letters, mx, my - r * 0.18 + 22, { ...theme.text.number, color: "#111", shadow: undefined, halo: undefined }, 64, { align: "center" });
        },
      },
    ];
    const t0 = 0.9;
    q.lines.forEach((line, i) => {
      layers.push({
        props: appear(m, t0 + i * m.stagger, end),
        draw: (c) => drawText(c, line, qx, qy + i * lh, theme.text.quote, q.px, { align }),
      });
    });
    const sign = [author, years].filter(Boolean).join(", ");
    if (sign) {
      const ay = tall ? my + r + 70 : qy + blockH + 30;
      layers.push({
        props: appear(m, t0 + q.lines.length * m.stagger + 0.3, end),
        draw: (c) => drawText(c, `— ${sign}`, qx, ay, theme.text.caption, 40, { align }),
      });
    }
    return { layers };
  },
};

// -- battle front ----------------------------------------------------------------------------

function flag(c: Ctx2D, x: number, y: number, color: string, wave: number): void {
  c.save();
  c.strokeStyle = "#ddd";
  c.lineWidth = 5;
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x, y - 110);
  c.stroke();
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(x, y - 110);
  c.quadraticCurveTo(x + 35, y - 110 + wave * 10, x + 70, y - 100);
  c.lineTo(x + 70, y - 60);
  c.quadraticCurveTo(x + 35, y - 70 + wave * 10, x, y - 64);
  c.closePath();
  c.fill();
  c.restore();
}

function arrow(c: Ctx2D, x0: number, y0: number, x1: number, y1: number, share: number, color: string, w: number): void {
  if (share <= 0) return;
  const x = x0 + (x1 - x0) * share;
  const y = y0 + (y1 - y0) * share;
  const a = Math.atan2(y - y0, x - x0);
  c.save();
  c.strokeStyle = color;
  c.fillStyle = color;
  c.lineWidth = w;
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(x0, y0);
  c.lineTo(x - Math.cos(a) * w * 1.2, y - Math.sin(a) * w * 1.2);
  c.stroke();
  c.beginPath();
  c.moveTo(x + Math.cos(a) * w * 0.6, y + Math.sin(a) * w * 0.6);
  c.lineTo(x - Math.cos(a - 0.5) * w * 2.4, y - Math.sin(a - 0.5) * w * 2.4);
  c.lineTo(x - Math.cos(a + 0.5) * w * 2.4, y - Math.sin(a + 0.5) * w * 2.4);
  c.closePath();
  c.fill();
  c.restore();
}

export const battleFront: Template = {
  id: "battle_front",
  version: 1,
  category: "maps",
  durationUs: 7_000_000,
  params: [
    { key: "title", kind: "text", max: 60 },
    { key: "side_a", kind: "text", max: 40 },
    { key: "side_b", kind: "text", max: 40 },
    { key: "winner", kind: "text", max: 40 },
  ],
  tall: true,
  build(params, env) {
    const { theme, duration } = env;
    const m = theme.motion;
    const end = duration;
    const a = text(params, "side_a");
    const b = text(params, "side_b");
    const win = winner(text(params, "winner"), a, b);
    const shift = win === "a" ? 1 : win === "b" ? -1 : 0;
    const head = heading(env, text(params, "title"), "", end);
    const tall = isTallDesign();
    const x0 = 160;
    const x1 = DESIGN_W - 160;
    const top = head.done > 0 ? (tall ? 420 : 260) : tall ? 320 : 160;
    const bottom = tall ? 1250 : 960;
    const colA = theme.palette.ally ?? theme.palette.accent;
    const colB = theme.palette.enemy ?? "#c0392b";
    const t0 = Math.max(0.6, head.done + 0.1);
    const tFight = t0 + 1.4;
    const tEnd = Math.max(tFight + 1, end - 1.2);
    const lanes = 3;
    const laneY = (i: number): number => top + ((bottom - top) * (i + 0.5)) / lanes;
    const X = (share: number): number => x0 + (x1 - x0) * share;
    const layers: Layer[] = [
      backdropLayer(theme, end),
      ...head.layers,
      {
        // The field: a faint ground with a few hills.
        props: appear(m, 0.1, end),
        draw: (c) => {
          c.save();
          c.globalAlpha = 0.12;
          c.fillStyle = theme.palette.land ?? theme.palette.muted;
          c.fillRect(x0 - 40, top - 40, x1 - x0 + 80, bottom - top + 80);
          c.globalAlpha = 0.25;
          c.strokeStyle = theme.palette.muted;
          c.lineWidth = 3;
          for (let i = 0; i < 4; i++) {
            const hx = x0 + ((x1 - x0) * (i + 0.7)) / 4.4;
            const hy = top + ((bottom - top) * ((i * 37) % 100)) / 100;
            c.beginPath();
            c.ellipse(hx, hy, 90, 36, 0, Math.PI, 0);
            c.stroke();
          }
          c.restore();
        },
      },
      {
        sound: "draw",
        // Both sides advance on three lanes towards the middle.
        props: { ...appear(m, t0, end), go: tween(t0, tFight, 0, 1, "inOut") },
        draw: (c, p) => {
          for (let i = 0; i < lanes; i++) {
            const y = laneY(i);
            const wob = (i - 1) * 40;
            arrow(c, X(0.04), y + wob, X(0.44), y, p.go!, colA, 22);
            arrow(c, X(0.96), y - wob, X(0.56), y, p.go!, colB, 22);
          }
        },
      },
      {
        sound: "hit",
        // The front: a jagged line that moves towards the losing side.
        props: { ...appear(m, tFight - 0.2, end), push: tween(tFight, tEnd, 0, 1, "inOut") },
        draw: (c, p, f) => {
          const fx = X(frontAt(p.push!, shift));
          c.save();
          c.strokeStyle = theme.palette.text;
          c.lineWidth = 6;
          c.setLineDash([22, 14]);
          c.lineDashOffset = -f.t * 40;
          c.beginPath();
          for (let y = top - 20, k = 0; y <= bottom + 20; y += 30, k++) {
            const x = fx + Math.sin(k * 1.7 + f.t * 3) * 14;
            if (k === 0) c.moveTo(x, y);
            else c.lineTo(x, y);
          }
          c.stroke();
          c.restore();
          // Clash marks along the front.
          c.save();
          c.strokeStyle = theme.palette.accent;
          c.lineWidth = 5;
          for (let i = 0; i < lanes; i++) {
            const y = laneY(i);
            const s = 18 + 6 * Math.sin(f.t * 8 + i);
            c.beginPath();
            c.moveTo(fx - s, y - s);
            c.lineTo(fx + s, y + s);
            c.moveTo(fx + s, y - s);
            c.lineTo(fx - s, y + s);
            c.stroke();
          }
          c.restore();
        },
      },
    ];
    // Flags and names of the sides; the winner's flag rises at the end.
    const sideLayer = (name: string, color: string, left: boolean, isWinner: boolean): Layer => ({
      props: { ...appear(m, t0 - 0.2, end), up: isWinner ? tween(tEnd - 0.2, tEnd + 0.6, 0, 1, "backOut") : [{ t: 0, v: 0 }] },
      draw: (c, p, f) => {
        const fx = left ? X(0.05) : X(0.95) - 70;
        const fy = bottom + 30 - p.up! * 30;
        flag(c, fx, fy, color, Math.sin(f.t * 3 + (left ? 0 : 1)));
        if (name) drawText(c, name, left ? X(0.05) : X(0.95), bottom + 100, { ...theme.text.label, color }, isWinner ? 50 : 42, { align: left ? "left" : "right" });
      },
    });
    layers.push(sideLayer(a, colA, true, win === "a"), sideLayer(b, colB, false, win === "b"));
    return { layers };
  },
};

export const insertTemplates3: Template[] = [globePlace, portraitQuote, battleFront];
