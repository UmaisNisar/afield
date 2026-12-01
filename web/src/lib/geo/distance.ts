/**
 * Straight-line distance and the walk *estimate* (MAP_AND_LOCATION §3, RECOMMENDATION_ENGINE §4).
 * Pure, no DOM. Every walk time this app shows is an estimate and must render in the "estimated"
 * confidence style ("≈ 12 min walk"); there is no routing.
 */

export interface LatLng {
  readonly lat: number;
  readonly lng: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
/** Detour factor over the straight line (grid cities < 1.18, a Toronto rail-corridor sample 1.36). */
export const CIRCUITY = 1.3;
/** Walking speed: 80 m/min = 4.8 km/h. */
export const WALK_M_PER_MIN = 80;
/** Above this, show kilometres instead of minutes. */
export const WALK_MAX_MINUTES = 45;
/** Beyond this from Union Station the user is "browsing Toronto" and distances are hidden. */
export const OUTSIDE_TORONTO_M = 30_000;
/** Toronto's centre for the "outside Toronto" test and centrality (Union Station). */
export const DOWNTOWN: LatLng = { lat: 43.6453, lng: -79.3806 };

const toRad = (deg: number) => (deg * Math.PI) / 180;

export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** walk_min = round(haversine × 1.3 / 80). Never below 1. */
export function walkMinutes(from: LatLng, to: LatLng): number {
  return Math.max(1, Math.round((haversineM(from, to) * CIRCUITY) / WALK_M_PER_MIN));
}

export interface WalkEstimate {
  /** Rounded minutes (always set, also when the label switches to km). */
  readonly minutes: number;
  /** Straight-line metres. */
  readonly metres: number;
  /** "≈ 12 min walk", or "≈ 4.2 km" above 45 min. */
  readonly label: string;
}

export function walkEstimate(from: LatLng, to: LatLng): WalkEstimate {
  const metres = haversineM(from, to);
  const minutes = walkMinutes(from, to);
  const label =
    minutes <= WALK_MAX_MINUTES
      ? `≈ ${minutes} min walk`
      : `≈ ${(metres / 1000).toFixed(metres < 10_000 ? 1 : 0)} km`;
  return { minutes, metres, label };
}

/**
 * The same estimate from a straight-line distance the server already measured (M5: venue → transit
 * stop or Green P lot, from `v_event_detail`). No user location is involved.
 */
export function walkEstimateFromMetres(metres: number): WalkEstimate {
  const m = Math.max(0, metres);
  const minutes = Math.max(1, Math.round((m * CIRCUITY) / WALK_M_PER_MIN));
  const label = minutes <= WALK_MAX_MINUTES ? `≈ ${minutes} min walk` : `≈ ${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;
  return { minutes, metres: m, label };
}

/** Rounds a coordinate to 3 decimals (~110 m), the only precision a GPS fix is kept at. */
export function coarsen(point: LatLng): LatLng {
  return { lat: Math.round(point.lat * 1000) / 1000, lng: Math.round(point.lng * 1000) / 1000 };
}

export function isOutsideToronto(point: LatLng): boolean {
  return haversineM(point, DOWNTOWN) > OUTSIDE_TORONTO_M;
}

export function isValidLatLng(point: { lat: unknown; lng: unknown } | null | undefined): point is LatLng {
  return (
    !!point &&
    typeof point.lat === "number" &&
    typeof point.lng === "number" &&
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    Math.abs(point.lat) <= 90 &&
    Math.abs(point.lng) <= 180
  );
}
