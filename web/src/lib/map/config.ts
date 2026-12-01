/** Map configuration (MAP_AND_LOCATION §1, DESIGN_SYSTEM §1). */
import type { Category } from "@/lib/contracts";
import type { Camera } from "./session";

/**
 * The MapLibre style. Ours by default (public/map/style.json, City paper over OpenFreeMap tiles);
 * a config value so a fallback tile source is one change away. A style on another origin also
 * needs that origin in the CSP's connect-src (next.config.ts).
 */
export const MAP_STYLE_URL = process.env.NEXT_PUBLIC_MAP_STYLE_URL || "/map/style.json";

/** MapLibre's worker, copied to our origin at build time (scripts/copy-map-worker.mjs). */
export const MAP_WORKER_URL = "/map/vendor/maplibre-gl-worker.js";

/** Downtown, wide enough to see the core neighbourhoods. */
export const DEFAULT_CAMERA: Camera = { lat: 43.6555, lng: -79.3885, zoom: 12.2 };

/** Toronto and a margin: the camera can't wander off to somewhere we have no events. */
export const MAX_BOUNDS: [[number, number], [number, number]] = [
  [-79.9, 43.4],
  [-78.9, 44.0],
];

export const CLUSTER_RADIUS = 48;
export const CLUSTER_MAX_ZOOM = 15;
/** Zoom used when centring on one event (`?e=`, locate). */
export const FOCUS_ZOOM = 15;

/** DESIGN_SYSTEM §1 category hues (also tokens.css --cat-*). Canvas can't read CSS variables cheaply. */
export const CATEGORY_HUES: Readonly<Record<Category, string>> = {
  "music-nightlife": "#7A3EB1",
  "arts-exhibitions": "#1E5A6A",
  "stage-screen": "#B23A55",
  "food-markets": "#C4642A",
  "outdoors-active": "#4B7447",
  "learn-make": "#8A6D1E",
  "community-culture": "#2F6FB0",
  family: "#C0507A",
};

export const INK = "#1C1915";
export const ACCENT = "#BF3F22";
export const PAPER = "#F5EFE6";
