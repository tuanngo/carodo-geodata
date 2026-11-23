// Toll stations from OSM booths (Overpass `out center tags`): one feature per station, its booths as points.
import { distanceM, roundCoord } from "./osm.mjs";

// Booths of one name this close are one station: OSM draws a station's lanes, both directions and an
// interchange's two ramps as several booths, up to ~2 km apart (2026-11-23: 12 interchanges).
// Every booth is kept as a point: a car passes one ramp's booth, and the mainline between the ramps
// passes none, so a station is never a circle around its ramps.
const SAME_NAME_M = 2_000;
// Nameless booths this close are one (they are counted, then left out).
const NAMELESS_M = 150;
// Stations of two names whose booths stand this close are one plaza ("Phú Mỹ" and "Cầu Phú Mỹ",
// ~20 m apart, 2026-11-23).
const SAME_PLAZA_M = 60;
// Booths of one station this close are one point (a booth drawn as a node and as a way).
const SAME_POINT_M = 5;
// A check point this close to one of the station's booths matches it.
const CHECK_M = 50;

const PREFIX = /^trạm\s+thu\s+phí\s*/iu;

// The station's names, the prefix written one way ("Trạm thu phí …"); null for none or "Trạm thu phí" alone.
export function stationName(tags) {
  const raw = tags.name?.trim();
  if (!raw) return null;
  const own = raw.replace(PREFIX, "").trim();
  if (!own) return null;
  const vi = PREFIX.test(raw) ? `Trạm thu phí ${own}` : own;
  const en = tags["name:en"]?.trim() || (PREFIX.test(raw) ? `${own} toll station` : own);
  const enShort = en.replace(/\s+toll\s+(gate|station|plaza)$/iu, "").trim() || own;
  return { name: { vi, en }, shortName: { vi: own, en: tags["name:en"] ? enShort : own } };
}

// Booths → stations. First booths of one name (whatever its case) within `SAME_NAME_M`, nameless
// within `NAMELESS_M` (then dropped); then stations whose booths stand within `SAME_PLAZA_M` are one,
// under the station's own name ("Trạm thu phí …") before a road's, then the name of the most booths. Returns the
// features, sorted by id, and the counts dropped.
export function clusterStations(elements, catalogue) {
  const booths = elements
    .map((e) => ({ e, lon: e.lon ?? e.center?.lon, lat: e.lat ?? e.center?.lat, names: stationName(e.tags ?? {}), prefixed: PREFIX.test(e.tags?.name ?? "") }))
    .filter((b) => b.lon !== undefined && b.lat !== undefined);
  const key = (b) => b.names?.name.vi.toLocaleLowerCase("vi") ?? null;
  const near = (a, b, m) => distanceM([a.lon, a.lat], [b.lon, b.lat]) <= m;
  const byName = linkage(booths, (a, b) => key(a) === key(b) && near(a, b, key(a) ? SAME_NAME_M : NAMELESS_M));
  const dropped = { unnamed: 0, denied: 0 };
  const named = byName.filter((c) => {
    if (c[0].names) return true;
    dropped.unnamed++;
    return false;
  });
  const stations = linkage(named, (a, b) => a.some((x) => b.some((y) => near(x, y, SAME_PLAZA_M)))).map((group) => group.flat());
  const features = [];
  for (const cluster of stations) {
    const first = cluster.map((b) => b.e).sort((a, b) => (a.type === b.type ? a.id - b.id : a.type < b.type ? -1 : 1))[0];
    const id = `${first.type}/${first.id}`;
    if (catalogue.deny.includes(id)) { dropped.denied++; continue; }
    // A name reviewed by hand where OSM's booths disagree (the catalogue's `rename`, by station id).
    const renamed = catalogue.rename?.[id];
    const names = renamed ? stationName({ name: renamed }) : stationNames(cluster, key);
    const points = [];
    for (const b of cluster) {
      const point = [roundCoord(b.lon), roundCoord(b.lat)];
      if (!points.some((p) => distanceM(p, point) <= SAME_POINT_M)) points.push(point);
    }
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const lons = points.map((p) => p[0]);
    const lats = points.map((p) => p[1]);
    const bbox = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
    features.push({ id, kind: "toll", ...names, bbox, geometry: { type: "points", points } });
  }
  features.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { features, dropped };
}

// The station's own name before a road's, then the name of the most booths (by key); then its most
// written spelling.
function stationNames(cluster, key) {
  const groups = new Map();
  for (const b of cluster) {
    const k = key(b);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(b);
  }
  const own = (g) => Number(g.some((x) => x.prefixed));
  const [chosen] = [...groups.values()].sort((a, b) => own(b) - own(a) || b.length - a.length);
  const spellings = new Map();
  for (const b of chosen) spellings.set(b.e.tags.name, [...(spellings.get(b.e.tags.name) ?? []), b]);
  const [spelling] = [...spellings.values()].sort((a, b) => b.length - a.length);
  return spelling[0].names;
}

// Single-linkage groups of `items` under `linked(a, b)`.
function linkage(items, linked) {
  const groups = [];
  const seen = new Set();
  for (const start of items) {
    if (seen.has(start)) continue;
    const group = [start];
    seen.add(start);
    for (let i = 0; i < group.length; i++) {
      for (const other of items) {
        if (!seen.has(other) && linked(group[i], other)) {
          group.push(other);
          seen.add(other);
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

// The build's checks; an empty list means they pass.
export function checkPointFeatures(features, catalogue) {
  const problems = [];
  const [minLon, minLat, maxLon, maxLat] = catalogue.box;
  const ids = new Set();
  for (const f of features) {
    if (ids.has(f.id)) problems.push(`${f.id}: duplicate id`);
    ids.add(f.id);
    const outside = f.geometry.points.some(([lon, lat]) => lon < minLon || lon > maxLon || lat < minLat || lat > maxLat);
    if (outside) problems.push(`${f.id}: outside the box`);
  }
  for (const check of catalogue.checks) {
    const hits = features.filter((f) => f.shortName.vi.includes(check.expectNameContains) && f.geometry.points.some((p) => distanceM([check.lon, check.lat], p) <= CHECK_M));
    if (hits.length !== 1) problems.push(`check "${check.what}": ${hits.length} stations named "${check.expectNameContains}" near it`);
  }
  return problems;
}
