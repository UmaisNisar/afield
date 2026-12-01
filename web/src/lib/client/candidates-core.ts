/**
 * Candidate payloads per horizon (GET /api/candidates?h=), framework-free.
 *
 * - The last good response per horizon is kept in IndexedDB ("snapshots", key "candidates:<h>").
 * - Fetch failed, timed out, or the device is offline → the newest of: what is already on screen,
 *   the service worker's cached copy, the stored snapshot, preferring one whose window hasn't
 *   ended. Served with fromCache true. If only ended payloads exist, the newest is kept with state
 *   "error" so the UI can say the listings have ended (yesterday's "Today" must not be ranked).
 * - Something shown before is never blanked by a failed refresh.
 * - A successful fetch is reused for 5 minutes, so flipping horizons doesn't refetch; a payload
 *   whose window has ended is never reused.
 * - A load that has nothing current to show marks the entry "loading" (keeping its data), except a
 *   background retry after an error, which stays "error" until it succeeds (no flicker).
 */
import type { CandidatesResponse, Horizon } from "@/lib/contracts";
import { observable } from "@/lib/store/external";
import { getDb, onStoreChange } from "@/lib/store/idb";
import { isOnline } from "./online";

export const DEDUPE_MS = 5 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 8000;
/** Set by sw.js on responses it served from its cache instead of the network. */
export const SW_CACHE_HEADER = "x-afield-from-cache";

export interface CandidatesEntry {
  data: CandidatesResponse | null;
  state: "loading" | "ready" | "error";
  /** The data shown is not from a fetch that just succeeded (offline, failed or SW cache). */
  fromCache: boolean;
  /** Epoch ms of the last successful network fetch (drives the 5-minute reuse). */
  fetchedAt: number | null;
}

export const EMPTY_ENTRY: CandidatesEntry = { data: null, state: "loading", fromCache: false, fetchedAt: null };

export const candidatesStore = observable<Record<Horizon, CandidatesEntry>>({
  today: EMPTY_ENTRY,
  week: EMPTY_ENTRY,
  month: EMPTY_ENTRY,
});

const inflight = new Map<Horizon, Promise<void>>();
let watching = false;

function setEntry(horizon: Horizon, entry: CandidatesEntry): void {
  candidatesStore.set({ ...candidatesStore.get(), [horizon]: entry });
}

export function snapshotKey(horizon: Horizon): string {
  return `candidates:${horizon}`;
}

/** Shallow shape check of our own API's payload for this horizon. */
export function isCandidatesResponse(value: unknown, horizon: Horizon): value is CandidatesResponse {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<CandidatesResponse>;
  return (
    !!v.window &&
    v.window.horizon === horizon &&
    typeof v.window.start === "string" &&
    typeof v.window.end === "string" &&
    typeof v.generatedAt === "string" &&
    Array.isArray(v.candidates)
  );
}

function stillRelevant(response: CandidatesResponse, now: number): boolean {
  return Date.parse(response.window.end) > now;
}

function isNewer(a: CandidatesResponse, b: CandidatesResponse | null | undefined): boolean {
  return !b || Date.parse(a.generatedAt) > Date.parse(b.generatedAt);
}

function newest(list: Array<CandidatesResponse | null | undefined>): CandidatesResponse | null {
  let best: CandidatesResponse | null = null;
  for (const r of list) if (r && isNewer(r, best)) best = r;
  return best;
}

async function readSnapshot(horizon: Horizon): Promise<CandidatesResponse | null> {
  const stored = await (await getDb()).get<{ storedAt: number; response: unknown }>("snapshots", snapshotKey(horizon));
  return stored && isCandidatesResponse(stored.response, horizon) ? stored.response : null;
}

// Snapshot writes run one at a time so "only if newer" can't interleave within this page.
let snapshotWrites: Promise<void> = Promise.resolve();

/** Stores the payload unless the stored snapshot is the same or newer (by generatedAt). */
function writeSnapshot(horizon: Horizon, response: CandidatesResponse): Promise<void> {
  snapshotWrites = snapshotWrites
    .then(async () => {
      if (!isNewer(response, await readSnapshot(horizon))) return;
      await (await getDb()).put("snapshots", snapshotKey(horizon), { storedAt: Date.now(), response });
    })
    .catch(() => {});
  return snapshotWrites;
}

async function fetchCandidates(horizon: Horizon): Promise<{ response: CandidatesResponse; swCache: boolean } | null> {
  if (!isOnline()) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/candidates?h=${horizon}`, { signal: controller.signal });
    if (!res.ok) return null;
    const body: unknown = await res.json();
    if (!isCandidatesResponse(body, horizon)) return null;
    return { response: body, swCache: res.headers.get(SW_CACHE_HEADER) === "1" };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Uses a server-rendered first payload as fetched when it was generated: one older than 5 minutes
 * is refetched at once. A payload whose window has ended is not seeded (the page may come from a
 * cache long after it was built), and it only replaces a stored snapshot that is older.
 * Resolves when the snapshot write has settled (callers needn't wait).
 */
export function seedCandidates(horizon: Horizon, response: CandidatesResponse, now: number = Date.now()): Promise<void> {
  if (candidatesStore.get()[horizon].data || !isCandidatesResponse(response, horizon)) return Promise.resolve();
  const generatedAt = Date.parse(response.generatedAt);
  if (!stillRelevant(response, now) || !Number.isFinite(generatedAt)) return Promise.resolve();
  setEntry(horizon, { data: response, state: "ready", fromCache: false, fetchedAt: Math.min(generatedAt, now) });
  return writeSnapshot(horizon, response);
}

/** Loads a horizon. `force` skips the 5-minute reuse (retry, back online). Never rejects. */
export function loadCandidates(horizon: Horizon, options: { force?: boolean } = {}): Promise<void> {
  if (!watching) {
    watching = true;
    // Delete everything wiped the snapshots: forget what this page holds in memory too.
    onStoreChange("snapshots", resetCandidatesMemory);
  }
  const current = candidatesStore.get()[horizon];
  const hasCurrent = current.data !== null && stillRelevant(current.data, Date.now());
  if (!options.force && hasCurrent && current.fetchedAt !== null && Date.now() - current.fetchedAt < DEDUPE_MS) {
    return Promise.resolve();
  }
  const pending = inflight.get(horizon);
  if (pending) return pending;
  if (!hasCurrent && current.state !== "loading" && (options.force || current.state !== "error")) {
    setEntry(horizon, { ...current, state: "loading" });
  }

  const run = (async () => {
    const fetched = await fetchCandidates(horizon);
    const now = Date.now();
    if (fetched && !fetched.swCache) {
      setEntry(horizon, { data: fetched.response, state: "ready", fromCache: false, fetchedAt: now });
      await writeSnapshot(horizon, fetched.response);
      return;
    }
    const shown = candidatesStore.get()[horizon];
    const copies = [shown.data, fetched?.response, await readSnapshot(horizon)];
    const relevant = newest(copies.filter((r) => r && stillRelevant(r, now)));
    if (relevant) {
      setEntry(horizon, { data: relevant, state: "ready", fromCache: true, fetchedAt: shown.fetchedAt });
      return;
    }
    // Nothing current: keep the newest ended payload (if any) so the UI can say it has ended.
    const ended = newest(copies);
    setEntry(horizon, { data: ended, state: "error", fromCache: ended !== null, fetchedAt: ended ? shown.fetchedAt : null });
  })()
    .catch(() => {})
    .finally(() => inflight.delete(horizon));
  inflight.set(horizon, run);
  return run;
}

/**
 * What the hook reports for a store entry, the server-embedded payload (if any) and whether the
 * shown data's window has ended. The embedded payload stands in as "ready" until the store has
 * data, unless it has ended. Ended data is never "ready": "loading" while a reload runs (or is
 * about to), "error" once it failed.
 */
export function candidatesView(
  entry: CandidatesEntry,
  initial: CandidatesResponse | null,
  expired: boolean,
): { state: CandidatesEntry["state"]; fromCache: boolean } {
  if (!entry.data && initial) {
    return { state: !expired ? "ready" : entry.state === "error" ? "error" : "loading", fromCache: false };
  }
  return { state: expired && entry.state === "ready" ? "loading" : entry.state, fromCache: entry.fromCache };
}

function resetCandidatesMemory(): void {
  inflight.clear();
  candidatesStore.set({ today: EMPTY_ENTRY, week: EMPTY_ENTRY, month: EMPTY_ENTRY });
}

/** Tests only. */
export function resetCandidatesForTests(): void {
  resetCandidatesMemory();
  watching = false;
}
