// Routes on animated maps (ADR 0026): what a route line says, the smooth curve through its
// stops and the way round the land for legs that go by sea. Pure arithmetic in map units (see
// geo.ts), so the preview and the baked frames match and tests run without a canvas.

import { findPlace, parsePlaceLine, ringPoints, type Level, type MapData } from "./data";
import { emptyBounds, extend, mercY, overlaps, type Bounds } from "./geo";

/** At most this many routes in one template. */
export const MAX_ROUTES = 5;

/** A stop of a route as written: what the map writes, what is looked up, how it is reached. */
export interface StopLine {
  label: string;
  query: string;
  /** The leg that leads to this stop goes by sea (round the land). */
  sea: boolean;
}

export interface RouteLine {
  /** The name of the route ("The Grande Armée"); routes of one name share a colour. */
  name: string;
  stops: StopLine[];
}

/** Separators between stops: > or → by land, ~ or ≈ by sea. */
const SEPARATOR = /\s*(->|→|~>|>|~|≈)\s*/u;

/**
 * Routes of a list, one a line: "Name: Stop > Stop ~ Stop". Each stop is a place line ("City",
 * "Label — city", "Label — lat, lon"); a stop given only by coordinates bends the route there
 * and is neither marked nor named.
 */
export function parseRoutes(s: string): RouteLine[] {
  const out: RouteLine[] = [];
  for (const raw of s.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    let name = "";
    let body = line;
    const colon = line.indexOf(":");
    if (colon >= 0 && !SEPARATOR.test(line.slice(0, colon))) {
      name = line.slice(0, colon).trim();
      body = line.slice(colon + 1).trim();
    }
    const parts = body.split(SEPARATOR);
    const stops: StopLine[] = [];
    for (let i = 0; i < parts.length; i += 2) {
      const text = parts[i]!.trim();
      if (!text) continue;
      const sep = i > 0 ? parts[i - 1]! : "";
      stops.push({ ...parsePlaceLine(text), sea: /[~≈]/u.test(sep) });
    }
    if (stops.length) out.push({ name, stops });
  }
  return out.slice(0, MAX_ROUTES);
}

/** The stops of a route list that cannot be found on the map: the inspector names them. */
export function unknownStops(d: MapData, s: string): string[] {
  const unknown: string[] = [];
  for (const r of parseRoutes(s)) for (const st of r.stops) if (!findPlace(d, st.query) && !unknown.includes(st.query)) unknown.push(st.query);
  return unknown;
}

// -- the curve ----------------------------------------------------------------------------------------

export type Pt = [number, number];

const dist = (a: Pt, b: Pt): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/**
 * A centripetal Catmull–Rom curve through points (it never loops or overshoots between close
 * points), sampled about every `step` map units; every given point is on it. Also returns where
 * each given point lies among the samples.
 */
export function smoothCurve(pts: readonly Pt[], step: number): { pts: Pt[]; at: number[] } {
  if (pts.length < 2) return { pts: pts.map((p) => [p[0], p[1]]), at: pts.map(() => 0) };
  const out: Pt[] = [[pts[0]![0], pts[0]![1]]];
  const at = [0];
  for (let i = 0; i < pts.length - 1; i++) {
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    // Ends are mirrored, so the curve leaves the first point and reaches the last one straight.
    const p0 = pts[i - 1] ?? [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
    const p3 = pts[i + 2] ?? [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];
    const t0 = 0;
    const t1 = t0 + Math.max(1e-6, Math.sqrt(dist(p0, p1)));
    const t2 = t1 + Math.max(1e-6, Math.sqrt(dist(p1, p2)));
    const t3 = t2 + Math.max(1e-6, Math.sqrt(dist(p2, p3)));
    const n = Math.max(2, Math.min(200, Math.ceil(dist(p1, p2) / step)));
    for (let j = 1; j <= n; j++) {
      const t = t1 + ((t2 - t1) * j) / n;
      const lerp = (a: Pt, b: Pt, ta: number, tb: number): Pt => {
        const u = (t - ta) / (tb - ta);
        return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      };
      const a1 = lerp(p0, p1, t0, t1);
      const a2 = lerp(p1, p2, t1, t2);
      const a3 = lerp(p2, p3, t2, t3);
      const b1 = lerp(a1, a2, t0, t2);
      const b2 = lerp(a2, a3, t1, t3);
      out.push(j === n ? [p2[0], p2[1]] : lerp(b1, b2, t1, t2));
    }
    at.push(out.length - 1);
  }
  return { pts: out, at };
}

/**
 * A point that bows a leg from `a` to `b` to the left of the way it goes (northwards for a
 * route going east), `bow` its share of the leg's length: two stops are joined by an arc, not
 * a ruler line.
 */
export function bowed(a: Pt, b: Pt, bow = 0.12): Pt {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return [(a[0] + b[0]) / 2 + dy * bow, (a[1] + b[1]) / 2 - dx * bow];
}

// -- by sea -------------------------------------------------------------------------------------------

/** Land on a grid of cells over a box: 2 is land, 1 is the sea along the coast, 0 open sea. */
export interface LandGrid {
  x0: number;
  y0: number;
  cell: number;
  w: number;
  h: number;
  cells: Uint8Array;
}

/** Rasterises the land of a level over a box (even–odd scanlines over the country rings). */
export function landGrid(level: Level, box: Bounds, cell: number): LandGrid {
  const w = Math.max(1, Math.ceil((box.x1 - box.x0) / cell));
  const h = Math.max(1, Math.ceil((box.y1 - box.y0) / cell));
  const cells = new Uint8Array(w * h);
  const rings: number[][] = [];
  for (const country of level.countries.values()) {
    if (!overlaps(country.bounds, box)) continue;
    for (const p of country.polygons) if (overlaps(p.bounds, box)) for (const r of p.rings) rings.push(ringPoints(level, r));
  }
  const xs: number[] = [];
  for (let row = 0; row < h; row++) {
    const y = box.y0 + (row + 0.5) * cell;
    xs.length = 0;
    for (const pts of rings) {
      const n = pts.length / 2;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = pts[i * 2 + 1]!;
        const yj = pts[j * 2 + 1]!;
        if (yi > y !== yj > y) {
          const xi = pts[i * 2]!;
          const xj = pts[j * 2]!;
          xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
        }
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil((xs[k]! - box.x0) / cell - 0.5));
      const c1 = Math.min(w - 1, Math.floor((xs[k + 1]! - box.x0) / cell - 0.5));
      for (let c = c0; c <= c1; c++) cells[row * w + c] = 2;
    }
  }
  // The sea along the coast: one cell round the land.
  for (let row = 0; row < h; row++)
    for (let c = 0; c < w; c++) {
      if (cells[row * w + c]) continue;
      for (let dy = -1; dy <= 1 && !cells[row * w + c]; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const r2 = row + dy;
          const c2 = c + dx;
          if (r2 >= 0 && r2 < h && c2 >= 0 && c2 < w && cells[r2 * w + c2] === 2) {
            cells[row * w + c] = 1;
            break;
          }
        }
    }
  return { x0: box.x0, y0: box.y0, cell, w, h, cells };
}

/** What a step onto a cell costs: open sea is cheapest; land is crossed only when it must be. */
const COST = [1, 4, 40];

const cellOf = (g: LandGrid, p: Pt): [number, number] => [
  Math.max(0, Math.min(g.w - 1, Math.floor((p[0] - g.x0) / g.cell))),
  Math.max(0, Math.min(g.h - 1, Math.floor((p[1] - g.y0) / g.cell))),
];

/** Whether a straight leg keeps off the land (it may leave and reach a port on the coast). */
function clearLine(g: LandGrid, a: Pt, b: Pt): boolean {
  const n = Math.ceil(dist(a, b) / (g.cell * 0.5));
  for (let i = 0; i <= n; i++) {
    const u = i / Math.max(1, n);
    if (u < 0.04 || u > 0.96) continue;
    const [c, r] = cellOf(g, [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
    if (g.cells[r * g.w + c] === 2) return false;
  }
  return true;
}

/** A small binary heap of cell indices by priority. */
class Heap {
  private items: number[] = [];
  private prio: number[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: number, p: number): void {
    const items = this.items;
    const prio = this.prio;
    let i = items.length;
    items.push(item);
    prio.push(p);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (prio[parent]! <= p) break;
      items[i] = items[parent]!;
      prio[i] = prio[parent]!;
      i = parent;
    }
    items[i] = item;
    prio[i] = p;
  }
  pop(): number {
    const items = this.items;
    const prio = this.prio;
    const top = items[0]!;
    const lastItem = items.pop()!;
    const lastPrio = prio.pop()!;
    const n = items.length;
    if (n) {
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        let mp = lastPrio;
        if (l < n && prio[l]! < mp) {
          m = l;
          mp = prio[l]!;
        }
        if (r < n && prio[r]! < mp) m = r;
        if (m === i) break;
        items[i] = items[m]!;
        prio[i] = prio[m]!;
        i = m;
      }
      items[i] = lastItem;
      prio[i] = lastPrio;
    }
    return top;
  }
}

/** Douglas–Peucker: drops points closer than `tol` to the line between those kept. */
function simplify(pts: readonly Pt[], tol: number): Pt[] {
  if (pts.length < 3) return [...pts];
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    const a = pts[i0]!;
    const b = pts[i1]!;
    const len = dist(a, b) || 1e-9;
    let worst = -1;
    let at = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const p = pts[i]!;
      const d = Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tol) {
      keep[at] = 1;
      stack.push([i0, at], [at, i1]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * The way by sea from `a` to `b` round the land of a level: the points to pass between them
 * (none when the straight way is clear). A grid over the two places and a good margin round
 * them is searched (A*); a port inland of the coarse coast, or a strait too narrow for the
 * grid, is crossed over the least land there is.
 */
export function seaWay(level: Level, a: Pt, b: Pt): Pt[] {
  const span = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
  if (span < 1e-6) return [];
  const pad = Math.max(3, span * 0.6);
  const box: Bounds = {
    x0: Math.min(a[0], b[0]) - pad,
    x1: Math.max(a[0], b[0]) + pad,
    y0: Math.max(mercY(84), Math.min(a[1], b[1]) - pad),
    y1: Math.min(mercY(-70), Math.max(a[1], b[1]) + pad),
  };
  const cell = Math.max(0.05, Math.max(box.x1 - box.x0, box.y1 - box.y0) / 160);
  const g = landGrid(level, box, cell);
  if (clearLine(g, a, b)) return [];
  const [sc, sr] = cellOf(g, a);
  const [ec, er] = cellOf(g, b);
  const start = sr * g.w + sc;
  const goal = er * g.w + ec;
  const cost = new Float64Array(g.w * g.h).fill(Infinity);
  const from = new Int32Array(g.w * g.h).fill(-1);
  const heap = new Heap();
  cost[start] = 0;
  heap.push(start, 0);
  const h = (i: number) => Math.hypot((i % g.w) - ec, Math.floor(i / g.w) - er);
  while (heap.size) {
    const i = heap.pop();
    if (i === goal) break;
    const c = i % g.w;
    const r = (i - c) / g.w;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const c2 = c + dx;
        const r2 = r + dy;
        if (c2 < 0 || r2 < 0 || c2 >= g.w || r2 >= g.h) continue;
        const j = r2 * g.w + c2;
        const next = cost[i]! + (dx && dy ? Math.SQRT2 : 1) * COST[g.cells[j]!]!;
        if (next < cost[j]!) {
          cost[j] = next;
          from[j] = i;
          heap.push(j, next + h(j));
        }
      }
  }
  if (from[goal] === -1) return [];
  const cells: Pt[] = [];
  for (let i = goal; i !== -1; i = from[i]!) cells.push([g.x0 + ((i % g.w) + 0.5) * cell, g.y0 + (Math.floor(i / g.w) + 0.5) * cell]);
  cells.reverse();
  cells[0] = [a[0], a[1]];
  cells[cells.length - 1] = [b[0], b[1]];
  return simplify(cells, cell * 1.2).slice(1, -1);
}

// -- whole routes -----------------------------------------------------------------------------------

/** A stop on the map: where, what is written there ("" for a bend), where on the curve. */
export interface RouteStop {
  at: Pt;
  label: string;
  /** Index of the stop among the curve's points. */
  index: number;
}

export interface RouteShape {
  name: string;
  /** The curve, densely sampled, in map units. */
  pts: Pt[];
  /** Length of the curve up to each point. */
  lengths: number[];
  stops: RouteStop[];
  /** Its colour among the theme's colours: routes of one name share one. */
  color: number;
  /** Every leg goes by sea (a fleet, when units are shown). */
  bySea: boolean;
}

export const routeLength = (r: RouteShape): number => r.lengths[r.lengths.length - 1] ?? 0;

/**
 * The curves of routes: stops found on the map, sea legs round the land of `level`, every leg
 * joined smoothly; two stops alone are joined by a gentle arc. Stops that are not found are
 * left out; a route with fewer than two stops is dropped. `shift` moves longitudes (places
 * either side of the 180th meridian are kept together by the caller).
 */
export function routeShapes(d: MapData, lines: readonly RouteLine[], level: Level | null, shift: (x: number) => number = (x) => x): RouteShape[] {
  const colors = new Map<string, number>();
  let nextColor = 0;
  const out: RouteShape[] = [];
  for (const line of lines) {
    const stops = line.stops
      .map((s) => {
        const at = findPlace(d, s.query);
        return at ? { at: [shift(at[0]), at[1]] as Pt, label: s.label, sea: s.sea } : null;
      })
      .filter((s) => s !== null);
    if (stops.length < 2) continue;
    // Every point the curve goes through, and which of them are the stops.
    const through: Pt[] = [stops[0]!.at];
    const stopAt = [0];
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1]!.at;
      const b = stops[i]!.at;
      if (stops[i]!.sea && level) through.push(...seaWay(level, a, b));
      through.push(b);
      stopAt.push(through.length - 1);
    }
    if (through.length === 2) {
      through.splice(1, 0, bowed(through[0]!, through[1]!));
      stopAt[1] = 2;
    }
    let total = 0;
    for (let i = 1; i < through.length; i++) total += dist(through[i - 1]!, through[i]!);
    const curve = smoothCurve(through, Math.max(0.005, total / 400));
    const lengths = [0];
    for (let i = 1; i < curve.pts.length; i++) lengths.push(lengths[i - 1]! + dist(curve.pts[i - 1]!, curve.pts[i]!));
    const key = line.name.trim().toLowerCase();
    let color = key ? colors.get(key) : undefined;
    if (color === undefined) {
      color = nextColor++;
      if (key) colors.set(key, color);
    }
    out.push({
      name: line.name,
      pts: curve.pts,
      lengths,
      stops: stops.map((s, i) => ({ at: s.at, label: s.label, index: curve.at[stopAt[i]!]! })),
      color,
      bySea: stops.slice(1).every((s) => s.sea),
    });
  }
  return out;
}

/** A box round every point of the routes. */
export function routesBounds(routes: readonly RouteShape[]): Bounds {
  const b = emptyBounds();
  for (const r of routes) for (const p of r.pts) extend(b, p[0], p[1]);
  return b;
}

/** The point at `share` 0..1 of a route's length. */
export function pointAt(r: RouteShape, share: number): Pt {
  const total = routeLength(r);
  const s = Math.max(0, Math.min(1, share)) * total;
  let lo = 0;
  let hi = r.lengths.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (r.lengths[mid]! < s) lo = mid;
    else hi = mid;
  }
  const l0 = r.lengths[lo]!;
  const l1 = r.lengths[hi]!;
  const u = l1 > l0 ? (s - l0) / (l1 - l0) : 0;
  const a = r.pts[lo]!;
  const b = r.pts[hi]!;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
}
