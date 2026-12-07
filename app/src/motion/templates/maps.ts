// Templates of the "Maps" category (ADR 0024): a region with its countries lit, places marked
// on the map, and a zoom from the whole world down to a place. The map itself (sea, land,
// coasts, borders, water, grid) is drawn by the theme (`Theme.map`) under a camera that the
// template moves; data comes from map/data.ts (Natural Earth), and until it has arrived a map
// shows only its sea.

import { clamp01, inOut, tween } from "../keys";
import {
  countryFrame,
  findCountry,
  findPlace,
  mapData,
  newPath,
  parsePlaceLine,
  regionIn,
  shapesIn,
  type Level,
  type MapData,
  type MapShapes,
  type RegionShape,
} from "../map/data";
import {
  emptyBounds,
  extend,
  fitView,
  graticuleStep,
  isEmpty,
  keepInside,
  kmPerPixel,
  mercY,
  scaleOf,
  toScreen,
  union,
  unwrapLongitudes,
  viewBounds,
  widened,
  zoomBetween,
  type Bounds,
  type View,
} from "../map/geo";
import { DESIGN_H, DESIGN_W, drawText, fitText, measure, type Ctx2D, type FittedText, type Layer } from "../scene";
import type { BuildEnv, MapFrame, Template, TemplateParams, Theme } from "../types";
import { appear, text } from "./layout";

/** Views narrower than this (map units ≈ degrees of longitude) are drawn from the fine data. */
export const FINE_BELOW = 24;

/** Where the camera looks at template time t. */
export type Camera = (t: number) => View;

const MARGIN = 60;

// -- the map under everything ---------------------------------------------------------------------

/** How close a view is: 0 for the whole world, 1 for a city. */
export const detailOf = (w: number): number => clamp01((Math.log(340) - Math.log(w)) / (Math.log(340) - Math.log(2)));

/** A grid of meridians and parallels every `step` degrees over a region (map units). */
function graticule(step: number, region: Bounds): Path2D {
  const path = newPath();
  const lat0 = -80;
  const lat1 = 80;
  const x0 = Math.floor(region.x0 / step) * step;
  for (let lon = x0; lon <= region.x1; lon += step) {
    path.moveTo(lon, mercY(lat1));
    for (let lat = lat1 - 2; lat >= lat0; lat -= 2) path.lineTo(lon, mercY(lat));
  }
  for (let lat = Math.ceil(lat0 / step) * step; lat <= lat1; lat += step) {
    path.moveTo(region.x0, mercY(lat));
    path.lineTo(region.x1, mercY(lat));
  }
  return path;
}

const EMPTY: MapShapes = { land: newPath(), coast: newPath(), borders: newPath(), lakes: newPath(), rivers: newPath() };

/** The parts of the map a camera passes over, per level of detail. */
interface MapStage {
  frameAt(t: number): MapFrame;
  /** The level of detail a view is drawn from. */
  level(v: View): "coarse" | "fine";
  /** Every region of each level the camera passes over. */
  bounds: Record<"coarse" | "fine", Bounds>;
}

function stage(d: MapData | null, camera: Camera, end: number, lang: string): MapStage {
  const bounds = { coarse: emptyBounds(), fine: emptyBounds() };
  const steps = new Set<number>();
  const level = (v: View) => (v.w < FINE_BELOW ? "fine" : "coarse");
  const samples = 80;
  for (let i = 0; i <= samples; i++) {
    const v = camera((end * i) / samples);
    const b = viewBounds(v);
    const pad = v.w * 0.04;
    const lv = level(v);
    bounds[lv] = union(bounds[lv], { x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad });
    steps.add(graticuleStep(v.w));
  }
  const shapes: Record<"coarse" | "fine", MapShapes> = {
    coarse: d && !isEmpty(bounds.coarse) ? shapesIn(d.coarse, bounds.coarse) : EMPTY,
    fine: d && !isEmpty(bounds.fine) ? shapesIn(d.fine, bounds.fine) : EMPTY,
  };
  const all = union(bounds.coarse, bounds.fine);
  const grids = new Map([...steps].map((s) => [s, graticule(s, all)]));
  return {
    level,
    bounds,
    frameAt(t) {
      const view = camera(t);
      const k = scaleOf(view);
      const s = shapes[level(view)];
      const toMap = (ctx: Ctx2D) => {
        ctx.translate(DESIGN_W / 2, DESIGN_H / 2);
        ctx.scale(k, k);
        ctx.translate(-view.x, -view.y);
      };
      return {
        view,
        k,
        detail: detailOf(view.w),
        km: kmPerPixel(view),
        lang,
        ...s,
        graticule: grids.get(graticuleStep(view.w)) ?? newPath(),
        inMap(ctx, draw) {
          ctx.save();
          toMap(ctx);
          draw();
          ctx.restore();
        },
        clip(ctx, path) {
          toMap(ctx);
          ctx.clip(path, "evenodd");
          ctx.translate(view.x, view.y);
          ctx.scale(1 / k, 1 / k);
          ctx.translate(-DESIGN_W / 2, -DESIGN_H / 2);
        },
      };
    },
  };
}

/** The map layer: it comes in over the picture and leaves with the clip. */
const baseLayer = (theme: Theme, st: MapStage, end: number): Layer => ({
  props: { opacity: inOut(0, end, 0.6, theme.motion.out, 0, 1, "out", "in") },
  draw: (c, _p, f) => theme.map.base(c, st.frameAt(f.t)),
});

/** A camera that pushes in slowly from `factor` times wider to `view` over the clip. */
const pushIn = (view: View, factor: number, end: number): Camera => {
  const from = widened(view, factor);
  return (t) => zoomBetween(from, view, easeInOut(clamp01(t / end)));
};

const easeInOut = (u: number): number => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

// -- labels -------------------------------------------------------------------------------------------

/** The title of a map in the top left corner, on the theme's plate: a title and a line under it. */
function titleLayers(env: BuildEnv, title: string, sub: string, end: number): Layer[] {
  const { theme, lang, ctx } = env;
  const m = theme.motion;
  if (!title && !sub) return [];
  const x = 112;
  const top = 92;
  const main = title ? fitText(ctx, title, theme.text.label, lang, 1000, 1, 44, 28) : null;
  const second = sub ? fitText(ctx, sub, theme.text.kicker, lang, 800, 1, 26, 20) : null;
  const mainBaseline = top + (main?.px ?? 0);
  const subBaseline = mainBaseline + (second ? second.px * (main ? 1.7 : 1) : 0);
  const width = Math.max(main?.widths[0] ?? 0, second?.widths[0] ?? 0);
  const t0 = 0.4;
  const layers: Layer[] = [
    {
      props: { reveal: inOut(0.2, end, 0.9, m.out, 0, 1, "out", "in") },
      draw: (c, p) => theme.plate(c, { x: x - 30, y: top - 8, w: width + 60, h: subBaseline - top + 22 }, p.reveal!),
    },
  ];
  if (main) layers.push({ props: appear(m, t0, end), draw: (c) => drawText(c, main.lines[0] ?? "", x, mainBaseline, theme.text.label, main.px) });
  if (second) layers.push({ props: appear(m, t0 + m.stagger, end), draw: (c) => drawText(c, second.lines[0] ?? "", x, subBaseline, theme.text.kicker, second.px) });
  return layers;
}

/** A name fitted to one line in a style. */
const fitName = (env: BuildEnv, name: string, style: Theme["text"]["label"], px: number): FittedText =>
  fitText(env.ctx, name, style, env.lang, 640, 1, px, Math.max(16, px * 0.7));

/**
 * A marked place: the theme's marker at a point of the map and its name beside it, on the side
 * where it fits the frame. Follows the camera.
 */
function placeLayer(env: BuildEnv, st: MapStage, at: [number, number], name: FittedText | null, start: number, end: number): Layer[] {
  const { theme } = env;
  const m = theme.motion;
  const layers: Layer[] = [
    {
      props: { opacity: m.opacity(start, end), reveal: tween(start, start + 0.6, 0, 1, "backOut") },
      draw: (c, p, f) => {
        const [x, y] = toScreen(st.frameAt(f.t).view, at[0], at[1]);
        theme.marker(c, x, y, p.reveal!);
      },
    },
  ];
  if (name?.lines[0]) {
    const line = name.lines[0];
    const w = name.widths[0] ?? 0;
    layers.push({
      props: { opacity: m.opacity(start + m.stagger * 0.6, end) },
      draw: (c, _p, f) => {
        const [x, y] = toScreen(st.frameAt(f.t).view, at[0], at[1]);
        const right = x + 20 + w <= DESIGN_W - MARGIN;
        drawText(c, line, right ? x + 20 : x - 20, y + name.px * 0.34, theme.map.placeLabel, name.px, { align: right ? "left" : "right" });
      },
    });
  }
  return layers;
}

// -- templates ------------------------------------------------------------------------------------------

/** Lines of a list parameter. */
const linesOf = (s: string): string[] =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** A view over Europe and the Mediterranean, for maps whose places are not known. */
const FALLBACK: View = keepInside({ x: 18, y: mercY(46), w: 64 });

export const mapRegion: Template = {
  id: "map_region",
  version: 1,
  category: "maps",
  durationUs: 7_000_000,
  thumbAt: 3.2,
  fullFrame: true,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "caption", kind: "text", max: 60 },
    { key: "regions", kind: "regions", max: 600 },
  ],
  build(params: TemplateParams, env: BuildEnv) {
    const { theme, duration: end } = env;
    const d = mapData();
    const found = linesOf(text(params, "regions"))
      .map((line) => {
        const { label, query } = parsePlaceLine(line);
        const country = d ? findCountry(d, query) : null;
        return country ? { label: label || query, country } : null;
      })
      .filter((r) => r !== null);
    let frame = emptyBounds();
    for (const r of found) {
      const b = d && countryFrame(d.coarse, r.country.id);
      if (b) frame = union(frame, b);
    }
    const view = isEmpty(frame) ? FALLBACK : fitView(frame, 0.16, 8);
    const st = stage(d, pushIn(view, 1.22, end), end, env.lang);
    const layers: Layer[] = [baseLayer(theme, st, end)];
    const shapesOf = (lv: "coarse" | "fine", id: string): RegionShape =>
      d && !isEmpty(st.bounds[lv]) ? regionIn(d[lv] as Level, [id], st.bounds[lv]) : { fill: newPath(), outline: newPath() };
    const m = theme.motion;
    found.forEach((r, i) => {
      const start = 0.7 + i * m.stagger * 1.6;
      const shapes = { coarse: shapesOf("coarse", r.country.id), fine: shapesOf("fine", r.country.id) };
      layers.push({
        props: { opacity: inOut(start, end, 0.05, m.out, 0, 1, "linear", "in"), reveal: tween(start, start + 1.0, 0, 1, "inOut") },
        draw: (c, p, f) => {
          const frameNow = st.frameAt(f.t);
          const s = shapes[st.level(frameNow.view)];
          theme.map.region(c, frameNow, s.fill, s.outline, p.reveal!, i);
        },
      });
    });
    // Names over the regions come after the regions, in the same order.
    found.forEach((r, i) => {
      const start = 1.3 + i * m.stagger * 1.6;
      const name = fitName(env, r.label, theme.map.regionLabel, 30);
      const line = name.lines[0] ?? "";
      layers.push({
        props: appear(m, start, end),
        draw: (c, _p, f) => {
          const [x, y] = toScreen(st.frameAt(f.t).view, r.country.label[0], r.country.label[1]);
          drawText(c, line, x, y + name.px * 0.34, theme.map.regionLabel, name.px, { align: "center" });
        },
      });
    });
    layers.push(...titleLayers(env, text(params, "title"), text(params, "caption"), end));
    return { layers };
  },
};

export const mapPlaces: Template = {
  id: "map_places",
  version: 1,
  category: "maps",
  durationUs: 8_000_000,
  thumbAt: 4.5,
  fullFrame: true,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "places", kind: "places", max: 600 },
  ],
  build(params, env) {
    const { theme, duration: end } = env;
    const d = mapData();
    const found = linesOf(text(params, "places"))
      .map((line) => {
        const { label, query } = parsePlaceLine(line);
        const at = d ? findPlace(d, query) : null;
        return at ? { label, at } : null;
      })
      .filter((p) => p !== null);
    const xs = unwrapLongitudes(found.map((p) => p.at[0]));
    found.forEach((p, i) => (p.at = [xs[i]!, p.at[1]]));
    const b = emptyBounds();
    for (const p of found) extend(b, p.at[0], p.at[1]);
    const view = isEmpty(b) ? FALLBACK : fitView(b, 0.2, 7);
    const st = stage(d, pushIn(view, 1.18, end), end, env.lang);
    const layers: Layer[] = [baseLayer(theme, st, end)];
    const gap = Math.min(0.6, Math.max(0.25, (end - 3) / Math.max(1, found.length)));
    found.forEach((p, i) => {
      const name = p.label ? fitName(env, p.label, theme.map.placeLabel, 30) : null;
      layers.push(...placeLayer(env, st, p.at, name, 0.9 + i * gap, end));
    });
    layers.push(...titleLayers(env, text(params, "title"), "", end));
    return { layers };
  },
};

export const mapZoom: Template = {
  id: "map_zoom",
  version: 1,
  category: "maps",
  durationUs: 7_000_000,
  thumbAt: 6,
  fullFrame: true,
  params: [
    { key: "target", kind: "place", max: 80 },
    { key: "label", kind: "text", max: 80 },
    { key: "caption", kind: "text", max: 80 },
  ],
  build(params, env) {
    const { theme, ctx, duration: end } = env;
    const d = mapData();
    const { query } = parsePlaceLine(text(params, "target"));
    const at = d ? findPlace(d, query) : null;
    const target = at ?? [FALLBACK.x, FALLBACK.y];
    const close = keepInside({ x: target[0], y: target[1], w: 7 });
    const world = keepInside({ x: target[0] * 0.6, y: mercY(28), w: 300 });
    const fly0 = 0.5;
    const fly1 = Math.max(fly0 + 1.5, Math.min(end - 2, 4.4));
    const camera: Camera = (t) => {
      if (t <= fly0) return world;
      if (t < fly1) return zoomBetween(world, close, easeInOut((t - fly0) / (fly1 - fly0)));
      return widened(close, 1 - 0.06 * clamp01((t - fly1) / Math.max(0.1, end - fly1)));
    };
    const st = stage(d, camera, end, env.lang);
    const layers: Layer[] = [baseLayer(theme, st, end)];
    const label = text(params, "label");
    const caption = text(params, "caption");
    if (at) {
      const name = label ? fitName(env, label, theme.map.placeLabel, 40) : null;
      layers.push(...placeLayer(env, st, at, name, fly1 - 0.3, end));
      if (caption) {
        // The caption keeps its own case under the name.
        const style = { ...theme.map.placeLabel, uppercase: false };
        const px = Math.min(26, (name?.px ?? 40) * 0.65);
        const w = measure(ctx, caption, style, px);
        const nameW = name?.widths[0] ?? 0;
        layers.push({
          props: appear(theme.motion, fly1 + theme.motion.stagger, end),
          draw: (c, _p, f) => {
            const [x, y] = toScreen(st.frameAt(f.t).view, at[0], at[1]);
            const right = x + 20 + Math.max(nameW, w) <= DESIGN_W - MARGIN;
            drawText(c, caption, right ? x + 20 : x - 20, y + (name?.px ?? 40) * 0.34 + px * 1.5, style, px, {
              align: right ? "left" : "right",
            });
          },
        });
      }
    } else if (label) {
      layers.push(...titleLayers(env, label, caption, end));
    }
    return { layers };
  },
};
