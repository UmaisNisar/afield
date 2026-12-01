import type { Candidate, Price } from "@/lib/contracts";
import { walkMinutes, type LatLng } from "@/lib/geo/distance";
import type { FeedFilters } from "./types";

/** Only a stated "free". Unknown is never free (plan: TPL prices stay unknown). */
export function isFree(price: Price): boolean {
  return price.status === "free";
}

const UNDER_LIMIT = 25;

/** Free, or paid with a stated max (or min when no max) ≤ $25. Unknown and pwyc never qualify. */
export function isUnder25(price: Price): boolean {
  if (price.status === "free") return true;
  if (price.status !== "paid") return false;
  const stated = price.max ?? price.min;
  return stated !== null && stated <= UNDER_LIMIT;
}

/**
 * The walk filter: within `filters.walk` estimated minutes of the origin. Without an origin (or
 * without the filter) everything passes: the UI asks for a starting point instead of filtering.
 */
export function withinWalk(place: Partial<LatLng> | null, filters: FeedFilters, origin: LatLng | null | undefined): boolean {
  if (filters.walk === null || !origin) return true;
  if (!place || typeof place.lat !== "number" || typeof place.lng !== "number") return false; // unknown distance
  return walkMinutes(origin, { lat: place.lat, lng: place.lng }) <= filters.walk;
}

export function matchesFilters(candidate: Candidate, filters: FeedFilters, origin?: LatLng | null): boolean {
  if (filters.free && !isFree(candidate.price)) return false;
  if (filters.under25 && !isUnder25(candidate.price)) return false;
  if (filters.categories.length > 0 && !filters.categories.includes(candidate.category)) return false;
  if (filters.neighbourhood !== null && candidate.neighbourhood !== filters.neighbourhood) return false;
  return withinWalk(candidate, filters, origin);
}

export function applyFilters(candidates: readonly Candidate[], filters: FeedFilters, origin?: LatLng | null): Candidate[] {
  return candidates.filter((c) => matchesFilters(c, filters, origin));
}
