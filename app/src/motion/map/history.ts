// Historical borders of maps (ADR 0025). A map with a date asks for a border snapshot of its
// area (OpenHistoricalMap, CC0) through the engine's maps.borders job; the engine keeps it in
// the project (maps/borders_*.json), so a map is fetched once and renders the same way after.
// Until a snapshot has arrived a map shows present-day borders; when it arrives the scenes are
// built again. Land and coasts always come from Natural Earth: historical borders are drawn
// over that land, never along the coast.

import { decimalDate, type BordersSnapshot } from "../../web/pipeline/borders";
import {
  arcIndex,
  copiesFor,
  findPlace,
  insideRings,
  newPath,
  normName,
  onLand,
  parsePlaceLine,
  regionIn,
  ringPoints,
  traceArc,
  type RegionShape,
  type Country,
  type Level,
  type MapData,
  type Polygon,
} from "./data";
import { emptyBounds, extend, latOf, mercY, overlaps, shifted, union, type Bounds } from "./geo";

export type { BordersSnapshot } from "../../web/pipeline/borders";
export { decimalDate } from "../../web/pipeline/borders";

// -- dates of events ---------------------------------------------------------------------------------

const ERA_BC = /\s*(до\s*н\.?\s*э\.?|bce?|b\.\s*c\.?|a\.?\s*c\.?|v\.\s*chr\.?|ac)\s*$/iu;
const ERA_AD = /\s*(н\.?\s*э\.?|ce|a\.?\s*d\.?|d\.\s*c\.?|n\.\s*chr\.?|dc)\s*$/iu;

const pad = (year: number): string => `${year < 0 ? "-" : ""}${String(Math.abs(year)).padStart(4, "0")}`;
const two = (n: number): string => String(n).padStart(2, "0");

/**
 * The date of an event as the engine asks for it ("1812-06-24", "-0044-07-01"), from what the
 * user writes: "1812", "24.06.1812", "06.1812", "1812-06-24", "44 BC", "44 до н. э.", "-44".
 * A year alone means its middle (1 July), a month its 15th. Null when it is not a date.
 */
export function eventDate(text: string): string | null {
  let s = text.trim();
  if (!s) return null;
  let sign = 1;
  if (ERA_BC.test(s)) {
    sign = -1;
    s = s.replace(ERA_BC, "");
  } else s = s.replace(ERA_AD, "");
  s = s.replace(/\s*(г\.?|года?)$/u, "").trim();
  let y: number;
  let m = 7;
  let d = 1;
  let match: RegExpExecArray | null;
  if ((match = /^(-?)(\d{1,4})$/.exec(s))) {
    y = Number(match[2]) * (match[1] ? -1 : 1);
  } else if ((match = /^(-?)(\d{1,4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(s))) {
    y = Number(match[2]) * (match[1] ? -1 : 1);
    m = Number(match[3]);
    d = match[4] ? Number(match[4]) : 15;
  } else if ((match = /^(?:(\d{1,2})[./])?(\d{1,2})[./](-?\d{1,4})$/.exec(s))) {
    y = Number(match[3]);
    m = Number(match[2]);
    d = match[1] ? Number(match[1]) : 15;
  } else return null;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31) || (y === 0 && sign < 0)) return null;
  return `${pad(y * sign)}-${two(m)}-${two(d)}`;
}

// -- requests ------------------------------------------------------------------------------------------

export interface BordersRequest {
  /** The project file: maps/borders_<area>_<dates>.json. */
  path: string;
  /** west, south, east, north (degrees). */
  area: [number, number, number, number];
  dates: string[];
}

const STEP = 5;

/**
 * What a map asks for: its area (map units) widened and snapped to 5° so that nearby maps
 * share one snapshot, and its dates (from eventDate).
 */
export function bordersRequest(region: Bounds, dates: readonly string[]): BordersRequest {
  const padX = (region.x1 - region.x0) * 0.15 + 3;
  const lat0 = latOf(region.y1);
  const lat1 = latOf(region.y0);
  const padY = (lat1 - lat0) * 0.15 + 3;
  const w = Math.max(-180, Math.floor((region.x0 - padX) / STEP) * STEP);
  const e = Math.min(180, Math.ceil((region.x1 + padX) / STEP) * STEP);
  const s = Math.max(-85, Math.floor((lat0 - padY) / STEP) * STEP);
  const n = Math.min(85, Math.ceil((lat1 + padY) / STEP) * STEP);
  const sorted = [...new Set(dates)].sort((a, b) => decimalDate(a)! - decimalDate(b)!);
  return { path: `maps/borders_${w}_${s}_${e}_${n}_${sorted.join("_")}.json`, area: [w, s, e, n], dates: sorted };
}

// -- decoded snapshots -----------------------------------------------------------------------------------

export interface HistoricState {
  /** Its key in `level.countries` (regionIn, countryFrame). */
  key: string;
  id: number;
  /** Names in the content languages, as written. */
  display: Record<string, string>;
  /** Folded names for lookups. */
  names: string[];
  start: number;
  end: number;
  /** Where its name is written (map units). */
  label: [number, number];
  /** Its rings as points (inside tests). */
  rings: number[][];
}

export interface Borders {
  path: string;
  level: Level;
  states: HistoricState[];
  maritime: Uint8Array;
  /** Per arc: 1 inland, 0 not, -1 not known yet (see `inland`). */
  inland: Int8Array;
  /** Per date (decimal year): how many states use each arc. */
  use: Map<number, Uint16Array>;
}

const ringArea = (pts: readonly number[]): number => {
  let a = 0;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) a += (pts[j * 2]! - pts[i * 2]!) * (pts[j * 2 + 1]! + pts[i * 2 + 1]!);
  return a / 2;
};

/** A point inside a state for its name: the middle of the widest span across its biggest part. */
function labelOf(outer: number[][], all: number[][]): [number, number] {
  const main = outer.reduce((a, b) => (Math.abs(ringArea(b)) > Math.abs(ringArea(a)) ? b : a));
  let cx = 0;
  let cy = 0;
  let a = 0;
  const n = main.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const f = main[j * 2]! * main[i * 2 + 1]! - main[i * 2]! * main[j * 2 + 1]!;
    cx += (main[j * 2]! + main[i * 2]!) * f;
    cy += (main[j * 2 + 1]! + main[i * 2 + 1]!) * f;
    a += f;
  }
  if (a === 0) return [main[0] ?? 0, main[1] ?? 0];
  cx /= 3 * a;
  cy /= 3 * a;
  if (insideRings(all, cx, cy)) return [cx, cy];
  // A crescent: the widest inside span on the line through the centroid.
  const xs: number[] = [];
  for (const pts of all) {
    const m = pts.length / 2;
    for (let i = 0, j = m - 1; i < m; j = i++) {
      const yi = pts[i * 2 + 1]!;
      const yj = pts[j * 2 + 1]!;
      if (yi > cy !== yj > cy) xs.push(pts[i * 2]! + ((pts[j * 2]! - pts[i * 2]!) * (cy - yi)) / (yj - yi));
    }
  }
  xs.sort((p, q) => p - q);
  let best: [number, number] = [cx, cy];
  let width = -1;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1]! - xs[i]! > width) {
      width = xs[i + 1]! - xs[i]!;
      best = [(xs[i]! + xs[i + 1]!) / 2, cy];
    }
  }
  return best;
}

export function decodeBorders(path: string, snap: BordersSnapshot): Borders {
  const q = snap.quant || 10_000;
  const arcs: Float64Array[] = [];
  const arcBounds: Bounds[] = [];
  for (const enc of snap.arcs) {
    const pts = new Float64Array(enc.length);
    const b = emptyBounds();
    let x = 0;
    let y = 0;
    for (let i = 0; i < enc.length; i += 2) {
      x += enc[i]!;
      y += enc[i + 1]!;
      pts[i] = x / q;
      pts[i + 1] = mercY(y / q);
      extend(b, pts[i]!, pts[i + 1]!);
    }
    arcs.push(pts);
    arcBounds.push(b);
  }
  const level: Level = { arcs, arcBounds, arcUse: new Uint8Array(arcs.length), countries: new Map(), lakes: [], rivers: [] };
  const polygon = (ring: number[]): Polygon => {
    const bounds = emptyBounds();
    for (const ref of ring) {
      const ab = arcBounds[arcIndex(ref)]!;
      extend(bounds, ab.x0, ab.y0);
      extend(bounds, ab.x1, ab.y1);
    }
    return { rings: [ring], bounds };
  };
  const states: HistoricState[] = [];
  for (const s of snap.states) {
    const key = `ohm:${s.id}`;
    const polygons = [...s.outer, ...s.inner].map(polygon);
    const country: Country = { polygons, bounds: polygons.slice(0, s.outer.length).reduce((b, p) => union(b, p.bounds), emptyBounds()) };
    level.countries.set(key, country);
    const outer = s.outer.map((r) => ringPoints(level, r));
    const rings = [...outer, ...s.inner.map((r) => ringPoints(level, r))];
    const display: Record<string, string> = { ...s.names };
    const names = [...new Set([s.name, ...Object.values(s.names)].filter(Boolean).map(normName))];
    states.push({
      key,
      id: s.id,
      display: { ...display, default: s.name },
      names,
      start: decimalDate(s.start) ?? -Infinity,
      end: decimalDate(s.end) ?? Infinity,
      label: labelOf(outer, rings),
      rings,
    });
  }
  const maritime = new Uint8Array(arcs.length);
  for (const i of snap.maritime) if (i >= 0 && i < arcs.length) maritime[i] = 1;
  return { path, level, states, maritime, inland: new Int8Array(arcs.length).fill(-1), use: new Map() };
}

export const validAt = (s: HistoricState, when: number): boolean => s.start <= when && when < s.end;

/** The name of a state in a language (its own name when there is no translation). */
export const stateName = (s: HistoricState, lang: string): string => s.display[lang] || s.display.en || s.display.default || "";

function useAt(b: Borders, when: number): Uint16Array {
  let use = b.use.get(when);
  if (!use) {
    use = new Uint16Array(b.level.arcs.length);
    for (const s of b.states) {
      if (!validAt(s, when)) continue;
      for (const p of b.level.countries.get(s.key)!.polygons) for (const ring of p.rings) for (const ref of ring) use[arcIndex(ref)]! += 1;
    }
    b.use.set(when, use);
  }
  return use;
}

/**
 * Whether an arc that only one state uses runs over land (a border with a country that has no
 * data) rather than along a coast: most of its points lie on Natural Earth's land.
 */
function inland(b: Borders, i: number, land: Level | null): boolean {
  if (b.inland[i]! >= 0) return b.inland[i] === 1;
  if (!land) return false;
  const pts = b.level.arcs[i]!;
  const n = pts.length / 2;
  const samples = Math.min(9, n);
  let on = 0;
  for (let k = 0; k < samples; k++) {
    const j = Math.round(((n - 1) * (k + 0.5)) / samples);
    if (onLand(land, pts[j * 2]!, pts[j * 2 + 1]!)) on++;
  }
  const result = on >= samples * 0.85 && n >= 2;
  b.inland[i] = result ? 1 : 0;
  return result;
}

/**
 * The arcs drawn as borders at a date: those between two states, and those of one state that
 * run over land; never those at sea.
 */
export function borderArcs(b: Borders, when: number, region: Bounds, land: Level | null): number[] {
  const use = useAt(b, when);
  const out: number[] = [];
  for (let i = 0; i < use.length; i++) {
    const n = use[i]!;
    if (!n || b.maritime[i] || !overlaps(b.level.arcBounds[i]!, region)) continue;
    if (n >= 2 || inland(b, i, land)) out.push(i);
  }
  return out;
}

/** The borders between states at a date, inside a region (map units). */
export function bordersPath(b: Borders, when: number, region: Bounds, land: Level | null): Path2D {
  const path = newPath();
  for (const dx of copiesFor(region)) for (const i of borderArcs(b, when, shifted(region, -dx), land)) traceArc(path, b.level, i, dx, true);
  return path;
}

/**
 * A historical state lit on a map: its fill (to be clipped to the land), and its edge only
 * where it is a border at that date — along the coast the land's own coast is the edge.
 */
export function stateShape(b: Borders, key: string, when: number, region: Bounds, land: Level | null): RegionShape {
  const { fill } = regionIn(b.level, [key], region);
  const outline = newPath();
  const own = new Map<number, number>();
  for (const p of b.level.countries.get(key)?.polygons ?? []) for (const ring of p.rings) for (const ref of ring) own.set(arcIndex(ref), (own.get(arcIndex(ref)) ?? 0) + 1);
  for (const dx of copiesFor(region)) {
    for (const i of borderArcs(b, when, shifted(region, -dx), land)) if (own.get(i) === 1) traceArc(outline, b.level, i, dx, true);
  }
  return { fill, outline };
}

/**
 * The state a line of a list means at a date: by any of its names, or else the state that holds
 * the place or present-day country of that name ("France" in 1812 is the French Empire).
 */
export function findState(b: Borders, query: string, when: number, d: MapData | null): HistoricState | null {
  const key = normName(query);
  const valid = b.states.filter((s) => validAt(s, when));
  const named = valid.find((s) => s.names.includes(key));
  if (named) return named;
  // A name inside a longer one: "Prussia" is the Kingdom of Prussia (the shortest such name).
  if (key.length >= 3) {
    // Folded names hold only letters, digits and single spaces.
    let best: { state: HistoricState; len: number } | null = null;
    for (const s of valid) for (const n of s.names) if (` ${n} `.includes(` ${key} `) && (!best || n.length < best.len)) best = { state: s, len: n.length };
    if (best) return best.state;
  }
  const at = d ? findPlace(d, query) : null;
  if (!at) return null;
  const holding = valid.filter((s) => insideRings(s.rings, at[0], at[1]));
  // An enclave lies inside its surrounding state too: the smaller one holds the place.
  return holding.sort((p, q) => Math.abs(ringArea(p.rings[0]!)) - Math.abs(ringArea(q.rings[0]!)))[0] ?? null;
}

// -- loading ----------------------------------------------------------------------------------------------

type Source = (req: BordersRequest) => Promise<BordersSnapshot>;

type Entry = { status: "loading"; done: Promise<void> } | { status: "ready"; borders: Borders } | { status: "failed"; error: string };

let source: Source | null = null;
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

/**
 * Where snapshots come from: the open project's engine (set by the app; null without a
 * project). Changing it forgets what was loaded.
 */
export function setBordersSource(next: Source | null): void {
  if (next === source) return;
  source = next;
  entries.clear();
  notify();
}

/** Called when a snapshot arrives or fails (scenes are built again, the preview redrawn). */
export function onBordersChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The borders of a request if they are here; otherwise starts loading them and returns null. */
export function requestBorders(req: BordersRequest): Borders | null {
  const entry = entries.get(req.path);
  if (entry?.status === "ready") return entry.borders;
  if (!entry && source) {
    const done = source(req).then(
      (snap) => {
        entries.set(req.path, { status: "ready", borders: decodeBorders(req.path, snap) });
        notify();
      },
      (e: unknown) => {
        console.error("Historical borders did not load", req.path, e);
        entries.set(req.path, { status: "failed", error: e instanceof Error ? e.message : String(e) });
        notify();
      },
    );
    entries.set(req.path, { status: "loading", done });
  }
  return null;
}

/** The lines of a list that name no state at any of the dates (null until the snapshot is here). */
export function unknownStates(path: string, value: string, whens: readonly number[], d: MapData | null): string[] | null {
  const entry = entries.get(path);
  if (entry?.status !== "ready") return null;
  return value
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && whens.every((w) => !findState(entry.borders, parsePlaceLine(l).query, w, d)));
}

/** Lets snapshots that failed be asked for again (before a render). */
export function forgetFailedBorders(): void {
  for (const [path, e] of entries) if (e.status === "failed") entries.delete(path);
}

/** Puts decoded borders in place (tests). */
export function installBorders(b: Borders): void {
  entries.set(b.path, { status: "ready", borders: b });
}

export type BordersStatus = { status: "loading" } | { status: "ready"; states: number } | { status: "failed"; error: string } | { status: "none" };

export function bordersStatus(path: string): BordersStatus {
  const e = entries.get(path);
  if (!e) return { status: "none" };
  if (e.status === "ready") return { status: "ready", states: e.borders.states.length };
  return e.status === "failed" ? { status: "failed", error: e.error } : { status: "loading" };
}

/** Waits for the snapshots of these paths; returns the errors of those that failed or never started. */
export async function settleBorders(paths: readonly string[]): Promise<string[]> {
  await Promise.all(paths.map((p) => (entries.get(p)?.status === "loading" ? (entries.get(p) as { done: Promise<void> }).done : null)));
  return paths.flatMap((p) => {
    const s = bordersStatus(p);
    return s.status === "ready" ? [] : [s.status === "failed" ? s.error : "no engine to fetch historical borders"];
  });
}
