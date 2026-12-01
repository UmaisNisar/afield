#!/usr/bin/env node
/*
 * Derives web/public/map/style.json from OpenFreeMap's Positron style (MIT; Positron's design
 * CC BY 4.0, © OpenMapTiles; see web/public/map/README.md). Run by hand when re-deriving:
 *
 *   node scripts/derive-map-style.mjs            (fetches https://tiles.openfreemap.org/styles/positron)
 *   node scripts/derive-map-style.mjs ./in.json  (from a saved copy)
 *
 * Recolours to City paper (DESIGN_SYSTEM §1, MAP_AND_LOCATION §1), drops the sprite (shields,
 * airport and place-dot icons), and points tiles and glyphs at tiles.openfreemap.org.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_URL = "https://tiles.openfreemap.org/styles/positron";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "map", "style.json");

const PAPER = "#F5EFE6";
const C = {
  paper: PAPER,
  residential: "#F0E9DE",
  building: "#EAE2D5",
  buildingEdge: "#E0D6C7",
  water: "#C9DDE0",
  park: "#DCE5CF",
  wood: "#D6E0C8",
  street: "#FFFFFF",
  casing: "#E6DDCF",
  path: "#EBE3D6",
  rail: "#DDD4C6",
  railDash: PAPER,
  boundary: "#C9BFB0",
  label: "#6F675C", // --ink-3
  placeLabel: "#4A443C", // --ink-2
  waterLabel: "#4E7480",
  halo: PAPER,
};

/** Layers that need the sprite or add clutter the map's markers would compete with. */
const DROP = new Set([
  "highway-shield-non-us",
  "highway-shield-us-interstate",
  "road_shield_us",
  "airport",
  "landcover_ice_shelf",
  "landcover_glacier",
  "highway_major_subtle",
  "highway_motorway_subtle",
]);

/** Paint overrides by layer id (merged over the source paint). */
const PAINT = {
  background: { "background-color": C.paper },
  park: { "fill-color": C.park },
  water: { "fill-color": C.water },
  landuse_residential: { "fill-color": C.residential },
  landcover_wood: { "fill-color": C.wood },
  waterway: { "line-color": C.water },
  building: { "fill-color": C.building, "fill-outline-color": C.buildingEdge },
  tunnel_motorway_casing: { "line-color": C.casing },
  tunnel_motorway_inner: { "line-color": C.street },
  "aeroway-taxiway": { "line-color": C.casing },
  "aeroway-runway-casing": { "line-color": C.casing },
  "aeroway-area": { "fill-color": C.street },
  "aeroway-runway": { "line-color": C.street },
  road_area_pier: { "fill-color": C.paper },
  road_pier: { "line-color": C.paper },
  highway_path: { "line-color": C.path },
  highway_minor: { "line-color": C.street },
  highway_major_casing: { "line-color": C.casing },
  highway_major_inner: { "line-color": C.street },
  highway_motorway_casing: { "line-color": C.casing },
  highway_motorway_inner: { "line-color": C.street },
  highway_motorway_bridge_casing: { "line-color": C.casing },
  highway_motorway_bridge_inner: { "line-color": C.street },
  railway_transit: { "line-color": C.rail },
  railway_transit_dashline: { "line-color": C.railDash },
  railway_service: { "line-color": C.rail },
  railway_service_dashline: { "line-color": C.railDash },
  railway: { "line-color": C.rail },
  railway_dashline: { "line-color": C.railDash },
  boundary_3: { "line-color": C.boundary },
  boundary_2: { "line-color": C.boundary },
  boundary_disputed: { "line-color": C.boundary },
};

function recolourLabel(layer) {
  const id = layer.id;
  const water = id.startsWith("water");
  const place = id.startsWith("label_");
  layer.paint = {
    ...layer.paint,
    "text-color": water ? C.waterLabel : place ? C.placeLabel : C.label,
    "text-halo-color": C.halo,
    "text-halo-width": 1.25,
    "text-halo-blur": 0.5,
  };
}

async function load(arg) {
  if (arg) return JSON.parse(await readFile(arg, "utf8"));
  const res = await fetch(SOURCE_URL);
  if (!res.ok) throw new Error(`${SOURCE_URL} returned ${res.status}`);
  return res.json();
}

const source = await load(process.argv[2]);
const layers = [];
for (const layer of source.layers) {
  if (DROP.has(layer.id)) continue;
  const copy = structuredClone(layer);
  if (PAINT[copy.id]) copy.paint = { ...copy.paint, ...PAINT[copy.id] };
  if (copy.type === "symbol") {
    recolourLabel(copy);
    // No sprite: drop the place-dot icons (they only show at low zoom).
    if (copy.layout) {
      for (const key of Object.keys(copy.layout)) if (key.startsWith("icon-")) delete copy.layout[key];
    }
  }
  layers.push(copy);
}

const style = {
  version: 8,
  name: "Afield City paper",
  metadata: {
    "afield:provenance":
      "Derived from OpenFreeMap Positron (https://tiles.openfreemap.org/styles/positron; openfreemap-styles, MIT), a fork of openmaptiles/positron-gl-style (code BSD-3-Clause, design CC BY 4.0, © OpenMapTiles; derived from CartoDB Basemaps, CC BY 3.0). Recoloured by scripts/derive-map-style.mjs. See public/map/README.md.",
  },
  sources: {
    openmaptiles: {
      type: "vector",
      url: "https://tiles.openfreemap.org/planet",
      attribution:
        '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>',
    },
  },
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  layers,
};

await writeFile(OUT, `${JSON.stringify(style)}\n`);
console.log(`wrote ${OUT}: ${layers.length} layers (dropped ${source.layers.length - layers.length})`);
