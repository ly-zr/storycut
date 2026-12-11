// Builds the map data of motion graphics (docs/motion-design.md#карты, ADR 0024) from
// Natural Earth (public domain): two topologies of countries, lakes and rivers — "coarse"
// (1:50m) for wide views and "fine" (1:10m, simplified) for close ones — and a gazetteer of
// country and city names in the four content languages.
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
];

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
const gazetteer = { countries, places };
writeFileSync(join(out, "gazetteer.json"), JSON.stringify(gazetteer));
console.log(`gazetteer: ${countries.length} countries, ${places.length} places, ${(JSON.stringify(gazetteer).length / 1024).toFixed(0)} KiB`);
