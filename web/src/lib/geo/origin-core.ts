/**
 * Where distances are measured from (MAP_AND_LOCATION §2, PRIVACY §2). Framework-free; React side
 * in origin.ts.
 *
 * - A GPS fix is taken only when the user asks (requestLocation, after the inline pre-prompt),
 *   once, never watched. It is coarsened to 3 decimals and kept **in memory only**.
 * - Persisted in the IndexedDB settings store: "location.enabled" (boolean: the user turned
 *   location on, so a later session may take a silent fix while the browser reports the
 *   permission as already granted) and "location.startFrom" (a StartPoint id the user chose).
 *   Never a coordinate.
 * - Origin = the GPS fix if there is one inside Toronto, else the chosen start point, else null
 *   (no distances; ranking uses centrality instead).
 * - Delete everything clears the settings store; the reload below then drops the in-memory fix.
 */
import { observable } from "@/lib/store/external";
import { announce, getDb, onStoreChange } from "@/lib/store/idb";
import { coarsen, isOutsideToronto, isValidLatLng, type LatLng } from "./distance";
import { startPointById, type StartPoint } from "./start-points";

export type LocationStatus =
  /** Never asked, or turned off. */
  | "off"
  /** A fix is being taken. */
  | "locating"
  /** A fix inside Toronto is in memory. */
  | "on"
  /** The user (or the browser) refused. Offer "Start from". */
  | "denied"
  /** Position unavailable or timed out. Offer retry and "Start from". */
  | "unavailable"
  /** The fix is > 30 km from downtown: distances hidden, "Browsing Toronto", offer "Start from". */
  | "outside";

export interface Origin {
  readonly source: "gps" | "start";
  readonly point: LatLng;
  /** "you" for GPS; the start point's name otherwise ("from Kensington-Chinatown"). */
  readonly label: string;
  /** Stable key for memoising rankings: changes only when the origin actually changes. */
  readonly key: string;
}

export interface OriginState {
  readonly ready: boolean;
  readonly status: LocationStatus;
  readonly startFrom: StartPoint | null;
  readonly origin: Origin | null;
}

const KEY_ENABLED = "location.enabled";
const KEY_START = "location.startFrom";
const FIX_TIMEOUT_MS = 10_000;
const FIX_MAX_AGE_MS = 5 * 60_000;

const INITIAL: OriginState = { ready: false, status: "off", startFrom: null, origin: null };
export const originState = observable<OriginState>(INITIAL);

let gps: LatLng | null = null;
let loading: Promise<void> | null = null;
let watching = false;
/** A fix (silent or tapped) was already taken on this page. */
let silentTried = false;
/** Bumped by anything that turns location off; a fix that lands after a bump is dropped. */
let generation = 0;

function derive(status: LocationStatus, startFrom: StartPoint | null): OriginState {
  let origin: Origin | null = null;
  if (status === "on" && gps) {
    origin = { source: "gps", point: gps, label: "you", key: `gps:${gps.lat},${gps.lng}` };
  } else if (startFrom) {
    origin = {
      source: "start",
      point: { lat: startFrom.lat, lng: startFrom.lng },
      label: startFrom.name,
      key: `start:${startFrom.id}`,
    };
  }
  return { ready: true, status, startFrom, origin };
}

function publish(status: LocationStatus, startFrom: StartPoint | null = originState.get().startFrom): void {
  originState.set(derive(status, startFrom));
}

type FixResult = { ok: true; point: LatLng } | { ok: false; status: "denied" | "unavailable" };

function takeFix(): Promise<FixResult> {
  return new Promise((resolve) => {
    const geo = typeof navigator !== "undefined" ? navigator.geolocation : undefined;
    if (!geo) return resolve({ ok: false, status: "unavailable" });
    geo.getCurrentPosition(
      (pos) => {
        const point = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        resolve(isValidLatLng(point) ? { ok: true, point: coarsen(point) } : { ok: false, status: "unavailable" });
      },
      (err) => resolve({ ok: false, status: err.code === 1 ? "denied" : "unavailable" }),
      { enableHighAccuracy: false, timeout: FIX_TIMEOUT_MS, maximumAge: FIX_MAX_AGE_MS },
    );
  });
}

async function permissionGranted(): Promise<boolean> {
  try {
    const result = await navigator.permissions?.query({ name: "geolocation" as PermissionName });
    return result?.state === "granted";
  } catch {
    return false;
  }
}

async function applyFix(): Promise<void> {
  silentTried = true;
  const mine = ++generation;
  publish("locating");
  const fix = await takeFix();
  // Turned off (here or in another tab) while the fix was being taken: forget it.
  if (mine !== generation) return;
  if (fix.ok) {
    if (isOutsideToronto(fix.point)) {
      gps = null;
      publish("outside");
    } else {
      gps = fix.point;
      publish("on");
    }
    return;
  }
  gps = null;
  publish(fix.status);
  if (fix.status === "denied") await (await getDb()).put("settings", KEY_ENABLED, false);
}

async function reload(): Promise<void> {
  const db = await getDb();
  const enabled = (await db.get<boolean>("settings", KEY_ENABLED)) === true;
  const startId = await db.get<string>("settings", KEY_START);
  const startFrom = typeof startId === "string" ? startPointById(startId) : null;
  if (!enabled) {
    gps = null;
    generation++;
    publish(originState.get().status === "denied" ? "denied" : "off", startFrom);
    return;
  }
  if (gps || originState.get().status === "locating") {
    publish(gps ? "on" : "locating", startFrom);
    return;
  }
  // Location was on in an earlier session: take one silent fix, but only if the browser says the
  // permission is already granted (never trigger an OS prompt without a tap). Decide before
  // publishing: a "ready, off" state first would let the feed rank without the origin and then
  // reshuffle when the fix lands.
  // Once per page: later reloads (any settings change announces one) must not re-take a fix that
  // came back "outside" or "unavailable".
  const gen = generation;
  if (!silentTried && (await permissionGranted())) {
    // Turned off while the browser answered: don't start a fix at all.
    if (gen !== generation) return;
    publish("locating", startFrom);
    await applyFix();
  } else {
    const status = originState.get().status;
    publish(silentTried && (status === "outside" || status === "unavailable") ? status : "off", startFrom);
  }
}

/** Loads persisted choices once per page (and again when another tab changes settings). */
export function loadOrigin(): Promise<void> {
  if (!watching) {
    watching = true;
    onStoreChange("settings", () => {
      loading = reload().catch(() => {});
    });
  }
  loading ??= reload().catch(() => {});
  return loading;
}

/** Call only from a user tap, after the inline pre-prompt. Takes one fix; never watches. */
export async function requestLocation(): Promise<void> {
  await loadOrigin();
  await (await getDb()).put("settings", KEY_ENABLED, true);
  await applyFix();
  announce(["settings"]);
}

/** Turns location off and forgets the fix. The start point stays. */
export async function turnLocationOff(): Promise<void> {
  // Effective at once, even while a silent fix from loading is still pending (loadOrigin waits for
  // it): the bump makes that fix drop its result.
  gps = null;
  generation++;
  if (originState.get().ready) publish("off");
  await loadOrigin();
  gps = null;
  generation++;
  publish("off");
  await (await getDb()).put("settings", KEY_ENABLED, false);
  announce(["settings"]);
}

/** Chooses (or clears, with null) the manual start point. */
export async function setStartFrom(id: string | null): Promise<void> {
  await loadOrigin();
  const point = id === null ? null : startPointById(id);
  if (id !== null && !point) return;
  publish(originState.get().status, point);
  const db = await getDb();
  if (point) await db.put("settings", KEY_START, point.id);
  else await db.deleteKeys("settings", [KEY_START]);
  announce(["settings"]);
}

/** Tests only. */
export function resetOriginForTests(): void {
  gps = null;
  loading = null;
  watching = false;
  silentTried = false;
  generation = 0;
  originState.set(INITIAL);
}
