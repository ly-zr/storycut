// Theme "Legend / tale" (docs/motion-design.md): an old book by candlelight, engraving rather
// than children's illustration — warm dark ground, antique gold, Cormorant. Shapes: a dark
// cartouche with cut-in corners and a double gold frame, a four-pointed compass star as the
// place mark, an ornamental divider with a lozenge as the rule; motion is slow, titles soak in
// like ink.

import italicUrl from "../../assets/fonts/Cormorant-Italic.ttf";
import romanUrl from "../../assets/fonts/Cormorant.ttf";
import { eased, inOut } from "../keys";
import { DESIGN_H, DESIGN_W, type Ctx2D, type TextStyle } from "../scene";
import type { Box, Theme } from "../types";
import { atHead, clamp, ellipsePoints, grain, oriented, pathHead, polylineShare, strokePath, vignette } from "./shared";
import { legendMap } from "./maps";
import { legendArmy } from "./army";
import { legendRoute } from "./routes";

const SERIF = `"SC Cormorant", "StoryCut Serif", serif`;

const GOLD = "#d9b46a";
const PARCHMENT = "#f3e6c8";
const WARM_SHADOW = { color: "rgba(20,10,0,.85)", blur: 22 };
/** Colours of sectors and series: gold first, then the pigments of an illuminated book. */
const CHART = [GOLD, "#a8392a", PARCHMENT, "#6f8f6a", "#b07a3c", "#5b6f96"];

const display: TextStyle = { family: SERIF, weight: 600, color: PARCHMENT, tracking: 0.1, uppercase: true, shadow: WARM_SHADOW };
const kicker: TextStyle = { family: SERIF, weight: 600, italic: true, color: "#e6c47e", tracking: 0.02, uppercase: false, shadow: WARM_SHADOW };
const number: TextStyle = { family: SERIF, weight: 600, color: PARCHMENT, tracking: 0.06, uppercase: false, shadow: WARM_SHADOW };
const caption: TextStyle = { family: SERIF, weight: 500, italic: true, color: "#eadcbc", tracking: 0, uppercase: false, shadow: WARM_SHADOW };
const quote: TextStyle = { family: SERIF, weight: 500, italic: true, color: PARCHMENT, tracking: 0, uppercase: false, shadow: WARM_SHADOW };
const label: TextStyle = { family: SERIF, weight: 700, color: PARCHMENT, tracking: 0.12, uppercase: true, shadow: WARM_SHADOW };

/** A rectangle with quarter-circle notches cut into its corners. */
function cartouche(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w, y, r, Math.PI, Math.PI / 2, true);
  ctx.lineTo(x + w, y + h - r);
  ctx.arc(x + w, y + h, r, -Math.PI / 2, Math.PI, true);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x, y + h, r, 0, -Math.PI / 2, true);
  ctx.lineTo(x, y + r);
  ctx.arc(x, y, r, Math.PI / 2, 0, true);
  ctx.closePath();
}

/** A lozenge (diamond) centred at (x, y). */
function lozenge(ctx: Ctx2D, x: number, y: number, rx: number, ry: number): void {
  ctx.beginPath();
  ctx.moveTo(x - rx, y);
  ctx.lineTo(x, y - ry);
  ctx.lineTo(x + rx, y);
  ctx.lineTo(x, y + ry);
  ctx.closePath();
}

/** A plaque under a low arch: straight sides up to `y`, an arch peaking 14 above; `inset` gives an inner line. */
function archPlaque(ctx: Ctx2D, x: number, y: number, w: number, h: number, inset: number): void {
  const l = x + inset;
  const r = x + w - inset;
  const t = y + inset;
  const b = y + h - inset;
  ctx.beginPath();
  ctx.moveTo(l, b);
  ctx.lineTo(l, t);
  ctx.quadraticCurveTo((l + r) / 2, t - 28, r, t);
  ctx.lineTo(r, b);
  ctx.closePath();
}

/** A corner flourish at (x, y): arms of a bracket that end in small spirals; `dir` turns it. */
function flourish(ctx: Ctx2D, x: number, y: number, dir: 1 | -1, reveal: number): void {
  const pts: [number, number][] = [];
  const arm = (dx: number, dy: number, len: number) => {
    for (let i = 0; i <= 20; i++) pts.push([x + dx * len * (i / 20), y + dy * len * (i / 20)]);
    const ex = x + dx * len;
    const ey = y + dy * len;
    // The curl turns inwards, towards the text.
    for (let i = 1; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 1.7;
      const rad = 11 * (1 - i / 30);
      const ox = dx ? ex + dx * Math.sin(a) * rad : ex + dir * (rad - Math.cos(a) * rad);
      const oy = dy ? ey + dy * Math.sin(a) * rad : ey + dir * (rad - Math.cos(a) * rad);
      pts.push([ox, oy]);
    }
  };
  ctx.beginPath();
  arm(dir, 0, 130);
  const first = pts.length;
  arm(0, dir, 56);
  const draw = (from: number, to: number) => {
    const n = Math.round((to - from) * clamp(reveal));
    for (let i = from; i < from + n; i++) (i === from ? ctx.moveTo : ctx.lineTo).call(ctx, pts[i]![0], pts[i]![1]);
  };
  draw(0, first);
  draw(first, pts.length);
  ctx.stroke();
  ctx.beginPath();
  ctx.fillStyle = GOLD;
  lozenge(ctx, x, y, 5 * clamp(reveal * 2), 5 * clamp(reveal * 2));
  ctx.fill();
}

export const legend: Theme = {
  id: "legend",
  version: 1,
  fonts: [
    { family: "SC Cormorant", url: romanUrl, weight: "300 700" },
    { family: "SC Cormorant", url: italicUrl, weight: "300 700", style: "italic" },
  ],
  palette: {
    text: PARCHMENT,
    muted: "#eadcbc",
    accent: GOLD,
    ally: GOLD,
    enemy: "#8e2a1e",
    land: "#3a2a18",
    sea: "#140d07",
  },
  text: { display, kicker, number, caption, label, quote },
  motion: {
    in: 1.4,
    out: 1.0,
    stagger: 0.6,
    rise: -10,
    opacity: (start, end) => inOut(start, end, 1.4, 1.0, 0, 1, "inOut", "inOut"),
    // Settles slowly from above, like a page turned into the light.
    offset: (start, end) => [
      { t: start, v: -10 },
      { t: start + 1.8, v: 0, ease: "inOut" },
      { t: Math.max(start + 1.8, end), v: 0, ease: "linear" },
    ],
    titleReveal: "sweep",
  },

  // Warm darkness with candlelight in the middle.
  backdrop(ctx, amount) {
    if (amount <= 0) return;
    ctx.save();
    ctx.globalAlpha *= amount;
    ctx.fillStyle = "rgba(18,10,4,.66)";
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    const g = ctx.createRadialGradient(DESIGN_W / 2, DESIGN_H / 2, 0, DESIGN_W / 2, DESIGN_H / 2, 700);
    g.addColorStop(0, "rgba(255,170,80,.12)");
    g.addColorStop(1, "rgba(255,170,80,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    vignette(ctx, 0.8, "12,6,2", 320, 1100);
    ctx.restore();
  },

  // An ornamental divider: hairlines tapering out from a lozenge, with a dot at each end.
  rule(ctx, x, y, w, reveal, vertical = false) {
    if (reveal <= 0) return;
    const len = Math.max(1, w * reveal);
    const mid = x + len / 2;
    oriented(ctx, x, y, vertical, () => {
      ctx.save();
      ctx.fillStyle = GOLD;
      ctx.shadowColor = "rgba(20,10,0,.8)";
      ctx.shadowBlur = 8;
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(mid + dir * 9, y - 1.6);
        ctx.lineTo(mid + (dir * len) / 2, y);
        ctx.lineTo(mid + dir * 9, y + 1.6);
        ctx.closePath();
        ctx.fill();
        if (len > 40) {
          ctx.beginPath();
          ctx.arc(mid + (dir * len) / 2, y, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      lozenge(ctx, mid, y, 7, 5);
      ctx.fill();
      ctx.restore();
    });
  },

  // A dark cartouche with notched corners and a double gold frame; it unrolls sideways.
  plate(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    const padX = 34;
    const padY = 24;
    const open = eased("inOut", clamp(reveal));
    const full = box.w + padX * 2;
    const w = full * (0.6 + 0.4 * open);
    const x = box.x - padX + (full - w) / 2;
    const y = box.y - padY;
    const h = box.h + padY * 2;
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 1.2);
    ctx.shadowColor = "rgba(0,0,0,.6)";
    ctx.shadowBlur = 30;
    cartouche(ctx, x, y, w, h, 14);
    ctx.fillStyle = "rgba(26,16,8,.8)";
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha *= 0.6;
    ctx.lineWidth = 0.8;
    cartouche(ctx, x + 6, y + 6, w - 12, h - 12, 9);
    ctx.stroke();
    ctx.restore();
  },

  // A slim four-pointed compass star.
  marker(ctx, x, y, reveal) {
    if (reveal <= 0) return;
    const s = 13 * Math.min(1.1, reveal);
    ctx.save();
    ctx.globalAlpha *= clamp(reveal * 1.5);
    ctx.translate(x, y);
    ctx.rotate((1 - Math.min(1, reveal)) * 0.8);
    ctx.fillStyle = GOLD;
    ctx.shadowColor = "rgba(255,190,100,.6)";
    ctx.shadowBlur = 10;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 - Math.PI / 2;
      const r = i % 2 ? s * 0.22 : s;
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  },

  // Gold corner flourishes: an arm along the top and the side that ends in a curl, at the
  // top-left and (turned round) the bottom-right corner; they are drawn as by a pen.
  quote(ctx, box: Box, reveal) {
    if (reveal <= 0) return;
    ctx.save();
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    ctx.shadowColor = "rgba(20,10,0,.8)";
    ctx.shadowBlur = 8;
    flourish(ctx, box.x - 46, box.y - 30, 1, reveal);
    flourish(ctx, box.x + box.w + 46, box.y + box.h + 26, -1, reveal);
    ctx.restore();
  },

  chart: {
    colors: CHART,

    // An engraved band: a gold outline filled with fine lines, ending in a lozenge; the one that
    // stands out is gilded.
    bar(ctx, len, thick, _i, emphasis) {
      if (len <= 0.5) return;
      const body = Math.max(0.5, len - 8);
      ctx.save();
      ctx.shadowColor = "rgba(20,10,0,.8)";
      ctx.shadowBlur = 10;
      if (emphasis) {
        const g = ctx.createLinearGradient(0, -thick / 2, 0, thick / 2);
        g.addColorStop(0, "#f0d28e");
        g.addColorStop(0.5, GOLD);
        g.addColorStop(1, "#9c7a3c");
        ctx.fillStyle = g;
        ctx.fillRect(0, -thick / 2, body, thick);
      } else {
        ctx.fillStyle = "rgba(26,16,8,.7)";
        ctx.fillRect(0, -thick / 2, body, thick);
        ctx.shadowColor = "transparent";
        ctx.fillStyle = "rgba(217,180,106,.55)";
        for (let y = -thick / 2 + 3; y < thick / 2 - 1; y += 4) ctx.fillRect(0, y, body, 1);
      }
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(0, -thick / 2, body, thick);
      ctx.fillStyle = GOLD;
      lozenge(ctx, body + 4, 0, 8, Math.min(9, thick / 2 + 3));
      ctx.fill();
      ctx.restore();
    },

    // A wedge drawn a little apart from the centre, engraved with rings, under a rim of
    // astrolabe ticks.
    sector(ctx, cx, cy, r, a0, a1, i) {
      if (a1 - a0 <= 0.001) return;
      const mid = (a0 + a1) / 2;
      const ox = cx + Math.cos(mid) * 6;
      const oy = cy + Math.sin(mid) * 6;
      const color = CHART[i % CHART.length]!;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.arc(ox, oy, r * 0.94, a0, a1);
      ctx.closePath();
      ctx.fillStyle = "rgba(26,16,8,.72)";
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let rr = 10; rr < r; rr += 8) {
        ctx.moveTo(ox + Math.cos(a0) * rr, oy + Math.sin(a0) * rr);
        ctx.arc(ox, oy, rr, a0, a1);
      }
      ctx.stroke();
      ctx.restore();
      // The rings replaced the path: the wedge is traced again for its gold outline.
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.arc(ox, oy, r * 0.94, a0, a1);
      ctx.closePath();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let a = a0; a <= a1; a += Math.PI / 36) {
        const long = Math.round((a - a0) / (Math.PI / 36)) % 3 === 0;
        ctx.moveTo(cx + Math.cos(a) * (r + 6), cy + Math.sin(a) * (r + 6));
        ctx.lineTo(cx + Math.cos(a) * (r + (long ? 18 : 12)), cy + Math.sin(a) * (r + (long ? 18 : 12)));
      }
      ctx.stroke();
      ctx.restore();
    },

    // A lozenge of the sector's pigment in a gold line.
    swatch(ctx, x, y, i, reveal) {
      if (reveal <= 0) return;
      ctx.save();
      ctx.globalAlpha *= clamp(reveal * 1.5);
      lozenge(ctx, x, y, 11, 13);
      ctx.fillStyle = CHART[i % CHART.length]!;
      ctx.fill();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    },

    // A line of gold ink drawn as by a pen, a compass star at every point it reaches.
    line(ctx, pts, share) {
      const { path, passed } = polylineShare(pts, share);
      ctx.save();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 2.6;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.shadowColor = "rgba(20,10,0,.85)";
      ctx.shadowBlur = 10;
      strokePath(ctx, path);
      ctx.restore();
      for (let i = 0; i < passed; i++) legend.marker(ctx, pts[i]![0], pts[i]![1], 1);
    },

    // Dotted gold lines; the axis is a fine gold rule.
    grid(ctx, x, y, w, reveal, base, vertical = false) {
      if (reveal <= 0) return;
      const len = Math.max(0.5, w * reveal);
      oriented(ctx, x, y, vertical, () => {
        ctx.save();
        ctx.fillStyle = GOLD;
        if (base) {
          ctx.globalAlpha *= 0.85;
          ctx.fillRect(x, y - 0.75, len, 1.5);
        } else {
          ctx.globalAlpha *= 0.4;
          for (let d = 0; d < len; d += 10) {
            ctx.beginPath();
            ctx.arc(x + d, y, 1.1, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      });
    },
  },

  scheme: {
    // A dark plaque under a low arch, ruled with a double gold line; it rises slowly into place.
    // The main node is crowned with a compass star over its arch.
    node(ctx, box: Box, reveal, emphasis) {
      if (reveal <= 0) return;
      const e = eased("inOut", clamp(reveal));
      const h = box.h * (0.7 + 0.3 * e);
      const y = box.y + box.h - h;
      ctx.save();
      ctx.globalAlpha *= clamp(reveal * 1.2);
      ctx.shadowColor = "rgba(0,0,0,.6)";
      ctx.shadowBlur = 24;
      archPlaque(ctx, box.x, y, box.w, h, 0);
      ctx.fillStyle = "rgba(26,16,8,.84)";
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = emphasis ? 2.2 : 1.5;
      ctx.stroke();
      ctx.globalAlpha *= 0.6;
      ctx.lineWidth = 0.8;
      archPlaque(ctx, box.x, y, box.w, h, 5);
      ctx.stroke();
      ctx.restore();
      if (emphasis) legend.marker(ctx, box.x + box.w / 2, y - 26, clamp(reveal * 1.3 - 0.3));
    },

    // A line of gold ink; an arrow ends in a gilded lance-head, a slim leaf.
    link(ctx, pts, share, arrow) {
      const { path } = polylineShare(pts, share);
      const head = pathHead(path);
      if (!head) return;
      ctx.save();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = arrow ? 2.2 : 1.8;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.shadowColor = "rgba(20,10,0,.85)";
      ctx.shadowBlur = 10;
      strokePath(ctx, path);
      if (arrow) {
        ctx.fillStyle = GOLD;
        atHead(ctx, head, () => {
          ctx.beginPath();
          ctx.moveTo(2, 0);
          ctx.quadraticCurveTo(-12, -9, -28, 0);
          ctx.quadraticCurveTo(-12, 9, 2, 0);
          ctx.fill();
        });
      }
      ctx.restore();
    },
  },

  // A warm, brown vignette and a slow, fine grain like old paper under candlelight.
  map: { ...legendMap, route: legendRoute(CHART) },
  army: legendArmy,
  accent: {
    dim: { color: "18,9,2", alpha: 0.6 },

    // A double ellipse of gold ink that spreads from the top both ways and closes below; a
    // four-pointed star settles at its top.
    ring(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const e = eased("inOut", clamp(reveal / 0.8));
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const rx = box.w * 0.62 + 18;
      const ry = box.h * 0.62 + 18;
      ctx.save();
      ctx.strokeStyle = GOLD;
      ctx.lineCap = "round";
      // A warm dark shade under the ink keeps it readable over light pictures.
      ctx.shadowColor = WARM_SHADOW.color;
      ctx.shadowBlur = 7;
      for (const [k, width, alpha] of [
        [0, 3.2, 1],
        [-8, 1, 0.7],
      ] as const) {
        const halves = [ellipsePoints(cx, cy, rx + k, ry + k, -Math.PI / 2, Math.PI * e), ellipsePoints(cx, cy, rx + k, ry + k, -Math.PI / 2, -Math.PI * e)];
        ctx.globalAlpha = alpha;
        // A dark bed under the gold, as under engraved gilding.
        ctx.strokeStyle = "rgba(30,15,0,.6)";
        ctx.lineWidth = width + 3;
        halves.forEach((h) => strokePath(ctx, h));
        ctx.strokeStyle = GOLD;
        ctx.lineWidth = width;
        halves.forEach((h) => strokePath(ctx, h));
      }
      ctx.restore();
      const star = clamp((reveal - 0.75) / 0.25);
      if (star > 0) legend.marker(ctx, cx, cy - ry, star);
    },

    // An old gilt lens frame: a gold ring, a thin outer ring and a row of beads between them,
    // set bead by bead.
    lens(ctx, cx, cy, r, reveal) {
      if (reveal <= 0) return;
      const e = clamp(reveal);
      ctx.save();
      ctx.globalAlpha *= clamp(e * 1.6);
      ctx.strokeStyle = GOLD;
      ctx.fillStyle = GOLD;
      ctx.shadowColor = "rgba(255,190,100,.5)";
      ctx.shadowBlur = 10;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 21, 0, Math.PI * 2);
      ctx.stroke();
      const n = Math.max(12, Math.round((Math.PI * 2 * (r + 12)) / 22));
      const shown = Math.round(n * e);
      for (let i = 0; i < shown; i++) {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / n;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * (r + 12), cy + Math.sin(a) * (r + 12), 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },

    // A gilt frame that soaks in like ink: a gold rule, a thin inner line and gold lozenges on
    // the corners.
    frame(ctx, box: Box, reveal) {
      if (reveal <= 0) return;
      const e = eased("inOut", clamp(reveal));
      const o = { x: box.x - 14, y: box.y - 14, w: box.w + 28, h: box.h + 28 };
      ctx.save();
      ctx.globalAlpha *= e;
      ctx.strokeStyle = GOLD;
      ctx.fillStyle = GOLD;
      ctx.shadowColor = "rgba(255,190,100,.45)";
      ctx.shadowBlur = 10;
      ctx.lineWidth = 3;
      ctx.strokeRect(o.x, o.y, o.w, o.h);
      ctx.lineWidth = 1;
      ctx.strokeRect(box.x - 6, box.y - 6, box.w + 12, box.h + 12);
      for (const [x, y] of [
        [o.x, o.y],
        [o.x + o.w, o.y],
        [o.x + o.w, o.y + o.h],
        [o.x, o.y + o.h],
      ] as const) {
        lozenge(ctx, x, y, 9 * (0.5 + 0.5 * e), 14 * (0.5 + 0.5 * e));
        ctx.fill();
      }
      ctx.restore();
    },
  },

  finish(ctx, env) {
    ctx.save();
    vignette(ctx, 0.7, "30,16,4", 300, 1100);
    ctx.restore();
    grain(ctx, Math.floor(env.frame / 3), 0.06, 41, 1.2);
  },
};
