// How each theme draws maps (ADR 0024): sea, land, coasts, borders, water, grid, a highlighted
// region and the names written over the map. The six looks sit side by side here so that no
// shape repeats: a glowing coast and a warm glowing region (Cinematic), engraved water lines
// and a red-hatched region with the red dashed edge (Staff map), a clean atlas with a scale bar
// and a flat tint (Analytic), a halftone print with broad red marker strokes (Noir), a dot
// matrix under a bright grid with scanned regions (Science), and an old hand-coloured map
// with a gold wash along the borders (Legend).

import { clamp01 } from "../keys";
import { DESIGN_H, DESIGN_W, drawText, type Ctx2D, type TextStyle } from "../scene";
import type { MapFrame, ThemeMap } from "../types";

/** A theme's map without its routes (they are drawn in routes.ts with the theme's colours). */
export type MapLook = Omit<ThemeMap, "route">;
import { hatch, texture } from "./shared";

// -- helpers ----------------------------------------------------------------------------------------

/** Strokes a path in map units with a width and dashes in design pixels. */
function stroke(ctx: Ctx2D, m: MapFrame, path: Path2D, width: number, color: string, dash?: number[], cap: CanvasLineCap = "butt"): void {
  m.inMap(ctx, () => {
    ctx.lineWidth = width / m.k;
    ctx.strokeStyle = color;
    ctx.lineJoin = "round";
    ctx.lineCap = cap;
    if (dash) ctx.setLineDash(dash.map((d) => d / m.k));
    ctx.stroke(path);
  });
}

function fill(ctx: Ctx2D, m: MapFrame, path: Path2D, color: string): void {
  m.inMap(ctx, () => {
    ctx.fillStyle = color;
    ctx.fill(path, "evenodd");
  });
}

function cover(ctx: Ctx2D, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
}

/** Fills the whole frame with a tile, inside whatever clip is set. */
function tiled(ctx: Ctx2D, tile: CanvasImageSource, alpha: number): void {
  const pattern = ctx.createPattern(tile, "repeat");
  if (!pattern) return;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
  ctx.restore();
}

/**
 * Draws the borders of a frame with `draw`: present-day ones, or historical ones (kept on the
 * land, never along the coast) cross-fading to those of the next date (ADR 0025).
 */
function borders(ctx: Ctx2D, m: MapFrame, draw: (path: Path2D) => void): void {
  const mix = m.borderMix ?? 0;
  const pass = (path: Path2D, alpha: number) => {
    if (alpha <= 0.001) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    if (m.historic) m.clip(ctx, m.land);
    draw(path);
    ctx.restore();
  };
  pass(m.borders, 1 - mix);
  if (m.bordersTo) pass(m.bordersTo, mix);
}

/** Rivers and fine grids come in as the camera gets closer. */
const closeness = (m: MapFrame, from: number, span = 0.25): number => clamp01((m.detail - from) / span);

const KM: Record<string, string> = { en: "km", ru: "км", es: "km", de: "km" };

// -- Cinematic --------------------------------------------------------------------------------------

const C_SEA = "#060a11";
const C_LAND = "#18202c";
const C_COAST = "127,211,255";

export const cinematicMap: MapLook = {
  base(ctx, m) {
    cover(ctx, C_SEA);
    stroke(ctx, m, m.graticule, 0.8, "rgba(120,170,220,.07)");
    // The coast glows outwards: wide faint strokes under the land.
    for (const [w, a] of [
      [16, 0.03],
      [8, 0.06],
      [3, 0.13],
    ] as const)
      stroke(ctx, m, m.coast, w, `rgba(${C_COAST},${a})`);
    fill(ctx, m, m.land, C_LAND);
    // A cold light from above the middle of the frame lies on the land.
    ctx.save();
    m.clip(ctx, m.land);
    const light = ctx.createRadialGradient(DESIGN_W / 2, DESIGN_H * 0.3, 0, DESIGN_W / 2, DESIGN_H / 2, 1150);
    light.addColorStop(0, "rgba(90,120,160,.24)");
    light.addColorStop(1, "rgba(90,120,160,0)");
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    ctx.restore();
    m.relief(ctx, 0.95);
    fill(ctx, m, m.lakes, C_SEA);
    stroke(ctx, m, m.lakes, 0.8, `rgba(${C_COAST},.3)`);
    stroke(ctx, m, m.rivers, 1.2, `rgba(${C_COAST},${0.2 + 0.25 * closeness(m, 0.35)})`);
    borders(ctx, m, (path) => stroke(ctx, m, path, 1, "rgba(170,200,230,.28)", [3, 3]));
    stroke(ctx, m, m.coast, 1.2, "rgba(160,215,255,.55)");
  },
  // A warm light fills the region; its edge glows gold.
  region(ctx, m, area, outline, reveal) {
    if (reveal <= 0) return;
    ctx.save();
    ctx.globalAlpha *= clamp01(reveal);
    ctx.shadowColor = "#ffcf70";
    ctx.shadowBlur = 30;
    fill(ctx, m, area, "rgba(255,200,100,.22)");
    ctx.shadowBlur = 14;
    stroke(ctx, m, outline, 2, "rgba(255,220,150,.92)");
    ctx.restore();
  },
  regionLabel: {
    family: `"SC Oswald", "StoryCut Sans", sans-serif`,
    weight: 300,
    color: "rgba(236,240,246,.88)",
    tracking: 0.32,
    uppercase: true,
    shadow: { color: "rgba(0,0,0,.9)", blur: 14 },
  },
  placeLabel: {
    family: `"SC Oswald", "StoryCut Sans", sans-serif`,
    weight: 500,
    color: "#f2f4f7",
    tracking: 0.08,
    uppercase: true,
    shadow: { color: "rgba(0,0,0,.95)", blur: 10 },
  },
};

// -- Staff map --------------------------------------------------------------------------------------

const S_SEA = "#cfd6cf";
const S_LAND = "#ece2c6";
const S_INK = "#2c261c";
const S_RED = "#b02a1e";

export const staffMap: MapLook = {
  base(ctx, m) {
    cover(ctx, S_SEA);
    stroke(ctx, m, m.graticule, 0.8, "rgba(90,70,40,.22)");
    // Engraved water lines run along the coast, fainter further out.
    for (let i = 6; i >= 1; i--) {
      stroke(ctx, m, m.coast, i * 7, `rgba(127,149,150,${0.75 - i * 0.08})`);
      stroke(ctx, m, m.coast, i * 7 - 2, S_SEA);
    }
    fill(ctx, m, m.land, S_LAND);
    m.relief(ctx, 0.75);
    fill(ctx, m, m.lakes, S_SEA);
    stroke(ctx, m, m.lakes, 1, "#4a5a62");
    stroke(ctx, m, m.rivers, 1.2, `rgba(74,90,98,${0.45 + 0.45 * closeness(m, 0.3)})`);
    borders(ctx, m, (path) => stroke(ctx, m, path, 1.3, "rgba(70,55,35,.75)", [9, 4, 2, 4]));
    stroke(ctx, m, m.coast, 1.6, "#4a5a62");
  },
  // Red hatching inside, the red dashed line round it.
  region(ctx, m, area, outline, reveal) {
    if (reveal <= 0) return;
    ctx.save();
    ctx.globalAlpha *= clamp01(reveal);
    ctx.save();
    m.clip(ctx, area);
    ctx.strokeStyle = "rgba(176,42,30,.62)";
    ctx.lineWidth = 2;
    hatch(ctx, 0, 0, DESIGN_W, DESIGN_H, -Math.PI / 4, 9);
    ctx.restore();
    stroke(ctx, m, outline, 2.6, S_RED, [12, 6]);
    ctx.restore();
  },
  regionLabel: {
    family: `"SC Old Standard", "StoryCut Serif", serif`,
    weight: 700,
    color: "rgba(44,38,28,.82)",
    tracking: 0.32,
    uppercase: true,
    halo: { color: "rgba(236,226,198,.85)", width: 0.22 },
  },
  placeLabel: {
    family: `"SC Old Standard", "StoryCut Serif", serif`,
    weight: 700,
    color: S_INK,
    tracking: 0.08,
    uppercase: true,
    halo: { color: "rgba(235,227,204,.9)", width: 0.26 },
  },
};

// -- Analytic ---------------------------------------------------------------------------------------

const A_SEA = "#cdd8e0";
const A_INK = "#1b1f24";
const A_BLUE = "#1f5fbf";

/** A round number of kilometres about `px` design pixels long. */
export function scaleBarKm(km: number, px = 150): number {
  const target = km * px;
  const nice = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];
  return nice.find((v) => v >= target) ?? 5000;
}

export const analyticMap: MapLook = {
  base(ctx, m) {
    cover(ctx, A_SEA);
    stroke(ctx, m, m.graticule, 1, "rgba(60,80,100,.1)");
    fill(ctx, m, m.land, "#f3f1ec");
    m.relief(ctx, 0.4);
    fill(ctx, m, m.lakes, A_SEA);
    stroke(ctx, m, m.lakes, 0.8, "#8ea2b2");
    stroke(ctx, m, m.rivers, 1.1, `rgba(120,160,190,${0.5 + 0.4 * closeness(m, 0.3)})`);
    borders(ctx, m, (path) => stroke(ctx, m, path, 1, "#a7adb3"));
    stroke(ctx, m, m.coast, 1, "#8ea2b2");
    // A scale bar in the bottom right corner.
    const km = scaleBarKm(m.km);
    const len = km / m.km;
    const right = DESIGN_W - 80;
    ctx.save();
    ctx.fillStyle = "rgba(255,255,255,.9)";
    ctx.fillRect(right - len - 28, 962, len + 56, 62);
    ctx.fillStyle = A_INK;
    ctx.fillRect(right - len, 1000, len, 5);
    ctx.fillRect(right - len, 992, 2, 13);
    ctx.fillRect(right - 2, 992, 2, 13);
    ctx.restore();
    const style: TextStyle = { family: `"SC Inter", "StoryCut Sans", sans-serif`, weight: 500, color: A_INK, tracking: 0, uppercase: false };
    drawText(ctx, `${km.toLocaleString(m.lang)} ${KM[m.lang] ?? "km"}`, right - len / 2, 984, style, 18, { align: "center" });
  },
  // A flat blue tint with a crisp edge over a white keyline.
  region(ctx, m, area, outline, reveal) {
    if (reveal <= 0) return;
    ctx.save();
    ctx.globalAlpha *= clamp01(reveal);
    fill(ctx, m, area, "rgba(31,95,191,.3)");
    stroke(ctx, m, outline, 4.5, "#fff");
    stroke(ctx, m, outline, 2, A_BLUE);
    ctx.restore();
  },
  regionLabel: {
    family: `"SC Inter", "StoryCut Sans", sans-serif`,
    weight: 600,
    color: "#4a525c",
    tracking: 0.14,
    uppercase: true,
    halo: { color: "rgba(255,255,255,.9)", width: 0.2 },
  },
  placeLabel: {
    family: `"SC Inter", "StoryCut Sans", sans-serif`,
    weight: 600,
    color: A_INK,
    tracking: 0,
    uppercase: false,
    halo: { color: "rgba(255,255,255,.92)", width: 0.28 },
  },
};

// -- Noir -------------------------------------------------------------------------------------------

const N_SEA = "#0d0d0d";
const N_PAPER = "233,229,219";
const N_RED = "#c8102e";

/** A halftone dot, repeated: the land looks printed on cheap newsprint. */
const halftone = () =>
  texture("map-halftone", 8, 8, (g) => {
    g.fillStyle = `rgb(${N_PAPER})`;
    g.beginPath();
    g.arc(4, 4, 1.3, 0, Math.PI * 2);
    g.fill();
  });

export const noirMap: MapLook = {
  base(ctx, m) {
    cover(ctx, N_SEA);
    fill(ctx, m, m.land, "#2a2a2a");
    ctx.save();
    m.clip(ctx, m.land);
    tiled(ctx, halftone(), 0.12);
    ctx.restore();
    m.relief(ctx, 0.85);
    fill(ctx, m, m.lakes, N_SEA);
    stroke(ctx, m, m.lakes, 0.8, `rgba(${N_PAPER},.3)`);
    stroke(ctx, m, m.rivers, 1.1, `rgba(${N_PAPER},${0.14 + 0.16 * closeness(m, 0.35)})`);
    borders(ctx, m, (path) => stroke(ctx, m, path, 1.6, `rgba(${N_PAPER},.3)`, [0.5, 5], "round"));
    stroke(ctx, m, m.coast, 1.3, `rgba(${N_PAPER},.72)`);
  },
  // Broad strokes of a red marker across the region; its edge gone over twice by hand.
  region(ctx, m, area, outline, reveal) {
    if (reveal <= 0) return;
    ctx.save();
    ctx.globalAlpha *= clamp01(reveal);
    ctx.save();
    m.clip(ctx, area);
    // Slanting down, unlike the staff hatching, like a marker dragged across a page.
    ctx.strokeStyle = "rgba(200,16,46,.32)";
    ctx.lineWidth = 15;
    ctx.lineCap = "round";
    hatch(ctx, 0, 0, DESIGN_W, DESIGN_H, 0.42, 21);
    ctx.restore();
    stroke(ctx, m, outline, 3, N_RED, undefined, "round");
    ctx.save();
    ctx.translate(1.6, 1.1);
    ctx.globalAlpha *= 0.5;
    stroke(ctx, m, outline, 2, N_RED, undefined, "round");
    ctx.restore();
    ctx.restore();
  },
  regionLabel: {
    family: `"SC Plex Mono", monospace`,
    weight: 600,
    color: `rgba(${N_PAPER},.78)`,
    tracking: 0.3,
    uppercase: true,
    shadow: { color: "rgba(0,0,0,.95)", blur: 8 },
  },
  placeLabel: {
    family: `"SC Plex Mono", monospace`,
    weight: 600,
    color: `rgb(${N_PAPER})`,
    tracking: 0.04,
    uppercase: true,
    shadow: { color: "rgba(0,0,0,.95)", blur: 6 },
  },
};

// -- Science and space ----------------------------------------------------------------------------

const X_SEA = "#02060c";
const X_CYAN = "79,209,255";

/** A dot of a display matrix, repeated: the land is lit dot by dot. */
const dotMatrix = () =>
  texture("map-dots", 9, 9, (g) => {
    g.fillStyle = `rgb(${X_CYAN})`;
    g.beginPath();
    g.arc(4.5, 4.5, 1.2, 0, Math.PI * 2);
    g.fill();
  });

/** Lines of a scan, repeated. */
const scanRows = () =>
  texture("map-scan", 4, 4, (g) => {
    g.fillStyle = `rgb(${X_CYAN})`;
    g.fillRect(0, 0, 4, 1.4);
  });

export const scienceMap: MapLook = {
  base(ctx, m) {
    cover(ctx, X_SEA);
    stroke(ctx, m, m.graticule, 1, `rgba(${X_CYAN},.14)`);
    fill(ctx, m, m.land, "rgba(12,26,42,.9)");
    ctx.save();
    m.clip(ctx, m.land);
    tiled(ctx, dotMatrix(), 0.32);
    ctx.restore();
    m.relief(ctx, 0.6);
    fill(ctx, m, m.lakes, X_SEA);
    stroke(ctx, m, m.lakes, 0.8, `rgba(${X_CYAN},.4)`);
    stroke(ctx, m, m.rivers, 1.1, `rgba(${X_CYAN},${0.2 + 0.25 * closeness(m, 0.35)})`);
    borders(ctx, m, (path) => stroke(ctx, m, path, 1, `rgba(${X_CYAN},.28)`, [8, 5]));
    stroke(ctx, m, m.coast, 1, `rgba(${X_CYAN},.65)`);
  },
  // Scan lines fill the region while a bright band passes over it once; the edge glows.
  region(ctx, m, area, outline, reveal) {
    if (reveal <= 0) return;
    ctx.save();
    ctx.globalAlpha *= clamp01(reveal * 1.4);
    ctx.save();
    m.clip(ctx, area);
    tiled(ctx, scanRows(), 0.32);
    if (reveal < 1) {
      const x = -300 + reveal * (DESIGN_W + 600);
      const band = ctx.createLinearGradient(x - 220, 0, x + 220, 0);
      band.addColorStop(0, `rgba(${X_CYAN},0)`);
      band.addColorStop(0.5, `rgba(${X_CYAN},.35)`);
      band.addColorStop(1, `rgba(${X_CYAN},0)`);
      ctx.fillStyle = band;
      ctx.fillRect(x - 220, 0, 440, DESIGN_H);
    }
    ctx.restore();
    ctx.shadowColor = `rgba(${X_CYAN},.8)`;
    ctx.shadowBlur = 10;
    stroke(ctx, m, outline, 1.6, `rgb(${X_CYAN})`);
    ctx.restore();
  },
  regionLabel: {
    family: `"SC JetBrains Mono", monospace`,
    weight: 400,
    color: `rgb(${X_CYAN})`,
    tracking: 0.4,
    uppercase: true,
    shadow: { color: "rgba(0,10,20,.95)", blur: 8 },
  },
  placeLabel: {
    family: `"SC Exo 2", "StoryCut Sans", sans-serif`,
    weight: 500,
    color: "#e6f6ff",
    tracking: 0.1,
    uppercase: true,
    shadow: { color: "rgba(0,10,20,.95)", blur: 8 },
  },
};

// -- Legend -----------------------------------------------------------------------------------------

const L_SEA = "#140d07";
const L_GOLD = "217,180,106";

/** Engraved ripples of an old map's sea, repeated. */
const ripples = () =>
  texture("map-ripples", 48, 16, (g) => {
    g.strokeStyle = `rgb(${L_GOLD})`;
    g.lineWidth = 0.8;
    g.beginPath();
    for (let x = 0; x <= 48; x += 2) {
      const y = 8 + Math.sin((x / 48) * Math.PI * 2) * 2;
      if (x === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  });

export const legendMap: MapLook = {
  base(ctx, m) {
    cover(ctx, L_SEA);
    tiled(ctx, ripples(), 0.07);
    stroke(ctx, m, m.graticule, 0.8, `rgba(${L_GOLD},.1)`);
    fill(ctx, m, m.land, "#3a2a18");
    // Old maps are coloured by hand along the coast: a warm wash inside it.
    ctx.save();
    m.clip(ctx, m.land);
    stroke(ctx, m, m.coast, 22, "rgba(201,150,80,.16)");
    ctx.restore();
    m.relief(ctx, 0.9);
    fill(ctx, m, m.lakes, L_SEA);
    stroke(ctx, m, m.lakes, 1, `rgba(${L_GOLD},.5)`);
    stroke(ctx, m, m.rivers, 1.1, `rgba(${L_GOLD},${0.25 + 0.3 * closeness(m, 0.3)})`);
    borders(ctx, m, (path) => {
      stroke(ctx, m, path, 5, `rgba(${L_GOLD},.16)`);
      stroke(ctx, m, path, 0.8, "rgba(20,12,4,.85)");
    });
    stroke(ctx, m, m.coast, 1.3, `rgba(${L_GOLD},.85)`);
  },
  // A gold wash laid along the inside of the region's edge, the edge itself in gold ink.
  region(ctx, m, area, outline, reveal) {
    if (reveal <= 0) return;
    ctx.save();
    ctx.globalAlpha *= clamp01(reveal);
    fill(ctx, m, area, `rgba(${L_GOLD},.1)`);
    ctx.save();
    m.clip(ctx, area);
    stroke(ctx, m, outline, 26, `rgba(${L_GOLD},.34)`);
    ctx.restore();
    stroke(ctx, m, outline, 1.6, `rgb(${L_GOLD})`);
    ctx.restore();
  },
  regionLabel: {
    family: `"SC Cormorant", "StoryCut Serif", serif`,
    weight: 600,
    italic: true,
    color: "#e6c47e",
    tracking: 0.28,
    uppercase: true,
    shadow: { color: "rgba(20,10,0,.9)", blur: 16 },
  },
  placeLabel: {
    family: `"SC Cormorant", "StoryCut Serif", serif`,
    weight: 700,
    color: "#f3e6c8",
    tracking: 0.06,
    uppercase: true,
    shadow: { color: "rgba(20,10,0,.9)", blur: 12 },
  },
};
