// Templates of the "Maps" category (ADR 0024): a region with its countries lit, places marked
// on the map, a zoom from the whole world down to a place, borders that change (ADR 0025) and
// routes drawn across the map (ADR 0026). The map itself (sea, land,
// coasts, borders, water, grid) is drawn by the theme (`Theme.map`) under a camera that the
// template moves; data comes from map/data.ts (Natural Earth), and until it has arrived a map
// shows only its sea.

import { clamp01, inOut, tween } from "../keys";
import {
  countryFrame,
  findCountry,
  findPlace,
  findTerritory,
  territoryFrame,
  territoryLevel,
  isRiverRef,
  riverIn,
  mapData,
  newPath,
  reliefImage,
  parsePlaceLine,
  regionIn,
  shapesIn,
  type Level,
  type MapData,
  type MapShapes,
  type RegionShape,
} from "../map/data";
import {
  bordersPath,
  bordersRequest,
  decimalDate,
  eventDate,
  findState,
  requestBorders,
  stateName,
  stateShape,
  type Borders,
  type HistoricState,
} from "../map/history";
import { parseRoutes, pointAt, routeLength, routeShapes, routesBounds, type RouteShape } from "../map/route";
import { ERA_CHOICE, resolveEra } from "../army/era";
import { silhouette, type Arm } from "../army/silhouettes";
import { drawIcon, type MapIcon } from "../map/icons";
import { MAP_VIEWS, TILT_ZOOM, tiltPoint, tiltZoomOf, tiltedLayer, type MapView } from "../map/tilt";
import { pathHead, polylineShare } from "../themes/shared";
import {
  emptyBounds,
  extend,
  fitView,
  focusY,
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
import { DESIGN_H, DESIGN_W, drawText, fitText, isTallDesign, measure, safeBottom, safeTop, type Ctx2D, type FittedText, type Layer } from "../scene";
import type { BuildEnv, MapFrame, Template, TemplateParams, Theme } from "../types";
import { appear, text } from "./layout";

/** Views narrower than this (map units ≈ degrees of longitude) are drawn from the fine data. */
export const FINE_BELOW = 24;

/** Where the relief image lies on the map: from 84° north to 84° south (scripts/build-relief.py). */
const RELIEF_TOP = mercY(84);
const RELIEF_H = mercY(-84) - RELIEF_TOP;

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

/**
 * Historical borders under a map (ADR 0025): those of the first date, and when there is a
 * second one, `mix` (0..1 over time) takes the map to it.
 */
interface StageHistory {
  borders: Borders;
  when: number[];
  mix?: (t: number) => number;
}

/** The parts of the map a camera passes over, per level of detail. */
export interface MapStage {
  frameAt(t: number): MapFrame;
  /** The level of detail a view is drawn from. */
  level(v: View): "coarse" | "fine";
  /** Every region of each level the camera passes over. */
  bounds: Record<"coarse" | "fine", Bounds>;
  /** Seen from above, or tilted (ADR 0085). */
  view: MapView;
  /** How steeply a tilted view is tilted: the zoom of its bottom row over the top one. */
  tilt: number;
  /** Where a point of the map is on screen in a view, the tilt included. */
  point(v: View, x: number, y: number): [number, number];
  /** Where a point of the map is on screen at template time t. */
  screen(t: number, x: number, y: number): [number, number];
}

export function stage(d: MapData | null, camera: Camera, end: number, lang: string, history?: StageHistory | null, mapView: MapView = "flat", tilt = TILT_ZOOM): MapStage {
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
  const past = history ? history.when.map((w) => bordersPath(history.borders, w, all, d?.coarse ?? null)) : [];
  const point = (v: View, x: number, y: number): [number, number] => {
    const [sx, sy] = toScreen(v, x, y);
    return mapView === "tilt" ? tiltPoint(sx, sy, tilt) : [sx, sy];
  };
  return {
    level,
    bounds,
    view: mapView,
    tilt,
    point,
    screen: (t, x, y) => point(camera(t), x, y),
    frameAt(t) {
      const view = camera(t);
      const k = scaleOf(view);
      const s = shapes[level(view)];
      const toMap = (ctx: Ctx2D) => {
        ctx.translate(DESIGN_W / 2, focusY());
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
        ...(past.length ? { borders: past[0]!, historic: true, bordersTo: past[1], borderMix: past[1] ? (history?.mix?.(t) ?? 0) : 0 } : {}),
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
          ctx.translate(-DESIGN_W / 2, -focusY());
        },
        relief(ctx, strength) {
          const img = reliefImage();
          const alpha = strength * (1 - 0.55 * detailOf(view.w));
          if (!img || alpha <= 0) return;
          const b = viewBounds(view);
          ctx.save();
          toMap(ctx);
          ctx.clip(s.land, "evenodd");
          ctx.globalCompositeOperation = "soft-light";
          ctx.globalAlpha *= alpha;
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          for (const dx of [-360, 0, 360]) if (b.x1 >= dx - 180 && b.x0 <= dx + 180) ctx.drawImage(img, dx - 180, RELIEF_TOP, 360, RELIEF_H);
          ctx.restore();
        },
      };
    },
  };
}

/** The map layer: it comes in over the picture and leaves with the clip. */
export const baseLayer = (theme: Theme, st: MapStage, end: number): Layer =>
  tiltedLayer(
    {
      props: { opacity: inOut(0, end, 0.6, theme.motion.out, 0, 1, "out", "in") },
      draw: (c, _p, f) => theme.map.base(c, st.frameAt(f.t)),
    },
    st.view,
    0.3,
    st.tilt,
  );

/** The view a map is seen from: its parameter, flat by default. */
export const mapViewOf = (params: TemplateParams): MapView => {
  const v = (params.view ?? "").trim();
  return (MAP_VIEWS as readonly string[]).includes(v) ? (v as MapView) : "flat";
};

/** The view parameter of the maps that can be tilted. */
const VIEW_PARAM = { key: "view", kind: "choice", max: 10, options: MAP_VIEWS } as const;

/** A camera that pushes in slowly from `factor` times wider to `view` over the clip. */
const pushIn = (view: View, factor: number, end: number): Camera => {
  const from = widened(view, factor);
  return (t) => zoomBetween(from, view, easeInOut(clamp01(t / end)));
};

export const easeInOut = (u: number): number => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

// -- labels -------------------------------------------------------------------------------------------

/** A line under a map's title that changes to another one between t0 and t1 (dates). */
interface NextLine {
  text: string;
  t0: number;
  t1: number;
}

/** Where a plate goes: top left (the title) or top right (the date, in large type). */
interface PlateOptions {
  right?: boolean;
  bigLine?: boolean;
}

/** The date of a map on a plate in the top right corner; with `next`, it changes to another date. */
export const datePlate = (env: BuildEnv, date: string, end: number, next?: NextLine): Layer[] =>
  titleLayers(env, "", date, end, next, { right: true, bigLine: true });

/**
 * The title of a map in the top left corner, on the theme's plate: a title and a line under it;
 * with `next`, the line cross-fades to another one.
 */
export function titleLayers(env: BuildEnv, title: string, sub: string, end: number, next?: NextLine, o: PlateOptions = {}): Layer[] {
  const { theme, lang, ctx } = env;
  const m = theme.motion;
  if (!title && !sub) return [];
  // A tall frame (a Short) has no room for two plates side by side: the date goes under the title.
  const tall = isTallDesign();
  const right = !!o.right && !tall;
  const x = right ? DESIGN_W - 112 : 112;
  const align = right ? "right" : "left";
  const top = 92 + safeTop() + (o.right && tall ? 140 : 0);
  const subStyle = o.bigLine ? theme.text.label : theme.text.kicker;
  const [subPx, subMin] = o.bigLine ? [44, 28] : [26, 20];
  const room = Math.min(1000, DESIGN_W - 2 * 112);
  const main = title ? fitText(ctx, title, theme.text.label, lang, room, 1, 44, 28) : null;
  const second = sub ? fitText(ctx, sub, subStyle, lang, Math.min(800, room), 1, subPx, subMin) : null;
  const third = next?.text ? fitText(ctx, next.text, subStyle, lang, Math.min(800, room), 1, second?.px ?? subPx, subMin) : null;
  const mainBaseline = top + (main?.px ?? 0);
  const subBaseline = mainBaseline + (second ? second.px * (main ? 1.7 : 1) : 0);
  const width = Math.max(main?.widths[0] ?? 0, second?.widths[0] ?? 0, third?.widths[0] ?? 0);
  const t0 = 0.4;
  const layers: Layer[] = [
    {
      props: { reveal: inOut(0.2, end, 0.9, m.out, 0, 1, "out", "in") },
      draw: (c, p) => theme.plate(c, { x: (right ? x - width : x) - 30, y: top - 8, w: width + 60, h: subBaseline - top + 22 }, p.reveal!),
    },
  ];
  // How far the line has changed to the next one at time t.
  const change = (t: number) => (next ? easeInOut(clamp01((t - next.t0) / Math.max(0.01, next.t1 - next.t0))) : 0);
  // Two plain years count from one to the other; other dates go out, then the next comes in.
  const years = next && /^-?\d{1,4}$/.test(sub.trim()) && /^-?\d{1,4}$/.test(next.text.trim()) ? [Number(sub), Number(next.text)] : null;
  if (main) layers.push({ props: appear(m, t0, end), draw: (c) => drawText(c, main.lines[0] ?? "", x, mainBaseline, theme.text.label, main.px, { align }) });
  const lineAt = (c: Ctx2D, line: string, fitted: FittedText, alpha: number) => {
    if (alpha <= 0) return;
    c.save();
    c.globalAlpha *= Math.min(1, alpha);
    drawText(c, line, x, subBaseline, subStyle, fitted.px, { align });
    c.restore();
  };
  if (second)
    layers.push({
      props: appear(m, t0 + m.stagger, end),
      draw: (c, _p, f) => {
        const k = change(f.t);
        if (years) return lineAt(c, String(Math.round(years[0]! + (years[1]! - years[0]!) * k)), second, 1);
        lineAt(c, second.lines[0] ?? "", second, 1 - 2 * k);
        if (third) lineAt(c, third.lines[0] ?? "", third, 2 * k - 1);
      },
    });
  return layers;
}

/** A name fitted to one line in a style. */
export const fitName = (env: BuildEnv, name: string, style: Theme["text"]["label"], px: number): FittedText =>
  fitText(env.ctx, name, style, env.lang, 640, 1, px, Math.max(16, px * 0.7));

/**
 * A marked place: the theme's marker at a point of the map and its name beside it, on the side
 * where it fits the frame. Follows the camera.
 */
export function placeLayer(
  env: BuildEnv,
  st: MapStage,
  at: [number, number],
  name: FittedText | null,
  start: number,
  end: number,
  icon?: MapIcon,
  marker = true,
): Layer[] {
  const { theme } = env;
  const m = theme.motion;
  const layers: Layer[] = marker
    ? [
        {
          props: { opacity: m.opacity(start, end), reveal: tween(start, start + 0.6, 0, 1, "backOut") },
          draw: (c, p, f) => {
            const [x, y] = st.screen(f.t, at[0], at[1]);
            theme.marker(c, x, y, p.reveal!);
          },
        },
      ]
    : [];
  // A sign over the marker, on the theme's plate (ADR 0090).
  if (icon)
    layers.push({
      props: { opacity: m.opacity(start + 0.15, end), reveal: tween(start + 0.15, start + 0.75, 0, 1, "backOut") },
      draw: (c, p, f) => {
        const [x, y] = st.screen(f.t, at[0], at[1]);
        const r = p.reveal!;
        if (r <= 0) return;
        const size = 56;
        const cy = y - 30 - size / 2;
        theme.plate(c, { x: x - size / 2, y: cy - size / 2, w: size, h: size }, Math.min(1, r));
        drawIcon(c, icon, x, cy, size * 0.62 * Math.min(1.1, r), theme.text.label.color);
      },
    });
  if (name?.lines[0]) {
    const line = name.lines[0];
    const w = name.widths[0] ?? 0;
    layers.push({
      props: { opacity: m.opacity(start + m.stagger * 0.6, end) },
      draw: (c, _p, f) => {
        const [x, y] = st.screen(f.t, at[0], at[1]);
        const right = x + 20 + w <= DESIGN_W - MARGIN;
        drawText(c, line, right ? x + 20 : x - 20, y + name.px * 0.34, theme.map.placeLabel, name.px, { align: right ? "left" : "right" });
      },
    });
  }
  return layers;
}

/** How "Zoom to a place" marks it (ADR 0091): a point, a circle, or the outline of a territory. */
export const ZOOM_HIGHLIGHT = ["point", "circle", "outline"] as const;

/** A circle drawn round a place in the theme's first colour; it opens as it appears. */
function circleLayer(env: BuildEnv, st: MapStage, at: [number, number], start: number, end: number): Layer {
  const { theme } = env;
  const color = theme.chart.colors[0] ?? "#ffffff";
  return {
    props: { opacity: theme.motion.opacity(start, end), reveal: tween(start, start + 0.8, 0, 1, "inOut") },
    draw: (c, p, f) => {
      const r = p.reveal!;
      if (r <= 0) return;
      const [x, y] = st.screen(f.t, at[0], at[1]);
      const radius = 70 + 10 * (1 - r);
      c.save();
      c.beginPath();
      c.arc(x, y, radius, 0, Math.PI * 2);
      c.globalAlpha *= 0.18 * r;
      c.fillStyle = color;
      c.fill();
      c.globalAlpha /= 0.18 * r;
      c.beginPath();
      c.arc(x, y, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * r);
      c.lineWidth = 5;
      c.strokeStyle = color;
      c.stroke();
      c.restore();
      theme.marker(c, x, y, Math.min(1, r * 1.5));
    },
  };
}

/** A number parameter (a slider): its value inside [min, max], else the default. */
export const rangeOf = (params: TemplateParams, key: string, min: number, max: number, fallback: number): number => {
  const v = Number((params[key] ?? "").trim().replace(",", "."));
  return (params[key] ?? "").trim() !== "" && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
};

/** Lines of a list parameter. */
const linesOf = (s: string): string[] =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/**
 * The moments given in `times` ("0.4, 2.1"), seconds from the clip start: the narrator names
 * each place or route then (ADR 0086). Null unless there is one for each of `count`; kept in
 * order and inside the clip.
 */
export function givenTimes(params: TemplateParams, count: number, first: number, last: number): number[] | null {
  const given = text(params, "times")
    .split(/[,;\s]+/)
    .filter(Boolean)
    .map(Number);
  if (!count || given.length !== count || given.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(Math.min(last, Math.max(i ? out[i - 1]! + 0.25 : first, given[i]!)));
  return out;
}

const TIMES_PARAM = { key: "times", kind: "text", max: 120 } as const;

/** A view over Europe and the Mediterranean, for maps whose places are not known. */
export const FALLBACK: View = keepInside({ x: 18, y: mercY(46), w: 64 });

// -- historical borders ------------------------------------------------------------------------------

/** The date of a map: what the engine is asked for, and as a decimal year. */
interface MapDate {
  date: string;
  when: number;
}

const mapDate = (s: string): MapDate | null => {
  const date = eventDate(s);
  return date ? { date, when: decimalDate(date)! } : null;
};

/**
 * Historical borders for a view at some dates: the snapshot when it is here (null while it is
 * fetched, and on library cards), and its path for the scene.
 */
function historyFor(env: BuildEnv, view: View, dates: readonly MapDate[]): { borders: Borders | null; path: string } | null {
  if (!dates.length) return null;
  const req = bordersRequest(viewBounds(view), dates.map((d) => d.date));
  return { borders: env.thumbnail ? null : requestBorders(req), path: req.path };
}

/** The label a line gives itself ("Label — lookup"); "" when the line is only a name. */
const ownLabel = (label: string, query: string): string => (label !== query ? label : "");

/** The name a historical state is written with: its own in the project's language, else the user's. */
const nameOf = (s: HistoricState, lang: string, written: string): string => s.display[lang] || written || stateName(s, lang);

/** The fill and outer edge of one state (or present-day country) over the parts a map shows. */
const shapeOf = (level: Level | undefined, key: string, region: Bounds): RegionShape =>
  level && key && !isEmpty(region) ? regionIn(level, [key], region) : { fill: newPath(), outline: newPath() };

const noShape = (): RegionShape => ({ fill: newPath(), outline: newPath() });

/** Draws a lit region; historical ones stay on the land (their coasts are not Natural Earth's). */
function litRegion(c: Ctx2D, theme: Theme, frame: MapFrame, shape: RegionShape, reveal: number, i: number, onLand: boolean): void {
  if (!onLand) return theme.map.region(c, frame, shape.fill, shape.outline, reveal, i);
  c.save();
  frame.clip(c, frame.land);
  theme.map.region(c, frame, shape.fill, shape.outline, reveal, i);
  c.restore();
}

/** A highlighted country or historical state: its name, where the name goes, its shapes. */
interface Lit {
  label: string;
  at: [number, number];
  shapes: Record<"coarse" | "fine", RegionShape>;
  /** A river (ADR 0092): drawn from its source to its mouth as it is revealed. */
  river?: string;
}

/** A lit river grows along its course; the theme's glow and colour stay those of a region. */
function litRiver(c: Ctx2D, theme: Theme, frame: MapFrame, d: MapData | null, ref: string, region: Bounds, reveal: number, i: number): void {
  const level = d?.areaLevel;
  if (!level || reveal <= 0) return;
  const shape = riverIn(level, ref, region, reveal);
  theme.map.region(c, frame, shape.fill, shape.outline, Math.min(1, reveal * 3), i);
}

// -- templates ------------------------------------------------------------------------------------------

export const mapRegion: Template = {
  id: "map_region",
  version: 2,
  category: "maps",
  durationUs: 7_000_000,
  thumbAt: 3.2,
  fullFrame: true,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "caption", kind: "text", max: 60 },
    { key: "regions", kind: "regions", max: 600 },
    { key: "map_date", kind: "text", max: 40 },
    VIEW_PARAM,
  ],
  tall: true,
  build(params: TemplateParams, env: BuildEnv) {
    const { theme, duration: end } = env;
    const d = mapData();
    const lines = linesOf(text(params, "regions")).map(parsePlaceLine);
    // Present-day countries frame the map, and say which area historical borders are needed for.
    // States, islands and other areas with an outline are lit like countries (ADR 0091).
    const modern = lines
      .map(({ label, query }) => {
        const territory = d ? findTerritory(d, query) : null;
        return territory ? { label: label || query, territory } : null;
      })
      .filter((r) => r !== null);
    let frame = emptyBounds();
    for (const r of modern) {
      const b = d && territoryFrame(d, r.territory.ref);
      if (b) frame = union(frame, b);
    }
    let view = isEmpty(frame) ? FALLBACK : fitView(frame, 0.16, 8);
    const date = mapDate(text(params, "map_date"));
    const history = date ? historyFor(env, widened(view, 1.22), [date]) : null;
    const past = history?.borders;
    // With historical borders, the lines name states of that date ("France" in 1812 is the
    // French Empire), and the map frames them.
    const states: { label: string; state: HistoricState }[] = [];
    if (past && date) {
      for (const { label, query } of lines) {
        const state = findState(past, query, date.when, d);
        if (state && !states.some((s) => s.state === state)) states.push({ label: ownLabel(label, query) || nameOf(state, env.lang, query), state });
      }
      const historic = states.reduce((b, s) => {
        const f = countryFrame(past.level, s.state.key);
        return f ? union(b, f) : b;
      }, emptyBounds());
      if (!isEmpty(historic)) view = fitView(historic, 0.16, 8);
    }
    const st = stage(d, pushIn(view, 1.22, end), end, env.lang, past && date ? { borders: past, when: [date.when] } : null, mapViewOf(params));
    const layers: Layer[] = [baseLayer(theme, st, end)];
    const lit: Lit[] =
      past && date
        ? states.map(({ label, state }) => ({
            label,
            at: state.label,
            shapes: {
              coarse: stateShape(past, state.key, date.when, st.bounds.coarse, d?.coarse ?? null),
              fine: stateShape(past, state.key, date.when, st.bounds.fine, d?.coarse ?? null),
            },
          }))
        : modern.map((r) => ({
            label: r.label,
            at: r.territory.at,
            ...(isRiverRef(r.territory.ref) ? { river: r.territory.ref } : {}),
            shapes: {
              coarse: shapeOf((d && territoryLevel(d, r.territory.ref, false)) ?? undefined, r.territory.ref, st.bounds.coarse),
              fine: shapeOf((d && territoryLevel(d, r.territory.ref, true)) ?? undefined, r.territory.ref, st.bounds.fine),
            },
          }));
    const m = theme.motion;
    lit.forEach((r, i) => {
      const start = 0.7 + i * m.stagger * 1.6;
      layers.push(
        tiltedLayer(
          {
            props: { opacity: inOut(start, end, 0.05, m.out, 0, 1, "linear", "in"), reveal: tween(start, start + 1.0, 0, 1, "inOut") },
            draw: (c, p, f) => {
              const frameNow = st.frameAt(f.t);
              if (r.river) return litRiver(c, theme, frameNow, d, r.river, st.bounds[st.level(frameNow.view)], p.reveal!, i);
              litRegion(c, theme, frameNow, r.shapes[st.level(frameNow.view)], p.reveal!, i, !!past);
            },
          },
          st.view,
          0,
          st.tilt,
        ),
      );
    });
    // Names over the regions come after the regions, in the same order.
    lit.forEach((r, i) => {
      const start = 1.3 + i * m.stagger * 1.6;
      const name = fitName(env, r.label, theme.map.regionLabel, 30);
      const line = name.lines[0] ?? "";
      layers.push({
        props: appear(m, start, end),
        draw: (c, _p, f) => {
          const [x, y] = st.screen(f.t, r.at[0], r.at[1]);
          drawText(c, line, x, y + name.px * 0.34, theme.map.regionLabel, name.px, { align: "center" });
        },
      });
    });
    layers.push(...titleLayers(env, text(params, "title"), text(params, "caption"), end));
    layers.push(...datePlate(env, text(params, "map_date"), end));
    return { layers, borders: history ? [history.path] : undefined };
  },
};

/** How the camera of a map of places moves: it shows them all, or flies from one to the next. */
export const PLACES_CAMERA = ["whole", "fly"] as const;

/** Seconds the camera takes at most to fly from one place to the next. */
const FLY = 1.5;

/**
 * When the camera of a fly-over arrives at each place: when the narrator names it (ADR 0086),
 * else spread evenly over the clip, the last one leaving time to pull back to the whole map.
 */
export function flyTimes(spoken: readonly (number | undefined)[], end: number): number[] {
  const n = spoken.length;
  const first = Math.min(1.2, end * 0.15);
  const last = Math.max(first, end - 2.2);
  return spoken.map((w, i) => w ?? (n > 1 ? first + ((last - first) * i) / (n - 1) : first));
}

/**
 * A camera that flies over the places (ADR 0090): from the whole map down to the first place,
 * on from place to place, arriving at each at its time, and back to the whole map at the end.
 */
export function flyOver(whole: View, at: readonly [number, number][], arrive: readonly number[], end: number): Camera {
  const close = (p: [number, number]): View => keepInside({ x: p[0], y: p[1], w: Math.min(whole.w * 0.55, Math.max(7, whole.w * 0.3)) });
  const stops = at.map(close);
  const lastAt = arrive[arrive.length - 1] ?? 0;
  const back = Math.max(lastAt + 0.6, end - FLY);
  return (t) => {
    if (t >= back) return zoomBetween(stops[stops.length - 1]!, whole, easeInOut(clamp01((t - back) / FLY)));
    // The leg under way: towards the first stop whose arrival is still ahead.
    const i = arrive.findIndex((a) => t < a);
    if (i < 0) return stops[stops.length - 1]!;
    const from = i === 0 ? widened(whole, 1.1) : stops[i - 1]!;
    const prev = i === 0 ? 0 : arrive[i - 1]!;
    const dur = Math.min(FLY, Math.max(0.3, (arrive[i]! - prev) * 0.75));
    const u = clamp01((t - (arrive[i]! - dur)) / dur);
    return zoomBetween(from, stops[i]!, easeInOut(u));
  };
}

export const mapPlaces: Template = {
  id: "map_places",
  version: 2,
  category: "maps",
  durationUs: 8_000_000,
  thumbAt: 4.5,
  fullFrame: true,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "places", kind: "places", max: 600 },
    { key: "map_date", kind: "text", max: 40 },
    VIEW_PARAM,
    TIMES_PARAM,
    { key: "camera", kind: "choice", max: 10, options: PLACES_CAMERA },
  ],
  tall: true,
  build(params, env) {
    const { theme, duration: end } = env;
    const d = mapData();
    const lines = linesOf(text(params, "places"));
    // Spoken places come in when the narrator names them; the others one after another.
    const spoken = givenTimes(params, lines.length, 0.4, Math.max(0.4, end - 1.6));
    const found = lines
      .map((line, i) => {
        const { label, query, icon } = parsePlaceLine(line);
        const at = d ? findPlace(d, query) : null;
        return at ? { label, at, icon, when: spoken?.[i] } : null;
      })
      .filter((p) => p !== null);
    const xs = unwrapLongitudes(found.map((p) => p.at[0]));
    found.forEach((p, i) => (p.at = [xs[i]!, p.at[1]]));
    const b = emptyBounds();
    for (const p of found) extend(b, p.at[0], p.at[1]);
    const view = isEmpty(b) ? FALLBACK : fitView(b, 0.2, 7);
    const date = mapDate(text(params, "map_date"));
    const fly = found.length >= 2 && choiceOf(params, "camera", PLACES_CAMERA) === "fly";
    const gap = Math.min(0.6, Math.max(0.25, (end - 3) / Math.max(1, found.length)));
    const arrivals = fly ? flyTimes(found.map((p) => p.when), end) : found.map((p, i) => p.when ?? 0.9 + i * gap);
    const camera = fly ? flyOver(view, found.map((p) => p.at), arrivals, end) : pushIn(view, 1.18, end);
    const history = date ? historyFor(env, widened(view, 1.18), [date]) : null;
    const st = stage(d, camera, end, env.lang, history?.borders && date ? { borders: history.borders, when: [date.when] } : null, mapViewOf(params));
    const layers: Layer[] = [baseLayer(theme, st, end)];
    found.forEach((p, i) => {
      const name = p.label ? fitName(env, p.label, theme.map.placeLabel, 30) : null;
      layers.push(...placeLayer(env, st, p.at, name, arrivals[i]!, end, p.icon));
    });
    layers.push(...titleLayers(env, text(params, "title"), "", end));
    layers.push(...datePlate(env, text(params, "map_date"), end));
    return { layers, borders: history ? [history.path] : undefined };
  },
};

/**
 * Borders at one date change to those of another (ADR 0025): every border cross-fades, and the
 * states of the list keep what they hold at both dates, fill what they gain and let go of what
 * they lose; their names and the date under the title change with them.
 */
export const mapBorders: Template = {
  id: "map_borders",
  version: 1,
  category: "maps",
  durationUs: 9_000_000,
  thumbAt: 2.4,
  fullFrame: true,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "date_before", kind: "text", max: 40 },
    { key: "date_after", kind: "text", max: 40 },
    { key: "regions", kind: "regions", max: 600 },
    VIEW_PARAM,
  ],
  tall: true,
  build(params, env) {
    const { theme, duration: end } = env;
    const m = theme.motion;
    const d = mapData();
    const fromText = text(params, "date_before");
    const toText = text(params, "date_after");
    const dates = [mapDate(fromText), mapDate(toText)];
    const lines = linesOf(text(params, "regions")).map(parsePlaceLine);
    let frame = emptyBounds();
    for (const { query } of lines) {
      const country = d ? findCountry(d, query) : null;
      const at = !country && d ? findPlace(d, query) : null;
      const b = country && d ? countryFrame(d.coarse, country.id) : at ? { x0: at[0] - 4, y0: at[1] - 4, x1: at[0] + 4, y1: at[1] + 4 } : null;
      if (b) frame = union(frame, b);
    }
    let view = isEmpty(frame) ? FALLBACK : fitView(frame, 0.22, 10);
    const [a, b] = dates;
    const history = a && b ? historyFor(env, widened(view, 1.15), [a, b]) : null;
    const past = history?.borders ?? null;
    // When the change happens: after the first borders have been seen, before the end.
    const c0 = Math.max(1.8, end * 0.34);
    const c1 = Math.min(end - 1.2, c0 + Math.max(1.2, end * 0.3));
    const mix = (t: number) => easeInOut(clamp01((t - c0) / Math.max(0.01, c1 - c0)));
    // Each line is a state at the first date and one at the second (the same, or its successor).
    const pairs: { label: [string, string]; state: [HistoricState | null, HistoricState | null] }[] = [];
    if (past && a && b) {
      for (const { label, query } of lines) {
        const before = findState(past, query, a.when, d);
        const after = findState(past, query, b.when, d);
        if (!before && !after) continue;
        pairs.push({
          label: [before ? ownLabel(label, query) || nameOf(before, env.lang, query) : "", after ? ownLabel(label, query) || nameOf(after, env.lang, query) : ""],
          state: [before, after],
        });
      }
      const historic = pairs.reduce((box, p) => {
        for (const s of p.state) {
          const f = s && countryFrame(past.level, s.key);
          if (f) box = union(box, f);
        }
        return box;
      }, emptyBounds());
      if (!isEmpty(historic)) view = fitView(historic, 0.16, 8);
    }
    const st = stage(d, pushIn(view, 1.12, end), end, env.lang, past && a && b ? { borders: past, when: [a.when, b.when], mix } : null, mapViewOf(params));
    const layers: Layer[] = [baseLayer(theme, st, end)];
    if (past) {
      // Shapes of each state at both dates, over the whole area the camera passes over.
      const all = union(st.bounds.coarse, st.bounds.fine);
      const shapes = pairs.map(
        (p) => p.state.map((s, side) => (s ? stateShape(past, s.key, [a!, b!][side]!.when, all, d?.coarse ?? null) : noShape())) as [RegionShape, RegionShape],
      );
      // Outside a shape: the shape cut out of a box far wider than any map.
      const outside = (shape: RegionShape): Path2D => {
        const path = newPath();
        path.addPath(shape.fill);
        path.rect(-2000, -1000, 4000, 2000);
        return path;
      };
      const empty = newPath();
      pairs.forEach((_, i) => {
        const [before, after] = shapes[i]!;
        const notBefore = outside(before);
        const notAfter = outside(after);
        const start = 0.6 + i * m.stagger * 1.6;
        const clipped = (c: Ctx2D, frameNow: MapFrame, clip: Path2D | null, draw: () => void) => {
          c.save();
          frameNow.clip(c, frameNow.land);
          if (clip) frameNow.clip(c, clip);
          draw();
          c.restore();
        };
        layers.push(tiltedLayer({
          props: { opacity: inOut(start, end, 0.05, m.out, 0, 1, "linear", "in"), reveal: tween(start, start + 1.0, 0, 1, "inOut") },
          draw: (c, p, f) => {
            const frameNow = st.frameAt(f.t);
            const u = mix(f.t);
            const reveal = p.reveal!;
            if (u <= 0) return litRegion(c, theme, frameNow, before, reveal, i, true);
            if (u >= 1) return litRegion(c, theme, frameNow, after, reveal, i, true);
            // Kept: the land held at both dates stays lit.
            clipped(c, frameNow, before.fill, () => theme.map.region(c, frameNow, after.fill, empty, reveal, i));
            // Gained: comes in; lost: goes out.
            clipped(c, frameNow, notBefore, () => theme.map.region(c, frameNow, after.fill, empty, reveal * u, i));
            clipped(c, frameNow, notAfter, () => theme.map.region(c, frameNow, before.fill, empty, reveal * (1 - u), i));
            // The edge moves from the old line to the new one.
            clipped(c, frameNow, null, () => theme.map.region(c, frameNow, empty, before.outline, reveal * (1 - u), i));
            clipped(c, frameNow, null, () => theme.map.region(c, frameNow, empty, after.outline, reveal * u, i));
          },
        }, st.view, 0, st.tilt));
      });
      // Names: those of the first date go out with the change, those of the second come in.
      pairs.forEach((p, i) => {
        const start = 1.2 + i * m.stagger * 1.6;
        p.state.forEach((s, side) => {
          const label = p.label[side];
          if (!s || !label) return;
          const name = fitName(env, label, theme.map.regionLabel, 30);
          const line = name.lines[0] ?? "";
          layers.push({
            props: side === 0 ? appear(m, start, c0 + (c1 - c0) * 0.5) : appear(m, c0 + (c1 - c0) * 0.5, end),
            draw: (c, _p, f) => {
              const [x, y] = st.screen(f.t, s.label[0], s.label[1]);
              drawText(c, line, x, y + name.px * 0.34, theme.map.regionLabel, name.px, { align: "center" });
            },
          });
        });
      });
    }
    layers.push(...titleLayers(env, text(params, "title"), "", end));
    layers.push(...datePlate(env, fromText, end, toText ? { text: toText, t0: c0, t1: c1 } : undefined));
    return { layers, borders: history ? [history.path] : undefined };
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
    { key: "highlight", kind: "choice", max: 10, options: ZOOM_HIGHLIGHT },
    { key: "tilt", kind: "range", max: 3, range: [0, 100] },
  ],
  tall: true,
  build(params, env) {
    const { theme, ctx, duration: end } = env;
    const d = mapData();
    const { query } = parsePlaceLine(text(params, "target"));
    const highlight = choiceOf(params, "highlight", ZOOM_HIGHLIGHT);
    // An outline needs a territory with one; a place without it is shown in a circle.
    const territory = highlight === "outline" && d ? findTerritory(d, query) : null;
    const at = territory?.at ?? (d ? findPlace(d, query) : null);
    const target = at ?? [FALLBACK.x, FALLBACK.y];
    const frame = territory && d ? territoryFrame(d, territory.ref) : null;
    const close = frame ? keepInside(fitView(frame, 0.25, 7)) : keepInside({ x: target[0], y: target[1], w: 7 });
    const tilt = rangeOf(params, "tilt", 0, 100, 0);
    const world = keepInside({ x: target[0] * 0.6, y: mercY(28), w: 300 });
    const fly0 = 0.5;
    const fly1 = Math.max(fly0 + 1.5, Math.min(end - 2, 4.4));
    const camera: Camera = (t) => {
      if (t <= fly0) return world;
      if (t < fly1) return zoomBetween(world, close, easeInOut((t - fly0) / (fly1 - fly0)));
      return widened(close, 1 - 0.06 * clamp01((t - fly1) / Math.max(0.1, end - fly1)));
    };
    const st = stage(d, camera, end, env.lang, null, tilt > 0 ? "tilt" : "flat", tiltZoomOf(tilt));
    const layers: Layer[] = [baseLayer(theme, st, end)];
    const label = text(params, "label");
    const caption = text(params, "caption");
    if (at) {
      const name = label ? fitName(env, label, theme.map.placeLabel, 40) : null;
      const m = theme.motion;
      const start = fly1 - 0.3;
      if (territory && d) {
        const shapes = {
          coarse: shapeOf(territoryLevel(d, territory.ref, false) ?? undefined, territory.ref, st.bounds.coarse),
          fine: shapeOf(territoryLevel(d, territory.ref, true) ?? undefined, territory.ref, st.bounds.fine),
        };
        layers.push(
          tiltedLayer(
            {
              props: {
                opacity: inOut(start, end, 0.05, m.out, 0, 1, "linear", "in"),
                // A river takes longer: it is drawn from its source to its mouth (ADR 0092).
                reveal: tween(start, start + (isRiverRef(territory.ref) ? 2.2 : 1.0), 0, 1, "inOut"),
              },
              draw: (c, p, f) => {
                const frameNow = st.frameAt(f.t);
                if (isRiverRef(territory.ref)) return litRiver(c, theme, frameNow, d, territory.ref, st.bounds[st.level(frameNow.view)], p.reveal!, 0);
                theme.map.region(c, frameNow, shapes[st.level(frameNow.view)].fill, shapes[st.level(frameNow.view)].outline, p.reveal!, 0);
              },
            },
            st.view,
            0,
            st.tilt,
          ),
        );
        layers.push(...placeLayer(env, st, at, name, start + 0.4, end, undefined, false));
      } else if (highlight !== "point") {
        layers.push(circleLayer(env, st, at, start, end));
        layers.push(...placeLayer(env, st, at, name, start + 0.2, end, undefined, false));
      } else {
        layers.push(...placeLayer(env, st, at, name, start, end));
      }
      if (caption) {
        // The caption keeps its own case under the name.
        const style = { ...theme.map.placeLabel, uppercase: false };
        const px = Math.min(26, (name?.px ?? 40) * 0.65);
        const w = measure(ctx, caption, style, px);
        const nameW = name?.widths[0] ?? 0;
        layers.push({
          props: appear(theme.motion, fly1 + theme.motion.stagger, end),
          draw: (c, _p, f) => {
            const [x, y] = st.screen(f.t, at[0], at[1]);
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

/** A choice parameter: its value when it is one of `options`, else the first (the default). */
export const choiceOf = (params: TemplateParams, key: string, options: readonly string[]): string => {
  const v = (params[key] ?? "").trim();
  return options.includes(v) ? v : options[0]!;
};

export const ROUTE_CAMERA = ["whole", "follow"] as const;
export const ROUTE_ORDER = ["sequence", "together"] as const;
/** What leads a route: the theme's arrowhead, or a unit sign of the era (routes by sea: a fleet). */
export const ROUTE_UNIT = ["arrow", "infantry", "cavalry", "artillery", "air"] as const;

/** Design px across a unit sign at the head of a route. */
const UNIT_SIZE = 132;

/**
 * The colour of a route whose head is a unit: the first name is our side, the second theirs,
 * the rest take the chart colours after them.
 */
export const unitColor = (theme: Theme, color: number): string =>
  color < 2 ? theme.army.sides[color === 0 ? 0 : 1] : theme.chart.colors[color % theme.chart.colors.length]!;

/** Drawing eases in and out: smoothstep. */
const drawEase = (u: number): number => u * u * (3 - 2 * u);

/** The first time 0..1 at which a rising `ease` reaches `s` (bisection). */
function easeInverse(s: number, ease: (u: number) => number = drawEase): number {
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    if (ease(mid) < s) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** When a route is drawn: from `start`, for `dur` seconds. */
interface DrawWindow {
  start: number;
  dur: number;
}

/**
 * Windows in which routes are drawn between t0 and t1: all at once, or one after another with
 * a short pause, each for a time that grows with its length (a short one is not rushed).
 */
export function routeWindows(lengths: readonly number[], t0: number, t1: number, together: boolean): DrawWindow[] {
  const n = lengths.length;
  if (!n) return [];
  if (together || n === 1) return lengths.map(() => ({ start: t0, dur: t1 - t0 }));
  const gap = 0.35;
  const avail = Math.max(0.6 * n, t1 - t0 - gap * (n - 1));
  const mean = lengths.reduce((a, b) => a + b, 0) / n;
  const weights = lengths.map((l) => l + mean * 0.35);
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const out: DrawWindow[] = [];
  let at = t0;
  for (const w of weights) {
    const dur = (avail * w) / sum;
    out.push({ start: at, dur });
    at += dur + gap;
  }
  return out;
}

/**
 * Windows of routes that start when the narrator names them (ADR 0086): each is drawn until the
 * next one starts (a short pause before it), the last one until t1; never shorter than 0.6 s.
 */
export function spokenWindows(lengths: readonly number[], starts: readonly number[], t1: number): DrawWindow[] {
  const gap = 0.2;
  return lengths.map((_, i) => {
    const start = starts[i]!;
    const until = i + 1 < starts.length ? starts[i + 1]! - gap : t1;
    return { start, dur: Math.max(0.6, until - start) };
  });
}

/**
 * One or more routes across a map (ADR 0026): each line of the list is a route through its
 * stops, drawn as the theme's route; named stops are marked as the head reaches them. The
 * camera shows the whole way, or follows the head and pulls back to the whole way at the end.
 */
export const mapRoute: Template = {
  id: "map_route",
  version: 1,
  category: "maps",
  durationUs: 10_000_000,
  thumbAt: 7.5,
  fullFrame: true,
  params: [
    { key: "title", kind: "text", max: 80 },
    { key: "caption", kind: "text", max: 60 },
    { key: "routes", kind: "routes", max: 1200 },
    { key: "camera", kind: "choice", max: 20, options: ROUTE_CAMERA },
    { key: "order", kind: "choice", max: 20, options: ROUTE_ORDER },
    { key: "map_date", kind: "text", max: 40 },
    { key: "unit", kind: "choice", max: 20, options: ROUTE_UNIT },
    { key: "era", kind: "choice", max: 20, options: ERA_CHOICE },
    VIEW_PARAM,
    TIMES_PARAM,
  ],
  tall: true,
  build(params, env) {
    const { theme, duration: end } = env;
    const m = theme.motion;
    const d = mapData();
    const lines = parseRoutes(text(params, "routes"));
    const unit = choiceOf(params, "unit", ROUTE_UNIT);
    const units = unit !== "arrow";
    const era = resolveEra(choiceOf(params, "era", ERA_CHOICE), [text(params, "map_date"), text(params, "caption"), text(params, "title")]);
    // Units move in the theme's gait; arrows are drawn smoothly.
    const ease = units ? (u: number) => theme.army.travel(u) : drawEase;
    const follow = choiceOf(params, "camera", ROUTE_CAMERA) === "follow";
    const together = choiceOf(params, "order", ROUTE_ORDER) === "together";
    // Stops either side of the 180th meridian stay together.
    const xs = d ? lines.flatMap((l) => l.stops.flatMap((s) => findPlace(d, s.query)?.[0] ?? [])) : [];
    const moved = unwrapLongitudes(xs);
    const shiftOf = new Map(xs.map((x, i) => [x, moved[i]! - x]));
    const routes: RouteShape[] = d ? routeShapes(d, lines, d.coarse, (x) => x + (shiftOf.get(x) ?? 0)) : [];
    const box = routesBounds(routes);
    // Room above for the title and below for the legend, which sit in the corners.
    const tall = box.y1 - box.y0;
    const whole = isEmpty(box) ? FALLBACK : fitView({ ...box, y0: box.y0 - tall * 0.2, y1: box.y1 + tall * 0.12 }, 0.13, 6);

    const t0 = 1.0;
    // The whole way stays on screen a while after it is drawn (and after the camera pulls back).
    const t1 = Math.max(t0 + 1.5, end - (follow ? 2.8 : 2.0));
    // Routes the narrator names start then (only when every line became a route).
    const spoken = routes.length === lines.length ? givenTimes(params, routes.length, 0.3, t1 - 0.6) : null;
    const windows = spoken ? spokenWindows(routes.map(routeLength), spoken, t1) : routeWindows(routes.map(routeLength), t0, t1, together);
    const progress = (i: number, t: number) => clamp01((t - windows[i]!.start) / Math.max(0.01, windows[i]!.dur));
    const shareAt = (i: number, t: number) => ease(progress(i, t));
    const timeAt = (i: number, share: number) => windows[i]!.start + windows[i]!.dur * easeInverse(share, ease);

    let camera: Camera = pushIn(whole, 1.15, end);
    if (follow && routes.length) {
      const near = Math.min(whole.w, Math.max(4, whole.w * 0.5));
      // What the camera keeps in frame: the heads being drawn; between two routes, a point
      // going from the end of one to the start of the next.
      const focus = (t: number): View => {
        const b = emptyBounds();
        if (together) for (let i = 0; i < routes.length; i++) extend(b, ...pointAt(routes[i]!, shareAt(i, t)));
        else {
          let i = 0;
          while (i + 1 < routes.length && t >= windows[i + 1]!.start) i++;
          const w = windows[i]!;
          const done = w.start + w.dur;
          if (t > done && i + 1 < routes.length) {
            const u = easeInOut(clamp01((t - done) / Math.max(0.01, windows[i + 1]!.start - done)));
            const a = pointAt(routes[i]!, 1);
            const c = pointAt(routes[i + 1]!, 0);
            extend(b, a[0] + (c[0] - a[0]) * u, a[1] + (c[1] - a[1]) * u);
          } else extend(b, ...pointAt(routes[i]!, shareAt(i, t)));
        }
        return fitView(b, 0.22, near);
      };
      // The camera keeps the head in the middle and rounds the corners: the mean of where the
      // head is over 0.8 s around now.
      const trail = (t: number): View => {
        let x = 0;
        let y = 0;
        let lw = 0;
        const n = 9;
        for (let k = 0; k < n; k++) {
          const v = focus(t + 0.4 - (0.8 * k) / (n - 1));
          x += v.x;
          y += v.y;
          lw += Math.log(v.w);
        }
        return keepInside({ x: x / n, y: y / n, w: Math.exp(lw / n) });
      };
      const settled = trail(t1 - 0.4);
      camera = (t) => (t <= t1 - 0.4 ? trail(t) : zoomBetween(settled, whole, easeInOut(clamp01((t - t1 + 0.4) / 2))));
    }

    const date = mapDate(text(params, "map_date"));
    const history = date ? historyFor(env, widened(whole, 1.2), [date]) : null;
    const st = stage(d, camera, end, env.lang, history?.borders && date ? { borders: history.borders, when: [date.when] } : null, mapViewOf(params));
    const layers: Layer[] = [baseLayer(theme, st, end)];

    const styleOf = (r: RouteShape) => (units ? { color: unitColor(theme, r.color), bare: true } : undefined);
    routes.forEach((r, i) => {
      const w = windows[i]!;
      layers.push({
        // `share` is not read by the drawing: it tells the sound when the line is drawn (ADR 0030).
        props: { opacity: inOut(w.start, end, 0.05, m.out, 0, 1, "linear", "in"), share: tween(w.start, w.start + w.dur, 0, 1, "linear") },
        draw: (c, _p, f) => {
          const view = st.frameAt(f.t).view;
          theme.map.route(
            c,
            r.pts.map((p) => st.point(view, p[0], p[1])),
            shareAt(i, f.t),
            r.color,
            styleOf(r),
          );
        },
      });
    });
    // Unit signs at the heads, over every line; a route by sea is led by a fleet.
    if (units)
      routes.forEach((r, i) => {
        const w = windows[i]!;
        const sil = silhouette(r.bySea ? "fleet" : (unit as Arm), era);
        layers.push({
          props: { opacity: inOut(w.start, end, 0.2, m.out, 0, 1, "out", "in") },
          draw: (c, _p, f) => {
            const view = st.frameAt(f.t).view;
            const pts = r.pts.map((p) => st.point(view, p[0], p[1]));
            const share = shareAt(i, f.t);
            // The way it faces: along the line just behind the head (the whole first stretch at the start).
            const head = pathHead(polylineShare(pts, Math.max(share, 0.02)).path);
            if (!head) return;
            const u = progress(i, f.t);
            theme.army.unit(c, sil, head.x, head.y, UNIT_SIZE, {
              color: unitColor(theme, r.color),
              enemy: r.color === 1,
              flip: head.dx < 0,
              t: f.t,
              seed: i + 1,
              lift: theme.army.lift(u),
            });
          },
        });
      });
    // Named stops are marked as the head reaches them; a place on several routes, once.
    const marked: [number, number][] = [];
    routes.forEach((r, i) => {
      const total = routeLength(r) || 1;
      for (const s of r.stops) {
        if (!s.label || marked.some((p) => Math.hypot(p[0] - s.at[0], p[1] - s.at[1]) < 1e-3)) continue;
        marked.push(s.at);
        const when = Math.max(0.5, timeAt(i, r.lengths[s.index]! / total) - 0.1);
        layers.push(...placeLayer(env, st, s.at, fitName(env, s.label, theme.map.placeLabel, 28), when, end));
      }
    });
    layers.push(...titleLayers(env, text(params, "title"), text(params, "caption"), end));
    layers.push(...datePlate(env, text(params, "map_date"), end));
    const keys: LegendRow[] = [];
    routes.forEach((r, i) => {
      if (r.name && !keys.some((k) => k.color === r.color)) keys.push({ name: r.name, color: r.color, start: windows[i]!.start });
    });
    layers.push(...legendLayers(env, keys, end, units));
    return { layers, borders: history ? [history.path] : undefined };
  },
};

/** A row of a map's legend: a name, its colour (`chart.colors` index or side) and when it comes in. */
export interface LegendRow {
  name: string;
  color: number;
  start: number;
}

/**
 * The legend of a map in the bottom left corner: the theme's route as a key, the name. With
 * `units`, the colours are those of the sides (ours, the enemy, then the chart colours).
 */
export function legendLayers(env: BuildEnv, keys: readonly LegendRow[], end: number, units: boolean): Layer[] {
  const { theme, ctx, lang } = env;
  const m = theme.motion;
  const rows = keys.map((k) => ({ ...k, name: fitText(ctx, k.name, theme.text.caption, lang, 560, 1, 28, 18) }));
  if (!rows.length) return [];
  const rowH = 50;
  const x = 112;
  const keyW = 72;
  const bottom = Math.min(DESIGN_H - 92, safeBottom());
  const top = bottom - rows.length * rowH;
  const width = keyW + 24 + Math.max(...rows.map((r) => r.name.widths[0] ?? 0));
  const layers: Layer[] = [
    {
      props: { reveal: inOut(Math.max(0.3, rows[0]!.start - 0.3), end, 0.8, m.out, 0, 1, "out", "in") },
      draw: (c, p) => theme.plate(c, { x: x - 30, y: top - 6, w: width + 60, h: rows.length * rowH + 12 }, p.reveal!),
    },
  ];
  rows.forEach((row, k) => {
    const y = top + rowH * (k + 0.5) + 3;
    layers.push({
      props: { opacity: m.opacity(row.start, end), reveal: tween(row.start, row.start + 0.6, 0, 1, "out") },
      draw: (c, p) =>
        theme.map.route(
          c,
          [
            [x, y],
            [x + keyW, y],
          ],
          p.reveal!,
          row.color,
          units ? { color: unitColor(theme, row.color) } : undefined,
        ),
    });
    layers.push({
      props: appear(m, row.start + 0.15, end),
      draw: (c) => drawText(c, row.name.lines[0] ?? "", x + keyW + 24, y + row.name.px * 0.35, theme.text.caption, row.name.px),
    });
  });
  return layers;
}
