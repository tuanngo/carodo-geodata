import { test } from "node:test";
import assert from "node:assert/strict";
import { clusterStations, stationName, checkPointFeatures } from "./tolls.mjs";

// A booth as Overpass `out center tags` gives it: a node with lat/lon, a way with its centre.
const node = (id, lon, lat, name) => ({ type: "node", id, lon, lat, tags: { barrier: "toll_booth", ...(name ? { name } : {}) } });
const way = (id, lon, lat, name) => ({ type: "way", id, center: { lon, lat }, tags: { barrier: "toll_booth", ...(name ? { name } : {}) } });
const metresEast = (m) => m / 109_257; // degrees of longitude at 11° N

const catalogue = { box: [102.1, 8.1, 109.5, 23.4], deny: [], checks: [] };

test("stationName writes the prefix one way and keeps the station's own name", () => {
  assert.deepEqual(stationName({ name: "Trạm Thu Phí Long Phước" }), {
    name: { vi: "Trạm thu phí Long Phước", en: "Long Phước toll station" },
    shortName: { vi: "Long Phước", en: "Long Phước" },
  });
  assert.deepEqual(stationName({ name: "Trạm Thu Phí Hải Vân", "name:en": "Hai Van Toll Gate" }), {
    name: { vi: "Trạm thu phí Hải Vân", en: "Hai Van Toll Gate" },
    shortName: { vi: "Hải Vân", en: "Hai Van" },
  });
  assert.equal(stationName({ name: "Trạm thu phí" }), null);
  assert.equal(stationName({}), null);
  assert.deepEqual(stationName({ name: "IC11" }).shortName, { vi: "IC11", en: "IC11" });
});

test("clusterStations merges booths of one name within 2 km into one station, every booth kept", () => {
  const { features } = clusterStations(
    [node(30, 106, 11, "Trạm Thu phí Quốc lộ 51"), node(10, 106 + metresEast(300), 11, "Trạm thu phí Quốc lộ 51"), way(5, 106 + metresEast(1800), 11, "Trạm Thu Phí Quốc lộ 51")],
    catalogue,
  );
  assert.equal(features.length, 1);
  const [f] = features;
  assert.equal(f.id, "node/10");
  assert.equal(f.kind, "toll");
  assert.equal(f.geometry.type, "points");
  assert.equal(f.geometry.points.length, 3);
  assert.deepEqual(f.bbox, [106, 11, Math.round((106 + metresEast(1800)) * 1e5) / 1e5, 11]);
});

test("clusterStations keeps booths of one station within 5 m as one point", () => {
  const { features } = clusterStations([node(1, 106, 11, "Trạm thu phí A"), node(2, 106 + metresEast(3), 11, "Trạm thu phí A")], catalogue);
  assert.equal(features[0].geometry.points.length, 1);
});

test("clusterStations keeps two stations of one name 3 km apart", () => {
  const { features } = clusterStations([node(1, 106, 11, "Trạm thu phí A"), node(2, 106 + metresEast(3000), 11, "Trạm thu phí A")], catalogue);
  assert.equal(features.length, 2);
});

test("clusterStations drops nameless stations and counts them, merging their booths within 150 m first", () => {
  const { features, dropped } = clusterStations(
    [node(1, 106, 11), node(2, 106 + metresEast(100), 11, "Trạm thu phí"), node(3, 106 + metresEast(400), 11)],
    catalogue,
  );
  assert.equal(features.length, 0);
  assert.equal(dropped.unnamed, 2);
});

test("clusterStations drops a denied station", () => {
  const { features, dropped } = clusterStations([node(7, 106, 11, "Trạm thu phí A")], { ...catalogue, deny: ["node/7"] });
  assert.equal(features.length, 0);
  assert.equal(dropped.denied, 1);
});

test("checkPointFeatures fails a station outside the box and a check point with no booth near", () => {
  const one = clusterStations([node(1, 106, 11, "Trạm thu phí Long Phước")], catalogue).features;
  assert.deepEqual(checkPointFeatures(one, { ...catalogue, checks: [{ what: "near", lon: 106 + metresEast(20), lat: 11, expectNameContains: "Long Phước" }] }), []);
  assert.equal(checkPointFeatures(one, { ...catalogue, checks: [{ what: "far", lon: 106 + metresEast(200), lat: 11, expectNameContains: "Long Phước" }] }).length, 1);
  assert.equal(checkPointFeatures(one, { ...catalogue, box: [107, 8, 109, 23] }).length, 1);
});

test("clusterStations takes one name whatever its case", () => {
  const { features } = clusterStations([node(1, 106, 11, "Trạm thu phí Quốc Lộ 51"), node(2, 106 + metresEast(300), 11, "Trạm thu phí Quốc lộ 51"), node(3, 106 + metresEast(400), 11, "Trạm thu phí Quốc lộ 51")], catalogue);
  assert.equal(features.length, 1);
  assert.equal(features[0].shortName.vi, "Quốc lộ 51");
});

test("clusterStations merges stations of two names whose booths stand within 60 m, under the name of the most booths", () => {
  const { features } = clusterStations(
    [node(1, 106, 11, "Trạm thu phí Phú Mỹ"), node(2, 106 + metresEast(10), 11, "Trạm thu phí Phú Mỹ"), way(3, 106 + metresEast(50), 11, "Trạm thu phí Cầu Phú Mỹ")],
    catalogue,
  );
  assert.equal(features.length, 1);
  assert.equal(features[0].shortName.vi, "Phú Mỹ");
  assert.equal(features[0].geometry.points.length, 3);
});

test("clusterStations prefers the station's own name to the road's, even on fewer booths", () => {
  const { features } = clusterStations(
    [node(1, 106, 11, "Đường Cao tốc Phan Thiết- Dầu Giây"), node(3, 106 + metresEast(20), 11, "Đường Cao tốc Phan Thiết- Dầu Giây"), node(2, 106 + metresEast(6), 11, "Trạm thu phí Dầu Giây")],
    catalogue,
  );
  assert.equal(features.length, 1);
  assert.equal(features[0].shortName.vi, "Dầu Giây");
});

test("clusterStations keeps two stations of two names 100 m apart", () => {
  const { features } = clusterStations([node(1, 106, 11, "Trạm thu phí A"), node(2, 106 + metresEast(100), 11, "Trạm thu phí B")], catalogue);
  assert.equal(features.length, 2);
});

test("clusterStations takes a reviewed name from the catalogue's rename list by station id", () => {
  const { features } = clusterStations([node(7, 106, 11, "Trạm thu phí Đường Cao tốc Phan Thiết- Dầu Giây")], { ...catalogue, rename: { "node/7": "Trạm thu phí Dầu Giây" } });
  assert.deepEqual(features[0].name, { vi: "Trạm thu phí Dầu Giây", en: "Dầu Giây toll station" });
  assert.deepEqual(features[0].shortName, { vi: "Dầu Giây", en: "Dầu Giây" });
});
