# carodo-geodata

Geodata layers built from open data for [Carodo](https://carodo.app), a private drive journal for
iPhone. The app bundles these files and matches a drive against them on the device: no request
leaves the phone to find which province a drive crossed.

## Layers

| Layer | What | Source | Licence |
|---|---|---|---|
| `vn-provinces` | Vietnam's 34 provinces and centrally-run cities (admin level 4), after the 2025 reform and the 2026 cities (Đồng Nai, Quảng Ninh, Bắc Ninh) | OpenStreetMap relations | ODbL 1.0 |
| `vn-tunnels` | Vietnam's road tunnels 300 m or longer, one feature per tube (a twin-bore tunnel is two, one per direction), each with its setting (mountain, water, urban) reviewed by hand | OpenStreetMap ways, `tunnel=yes` on motor roads | ODbL 1.0 |
| `vn-tolls` | Vietnam's named toll stations, one feature per station with every booth as a point | OpenStreetMap nodes and ways, `barrier=toll_booth`, `highway=toll_gantry` | ODbL 1.0 |

## Licences

The code (`build.mjs`) is under the MIT licence ([`LICENSE`](LICENSE)). The data is not:


Each `dist/*.json` file is a derived database of OpenStreetMap data, **© OpenStreetMap
contributors**, available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/)
(full text: [`LICENSE-ODbL.txt`](LICENSE-ODbL.txt)). Any use of it must credit OpenStreetMap
contributors, and a database made from it, if used publicly, is offered under the ODbL as well.
See <https://www.openstreetmap.org/copyright>.

## The file format (format 1)

One JSON object: a header, then `features`, one feature per line so a rebuild reads as a diff.

```text
format       1; a change that an older reader cannot read raises it
layer        "vn-provinces"
version      the build date, YYYY-MM-DD
attribution  "© OpenStreetMap contributors"
licence      "ODbL-1.0"
toleranceM   the simplification tolerance, metres
features[]
  id         stable identifier, data that never changes (ISO 3166-2 for provinces: "VN-SG")
  kind       "city" | "province"
  name       { vi, en }  the official name ("Thành phố Hồ Chí Minh")
  shortName  { vi, en }  without "Thành phố" / "Tỉnh" ("Hồ Chí Minh", "Ho Chi Minh City")
  bbox       [minLon, minLat, maxLon, maxLat]
  geometry   { type: "polygon", polygons: [polygon][ring][[lon, lat]] }
             GeoJSON MultiPolygon order: the first ring of a polygon is its outline, the rest holes
```

Coordinates are WGS 84 degrees rounded to 1e-5 (about 1 m); polygons are simplified with
Douglas–Peucker at `toleranceM`, shared borders kept as one line so neighbours have no gap or
overlap. Line and point layers are not simplified (`toleranceM` 0). Every layer uses the same
header and feature shape; the geometry and a few fields depend on the layer:

```text
line   (vn-tunnels)  kind "tunnel"; lengthM (metres, haversine on a 6,371,008.8 m radius);
                     oneway (a one-way tube is drawn in its direction of travel);
                     setting "mountain" (through a hill or a pass) | "water" (under a river
                     or the sea) | "urban" (an underpass in a town), reviewed by hand;
                     geometry { type: "line", lines: [line][[lon, lat]] }
                     id "way/<lowest OSM way id of the tube>"
points (vn-tolls)    kind "toll"; geometry { type: "points", points: [[lon, lat]] }, every booth of the
                     station (an interchange's two ramps included, never a circle around them)
                     id "node/<lowest booth id>" (or "way/…" when the station has no node)
```

One file per layer, named `<region>-<layer>`: each layer is rebuilt and versioned on its own.

## Building

```sh
npm install --ignore-scripts
npm test                               # the pure helpers in lib/
node build.mjs vn-provinces            # uses cache/ when present
node build.mjs vn-provinces --refetch  # fetches the source geometry again
node build.mjs vn-tunnels --refetch    # one Overpass query (shared public service: mirrors, backoff)
node build.mjs vn-tolls --refetch
```

`vn-tunnels` is built from tags; only each tube's setting is reviewed by hand. Its catalogue holds
the Overpass query, the minimum length, a `deny` list for a wrong feature, check points and
`settings`, the reviewed setting of every tube by id. The build joins the
ways of a tube, names it (`tunnel:name`, else `name`, else the road's `ref`; a tube with none is
left out), keeps it from 300 m, and **fails, writing nothing, unless** every feature is named,
every id unique, every point inside Vietnam's box, each check point lies within 100 m of a
feature of the expected name, and every tube has a setting in `settings` (and `settings` names no
tube the build left out). A refetch that brings a new tube therefore stops until someone has
reviewed it.

`vn-tolls` is built the same way. Booths of one name (whatever its case) within 2 km are one
station (an interchange's ramps); stations of two names whose booths stand within 60 m are one
plaza, under the station's own name ("Trạm thu phí …") before a road's, then the name of the most
booths. A nameless station (no name, or "Trạm thu phí" alone) is left out. The catalogue's `rename`
fixes a name by station id where the booths disagree, `deny` drops a wrong station, and the build
fails unless every station is inside Vietnam's box, every id unique, and each check point lies
within 50 m of a booth of exactly one station of the expected name.

`layers/<layer>/catalogue.json` is the reviewed list: each feature's id, OSM relation, names and
administrative centre. The build fetches each relation's geometry (polygons.openstreetmap.fr,
unsimplified), simplifies it with [mapshaper](https://github.com/mbloch/mapshaper) and **fails,
writing nothing, unless** every feature has a polygon and each check point (its administrative
centre where OSM names one, and a point inside its source polygon) falls in that feature and in no
other.

`vn-provinces` covers Vietnam's 34 provinces and centrally-run cities (admin level 4), including
their official island districts: Đà Nẵng includes the Hoàng Sa (Paracel) islands (OSM relation
17296617), and Khánh Hòa includes Trường Sa (Spratly). Both archipelagos are part of Vietnam's
national territory.
