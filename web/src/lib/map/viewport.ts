/** The viewport list (MAP_AND_LOCATION §1): filter by the map's bounds, client-side. Pure. */
import type { LatLng } from "@/lib/geo/distance";

export interface Bounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export function isBounds(value: unknown): value is Bounds {
  if (!value || typeof value !== "object") return false;
  const b = value as Record<string, unknown>;
  return (["west", "south", "east", "north"] as const).every((k) => typeof b[k] === "number" && Number.isFinite(b[k]));
}

/** Inclusive. A box crossing the antimeridian (west > east) is handled, though Toronto never needs it. */
export function inBounds(point: LatLng, b: Bounds): boolean {
  if (point.lat < b.south || point.lat > b.north) return false;
  return b.west <= b.east ? point.lng >= b.west && point.lng <= b.east : point.lng >= b.west || point.lng <= b.east;
}

/** The items inside the bounds, in their given (rank) order. null bounds = no map yet: everything. */
export function inViewport<T extends LatLng>(items: readonly T[], bounds: Bounds | null): T[] {
  return bounds ? items.filter((p) => inBounds(p, bounds)) : [...items];
}

/** The smallest box around the points, or null for none. */
export function boundsOf(points: readonly LatLng[]): Bounds | null {
  if (points.length === 0) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const p of points) {
    west = Math.min(west, p.lng);
    east = Math.max(east, p.lng);
    south = Math.min(south, p.lat);
    north = Math.max(north, p.lat);
  }
  return { west, south, east, north };
}
