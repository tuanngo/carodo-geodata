import { test } from "node:test";
import assert from "node:assert/strict";
import { joinWays, lengthM, roundCoord, tunnelName } from "./osm.mjs";

// An Overpass way as `out body geom` gives it: node ids and their coordinates.
function way(id, nodes, tags = {}) {
  return { type: "way", id, tags: { highway: "trunk", tunnel: "yes", ...tags }, nodes, geometry: nodes.map((n) => ({ lon: 108 + n / 1000, lat: 11 })) };
}

test("joinWays joins consecutive ways sharing a node into one line", () => {
  const lines = joinWays([way(1, [1, 2], { name: "Hầm A" }), way(2, [2, 3], { name: "Hầm A" })]);
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].wayIDs, [1, 2]);
  assert.deepEqual(lines[0].coordinates.map(([lon]) => Math.round((lon - 108) * 1000)), [1, 2, 3]);
});

test("joinWays joins a way drawn the other way when the road is two-way", () => {
  const lines = joinWays([way(1, [1, 2], { name: "Hầm A" }), way(2, [3, 2], { name: "Hầm A" })]);
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].coordinates.map(([lon]) => Math.round((lon - 108) * 1000)), [1, 2, 3]);
});

test("joinWays keeps two tunnels of different names apart where they meet", () => {
  assert.equal(joinWays([way(1, [1, 2], { name: "Hầm A" }), way(2, [2, 3], { name: "Hầm B" })]).length, 2);
});

test("joinWays keeps two one-way tubes as two features", () => {
  const lines = joinWays([way(1, [1, 2], { name: "Hầm A", oneway: "yes" }), way(2, [4, 3], { name: "Hầm A", oneway: "yes" })]);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => line.oneway));
});

test("joinWays never joins a one-way way against its direction", () => {
  const lines = joinWays([way(1, [1, 2], { name: "Hầm A", oneway: "yes" }), way(2, [3, 2], { name: "Hầm A", oneway: "yes" })]);
  assert.equal(lines.length, 2);
});

// Haversine on the app's radius (carodo-ios `Geo.earthRadiusM`), so a tunnel's length compares
// with the app's straight line between two fixes.
test("lengthM of 0.01° along a meridian is about 1,111.9 m", () => {
  assert.ok(Math.abs(lengthM([[108, 11], [108, 11.01]]) - 1111.95) < 0.5);
});

test("roundCoord keeps 1e-5 degrees", () => {
  assert.equal(roundCoord(106.123456789), 106.12346);
});

test("tunnelName prefers tunnel:name, then name, then the road's ref", () => {
  assert.deepEqual(tunnelName({ "tunnel:name": "Hầm Hải Vân", name: "QL1", "tunnel:name:en": "Hai Van Tunnel" }), { vi: "Hầm Hải Vân", en: "Hai Van Tunnel" });
  assert.deepEqual(tunnelName({ name: "Hầm Thủ Thiêm" }), { vi: "Hầm Thủ Thiêm", en: "Hầm Thủ Thiêm" });
  assert.deepEqual(tunnelName({ ref: "QL1" }), { vi: "Hầm QL1", en: "QL1 tunnel" });
  assert.equal(tunnelName({}), null);
});

import { buildLineFeatures, checkLineFeatures } from "./osm.mjs";

// A straight way east along 11° N, `metres` long, from longitude `lon`.
function eastWay(id, lon, metres, tags) {
  const steps = 4;
  const dLon = metres / 109_257 / steps; // metres per degree of longitude at 11° N
  const nodes = [...Array(steps + 1).keys()].map((i) => id * 100 + i);
  return { type: "way", id, nodes, tags: { highway: "motorway", tunnel: "yes", ...tags }, geometry: nodes.map((_, i) => ({ lon: lon + i * dLon, lat: 11 })) };
}

const catalogue = { minLengthM: 300, box: [102.1, 8.1, 109.5, 23.4], deny: [], checks: [], settings: { "way/7": "mountain" } };

test("buildLineFeatures keeps a named tube from 300 m, as format 1", () => {
  const { features } = buildLineFeatures([eastWay(7, 106, 350, { name: "Hầm A", "name:en": "A Tunnel", oneway: "yes" })], catalogue);
  assert.equal(features.length, 1);
  const [f] = features;
  assert.equal(f.id, "way/7");
  assert.equal(f.kind, "tunnel");
  assert.deepEqual(f.name, { vi: "Hầm A", en: "A Tunnel" });
  assert.deepEqual(f.shortName, { vi: "A", en: "A" });
  assert.equal(f.oneway, true);
  assert.equal(f.setting, "mountain");
  assert.ok(Math.abs(f.lengthM - 350) <= 1);
  assert.equal(f.geometry.type, "line");
  assert.equal(f.geometry.lines[0].length, 5);
  assert.deepEqual(f.bbox, [106, 11, f.geometry.lines[0][4][0], 11]);
});

test("buildLineFeatures drops a tube under 300 m and counts it", () => {
  const { features, dropped } = buildLineFeatures([eastWay(7, 106, 290, { name: "Hầm A" })], catalogue);
  assert.equal(features.length, 0);
  assert.equal(dropped.short, 1);
});

test("buildLineFeatures drops a nameless tube with no ref, and a denied one", () => {
  const { features, dropped } = buildLineFeatures(
    [eastWay(7, 106, 400, {}), eastWay(8, 106.1, 400, { name: "Hầm B" })],
    { ...catalogue, deny: ["way/8"] },
  );
  assert.equal(features.length, 0);
  assert.equal(dropped.unnamed, 1);
  assert.equal(dropped.denied, 1);
});

test("checkLineFeatures passes a check point near a feature of that name, fails one far or outside the box", () => {
  const { features } = buildLineFeatures([eastWay(7, 106, 400, { name: "Hầm Núi Vung" })], catalogue);
  const near = { what: "near", lon: 106.001, lat: 11.0005, expectNameContains: "Núi Vung" };
  assert.deepEqual(checkLineFeatures(features, { ...catalogue, checks: [near] }), []);
  const far = { ...near, lat: 11.01 };
  assert.equal(checkLineFeatures(features, { ...catalogue, checks: [far] }).length, 1);
  assert.equal(checkLineFeatures(features, { ...catalogue, box: [107, 8, 109, 23] }).length, 1);
});

test("checkLineFeatures fails a tube with no reviewed setting, an unknown one, and a setting for no feature", () => {
  const { features } = buildLineFeatures([eastWay(7, 106, 400, { name: "Hầm A" }), eastWay(8, 106.1, 400, { name: "Hầm B" })], {
    ...catalogue,
    settings: { "way/7": "cave", "way/9": "water" },
  });
  const problems = checkLineFeatures(features, catalogue);
  assert.ok(problems.some((p) => p.startsWith("way/7") && p.includes("no reviewed setting")), "unknown value");
  assert.ok(problems.some((p) => p.startsWith("way/8") && p.includes("no reviewed setting")), "missing");
  assert.ok(checkLineFeatures(features, { ...catalogue, settings: { "way/9": "water" } }).some((p) => p.includes("way/9 is no feature")));
});

test("checkLineFeatures passes tubes that all have a reviewed setting", () => {
  const settings = { "way/7": "mountain", "way/8": "urban" };
  const { features } = buildLineFeatures([eastWay(7, 106, 400, { name: "Hầm A" }), eastWay(8, 106.1, 400, { name: "Hầm B" })], {
    ...catalogue,
    settings,
  });
  assert.deepEqual(checkLineFeatures(features, { ...catalogue, settings }), []);
});
