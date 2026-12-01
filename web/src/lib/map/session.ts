/**
 * Map session state (UX_DESIGN §2 "State preservation"): camera, selected event, carousel and
 * sheet detent, kept per tab in sessionStorage so returning to Map (also after a reload, or back
 * from event detail) restores the exact view. Never in the URL, never sent anywhere.
 * Parsing is defensive: anything malformed falls back to the default for that field.
 */
import { isValidLatLng } from "@/lib/geo/distance";

export const DETENTS = ["peek", "card", "expanded"] as const;
export type Detent = (typeof DETENTS)[number];

export interface Camera {
  readonly lat: number;
  readonly lng: number;
  readonly zoom: number;
}

export interface MapSession {
  readonly camera: Camera | null;
  readonly selectedId: string | null;
  /** Event ids in the Card carousel, in order (frozen when it opened, so swiping never reorders it). */
  readonly carousel: readonly string[];
  readonly detent: Detent;
}

export const EMPTY_SESSION: MapSession = { camera: null, selectedId: null, carousel: [], detent: "peek" };

export const SESSION_KEY = "afield.map.v1";
export const MIN_ZOOM = 9;
export const MAX_ZOOM = 18;
/** Carousels longer than this are cut: a carousel is for choosing among a few, the list is for all. */
export const MAX_CAROUSEL = 40;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isEventId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

export function isDetent(value: unknown): value is Detent {
  return typeof value === "string" && (DETENTS as readonly string[]).includes(value);
}

export function parseCamera(value: unknown): Camera | null {
  if (!value || typeof value !== "object") return null;
  const c = value as Record<string, unknown>;
  if (!isValidLatLng({ lat: c.lat, lng: c.lng })) return null;
  if (typeof c.zoom !== "number" || !Number.isFinite(c.zoom)) return null;
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.zoom));
  return { lat: c.lat as number, lng: c.lng as number, zoom };
}

export function parseMapSession(raw: string | null | undefined): MapSession {
  if (!raw) return EMPTY_SESSION;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return EMPTY_SESSION;
  }
  if (!data || typeof data !== "object") return EMPTY_SESSION;
  const s = data as Record<string, unknown>;
  const carousel = Array.isArray(s.carousel) ? [...new Set(s.carousel.filter(isEventId))].slice(0, MAX_CAROUSEL) : [];
  const selectedId = isEventId(s.selectedId) ? s.selectedId : null;
  let detent: Detent = isDetent(s.detent) ? s.detent : "peek";
  // A Card detent with nothing to show in it is not a state the screen can be in.
  if (detent === "card" && (selectedId === null || carousel.length === 0)) detent = "peek";
  return { camera: parseCamera(s.camera), selectedId, carousel, detent };
}

export function serialiseMapSession(session: MapSession): string {
  const camera = session.camera
    ? {
        lat: Math.round(session.camera.lat * 1e6) / 1e6,
        lng: Math.round(session.camera.lng * 1e6) / 1e6,
        zoom: Math.round(session.camera.zoom * 100) / 100,
      }
    : null;
  return JSON.stringify({
    camera,
    selectedId: session.selectedId,
    carousel: session.carousel.slice(0, MAX_CAROUSEL),
    detent: session.detent,
  });
}

/** sessionStorage can throw (privacy modes, quota) or be absent: the map then just starts fresh. */
export function readMapSession(): MapSession {
  try {
    return parseMapSession(window.sessionStorage.getItem(SESSION_KEY));
  } catch {
    return EMPTY_SESSION;
  }
}

export function writeMapSession(session: MapSession): void {
  try {
    window.sessionStorage.setItem(SESSION_KEY, serialiseMapSession(session));
  } catch {
    // Not fatal: the in-memory map keeps its state for this page's life anyway.
  }
}
