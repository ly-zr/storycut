// Map data of motion graphics (ADR 0024): Natural Earth (public domain) built into two
// topologies by scripts/build-maps.mjs — "coarse" (1:50m) for wide views and "fine" (1:10m,
// simplified) for close ones — and a gazetteer of country and city names in the content
// languages. The files are fetched once, when a map is first drawn; until then maps show
// only their sea, and the scenes are built again when the data arrives.

import coarseUrl from "../../assets/maps/world-coarse.json?url";
import fineUrl from "../../assets/maps/world-fine.json?url";
import gazetteerUrl from "../../assets/maps/gazetteer.json?url";
import reliefUrl from "../../assets/maps/relief.webp?url";
import areasUrl from "../../assets/maps/areas.json?url";
import { splitIcon, type MapIcon } from "./icons";
import { emptyBounds, extend, isEmpty, mercY, overlaps, shifted, type Bounds } from "./geo";

// -- TopoJSON (the part the build writes) ---------------------------------------------------------

type Geometry =
  | { type: "Polygon"; arcs: number[][]; id?: string }
  | { type: "MultiPolygon"; arcs: number[][][]; id?: string }
  | { type: "LineString"; arcs: number[]; id?: string }
  | { type: "MultiLineString"; arcs: number[][]; id?: string }
  | { type: null; id?: string };

export interface Topology {
  type: "Topology";
  transform: { scale: [number, number]; translate: [number, number] };
  arcs: [number, number][][];
  objects: Record<string, { type: "GeometryCollection"; geometries: Geometry[] }>;
}

export interface Gazetteer {
  /** id, names joined by "|" (normalised), label point lon, lat. */
  countries: [string, string, number, number][];
  /** names joined by "|" (normalised), lon, lat; bigger places first. */
  places: [string, number, number][];
  /**
   * States and provinces, islands, peninsulas, seas, other regions and historical names (ADR
   * 0091): names, lon, lat, and the outline — an area id ("a12") of the areas topology, a country
   * id, or "" when the area has none.
   */
  areas?: [string, number, number, string][];
}

// -- decoded data -------------------------------------------------------------------------------

/** A polygon: rings of arc references (~i is arc i reversed), the first ring outside. */
export interface Polygon {
  rings: number[][];
  bounds: Bounds;
}

export interface Country {
  polygons: Polygon[];
  bounds: Bounds;
}

/** One level of detail. */
export interface Level {
  /** Points of each arc in map units, x and y interleaved. */
  arcs: Float64Array[];
  arcBounds: Bounds[];
  /** How many country rings run along each arc: 1 is a coast, 2 a border. */
  arcUse: Uint8Array;
  countries: Map<string, Country>;
  lakes: Polygon[];
  /** River lines; named rivers of the areas topology carry their id ("r12", ADR 0092). */
  rivers: { arcs: number[]; bounds: Bounds; id?: string }[];
}

export interface MapData {
  coarse: Level;
  fine: Level;
  countries: Map<string, { id: string; label: [number, number] }>;
  places: Map<string, [number, number]>;
  /** Areas by name: where the name goes, and the outline ("" none, "a12" an area, else a country). */
  areas: Map<string, { at: [number, number]; ref: string }>;
  /** Outlines of the areas (simplified; their ids are "a0", "a1"…), when they have arrived. */
  areaLevel: Level | null;
}

export const arcIndex = (ref: number): number => (ref < 0 ? ~ref : ref);

function decodeLevel(topo: Topology): Level {
  const [sx, sy] = topo.transform.scale;
  const [tx, ty] = topo.transform.translate;
  const arcs: Float64Array[] = [];
  const arcBounds: Bounds[] = [];
  for (const arc of topo.arcs) {
    const pts = new Float64Array(arc.length * 2);
    const b = emptyBounds();
    let qx = 0;
    let qy = 0;
    arc.forEach(([dx, dy], i) => {
      qx += dx;
      qy += dy;
      const x = qx * sx + tx;
      const y = mercY(qy * sy + ty);
      pts[i * 2] = x;
      pts[i * 2 + 1] = y;
      extend(b, x, y);
    });
    arcs.push(pts);
    arcBounds.push(b);
  }
  const arcUse = new Uint8Array(arcs.length);
  const polygon = (rings: number[][]): Polygon => {
    const bounds = emptyBounds();
    for (const ref of rings[0] ?? []) {
      const ab = arcBounds[arcIndex(ref)]!;
      extend(bounds, ab.x0, ab.y0);
      extend(bounds, ab.x1, ab.y1);
    }
    return { rings, bounds };
  };
  const polygonsOf = (g: Geometry): number[][][] => (g.type === "Polygon" ? [g.arcs] : g.type === "MultiPolygon" ? g.arcs : []);

  const countries = new Map<string, Country>();
  for (const g of topo.objects.countries?.geometries ?? []) {
    if (g.type !== "Polygon" && g.type !== "MultiPolygon") continue;
    const polygons = polygonsOf(g).map(polygon);
    for (const p of polygons) for (const ring of p.rings) for (const ref of ring) arcUse[arcIndex(ref)] = Math.min(255, arcUse[arcIndex(ref)]! + 1);
    const bounds = polygons.reduce((b, p) => (isEmpty(b) ? { ...p.bounds } : { x0: Math.min(b.x0, p.bounds.x0), y0: Math.min(b.y0, p.bounds.y0), x1: Math.max(b.x1, p.bounds.x1), y1: Math.max(b.y1, p.bounds.y1) }), emptyBounds());
    const id = g.id ?? "";
    const known = countries.get(id);
    if (known) known.polygons.push(...polygons);
    else countries.set(id, { polygons, bounds });
  }
  const lakes = (topo.objects.lakes?.geometries ?? []).flatMap((g) => polygonsOf(g).map(polygon));
  const rivers = (topo.objects.rivers?.geometries ?? []).flatMap((g) => {
    const lines = g.type === "LineString" ? [g.arcs] : g.type === "MultiLineString" ? g.arcs : [];
    return lines.map((line) => {
      const bounds = emptyBounds();
      for (const ref of line) {
        const ab = arcBounds[arcIndex(ref)]!;
        extend(bounds, ab.x0, ab.y0);
        extend(bounds, ab.x1, ab.y1);
      }
      return g.id ? { arcs: line, bounds, id: g.id } : { arcs: line, bounds };
    });
  });
  return { arcs, arcBounds, arcUse, countries, lakes, rivers };
}

/** Folds a name for lookups: no accents, case or punctuation; ё is е (as the build does). */
export function normName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function decodeMapData(coarse: Topology, fine: Topology, gazetteer: Gazetteer, areaTopology?: Topology | null): MapData {
  const countries = new Map<string, { id: string; label: [number, number] }>();
  for (const [id, names, lon, lat] of gazetteer.countries) {
    const entry = { id, label: [lon, mercY(lat)] as [number, number] };
    for (const name of names.split("|")) if (!countries.has(name)) countries.set(name, entry);
    if (!countries.has(normName(id))) countries.set(normName(id), entry);
  }
  const places = new Map<string, [number, number]>();
  for (const [names, lon, lat] of gazetteer.places) for (const name of names.split("|")) if (!places.has(name)) places.set(name, [lon, mercY(lat)]);
  const areas = new Map<string, { at: [number, number]; ref: string }>();
  for (const [names, lon, lat, ref] of gazetteer.areas ?? []) {
    const entry = { at: [lon, mercY(lat)] as [number, number], ref };
    for (const name of names.split("|")) if (!areas.has(name)) areas.set(name, entry);
  }
  return { coarse: decodeLevel(coarse), fine: decodeLevel(fine), countries, places, areas, areaLevel: areaTopology ? decodeLevel(areaTopology) : null };
}

// -- loading --------------------------------------------------------------------------------------

let data: MapData | null = null;
let loading: Promise<void> | null = null;

/** The map data, once it has arrived. */
export const mapData = (): MapData | null => data;

/** Terrain relief under the land (ADR 0090): grey shading in map Mercator, flat land mid-grey. */
let relief: ImageBitmap | null = null;

/** The relief image, once it has arrived (never in tests: they have no image decoding). */
export const reliefImage = (): ImageBitmap | null => relief;

/** Fetches the relief; a map without it is only flatter, so failures are logged and let go. */
function loadRelief(): Promise<void> {
  if (relief || typeof createImageBitmap === "undefined") return Promise.resolve();
  return fetch(reliefUrl)
    .then((r) => {
      if (!r.ok) throw new Error(`relief: ${r.status}`);
      return r.blob();
    })
    .then((b) => createImageBitmap(b))
    .then(
      (img) => void (relief = img),
      (e: unknown) => console.error("Map relief did not load", e),
    );
}

/** Puts decoded data in place (tests, and the loader below). */
export function installMapData(d: MapData | null): void {
  data = d;
}

/** Fetches the map data once; resolves when it is in place (or failed: maps show the sea). */
export function loadMapData(): Promise<void> {
  if (data) return Promise.resolve();
  if (!loading) {
    const get = <T>(url: string): Promise<T> =>
      fetch(url).then((r) => {
        if (!r.ok) throw new Error(`map data: ${r.status} ${url}`);
        return r.json() as Promise<T>;
      });
    // Outlines of areas are a nicety: without them an area is shown as a point or a circle.
    const areaTopology = get<Topology>(areasUrl).catch((e: unknown) => {
      console.error("Map areas did not load", e);
      return null;
    });
    loading = Promise.all([get<Topology>(coarseUrl), get<Topology>(fineUrl), get<Gazetteer>(gazetteerUrl), areaTopology, loadRelief()]).then(
      ([coarse, fine, gazetteer, areas]) => installMapData(decodeMapData(coarse, fine, gazetteer, areas)),
      (e: unknown) => {
        console.error("Map data did not load", e);
        loading = null;
      },
    );
  }
  return loading;
}

// -- places -----------------------------------------------------------------------------------------

/** Two numbers "lat, lon" ("48.86, 2.35", "48,86 2,35", "48.86 N 2.35 E"); null if not. */
export function parseCoords(s: string): [number, number] | null {
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*°?\s*([NSСЮ])?\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)\s*°?\s*([EWВЗOО])?\s*$/iu.exec(s);
  if (!m) return null;
  let lat = Number(m[1]!.replace(",", "."));
  let lon = Number(m[3]!.replace(",", "."));
  if (m[2] && /[SЮ]/iu.test(m[2])) lat = -Math.abs(lat);
  if (m[4] && /[WЗOО]/iu.test(m[4])) lon = -Math.abs(lon);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  return [lat, lon];
}

/** A line of a place list: "Name", "Name — lookup name" or "Name — lat, lon". */
export interface PlaceLine {
  /** What the map writes (may be empty). */
  label: string;
  /** What is looked up: a name, or coordinates. */
  query: string;
  /** A sign drawn at the place ("[battle] Waterloo", ADR 0090). */
  icon?: MapIcon;
}

export function parsePlaceLine(line: string): PlaceLine {
  const { icon, rest } = splitIcon(line);
  const s = rest.trim();
  const sign = icon ? { icon } : {};
  const dash = /\s[—–-]\s/.exec(s);
  if (dash) return { label: s.slice(0, dash.index).trim(), query: s.slice(dash.index + dash[0].length).trim(), ...sign };
  return { label: parseCoords(s) ? "" : s, query: s, ...sign };
}

/** Where a place lies on the map (map units), or null when it is not known. */
export function findPlace(d: MapData, query: string): [number, number] | null {
  const c = parseCoords(query);
  if (c) return [c[1], mercY(c[0])];
  const key = normName(query);
  return d.places.get(key) ?? d.countries.get(key)?.label ?? d.areas.get(key)?.at ?? null;
}

/** A country by any of its names or codes. */
export const findCountry = (d: MapData, query: string): { id: string; label: [number, number] } | null => d.countries.get(normName(query)) ?? null;

/** Whether an outline reference is an area of the areas topology ("a12"), not a country. */
export const isAreaRef = (ref: string): boolean => /^[ar]\d+$/.test(ref);

/** Whether an outline reference is a river of the areas topology ("r12", ADR 0092). */
export const isRiverRef = (ref: string): boolean => /^r\d+$/.test(ref);

/** A territory with an outline: a country, or an area (state, island, peninsula… ADR 0091). */
export interface Territory {
  /** Where its name goes (map units). */
  at: [number, number];
  /** A country id, or an area id of the areas topology. */
  ref: string;
}

/** A territory by name: a country first, then an area that has an outline; null if neither. */
export function findTerritory(d: MapData, query: string): Territory | null {
  const key = normName(query);
  const country = d.countries.get(key);
  if (country) return { at: country.label, ref: country.id };
  const area = d.areas.get(key);
  return area?.ref ? { at: area.at, ref: area.ref } : null;
}

/** The level of detail a territory is outlined from: the areas for an area, else the countries. */
export const territoryLevel = (d: MapData, ref: string, fine: boolean): Level | null => (isAreaRef(ref) ? d.areaLevel : fine ? d.fine : d.coarse);

/** The box to frame a territory with (its main part and the parts near it). */
export function territoryFrame(d: MapData, ref: string): Bounds | null {
  const level = territoryLevel(d, ref, false);
  return level ? countryFrame(level, ref) : null;
}

/**
 * The lines of a list that cannot be found on the map (null while the data has not arrived):
 * the inspector names them.
 */
export function unknownLines(kind: "places" | "regions" | "place", value: string): string[] | null {
  const d = data;
  if (!d) return null;
  const lines = value.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.filter((l) => {
    const { query } = parsePlaceLine(l);
    return kind === "regions" ? !findTerritory(d, query) : !findPlace(d, query);
  });
}

// -- paths ------------------------------------------------------------------------------------------

/** A Path2D where there is one (browsers), a path that draws nothing elsewhere (tests). */
const NOOP_PATH = { moveTo() {}, lineTo() {}, closePath() {}, addPath() {}, rect() {}, arc() {} } as unknown as Path2D;
export const newPath = (): Path2D => (typeof Path2D !== "undefined" ? new Path2D() : NOOP_PATH);

/** The whole world and its copies a turn away (views across the 180th meridian). */
const WORLD: Bounds = { x0: -180, y0: -1000, x1: 180, y1: 1000 };
export const copiesFor = (region: Bounds): number[] => [-360, 0, 360].filter((dx) => overlaps(region, shifted(WORLD, dx)));

export function traceArc(path: Path2D, level: Level, ref: number, dx: number, first: boolean): void {
  const pts = level.arcs[arcIndex(ref)]!;
  const n = pts.length / 2;
  for (let j = 0; j < n; j++) {
    const i = ref < 0 ? n - 1 - j : j;
    const x = pts[i * 2]! + dx;
    const y = pts[i * 2 + 1]!;
    if (j === 0) {
      if (first) path.moveTo(x, y);
    } else path.lineTo(x, y);
  }
}

export function traceRings(path: Path2D, level: Level, rings: number[][], dx: number): void {
  for (const ring of rings) {
    ring.forEach((ref, i) => traceArc(path, level, ref, dx, i === 0));
    path.closePath();
  }
}

/** The shapes of the map inside a region (map units), ready to fill and stroke. */
export interface MapShapes {
  land: Path2D;
  coast: Path2D;
  borders: Path2D;
  lakes: Path2D;
  rivers: Path2D;
}

/** The points of a ring (map units, x and y interleaved). */
export function ringPoints(level: Level, ring: readonly number[]): number[] {
  const out: number[] = [];
  for (const ref of ring) {
    const pts = level.arcs[arcIndex(ref)]!;
    const n = pts.length / 2;
    for (let j = out.length ? 1 : 0; j < n; j++) {
      const i = ref < 0 ? n - 1 - j : j;
      out.push(pts[i * 2]!, pts[i * 2 + 1]!);
    }
  }
  return out;
}

/** Whether a point lies inside rings (even-odd), each given by its points. */
export function insideRings(rings: readonly (readonly number[])[], x: number, y: number): boolean {
  let inside = false;
  for (const pts of rings) {
    const n = pts.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = pts[i * 2]!;
      const yi = pts[i * 2 + 1]!;
      const xj = pts[j * 2]!;
      const yj = pts[j * 2 + 1]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** Whether a point (map units) lies on the land of a level. */
export function onLand(level: Level, x: number, y: number): boolean {
  const inBox = (b: Bounds) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
  for (const country of level.countries.values()) {
    if (!inBox(country.bounds)) continue;
    for (const p of country.polygons) if (inBox(p.bounds) && insideRings(p.rings.map((r) => ringPoints(level, r)), x, y)) return true;
  }
  return false;
}

export function shapesIn(level: Level, region: Bounds): MapShapes {
  const s: MapShapes = { land: newPath(), coast: newPath(), borders: newPath(), lakes: newPath(), rivers: newPath() };
  for (const dx of copiesFor(region)) {
    const r = shifted(region, -dx);
    for (const country of level.countries.values()) {
      if (!overlaps(country.bounds, r)) continue;
      for (const p of country.polygons) if (overlaps(p.bounds, r)) traceRings(s.land, level, p.rings, dx);
    }
    level.arcs.forEach((_, i) => {
      if (!level.arcUse[i] || !overlaps(level.arcBounds[i]!, r)) return;
      traceArc(level.arcUse[i] === 1 ? s.coast : s.borders, level, i, dx, true);
    });
    for (const p of level.lakes) if (overlaps(p.bounds, r)) traceRings(s.lakes, level, p.rings, dx);
    for (const line of level.rivers) {
      if (!overlaps(line.bounds, r)) continue;
      line.arcs.forEach((ref, i) => traceArc(s.rivers, level, ref, dx, i === 0));
    }
  }
  return s;
}

/** A highlighted group of countries: its fill, and its outer edge (inner borders left out). */
export interface RegionShape {
  fill: Path2D;
  outline: Path2D;
}

export function regionIn(level: Level, ids: readonly string[], region: Bounds): RegionShape {
  const rivers = ids.filter(isRiverRef);
  if (rivers.length) {
    // A river has no fill: its line is the outline (ADR 0092).
    const shape = riverIn(level, rivers[0]!, region, 1);
    for (const id of rivers.slice(1)) shape.outline.addPath(riverIn(level, id, region, 1).outline);
    const rest = ids.filter((id) => !isRiverRef(id));
    if (!rest.length) return shape;
    const other = regionIn(level, rest, region);
    other.outline.addPath(shape.outline);
    return other;
  }
  const fill = newPath();
  const outline = newPath();
  const use = new Map<number, number>();
  const polygons = ids.flatMap((id) => level.countries.get(id)?.polygons ?? []);
  for (const p of polygons) for (const ring of p.rings) for (const ref of ring) use.set(arcIndex(ref), (use.get(arcIndex(ref)) ?? 0) + 1);
  for (const dx of copiesFor(region)) {
    const r = shifted(region, -dx);
    for (const p of polygons) if (overlaps(p.bounds, r)) traceRings(fill, level, p.rings, dx);
    for (const [i, n] of use) if (n === 1 && overlaps(level.arcBounds[i]!, r)) traceArc(outline, level, i, dx, true);
  }
  return { fill, outline };
}

/** Points of a river line in map units, x and y interleaved, from its source to its mouth. */
function riverPoints(level: Level, arcs: readonly number[]): number[] {
  const out: number[] = [];
  for (const ref of arcs) {
    const pts = level.arcs[arcIndex(ref)]!;
    const n = pts.length / 2;
    for (let j = out.length ? 1 : 0; j < n; j++) {
      const i = ref < 0 ? n - 1 - j : j;
      out.push(pts[i * 2]!, pts[i * 2 + 1]!);
    }
  }
  return out;
}

/**
 * A river drawn up to `share` 0..1 of its length, from the source to the mouth (ADR 0092):
 * every run of it grows at once, in proportion to its own length.
 */
export function riverIn(level: Level, id: string, region: Bounds, share: number): RegionShape {
  const outline = newPath();
  const s = Math.max(0, Math.min(1, share));
  const lines = level.rivers.filter((r) => r.id === id);
  for (const dx of copiesFor(region)) {
    const r = shifted(region, -dx);
    for (const line of lines) {
      if (!overlaps(line.bounds, r) || s <= 0) continue;
      const pts = riverPoints(level, line.arcs);
      let total = 0;
      for (let i = 2; i < pts.length; i += 2) total += Math.hypot(pts[i]! - pts[i - 2]!, pts[i + 1]! - pts[i - 1]!);
      let left = total * s;
      outline.moveTo(pts[0]! + dx, pts[1]!);
      for (let i = 2; i < pts.length && left > 0; i += 2) {
        const ax = pts[i - 2]!;
        const ay = pts[i - 1]!;
        const len = Math.hypot(pts[i]! - ax, pts[i + 1]! - ay);
        const k = len > left ? left / len : 1;
        outline.lineTo(ax + (pts[i]! - ax) * k + dx, ay + (pts[i + 1]! - ay) * k);
        left -= len;
      }
    }
  }
  return { fill: newPath(), outline };
}

/**
 * The box of a country to frame it: its biggest part and the parts near it, so that France
 * is framed without French Guiana.
 */
export function countryFrame(level: Level, id: string): Bounds | null {
  if (isRiverRef(id)) {
    const lines = level.rivers.filter((r) => r.id === id);
    if (!lines.length) return null;
    return lines.reduce((b, l) => ({ x0: Math.min(b.x0, l.bounds.x0), y0: Math.min(b.y0, l.bounds.y0), x1: Math.max(b.x1, l.bounds.x1), y1: Math.max(b.y1, l.bounds.y1) }), { ...lines[0]!.bounds });
  }
  const c = level.countries.get(id);
  if (!c?.polygons.length) return null;
  const area = (b: Bounds) => (b.x1 - b.x0) * (b.y1 - b.y0);
  const main = c.polygons.reduce((a, p) => (area(p.bounds) > area(a.bounds) ? p : a));
  const m = main.bounds;
  const reach = Math.max(8, (m.x1 - m.x0 + (m.y1 - m.y0)) * 0.6);
  const near: Bounds = { x0: m.x0 - reach, y0: m.y0 - reach, x1: m.x1 + reach, y1: m.y1 + reach };
  const b = { ...m };
  for (const p of c.polygons) if (overlaps(p.bounds, near) && area(p.bounds) > area(m) * 0.002) {
    b.x0 = Math.min(b.x0, p.bounds.x0);
    b.y0 = Math.min(b.y0, p.bounds.y0);
    b.x1 = Math.max(b.x1, p.bounds.x1);
    b.y1 = Math.max(b.y1, p.bounds.y1);
  }
  return b;
}
