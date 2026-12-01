/**
 * Markers as GeoJSON for MapLibre's clustered source (MAP_AND_LOCATION §1). Pure, no DOM.
 *
 * Events at the same coordinates (same venue) can never be pulled apart by zooming, so they become
 * ONE feature: a "stack" with a count. Tapping it opens the sheet carousel with those events (no
 * spiderfying). Clusters sum `count`, so a cluster's number is events, not stacks.
 */
import type { Category } from "@/lib/contracts";
import type { MapEvent } from "./events";

export interface MarkerProperties {
  /** Location key (see locationKey). */
  key: string;
  /** The top-ranked event's category: the marker's hue and glyph. */
  category: Category;
  /** Events at this spot. */
  count: number;
  /** 1 when any event here is featured (the top few of the current ranking). */
  featured: 0 | 1;
  /** Rank of the best event here (0 = best): drawn on top when markers overlap. */
  rank: number;
}

export interface MarkerFeature {
  type: "Feature";
  id: number;
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: MarkerProperties;
}

export interface MarkerCollection {
  type: "FeatureCollection";
  features: MarkerFeature[];
}

export interface LocationGroup {
  key: string;
  lat: number;
  lng: number;
  /** In the order given (rank order), best first. */
  events: MapEvent[];
}

/** ~1 m: equal venue coordinates from a source compare equal, float noise aside. */
export function locationKey(lat: number, lng: number): string {
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

/** Groups events by location, keeping the given order inside each group and between groups. */
export function groupByLocation(events: readonly MapEvent[]): Map<string, LocationGroup> {
  const groups = new Map<string, LocationGroup>();
  for (const e of events) {
    const key = locationKey(e.lat, e.lng);
    const group = groups.get(key);
    if (group) group.events.push(e);
    else groups.set(key, { key, lat: e.lat, lng: e.lng, events: [e] });
  }
  return groups;
}

/** How many of the top-ranked events are drawn as featured. */
export const FEATURED_COUNT = 3;

/**
 * One feature per location. `events` must be in rank order (best first): the first FEATURED_COUNT
 * are featured, and each stack takes its top event's category.
 */
export function buildMarkers(events: readonly MapEvent[], featuredCount = FEATURED_COUNT): MarkerCollection {
  const rank = new Map<string, number>();
  events.forEach((e, i) => {
    if (!rank.has(e.id)) rank.set(e.id, i);
  });
  const features: MarkerFeature[] = [];
  let id = 0;
  for (const group of groupByLocation(events).values()) {
    const top = group.events[0] as MapEvent;
    const best = rank.get(top.id) ?? 0;
    features.push({
      type: "Feature",
      id: id++,
      geometry: { type: "Point", coordinates: [group.lng, group.lat] },
      properties: {
        key: group.key,
        category: top.category,
        count: group.events.length,
        featured: group.events.some((e) => (rank.get(e.id) ?? Infinity) < featuredCount) ? 1 : 0,
        rank: best,
      },
    });
  }
  return { type: "FeatureCollection", features };
}
