/**
 * The MapLibre side of the Map screen. The ONLY module that imports maplibre-gl, and it is loaded
 * with a dynamic import when Map first opens, so Discover never downloads it (plan D3).
 *
 * Markers: one clustered GeoJSON source (MAP_AND_LOCATION §1), category images drawn on a canvas,
 * a featured variant, and a selected layer. Co-located events are one "stack" feature with a
 * count badge. Clusters zoom to their expansion on tap.
 */
import {
  AttributionControl,
  Map as MapLibreMap,
  setWorkerUrl,
  type GeoJSONSource,
  type MapGeoJSONFeature,
  type StyleSpecification,
} from "maplibre-gl";
import type { LatLng } from "@/lib/geo/distance";
import {
  CLUSTER_MAX_ZOOM,
  CLUSTER_RADIUS,
  INK,
  MAP_STYLE_URL,
  MAP_WORKER_URL,
  MAX_BOUNDS,
  PAPER,
} from "@/lib/map/config";
import type { MarkerCollection } from "@/lib/map/geojson";
import { MAX_ZOOM, MIN_ZOOM, type Camera } from "@/lib/map/session";
import type { Bounds } from "@/lib/map/viewport";
import { drawMarkerImages } from "./marker-images";

const SOURCE = "afield-events";
const USER_SOURCE = "afield-user";
const L = {
  clusters: "afield-clusters",
  clusterCount: "afield-cluster-count",
  points: "afield-points",
  selected: "afield-selected",
  badge: "afield-stack-badge",
  badgeCount: "afield-stack-count",
  userHalo: "afield-user-halo",
  userDot: "afield-user-dot",
} as const;
const TAPPABLE = [L.selected, L.badge, L.points, L.clusters];
const NONE = "__none__";
/** Half the side of the box a tap queries: markers are 26–38 px, a finger needs ~44. */
const TAP_SLOP = 14;
const FONT = ["Noto Sans Bold"];
const LAKE = "#1E5A6A";

/** Used when the style can't be fetched (offline before the style was ever cached): markers still draw. */
const BLANK_STYLE: StyleSpecification = {
  version: 8,
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": PAPER } }],
};

export interface View {
  camera: Camera;
  bounds: Bounds;
}

export interface EngineHandlers {
  /** Markers can be shown (style loaded and layers added). */
  onReady(): void;
  /** Base-map tiles (or the style) failed: probably offline. `false` once a tile loads again. */
  onTilesFailed(failed: boolean): void;
  /** After any camera move settles. `user` = a gesture, not a programmatic move. */
  onMoveEnd(view: View, user: boolean): void;
  onMarkerTap(key: string): void;
  onBackgroundTap(): void;
}

export interface MapEngine {
  setMarkers(markers: MarkerCollection): void;
  setSelected(key: string | null): void;
  setUser(point: LatLng | null): void;
  /** Centres on a point without changing zoom, leaving `bottom` px for the sheet. */
  panTo(point: LatLng, bottom: number): void;
  /** Centres on a point at a zoom (at least the current one when `atLeast`). */
  focus(point: LatLng, zoom: number, bottom: number, atLeast?: boolean): void;
  fit(bounds: Bounds, bottom: number): void;
  view(): View;
  resize(): void;
  destroy(): void;
}

function featureCollection(points: LatLng[]) {
  return {
    type: "FeatureCollection" as const,
    features: points.map((p) => ({
      type: "Feature" as const,
      properties: {},
      geometry: { type: "Point" as const, coordinates: [p.lng, p.lat] },
    })),
  };
}

export function createEngine(
  container: HTMLElement,
  camera: Camera,
  handlers: EngineHandlers,
  reducedMotion: boolean,
): MapEngine {
  setWorkerUrl(MAP_WORKER_URL);

  // Throws when WebGL is unavailable; the caller shows the list-only state.
  const map = new MapLibreMap({
    container,
    style: MAP_STYLE_URL,
    center: [camera.lng, camera.lat],
    zoom: camera.zoom,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    maxBounds: MAX_BOUNDS,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    keyboard: false, // markers aren't focusable one by one; the list is (UX_DESIGN §5)
    fadeDuration: reducedMotion ? 0 : 200,
    renderWorldCopies: false,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new AttributionControl({ compact: false }), "bottom-right");

  // The canvas is decoration for assistive tech: the list carries the same events.
  const canvas = map.getCanvas();
  canvas.setAttribute("tabindex", "-1");
  map.getCanvasContainer().setAttribute("aria-hidden", "true");

  let markers: MarkerCollection = { type: "FeatureCollection", features: [] };
  let selectedKey: string | null = null;
  let user: LatLng | null = null;
  let tilesFailed = false;
  let destroyed = false;
  const duration = reducedMotion ? 0 : 450;

  const setTilesFailed = (failed: boolean) => {
    if (failed === tilesFailed) return;
    tilesFailed = failed;
    handlers.onTilesFailed(failed);
  };

  /** Idempotent: runs on every style load (first load, a fallback style, a restored GL context). */
  const install = () => {
    for (const image of drawMarkerImages()) {
      if (!map.hasImage(image.id)) map.addImage(image.id, image.data, { pixelRatio: image.pixelRatio });
    }
    if (!map.getSource(SOURCE)) {
      map.addSource(SOURCE, {
        type: "geojson",
        data: markers,
        cluster: true,
        clusterRadius: CLUSTER_RADIUS,
        clusterMaxZoom: CLUSTER_MAX_ZOOM,
        // A cluster's number counts events, not stacks.
        clusterProperties: { events: ["+", ["get", "count"]] },
      });
    }
    if (!map.getSource(USER_SOURCE)) {
      map.addSource(USER_SOURCE, { type: "geojson", data: featureCollection(user ? [user] : []) });
    }
    if (map.getLayer(L.clusters)) return;

    map.addLayer({
      id: L.userHalo,
      type: "circle",
      source: USER_SOURCE,
      paint: { "circle-radius": 14, "circle-color": LAKE, "circle-opacity": 0.16 },
    });
    map.addLayer({
      id: L.userDot,
      type: "circle",
      source: USER_SOURCE,
      paint: { "circle-radius": 6, "circle-color": LAKE, "circle-stroke-color": "#FFFFFF", "circle-stroke-width": 2 },
    });
    map.addLayer({
      id: L.clusters,
      type: "circle",
      source: SOURCE,
      filter: ["has", "point_count"],
      paint: {
        "circle-color": INK,
        "circle-opacity": 0.9,
        "circle-radius": ["step", ["get", "events"], 16, 10, 19, 50, 23],
        "circle-stroke-color": "#FFFFFF",
        "circle-stroke-width": 2,
      },
    });
    map.addLayer({
      id: L.clusterCount,
      type: "symbol",
      source: SOURCE,
      filter: ["has", "point_count"],
      layout: {
        "text-field": ["to-string", ["get", "events"]],
        "text-font": FONT,
        "text-size": 13, // DESIGN_SYSTEM §2: no text below 12 px, marker counts included
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: { "text-color": "#FFFFFF" },
    });
    map.addLayer({
      id: L.points,
      type: "symbol",
      source: SOURCE,
      filter: ["all", ["!", ["has", "point_count"]], ["!=", ["get", "key"], NONE]],
      layout: {
        "icon-image": [
          "concat",
          "afield-",
          ["case", ["==", ["get", "featured"], 1], "featured", "base"],
          "-",
          ["get", "category"],
        ],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        // Better-ranked markers draw on top when they overlap.
        "symbol-sort-key": ["-", 0, ["get", "rank"]],
      },
    });
    map.addLayer({
      id: L.selected,
      type: "symbol",
      source: SOURCE,
      filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "key"], NONE]],
      layout: {
        "icon-image": ["concat", "afield-selected-", ["get", "category"]],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    });
    const stack: ["all", ...unknown[]] = ["all", ["!", ["has", "point_count"]], [">", ["get", "count"], 1]];
    map.addLayer({
      id: L.badge,
      type: "circle",
      source: SOURCE,
      filter: stack as never,
      paint: {
        "circle-radius": 9,
        "circle-color": INK,
        "circle-stroke-color": "#FFFFFF",
        "circle-stroke-width": 1.5,
        "circle-translate": [12, -12],
      },
    });
    map.addLayer({
      id: L.badgeCount,
      type: "symbol",
      source: SOURCE,
      filter: stack as never,
      layout: {
        "text-field": ["to-string", ["get", "count"]],
        "text-font": FONT,
        "text-size": 12,
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: { "text-color": "#FFFFFF", "text-translate": [12, -12] },
    });
    applySelected();
    handlers.onReady();
  };

  const applySelected = () => {
    if (!map.getLayer(L.points)) return;
    const key = selectedKey ?? NONE;
    map.setFilter(L.points, ["all", ["!", ["has", "point_count"]], ["!=", ["get", "key"], key]]);
    map.setFilter(L.selected, ["all", ["!", ["has", "point_count"]], ["==", ["get", "key"], key]]);
  };

  map.on("style.load", install);

  let styleLoaded = false;
  map.once("style.load", () => {
    styleLoaded = true;
  });

  map.on("error", (event) => {
    if (destroyed) return;
    const error = event.error as (Error & { url?: string; status?: number }) | undefined;
    const url = error?.url ?? "";
    if (!styleLoaded && (url === "" || url.includes("style") || !url.includes("tiles.openfreemap.org"))) {
      // The style itself didn't load: fall back to plain paper so markers still show.
      setTilesFailed(true);
      map.setStyle(BLANK_STYLE);
      return;
    }
    if (url.includes("tiles.openfreemap.org") || ("sourceId" in event && event.sourceId === "openmaptiles")) {
      setTilesFailed(true);
    }
  });

  map.on("data", (event) => {
    if (tilesFailed && event.dataType === "source" && "sourceId" in event && event.sourceId === "openmaptiles" && "tile" in event && event.tile) {
      setTilesFailed(false);
    }
  });

  const view = (): View => {
    const c = map.getCenter();
    const b = map.getBounds();
    return {
      camera: { lat: c.lat, lng: c.lng, zoom: map.getZoom() },
      bounds: { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() },
    };
  };

  map.on("moveend", (event) => {
    if (destroyed) return;
    handlers.onMoveEnd(view(), "originalEvent" in event && !!event.originalEvent);
  });

  const nearest = (point: { x: number; y: number }, features: MapGeoJSONFeature[]): MapGeoJSONFeature | null => {
    let best: MapGeoJSONFeature | null = null;
    let bestDistance = Infinity;
    for (const f of features) {
      if (f.geometry.type !== "Point") continue;
      const [lng, lat] = f.geometry.coordinates as [number, number];
      const p = map.project([lng, lat]);
      // Selected and badges win ties: they are drawn on top.
      const bias = f.layer.id === L.selected || f.layer.id === L.badge ? -4 : 0;
      const d = Math.hypot(p.x - point.x, p.y - point.y) + bias;
      if (d < bestDistance) {
        best = f;
        bestDistance = d;
      }
    }
    return best;
  };

  map.on("click", (event) => {
    const { x, y } = event.point;
    const layers = TAPPABLE.filter((id) => map.getLayer(id));
    const hits = layers.length
      ? map.queryRenderedFeatures(
          [
            [x - TAP_SLOP, y - TAP_SLOP],
            [x + TAP_SLOP, y + TAP_SLOP],
          ],
          { layers },
        )
      : [];
    const hit = nearest(event.point, hits);
    if (!hit) {
      handlers.onBackgroundTap();
      return;
    }
    const props = hit.properties as Record<string, unknown>;
    if (typeof props.cluster_id === "number" && hit.geometry.type === "Point") {
      const [lng, lat] = hit.geometry.coordinates as [number, number];
      const source = map.getSource<GeoJSONSource>(SOURCE);
      void source
        ?.getClusterExpansionZoom(props.cluster_id)
        .then((zoom) => {
          if (!destroyed) map.easeTo({ center: [lng, lat], zoom: Math.min(zoom, MAX_ZOOM), duration });
        })
        .catch(() => {});
      return;
    }
    if (typeof props.key === "string") handlers.onMarkerTap(props.key);
  });

  // A pointer cursor over anything tappable (mouse only; touch has no hover).
  map.on("mousemove", (event) => {
    const layers = TAPPABLE.filter((id) => map.getLayer(id));
    const over = layers.length > 0 && map.queryRenderedFeatures(event.point, { layers }).length > 0;
    map.getCanvas().style.cursor = over ? "pointer" : "";
  });

  return {
    setMarkers(next) {
      markers = next;
      map.getSource<GeoJSONSource>(SOURCE)?.setData(next);
    },
    setSelected(key) {
      selectedKey = key;
      applySelected();
    },
    setUser(point) {
      user = point;
      map.getSource<GeoJSONSource>(USER_SOURCE)?.setData(featureCollection(point ? [point] : []));
    },
    panTo(point, bottom) {
      // offset, not padding: padding would persist in the camera and skew the saved centre.
      map.easeTo({ center: [point.lng, point.lat], offset: [0, -bottom / 2], duration });
    },
    focus(point, zoom, bottom, atLeast = false) {
      map.easeTo({
        center: [point.lng, point.lat],
        zoom: atLeast ? Math.max(zoom, map.getZoom()) : zoom,
        offset: [0, -bottom / 2],
        duration,
      });
    },
    fit(bounds, bottom) {
      map.fitBounds(
        [
          [bounds.west, bounds.south],
          [bounds.east, bounds.north],
        ],
        { padding: { top: 140, left: 40, right: 40, bottom: bottom + 24 }, maxZoom: 15, duration, linear: true },
      );
    },
    view,
    resize() {
      map.resize();
    },
    destroy() {
      destroyed = true;
      map.remove();
    },
  };
}
