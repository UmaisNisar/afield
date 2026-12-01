/**
 * Links out to a maps app, one rule for the whole detail page: Apple Maps on Apple devices, Google
 * Maps elsewhere. Every link names the destination only, never a starting point, so the person's
 * location never goes into a URL (PRIVACY §2); the maps app works out "from here" itself.
 */

export type MapsProvider = "apple" | "google";

export interface MapsPlace {
  lat: number | null;
  lng: number | null;
  venue: string | null;
  venueAddress: string | null;
  title: string;
}

/** iPhone, iPad (which reports itself as a Mac) and Mac open Apple Maps; anything else Google Maps. */
export function mapsProviderFor(userAgent: string): MapsProvider {
  return /iPhone|iPad|iPod|Macintosh/i.test(userAgent) ? "apple" : "google";
}

/** The place itself: by coordinates when we have them, else by address. null = nothing to show. */
export function placeUrl(place: MapsPlace, provider: MapsProvider): string | null {
  const hasPoint = place.lat !== null && place.lng !== null;
  if (!hasPoint && !place.venueAddress) return null;
  const params = new URLSearchParams();
  if (provider === "apple") {
    if (hasPoint) {
      params.set("ll", `${place.lat},${place.lng}`);
      params.set("q", place.venue ?? place.title);
    } else {
      params.set("address", place.venueAddress as string);
      params.set("q", place.venue ?? (place.venueAddress as string));
    }
    return `https://maps.apple.com/?${params.toString()}`;
  }
  params.set("api", "1");
  params.set("query", hasPoint ? `${place.lat},${place.lng}` : (place.venueAddress as string));
  return `https://www.google.com/maps/search/?${params.toString()}`;
}

/** Walking directions to the destination; the app starts from wherever the phone is. */
export function walkingDirectionsUrl(destination: { lat: number; lng: number }, provider: MapsProvider): string {
  const point = `${destination.lat},${destination.lng}`;
  return provider === "apple"
    ? `https://maps.apple.com/directions?destination=${point}&mode=walking`
    : `https://www.google.com/maps/dir/?api=1&destination=${point}&travelmode=walking`;
}

/** Transit directions to the destination (MAP_AND_LOCATION §4); the app plans the real route. */
export function transitDirectionsUrl(destination: { lat: number; lng: number }, provider: MapsProvider): string {
  const point = `${destination.lat},${destination.lng}`;
  return provider === "apple"
    ? `https://maps.apple.com/directions?destination=${point}&mode=transit`
    : `https://www.google.com/maps/dir/?api=1&destination=${point}&travelmode=transit`;
}
