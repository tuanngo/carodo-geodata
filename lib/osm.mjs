// Pure helpers for layers built from OpenStreetMap tags (Overpass `out body geom`).

// carodo-ios `Geo.earthRadiusM`: a length here compares with the app's distances.
const EARTH_RADIUS_M = 6_371_008.8;

export function roundCoord(value) {
  return Math.round(value * 1e5) / 1e5;
}

// Haversine length of a line of [lon, lat] points.
export function lengthM(coordinates) {
  let total = 0;
  for (let i = 1; i < coordinates.length; i++) total += distanceM(coordinates[i - 1], coordinates[i]);
  return total;
}

export function distanceM([lon1, lat1], [lon2, lat2]) {
  const rad = Math.PI / 180;
  const h = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

// A tunnel's name: its own (`tunnel:name`), else the way's, else the road's ref; null when none.
export function tunnelName(tags) {
  const vi = tags["tunnel:name"] ?? tags.name;
  if (vi) return { vi, en: tags["tunnel:name:en"] ?? tags["name:en"] ?? vi };
  if (tags.ref) return { vi: `Hầm ${tags.ref}`, en: `${tags.ref} tunnel` };
  return null;
}

// Ways joined where one ends at the node the next begins, among ways of one name and one direction
// rule. A one-way way is joined only head to tail; a two-way way may be turned round to join.
export function joinWays(ways) {
  const key = (w) => `${w.tags["tunnel:name"] ?? w.tags.name ?? w.tags.ref ?? ""}|${isOneway(w.tags)}`;
  let chains = ways.map((w) => ({
    key: key(w),
    oneway: isOneway(w.tags),
    wayIDs: [w.id],
    nodes: [...w.nodes],
    coordinates: w.geometry.map((p) => [p.lon, p.lat]),
    tags: w.tags,
  }));
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (const a of chains) {
      for (const b of chains) {
        if (a === b || a.key !== b.key) continue;
        const joined = join(a, b);
        if (joined) {
          chains = chains.filter((c) => c !== a && c !== b).concat(joined);
          merged = true;
          break outer;
        }
      }
    }
  }
  return chains.map(({ key, ...line }) => line);
}

function join(a, b) {
  const last = (c) => c.nodes[c.nodes.length - 1];
  const reversed = (c) => ({ ...c, wayIDs: [...c.wayIDs].reverse(), nodes: [...c.nodes].reverse(), coordinates: [...c.coordinates].reverse() });
  const append = (x, y) => ({ ...x, wayIDs: [...x.wayIDs, ...y.wayIDs], nodes: [...x.nodes, ...y.nodes.slice(1)], coordinates: [...x.coordinates, ...y.coordinates.slice(1)] });
  if (last(a) === b.nodes[0]) return append(a, b);
  if (a.oneway) return null;
  if (last(a) === last(b)) return append(a, reversed(b));
  if (a.nodes[0] === b.nodes[0]) return append(reversed(a), b);
  return null;
}

function isOneway(tags) {
  return tags.oneway === "yes" || tags.oneway === "1" || tags.highway === "motorway";
}

// A tunnel's setting, reviewed by hand per tube in the catalogue's `settings` (data the app reads:
// never renamed).
export const TUNNEL_SETTINGS = ["mountain", "water", "urban"];

// Format-1 line features from Overpass ways: joined per tube, named, from `minLengthM`, not denied.
// Returns the features (sorted by id) and what was dropped, counted.
export function buildLineFeatures(ways, catalogue) {
  const dropped = { unnamed: 0, short: 0, denied: 0 };
  const features = [];
  for (const line of joinWays(ways)) {
    const id = `way/${Math.min(...line.wayIDs)}`;
    const name = tunnelName(line.tags);
    if (!name) { dropped.unnamed++; continue; }
    if (catalogue.deny.includes(id)) { dropped.denied++; continue; }
    const coordinates = line.coordinates.map(([lon, lat]) => [roundCoord(lon), roundCoord(lat)]);
    const length = Math.round(lengthM(coordinates));
    if (length < catalogue.minLengthM) { dropped.short++; continue; }
    const lons = coordinates.map((c) => c[0]);
    const lats = coordinates.map((c) => c[1]);
    features.push({
      id,
      kind: "tunnel",
      name,
      shortName: { vi: shortTunnelName(name.vi), en: shortTunnelName(name.en) },
      lengthM: length,
      oneway: line.oneway,
      setting: catalogue.settings?.[id] ?? null,
      bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
      geometry: { type: "line", lines: [coordinates] },
    });
  }
  features.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { features, dropped };
}

// "Hầm Núi Vung" → "Núi Vung", "Nui Vung Tunnel" → "Nui Vung".
function shortTunnelName(name) {
  return name.replace(/^Hầm\s+/u, "").replace(/\s+[Tt]unnel$/u, "");
}

// The build's checks; an empty list means they pass.
export function checkLineFeatures(features, catalogue) {
  const problems = [];
  const [minLon, minLat, maxLon, maxLat] = catalogue.box;
  const ids = new Set();
  for (const f of features) {
    if (ids.has(f.id)) problems.push(`${f.id}: duplicate id`);
    ids.add(f.id);
    if (!f.name?.vi || !f.name?.en) problems.push(`${f.id}: no name`);
    if (f.lengthM < catalogue.minLengthM) problems.push(`${f.id}: ${f.lengthM} m, under ${catalogue.minLengthM} m`);
    const outside = f.geometry.lines.flat().some(([lon, lat]) => lon < minLon || lon > maxLon || lat < minLat || lat > maxLat);
    if (outside) problems.push(`${f.id}: outside the box`);
    if (!TUNNEL_SETTINGS.includes(f.setting)) problems.push(`${f.id} (${f.name?.vi}): no reviewed setting (${TUNNEL_SETTINGS.join(", ")})`);
  }
  for (const id of Object.keys(catalogue.settings ?? {})) {
    if (!ids.has(id)) problems.push(`settings: ${id} is no feature of this build`);
  }
  for (const check of catalogue.checks) {
    const hit = features.some((f) => f.name.vi.includes(check.expectNameContains) && distanceToLineM([check.lon, check.lat], f.geometry.lines[0]) <= 100);
    if (!hit) problems.push(`check "${check.what}": no feature named "${check.expectNameContains}" within 100 m`);
  }
  return problems;
}

// Shortest distance from a point to a line, metres (local equirectangular projection).
export function distanceToLineM([lon, lat], line) {
  const kx = (Math.PI / 180) * EARTH_RADIUS_M * Math.cos((lat * Math.PI) / 180);
  const ky = (Math.PI / 180) * EARTH_RADIUS_M;
  const xy = ([x, y]) => [(x - lon) * kx, (y - lat) * ky];
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = xy(line[i - 1]);
    const [bx, by] = xy(line[i]);
    const dx = bx - ax, dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
