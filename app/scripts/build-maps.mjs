// Builds the map data of motion graphics (docs/motion-design.md#карты, ADR 0024) from
// Natural Earth (public domain): two topologies of countries, lakes and rivers — "coarse"
// (1:50m) for wide views and "fine" (1:10m, simplified) for close ones — and a gazetteer of
// country and city names in the four content languages, plus "areas" (ADR 0091): states and
// provinces, islands, peninsulas, seas and other regions, with an outline topology for those
// that have one, and historical names.
//
// Usage: node scripts/build-maps.mjs <folder with Natural Earth GeoJSON>
// The folder needs the files listed in SOURCES (from github.com/nvkelso/natural-earth-vector,
// geojson/). The output goes to src/assets/maps/ and is committed: the build needs no network.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { topology } from "topojson-server";
import { presimplify, simplify, filter, filterWeight, quantile } from "topojson-simplify";
import { quantize } from "topojson-client";

const SOURCES = [
  "ne_50m_admin_0_countries",
  "ne_10m_admin_0_countries",
  "ne_50m_lakes",
  "ne_10m_lakes",
  "ne_50m_rivers_lake_centerlines",
  "ne_10m_rivers_lake_centerlines",
  "ne_10m_populated_places",
  "ne_10m_admin_1_states_provinces",
  "ne_10m_geography_regions_polys",
  "ne_10m_geography_regions_points",
  "ne_10m_geography_marine_polys",
];

/** Historical names (ours, ADR 0091): each points at a present-day name or at coordinates. */
const HISTORICAL = JSON.parse(readFileSync(resolve(import.meta.dirname, "historical-places.json"), "utf8"));
/** Names of big rivers in the four languages, with historical ones (ours, ADR 0092). */
const RIVER_NAMES = JSON.parse(readFileSync(resolve(import.meta.dirname, "river-names.json"), "utf8"));

const src = process.argv[2];
if (!src) {
  console.error("usage: node scripts/build-maps.mjs <folder with Natural Earth GeoJSON>");
  process.exit(1);
}
const out = resolve(import.meta.dirname, "../src/assets/maps");
mkdirSync(out, { recursive: true });

const read = (name) => JSON.parse(readFileSync(join(src, `${name}.geojson`), "utf8"));
const sources = Object.fromEntries(SOURCES.map((n) => [n, read(n)]));

/** Rounds coordinates of a geometry to 5 decimals (about a metre). */
const strip = (features, props) =>
  features.map((f) => ({ type: "Feature", properties: props(f.properties), geometry: f.geometry }));

/** The id of a country: its ISO alpha-3 code where it has one, else Natural Earth's own. */
const countryId = (p) => (p.ISO_A3_EH && p.ISO_A3_EH !== "-99" ? p.ISO_A3_EH : p.ADM0_A3);

/** `keep` is the share of points kept by simplification; `q` the quantization of coordinates. */
function build(level, countries, lakes, rivers, keep, q) {
  let topo = topology(
    {
      countries: { type: "FeatureCollection", features: strip(countries.features, (p) => ({ id: countryId(p) })) },
      lakes: { type: "FeatureCollection", features: strip(lakes.features, () => ({})) },
      rivers: { type: "FeatureCollection", features: strip(rivers.features, () => ({})) },
    },
  );
  const points = (t) => t.arcs.reduce((n, a) => n + a.length, 0);
  const before = points(topo);
  if (keep < 1) {
    topo = presimplify(topo);
    const minWeight = quantile(topo, keep);
    topo = simplify(topo, minWeight);
    // Specks of land smaller than a few simplification triangles are dropped.
    topo = filter(topo, filterWeight(topo, minWeight * 4));
  }
  topo = quantize(topo, q);
  // Ids live on the geometries (TopoJSON's place for them); other properties are not kept.
  for (const g of topo.objects.countries.geometries) {
    g.id = g.properties.id;
    delete g.properties;
  }
  for (const name of ["lakes", "rivers"]) for (const g of topo.objects[name].geometries) delete g.properties;
  const file = join(out, `world-${level}.json`);
  writeFileSync(file, JSON.stringify(topo));
  console.log(`${file}: ${(JSON.stringify(topo).length / 1024).toFixed(0)} KiB, ${points(topo)} of ${before} points`);
}

const majorRivers = (fc, rank) => ({ ...fc, features: fc.features.filter((f) => (f.properties.scalerank ?? 99) <= rank && f.geometry) });
const majorLakes = (fc, rank) => ({ ...fc, features: fc.features.filter((f) => (f.properties.scalerank ?? 99) <= rank && f.geometry) });

build(
  "coarse",
  sources.ne_50m_admin_0_countries,
  sources.ne_50m_lakes,
  majorRivers(sources.ne_50m_rivers_lake_centerlines, 6),
  0.5,
  4e4,
);
build(
  "fine",
  sources.ne_10m_admin_0_countries,
  majorLakes(sources.ne_10m_lakes, 7),
  majorRivers(sources.ne_10m_rivers_lake_centerlines, 8),
  0.3,
  2e5,
);

// -- gazetteer ----------------------------------------------------------------------------------

const norm = (s) =>
  String(s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const namesOf = (values) => [...new Set(values.flatMap((v) => String(v ?? "").split(/[|;]/)).map(norm).filter(Boolean))];
const r = (v) => Math.round(v * 1e3) / 1e3;

const countries = sources.ne_10m_admin_0_countries.features.map((f) => {
  const p = f.properties;
  return [
    countryId(p),
    namesOf([p.NAME, p.NAME_LONG, p.ADMIN, p.SOVEREIGNT, p.GEOUNIT, p.FORMAL_EN, p.NAME_ALT, p.NAME_EN, p.NAME_RU, p.NAME_DE, p.NAME_ES, p.ISO_A3_EH, p.ADM0_A3]).join("|"),
    r(p.LABEL_X),
    r(p.LABEL_Y),
  ];
});
const places = sources.ne_10m_populated_places.features
  .map((f) => {
    const p = f.properties;
    return [
      namesOf([p.NAME, p.NAMEASCII, p.NAMEALT, p.NAMEPAR, p.NAME_EN, p.NAME_RU, p.NAME_DE, p.NAME_ES, p.LS_NAME]).join("|"),
      r(p.LONGITUDE),
      r(p.LATITUDE),
      // Bigger places win when names repeat (Paris, France before Paris, Texas).
      p.SCALERANK,
      Math.round((p.POP_MAX ?? 0) / 1000),
    ];
  })
  .sort((a, b) => a[3] - b[3] || b[4] - a[4])
  .map(([names, lon, lat]) => [names, lon, lat]);

// -- areas (ADR 0091) -----------------------------------------------------------------------------

/** Kinds of Natural Earth regions a map can find and outline. */
const AREA_CLASSES = new Set([
  "Island", "Island group", "Peninsula", "Pen/cape", "Isthmus", "Desert", "Plateau", "Geoarea", "Plain", "Range/mtn",
  "Delta", "Basin", "Lowland", "Valley", "Depression", "Tundra", "Wetlands", "Foothills", "Coast",
]);

/** Signed area and centroid of a ring of [lon, lat] points. */
function ringCentroid(ring) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x0, y0] = ring[j];
    const [x1, y1] = ring[i];
    const k = x0 * y1 - x1 * y0;
    a += k;
    cx += (x0 + x1) * k;
    cy += (y0 + y1) * k;
  }
  return a ? { area: Math.abs(a / 2), x: cx / (3 * a), y: cy / (3 * a) } : { area: 0, x: ring[0][0], y: ring[0][1] };
}

/** Where the name of an area goes: the centroid of its biggest part. */
function labelOf(geometry) {
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  let best = null;
  for (const p of polygons) {
    const c = ringCentroid(p[0]);
    if (!best || c.area > best.area) best = c;
  }
  return best ? [r(best.x), r(best.y)] : [0, 0];
}

const regionPolys = sources.ne_10m_geography_regions_polys.features
  .filter((f) => f.geometry && AREA_CLASSES.has(f.properties.FEATURECLA))
  .sort((a, b) => (a.properties.SCALERANK ?? 9) - (b.properties.SCALERANK ?? 9));
const states = sources.ne_10m_admin_1_states_provinces.features
  .filter((f) => f.geometry)
  .sort((a, b) => (a.properties.labelrank ?? 9) - (b.properties.labelrank ?? 9) || (a.properties.scalerank ?? 9) - (b.properties.scalerank ?? 9));
// Named lakes are areas too (ADR 0092): filled and outlined when a map shows them.
const lakes = sources.ne_10m_lakes.features
  .filter((f) => f.geometry && f.properties.name && (f.properties.scalerank ?? 9) <= 8)
  .sort((a, b) => (a.properties.scalerank ?? 9) - (b.properties.scalerank ?? 9));
// States come first: "California" is the state, not the peninsula of Baja California.
const outlined = [...states, ...regionPolys, ...lakes];
const areaId = (i) => `a${i}`;

// -- rivers (ADR 0092) ------------------------------------------------------------------------------

/** Joins the pieces of a river end to start, so it can be drawn from its source to its mouth. */
function chain(lines) {
  const key = ([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`;
  const rest = lines.map((l) => [...l]);
  const out = [];
  while (rest.length) {
    // Start from a piece nothing flows into: the source.
    const ends = new Set(rest.map((l) => key(l.at(-1))));
    const startAt = Math.max(0, rest.findIndex((l) => !ends.has(key(l[0]))));
    let line = rest.splice(startAt, 1)[0];
    for (;;) {
      const next = rest.findIndex((l) => key(l[0]) === key(line.at(-1)));
      if (next < 0) break;
      line = [...line, ...rest.splice(next, 1)[0].slice(1)];
    }
    out.push(line);
  }
  // The longest run first: it is drawn first.
  return out.sort((a, b) => b.length - a.length);
}

const linesOf = (g) => (g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : []);
const riverGroup = new Map();
RIVER_NAMES.forEach((entry, i) => entry.ne.forEach((n) => riverGroup.set(n, i)));
const riverParts = new Map();
for (const f of sources.ne_10m_rivers_lake_centerlines.features) {
  const p = f.properties;
  if (!f.geometry || !p.name || (p.scalerank ?? 99) > 8) continue;
  const known = riverGroup.get(p.name);
  const id = known !== undefined ? `k${known}` : `n${p.name}`;
  const item = riverParts.get(id) ?? { names: known !== undefined ? [RIVER_NAMES[known].names] : [], lines: [], rank: 99, known: known !== undefined };
  // A river of the table has its names there; Natural Earth's are for the others.
  if (known === undefined) item.names.push(p.name, p.name_alt, p.name_en);
  item.lines.push(...linesOf(f.geometry));
  item.rank = Math.min(item.rank, p.scalerank ?? 99);
  riverParts.set(id, item);
}
for (const [i, entry] of RIVER_NAMES.entries()) {
  if (!riverParts.has(`k${i}`)) console.warn(`river-names.json: "${entry.ne[0]}" is not in Natural Earth`);
}
const rivers = [...riverParts.values()].sort((a, b) => a.rank - b.rank);
const riverId = (i) => `r${i}`;

// The outlines: one topology, simplified hard (an outline is drawn thin, over the map's own coasts).
{
  let topo = topology({
    countries: { type: "FeatureCollection", features: outlined.map((f, i) => ({ type: "Feature", properties: { id: areaId(i) }, geometry: f.geometry })) },
    lakes: { type: "FeatureCollection", features: [] },
    rivers: {
      type: "FeatureCollection",
      features: rivers.map((river, i) => ({
        type: "Feature",
        properties: { id: riverId(i) },
        geometry: { type: "MultiLineString", coordinates: chain(river.lines) },
      })),
    },
  });
  topo = presimplify(topo);
  topo = simplify(topo, quantile(topo, 0.06));
  topo = quantize(topo, 1e5);
  for (const g of [...topo.objects.countries.geometries, ...topo.objects.rivers.geometries]) {
    g.id = g.properties.id;
    delete g.properties;
  }
  writeFileSync(join(out, "areas.json"), JSON.stringify(topo));
  console.log(`areas: ${outlined.length} outlines, ${rivers.length} rivers, ${(JSON.stringify(topo).length / 1024).toFixed(0)} KiB`);
}

const regionNames = (p) => namesOf([p.NAME, p.NAMEALT, p.LABEL, p.NAME_EN, p.NAME_RU, p.NAME_DE, p.NAME_ES]);
const lowerNames = (p) => namesOf([p.name, p.namealt, p.name_alt, p.label, p.name_en, p.name_ru, p.name_de, p.name_es]);
/** A river's entry: its name goes to the middle of its longest run. */
const riverEntry = (river, i) => {
  const line = chain(river.lines)[0];
  const [lon, lat] = line[Math.floor(line.length / 2)];
  return [namesOf(river.names).join("|"), r(lon), r(lat), riverId(i)];
};
/**
 * Areas: names joined by "|", lon, lat, and the outline ("a12"), the river ("r3"), the country
 * id, or "". The first entry of a name wins: big rivers of the table come first ("Danube" is
 * the river, not a Serbian district), then states, regions and lakes, then other rivers.
 */
const areas = [
  ...rivers.map((river, i) => (river.known ? riverEntry(river, i) : null)).filter(Boolean),
  ...outlined.map((f, i) => {
    const p = f.properties;
    const lake = p.featurecla === "Lake" || p.featurecla === "Reservoir" || p.featurecla === "Alkaline Lake";
    const names = p.FEATURECLA
      ? regionNames(p)
      : lake
        ? namesOf([p.name, p.name_alt, p.name_abb, p.name_en, p.name_ru, p.name_de, p.name_es])
        : namesOf([p.name, p.name_alt, p.name_en, p.name_ru, p.name_de, p.name_es, p.woe_name, p.gn_name, p.name_local]);
    const [lon, lat] = p.FEATURECLA || lake ? labelOf(f.geometry) : [r(p.longitude), r(p.latitude)];
    return [names.join("|"), lon, lat, areaId(i)];
  }),
  ...rivers.map((river, i) => (river.known ? null : riverEntry(river, i))).filter(Boolean),
  ...sources.ne_10m_geography_regions_points.features.map((f) => [lowerNames(f.properties).join("|"), r(f.properties.long_x), r(f.properties.lat_y), ""]),
  ...sources.ne_10m_geography_marine_polys.features
    .filter((f) => f.geometry)
    .sort((a, b) => (a.properties.scalerank ?? 9) - (b.properties.scalerank ?? 9))
    .map((f) => [lowerNames(f.properties).join("|"), ...labelOf(f.geometry), ""]),
].filter(([names]) => names);

// Historical names point at what is there today: its place, and its outline where it has one.
const lookup = new Map();
for (const [names, lon, lat] of places) for (const n of names.split("|")) if (!lookup.has(n)) lookup.set(n, [lon, lat, ""]);
for (const [id, names, lon, lat] of countries) for (const n of names.split("|")) if (!lookup.has(n)) lookup.set(n, [lon, lat, id]);
for (const [names, lon, lat, ref] of areas) for (const n of names.split("|")) if (!lookup.has(n)) lookup.set(n, [lon, lat, ref]);
for (const h of HISTORICAL) {
  const names = namesOf([h.names]).join("|");
  if (h.to) {
    const hit = lookup.get(norm(h.to));
    if (!hit) throw new Error(`historical-places.json: "${h.to}" is not on the map`);
    areas.push([names, hit[0], hit[1], h.outline === false ? "" : hit[2]]);
  } else {
    areas.push([names, r(h.lon), r(h.lat), ""]);
  }
}

const gazetteer = { countries, places, areas };
writeFileSync(join(out, "gazetteer.json"), JSON.stringify(gazetteer));
console.log(
  `gazetteer: ${countries.length} countries, ${places.length} places, ${areas.length} areas, ${(JSON.stringify(gazetteer).length / 1024).toFixed(0)} KiB`,
);
