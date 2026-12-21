// Historical borders of the web engine: maps.borders (ADR 0025). Mirrors
// engine/storycut_engine/pipeline/borders.py step by step — same queries, dates, rings,
// simplification and file — and engine/tests/fixtures/borders_parity.json keeps the two
// identical. OpenHistoricalMap's Overpass API answers browsers (CORS), and the snapshot is kept
// with the project's media in browser storage.

import type { JobHandler } from "../jobQueue";
import type { KeyValueStore } from "../storage";
import { mediaKey } from "./media";

export const OVERPASS_URL = "https://overpass-api.openhistoricalmap.org/api/interpreter";
export const SNAPSHOT_VERSION = 1;
export const QUANT = 10_000;
const NAME_LANGS = ["en", "ru", "de", "es"] as const;
const MAX_STATES = 600;
const PATH_RE = /^maps\/borders_[A-Za-z0-9_.~-]{1,180}\.json$/;
const DATE_RE = /^\s*(-?)(\d{1,6})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/;

type Fetch = typeof fetch;
type Tags = Record<string, string>;

interface OverpassMember {
  type: string;
  ref: number;
  role?: string;
}
interface OverpassElement {
  type: string;
  id: number;
  tags?: Record<string, unknown>;
  members?: OverpassMember[];
  nodes?: number[];
  geometry?: { lat: number; lon: number }[];
}
export interface OverpassAnswer {
  elements: OverpassElement[];
  remark?: string;
}

export interface SnapshotState {
  id: number;
  name: string;
  names: Partial<Record<(typeof NAME_LANGS)[number], string>>;
  start: string;
  end: string;
  /** Rings of arc references (~i is arc i run backwards). */
  outer: number[][];
  inner: number[][];
}

/** The file maps.borders keeps in the project. */
export interface BordersSnapshot {
  version: number;
  source: string;
  license: string;
  url: string;
  /** west, south, east, north (degrees). */
  area: number[];
  dates: string[];
  quant: number;
  /** Points of each arc in 1/quant degree: x0, y0, then deltas. */
  arcs: number[][];
  /** Arcs that run at sea (never drawn as borders). */
  maritime: number[];
  states: SnapshotState[];
}

// -- dates ----------------------------------------------------------------------------------------

/** A date of OpenHistoricalMap ("-0044", "1812-06", "1812-06-24") as a decimal year. */
export function decimalDate(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = DATE_RE.exec(text);
  if (!m) return null;
  const year = Number(m[2]) * (m[1] ? -1 : 1);
  const month = m[3] ? Math.min(12, Math.max(1, Number(m[3]))) : 1;
  const day = m[4] ? Math.min(31, Math.max(1, Number(m[4]))) : 1;
  return year + (month - 1) / 12 + (day - 1) / 372;
}

/** Whether a state exists at a date: start inclusive, end exclusive, missing = open. */
export function validAt(tags: Tags, when: number): boolean {
  const start = decimalDate(tags.start_date);
  const end = decimalDate(tags.end_date);
  return (start === null || start <= when) && (end === null || when < end);
}

// -- geometry ---------------------------------------------------------------------------------------

/** Douglas-Peucker; the ends stay. Same steps as the Python engine (same results). */
export function simplify(points: [number, number][], tolerance: number): [number, number][] {
  const n = points.length;
  if (n <= 2) return points.slice();
  const keep = new Array<boolean>(n).fill(false);
  keep[0] = keep[n - 1] = true;
  const stack: [number, number][] = [[0, n - 1]];
  const tol2 = tolerance * tolerance;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = points[a]!;
    const [bx, by] = points[b]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i]!;
      let ex: number;
      let ey: number;
      if (len2 === 0) {
        ex = px - ax;
        ey = py - ay;
      } else {
        let u = ((px - ax) * dx + (py - ay) * dy) / len2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        ex = px - (ax + u * dx);
        ey = py - (ay + u * dy);
      }
      const d2 = ex * ex + ey * ey;
      if (d2 > best) {
        best = d2;
        index = i;
      }
    }
    if (index >= 0 && best > tol2) {
      keep[index] = true;
      stack.push([a, index]);
      stack.push([index, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

const quantize = (v: number): number => Math.floor(v * QUANT + 0.5);

/** Quantized points, delta-encoded and flat: x0, y0, dx1, dy1, ... (repeats dropped). */
export function encodeArc(points: [number, number][]): number[] {
  const out: number[] = [];
  let px = 0;
  let py = 0;
  let first = true;
  for (const [lon, lat] of points) {
    const x = quantize(lon);
    const y = quantize(lat);
    if (!first && x === px && y === py) continue;
    if (first) out.push(x, y);
    else out.push(x - px, y - py);
    px = x;
    py = y;
    first = false;
  }
  return out;
}

/** Simplification in degrees: about half a pixel when the area fills a 1920 px frame. */
export const toleranceFor = (area: number[]): number => Math.min(0.05, Math.max(0.003, Math.max(1, area[2]! - area[0]!) / 3000));

/** Rings of [way id, reversed] chained by end nodes, in member order; open chains are dropped. */
export function chainRings(ways: [number, number[]][]): [number, boolean][][] {
  const used = new Array<boolean>(ways.length).fill(false);
  const ends = new Map<number, number[]>();
  const add = (node: number, i: number) => {
    const list = ends.get(node);
    if (list) list.push(i);
    else ends.set(node, [i]);
  };
  ways.forEach(([, nodes], i) => {
    if (nodes.length < 2) return;
    add(nodes[0]!, i);
    if (nodes[nodes.length - 1] !== nodes[0]) add(nodes[nodes.length - 1]!, i);
  });
  const rings: [number, boolean][][] = [];
  ways.forEach(([wayId, nodes], i) => {
    if (used[i] || nodes.length < 2) return;
    used[i] = true;
    const ring: [number, boolean][] = [[wayId, false]];
    const head = nodes[0]!;
    let tail = nodes[nodes.length - 1]!;
    let closed = head === tail;
    while (!closed) {
      let found = false;
      // The first unused way (in member order) that starts or ends at the tail.
      for (const j of ends.get(tail) ?? []) {
        if (used[j]) continue;
        const [otherId, other] = ways[j]!;
        if (other[0] === tail) {
          ring.push([otherId, false]);
          tail = other[other.length - 1]!;
        } else if (other[other.length - 1] === tail) {
          ring.push([otherId, true]);
          tail = other[0]!;
        } else continue;
        used[j] = true;
        found = true;
        break;
      }
      if (!found) break;
      closed = head === tail;
    }
    if (closed) rings.push(ring);
  });
  return rings;
}

/** Tags with a value (the compact query writes missing ones as ""). */
function cleanTags(tags: Record<string, unknown> | undefined): Tags {
  const out: Tags = {};
  for (const [k, v] of Object.entries(tags ?? {})) if (v !== null && v !== undefined && v !== "") out[k] = String(v);
  return out;
}

/** The snapshot file from the two Overpass answers (pure: the parity fixture checks it). */
export function buildSnapshot(tagsAnswer: OverpassAnswer, geometryAnswer: OverpassAnswer, area: number[], dates: string[]): BordersSnapshot {
  const statesTags = new Map(tagsAnswer.elements.map((e) => [Number(e.id), cleanTags(e.tags)]));
  const relations = new Map(geometryAnswer.elements.filter((e) => e.type === "relation").map((e) => [Number(e.id), e]));
  const ways = new Map(geometryAnswer.elements.filter((e) => e.type === "way").map((e) => [Number(e.id), e]));
  const tolerance = toleranceFor(area);
  const arcOf = new Map<number, number>();
  const arcs: number[][] = [];
  const maritime: number[] = [];

  const arcRef = (wayId: number, reverse: boolean): number => {
    let index = arcOf.get(wayId);
    if (index === undefined) {
      const way = ways.get(wayId)!;
      const points = (way.geometry ?? []).map((p): [number, number] => [Number(p.lon), Number(p.lat)]);
      index = arcs.length;
      arcOf.set(wayId, index);
      arcs.push(encodeArc(simplify(points, tolerance)));
      if (way.tags?.maritime === "yes") maritime.push(index);
    }
    return reverse ? ~index : index;
  };

  const states: SnapshotState[] = [];
  for (const relId of [...relations.keys()].sort((a, b) => a - b)) {
    const tags = statesTags.get(relId);
    if (!tags) continue;
    const members = relations.get(relId)!.members ?? [];
    const rings: Record<"outer" | "inner", number[][]> = { outer: [], inner: [] };
    for (const role of ["outer", "inner"] as const) {
      const roleWays = members
        .filter((m) => m.type === "way" && (m.role || "outer") === role && ways.has(Number(m.ref)))
        .map((m): [number, number[]] => [Number(m.ref), (ways.get(Number(m.ref))!.nodes ?? []).map(Number)]);
      rings[role] = chainRings(roleWays).map((ring) => ring.map(([wayId, rev]) => arcRef(wayId, rev)));
    }
    if (!rings.outer.length) continue;
    const names: SnapshotState["names"] = {};
    for (const lang of NAME_LANGS) {
      const name = tags[`name:${lang}`];
      if (name) names[lang] = name;
    }
    states.push({ id: relId, name: tags.name ?? "", names, start: tags.start_date ?? "", end: tags.end_date ?? "", outer: rings.outer, inner: rings.inner });
  }
  return {
    version: SNAPSHOT_VERSION,
    source: "OpenHistoricalMap",
    license: "CC0-1.0",
    url: "https://www.openhistoricalmap.org",
    area,
    dates,
    quant: QUANT,
    arcs,
    maritime,
    states,
  };
}

// -- Overpass -----------------------------------------------------------------------------------------

export function statesQuery(area: number[]): string {
  const [w, s, e, n] = area;
  const names = NAME_LANGS.map((lang) => `"name:${lang}"=t["name:${lang}"]`).join(",");
  return (
    "[out:json][timeout:120];" +
    `relation["boundary"="administrative"]["admin_level"="2"](${s},${w},${n},${e});` +
    `convert rel ::id=id(),name=t["name"],${names},` +
    'start_date=t["start_date"],end_date=t["end_date"];out;'
  );
}

export const geometryQuery = (ids: number[]): string => `[out:json][timeout:180];relation(id:${ids.join(",")});out skel qt;way(r);out geom qt;`;

/** Ids of the states that exist at any of the dates. */
export function selectStates(tagsAnswer: OverpassAnswer, dates: string[]): number[] {
  const whens = dates.map(decimalDate).filter((w): w is number => w !== null);
  return tagsAnswer.elements
    .filter((e) => whens.some((w) => validAt(cleanTags(e.tags), w)))
    .map((e) => Number(e.id))
    .sort((a, b) => a - b)
    .slice(0, MAX_STATES);
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("cancelled"));
    });
  });

/** One Overpass request; a busy server (429, 504) is asked once more after a pause. */
export async function overpass(fetchFn: Fetch, query: string, signal: AbortSignal): Promise<OverpassAnswer> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let r: Response;
    try {
      r = await fetchFn(OVERPASS_URL, { method: "POST", body: new URLSearchParams({ data: query }), signal });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new Error(`OpenHistoricalMap is not reachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    if ((r.status === 429 || r.status === 504) && attempt === 0) {
      await pause(5000, signal);
      continue;
    }
    if (r.status !== 200) throw new Error(`OpenHistoricalMap answered HTTP ${r.status}`);
    let data: OverpassAnswer;
    try {
      data = (await r.json()) as OverpassAnswer;
    } catch {
      throw new Error("OpenHistoricalMap sent a broken answer");
    }
    if (data.remark && !data.elements?.length) throw new Error(`OpenHistoricalMap: ${String(data.remark).slice(0, 200)}`);
    return data;
  }
  throw new Error("OpenHistoricalMap is busy; try again later");
}

export interface BordersRequest {
  path: string;
  area: number[];
  dates: string[];
}

export function checkRequest(p: Record<string, unknown>): BordersRequest {
  const path = String(p.path ?? "");
  if (!PATH_RE.test(path)) throw new Error(`bad borders path: ${path}`);
  const area = Array.isArray(p.area) ? p.area.map(Number) : [];
  const [w, s, e, n] = area;
  if (area.length !== 4 || !(w! >= -540 && w! < e! && e! <= 540 && s! >= -90 && s! < n! && n! <= 90)) throw new Error(`bad area: ${JSON.stringify(p.area)}`);
  const dates = Array.isArray(p.dates) ? p.dates.map(String) : [];
  if (dates.length < 1 || dates.length > 4 || dates.some((d) => decimalDate(d) === null)) throw new Error(`bad dates: ${JSON.stringify(p.dates)}`);
  return { path, area, dates };
}

export function bordersHandlers(store: KeyValueStore, fetchFn: Fetch, projectIdOf: (directory: string) => string): Record<string, JobHandler> {
  const borders: JobHandler = async (ctx) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const req = checkRequest(ctx.params);
    const key = mediaKey(projectId, req.path);
    if (await store.get<Blob>("media", key)) return { path: req.path, cached: true };
    ctx.progress(0.05, "OpenHistoricalMap: states");
    const tags = await overpass(fetchFn, statesQuery(req.area), ctx.signal);
    const ids = selectStates(tags, req.dates);
    ctx.progress(0.3, `OpenHistoricalMap: ${ids.length} state(s)`);
    const geometry = ids.length ? await overpass(fetchFn, geometryQuery(ids), ctx.signal) : { elements: [] };
    ctx.progress(0.8, "simplifying");
    const snapshot = buildSnapshot(tags, geometry, req.area, req.dates);
    await store.put("media", key, new Blob([JSON.stringify(snapshot)], { type: "application/json" }));
    ctx.progress(1, `${snapshot.states.length} state(s)`);
    return { path: req.path, cached: false, states: snapshot.states.length };
  };
  return { "maps.borders": borders };
}
