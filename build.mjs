// Builds one geodata layer: node build.mjs <layer> [--refetch]
//
// layers/<layer>/catalogue.json  what the layer holds (ids, names, source, tolerance), reviewed by hand
// cache/<layer>/                 the source geometry as fetched (gitignored; --refetch fetches again)
// dist/<layer>.json              the built file the app bundles (format: README.md)
//
// The build fails, writing nothing, unless every feature has geometry and every check point (its
// administrative centre where the source names one, and a point inside its source polygon) falls in
// that feature and in no other after simplification.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildLineFeatures, checkLineFeatures } from "./lib/osm.mjs";
import { checkPointFeatures, clusterStations } from "./lib/tolls.mjs";

const FORMAT = 1;
const layer = process.argv[2];
const refetch = process.argv.includes("--refetch");
if (!layer) fail("usage: node build.mjs <layer> [--refetch]");

const catalogue = JSON.parse(readFileSync(join("layers", layer, "catalogue.json"), "utf8"));
const cacheDir = join("cache", layer);
mkdirSync(cacheDir, { recursive: true });
mkdirSync("dist", { recursive: true });

if (catalogue.geometry === "line") {
  // Lines from OSM tags (Overpass), joined per tube; checks before anything is written.
  const elements = await overpass(catalogue.source.query, join(cacheDir, "_overpass.json"));
  const { features, dropped } = buildLineFeatures(elements.filter((e) => e.type === "way"), catalogue);
  const problems = checkLineFeatures(features, catalogue);
  if (problems.length) fail(problems.join("\n"));
  const text = writeLayer(features, {});
  console.log(`dist/${layer}.json: ${features.length} features (dropped ${JSON.stringify(dropped)}), ${text.length} bytes; checks passed`);
  process.exit(0);
}
if (catalogue.geometry === "point") {
  // Toll stations: booths merged per station; checks before anything is written.
  const elements = await overpass(catalogue.source.query, join(cacheDir, "_overpass.json"));
  const { features, dropped } = clusterStations(elements, catalogue);
  const problems = checkPointFeatures(features, catalogue);
  if (problems.length) fail(problems.join("\n"));
  const text = writeLayer(features, {});
  console.log(`dist/${layer}.json: ${features.length} features from ${elements.length} booths (dropped ${JSON.stringify(dropped)}), ${text.length} bytes; checks passed`);
  process.exit(0);
}
if (catalogue.geometry !== "polygon") fail(`${layer}: unknown geometry ${catalogue.geometry}`);

// 1. Source geometry, one file per feature.
const sources = {
  // OSM relations assembled into polygons by polygons.openstreetmap.fr (params=0: not simplified).
  "osm-relations": (id) => `https://polygons.openstreetmap.fr/get_geojson.py?id=${id}&params=0`,
};
const sourceURL = sources[catalogue.source.kind];
if (!sourceURL) fail(`unknown source kind ${catalogue.source.kind}`);

for (const feature of catalogue.features) {
  const path = join(cacheDir, `${feature.id}.geojson`);
  if (existsSync(path) && !refetch) continue;
  const rels = [feature.osmRelation, ...(feature.includeRelations ?? [])];
  const polys = [];
  for (const rel of rels) {
    const relPath = join(cacheDir, `_rel_${rel}.geojson`);
    if (!existsSync(relPath) || refetch) {
      const response = await fetch(sourceURL(rel), { headers: { "User-Agent": "carodo-geodata/1 (build script)" } });
      if (!response.ok) fail(`relation ${rel}: HTTP ${response.status}`);
      writeFileSync(relPath, await response.text());
      await new Promise((resolve) => setTimeout(resolve, 1000)); // one request a second: a shared public service
    }
    const geom = JSON.parse(readFileSync(relPath, "utf8"));
    polys.push(...polygonsOf(geom));
  }
  writeFileSync(path, JSON.stringify({ type: "MultiPolygon", coordinates: polys }));
}

// 2. One FeatureCollection of MultiPolygons, each tagged with its id.
const raw = {
  type: "FeatureCollection",
  features: catalogue.features.map((feature) => {
    const geometry = JSON.parse(readFileSync(join(cacheDir, `${feature.id}.geojson`), "utf8"));
    const polygons = polygonsOf(geometry);
    if (polygons.length === 0) fail(`${feature.id}: no polygon in the source`);
    return { type: "Feature", properties: { id: feature.id }, geometry: { type: "MultiPolygon", coordinates: polygons } };
  }),
};
const rawPath = join(cacheDir, "_raw.geojson");
writeFileSync(rawPath, JSON.stringify(raw));

// 3. Simplify with mapshaper: shared borders are one arc, so neighbours stay gap- and overlap-free.
const simplifiedPath = join(cacheDir, "_simplified.geojson");
const innerPath = join(cacheDir, "_inner.geojson");
const mapshaper = join("node_modules", ".bin", "mapshaper");
execFileSync(mapshaper, ["-i", rawPath, "-simplify", "dp", `interval=${catalogue.toleranceM}`, "keep-shapes",
  "-o", "precision=0.00001", "format=geojson", simplifiedPath], { stdio: "inherit" });
execFileSync(mapshaper, ["-i", rawPath, "-points", "inner", "-o", "format=geojson", innerPath], { stdio: "inherit" });

const simplified = JSON.parse(readFileSync(simplifiedPath, "utf8"));
const byID = new Map(simplified.features.map((f) => [f.properties.id, polygonsOf(f.geometry)]));
const inner = new Map(JSON.parse(readFileSync(innerPath, "utf8")).features.map((f) => [f.properties.id, f.geometry.coordinates]));

// 4. Checks.
const problems = [];
for (const feature of catalogue.features) {
  if (!byID.get(feature.id)?.length) problems.push(`${feature.id}: no polygon after simplification`);
  const points = [
    ...(feature.adminCentres ?? []).map((c) => ({ what: `admin centre ${c.osmNode}`, lon: c.lon, lat: c.lat })),
    { what: "inner point", lon: inner.get(feature.id)[0], lat: inner.get(feature.id)[1] },
  ];
  for (const point of points) {
    const hits = [...byID].filter(([, polygons]) => contains(polygons, point.lon, point.lat)).map(([id]) => id);
    if (hits.length !== 1 || hits[0] !== feature.id) problems.push(`${feature.id}: ${point.what} falls in [${hits.join(", ")}]`);
  }
}
if (problems.length) fail(problems.join("\n"));

// 5. The built file.
const text = writeLayer(
  catalogue.features.map((feature) => {
    const polygons = byID.get(feature.id);
    return { id: feature.id, kind: feature.kind, name: feature.name, shortName: feature.shortName, bbox: bbox(polygons), geometry: { type: "polygon", polygons } };
  }),
  { toleranceM: catalogue.toleranceM },
);
const out = join("dist", `${layer}.json`);

const vertices = [...byID.values()].flat(3).length;
console.log(`${out}: ${catalogue.features.length} features, ${vertices} vertices, ${text.length} bytes; checks passed`);

// The built file: a header, then one feature per line (readable diffs). Returns its text.
function writeLayer(features, extra) {
  const header = {
    format: FORMAT,
    layer,
    version: new Date().toISOString().slice(0, 10),
    description: catalogue.description,
    attribution: catalogue.source.attribution,
    licence: catalogue.source.licence,
    toleranceM: 0,
    ...extra,
  };
  const text = JSON.stringify(header).slice(0, -1) + ',"features":[\n' + features.map((f) => JSON.stringify(f)).join(",\n") + "\n]}\n";
  JSON.parse(text);
  writeFileSync(join("dist", `${layer}.json`), text);
  return text;
}

// Overpass elements, from the cache unless --refetch. Overpass is a shared public service: one
// query, its mirrors in turn, waiting longer after each busy answer (429, 502, 504).
async function overpass(query, cachePath) {
  if (existsSync(cachePath) && !refetch) return JSON.parse(readFileSync(cachePath, "utf8")).elements;
  const hosts = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
  let wait = 20_000;
  for (let attempt = 0; attempt < 6; attempt++) {
    for (const host of hosts) {
      const response = await fetch(host, {
        method: "POST",
        headers: { "User-Agent": "carodo-geodata/1 (build script)", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ data: query }),
      }).catch(() => null);
      const body = response?.ok ? await response.text() : "";
      if (body.startsWith("{")) {
        writeFileSync(cachePath, body);
        return JSON.parse(body).elements;
      }
      console.error(`${host}: ${response?.status ?? "no answer"}, retrying`);
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
    wait *= 2;
  }
  fail("Overpass did not answer");
}

// Polygons as GeoJSON MultiPolygon coordinates: [polygon][ring][[lon, lat]], the first ring outer.
function polygonsOf(geometry) {
  switch (geometry?.type) {
    case "Polygon": return [geometry.coordinates];
    case "MultiPolygon": return geometry.coordinates;
    case "GeometryCollection": return geometry.geometries.flatMap(polygonsOf);
    case "Feature": return polygonsOf(geometry.geometry);
    case "FeatureCollection": return geometry.features.flatMap(polygonsOf);
    default: return [];
  }
}

// Ray casting, holes subtracted.
function contains(polygons, lon, lat) {
  return polygons.some(([outer, ...holes]) => inRing(outer, lon, lat) && !holes.some((hole) => inRing(hole, lon, lat)));
}

function inRing(ring, lon, lat) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function bbox(polygons) {
  const points = polygons.flat(2);
  const lons = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
