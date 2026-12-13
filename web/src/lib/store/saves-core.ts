/**
 * Saved events, kept on the device (docs/PRIVACY.md §1; UX_DESIGN §3.4). Each save keeps a
 * snapshot (title, venue, slot, price) so Saved works offline and after the event is gone.
 * Only the ids ever leave the device, in the status refresh.
 */
import type { EventStatus, EventStatusEntry, SavedEvent, SignalEvent, Slot } from "@/lib/contracts";
import { signalFields } from "@/lib/ranking/profile";
import { observable } from "./external";
import { announce, getDb, onStoreChange } from "./idb";
import { flushSignals, loadSignals, recordSignal, retractSignal, savedFieldsOf } from "./signals-core";

export type SaveSnapshot = Omit<SavedEvent, "savedAt" | "status" | "checkedAt">;

/** The M6 fields a save or unsave signal carries (lib/ranking/profile `signalFields`). */
export type SaveSignalFields = Pick<SignalEvent, "subcategories" | "priceBand" | "timeBucket" | "neighbourhood" | "bucket">;

/**
 * The caller's fields when it has the event in hand (a card, the detail page). Otherwise (the
 * Saved list) the fields of the save being withdrawn, or what the saved copy itself states: its
 * price, neighbourhood and slot, with no subcategories (a save doesn't keep them).
 */
async function fieldsFor(saved: SavedEvent, given: SaveSignalFields | undefined): Promise<SaveSignalFields> {
  if (given) return given;
  await loadSignals();
  await flushSignals(); // a save made moments ago may still be queued
  return savedFieldsOf(saved.id) ?? signalFields({ subcategories: [], price: saved.price, neighbourhood: saved.neighbourhood }, saved.next);
}

export interface SavesState {
  ready: boolean;
  /** Newest save first. */
  saved: SavedEvent[];
  /** Epoch ms of the last fully successful status refresh. */
  lastRefresh: number | null;
}

export const BY_IDS_URL = "/api/events/by-ids";
export const BY_IDS_MAX = 200;
const LAST_REFRESH_KEY = "saves.lastRefresh";
/** Restoring within this long after a remove retracts the unsave signal instead of adding a save. */
const UNDO_WINDOW_MS = 10 * 60 * 1000;
const EVENT_STATUSES: readonly EventStatus[] = ["scheduled", "cancelled", "postponed", "sold_out", "moved_online", "unlisted"];

export const savesState = observable<SavesState>({ ready: false, saved: [], lastRefresh: null });

let byId = new Map<string, SavedEvent>();
let lastRefresh: number | null = null;
let loading: Promise<void> | null = null;
let watching = false;
let refreshing: Promise<{ ok: boolean }> | null = null;

function publish(): void {
  const saved = [...byId.values()].sort((a, b) => b.savedAt - a.savedAt);
  savesState.set({ ready: true, saved, lastRefresh });
}

async function reload(): Promise<void> {
  const db = await getDb();
  const rows = await db.getAll<SavedEvent>("saves");
  byId = new Map(rows.filter((s) => s && typeof s.id === "string").map((s) => [s.id, s]));
  const stored = await db.get<number>("settings", LAST_REFRESH_KEY);
  lastRefresh = typeof stored === "number" ? stored : null;
  publish();
}

/** Loads saves once per page (and again when another tab or Delete everything changes them). */
export function loadSaves(): Promise<void> {
  if (!watching) {
    watching = true;
    onStoreChange("saves", () => {
      loading = reload().catch(() => {});
    });
  }
  loading ??= reload().catch(() => {});
  return loading;
}

export function isSaved(id: string): boolean {
  return byId.has(id);
}

/** Pre-caches the event's detail page and data so a saved event opens offline (sw.js caches them). */
function warmEventCache(saved: SavedEvent): void {
  try {
    if (typeof navigator === "undefined" || !navigator.serviceWorker?.controller) return;
    const id = encodeURIComponent(saved.id);
    void fetch(`/api/e/${id}`).catch(() => {});
    void fetch(`/e/${id}/${encodeURIComponent(saved.slug)}`, { headers: { Accept: "text/html" } }).catch(() => {});
  } catch {
    // Best effort only.
  }
}

async function persist(saved: SavedEvent): Promise<void> {
  await (await getDb()).put("saves", saved.id, saved);
  announce(["saves"]);
}

/**
 * Saves (true) or unsaves (false). Every hook sees the change as soon as it is written. `fields`:
 * the signal's M6 fields, from `signalFields(candidate, slot, bucket)` where the caller has them.
 */
export async function toggle(snapshot: SaveSnapshot, fields?: SaveSignalFields): Promise<boolean> {
  await loadSaves();
  if (byId.has(snapshot.id)) {
    await remove(snapshot.id, fields);
    return false;
  }
  // Field by field: nothing beyond the SavedEvent shape is kept.
  const saved: SavedEvent = {
    id: snapshot.id,
    slug: snapshot.slug,
    title: snapshot.title,
    category: snapshot.category,
    venue: snapshot.venue,
    neighbourhood: snapshot.neighbourhood,
    next: snapshot.next,
    price: snapshot.price,
    savedAt: Date.now(),
    status: null,
    checkedAt: null,
  };
  // Write first, then show it: an IndexedDB put takes milliseconds, and showing the filled heart
  // before the write let a reload (or the app closing) straight after the tap lose the save.
  byId.set(saved.id, saved);
  await persist(saved);
  publish();
  recordSignal({ type: "save", eventId: saved.id, category: saved.category, venue: saved.venue, ...(await fieldsFor(saved, fields)) });
  warmEventCache(saved);
  return true;
}

/** Removes a save and returns it (for the undo toast), or null if it wasn't saved. */
export async function remove(id: string, fields?: SaveSignalFields): Promise<SavedEvent | null> {
  await loadSaves();
  const saved = byId.get(id);
  if (!saved) return null;
  byId.delete(id);
  await (await getDb()).deleteKeys("saves", [id]);
  publish();
  announce(["saves"]);
  recordSignal({ type: "unsave", eventId: saved.id, category: saved.category, venue: saved.venue, ...(await fieldsFor(saved, fields)) });
  return saved;
}

/** Undo of remove: puts the save back exactly as it was. */
export async function restore(saved: SavedEvent): Promise<void> {
  await loadSaves();
  byId.set(saved.id, saved);
  await persist(saved);
  publish();
  if (!(await retractSignal("unsave", saved.id, UNDO_WINDOW_MS))) {
    recordSignal({ type: "save", eventId: saved.id, category: saved.category, venue: saved.venue, ...(await fieldsFor(saved, undefined)) });
  }
}

/* ------------------------------------------------------------------ status refresh */

function isSlot(value: unknown): value is Slot {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return typeof s.start === "string" && (s.end === null || typeof s.end === "string") && typeof s.allDay === "boolean";
}

function parseEntry(value: unknown): EventStatusEntry | null {
  if (!value || typeof value !== "object") return null;
  const e = value as Record<string, unknown>;
  if (typeof e.id !== "string" || typeof e.title !== "string") return null;
  if (!EVENT_STATUSES.includes(e.status as EventStatus)) return null;
  if (e.next !== null && !isSlot(e.next)) return null;
  return { id: e.id, title: e.title, status: e.status as EventStatus, next: e.next as Slot | null,
    verifiedAt: typeof e.verifiedAt === "string" ? e.verifiedAt : null,
  };
}

async function fetchStatuses(ids: string[]): Promise<{ events: EventStatusEntry[]; missing: string[] }> {
  const res = await fetch(BY_IDS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`by-ids ${res.status}`);
  const body = (await res.json()) as { events?: unknown; missing?: unknown };
  if (!Array.isArray(body.events) || !Array.isArray(body.missing)) throw new Error("by-ids: bad shape");
  return {
    events: body.events.map(parseEntry).filter((e): e is EventStatusEntry => e !== null),
    missing: body.missing.filter((id): id is string => typeof id === "string"),
  };
}

async function runRefresh(): Promise<{ ok: boolean }> {
  await loadSaves();
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false };
  const ids = [...byId.keys()];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += BY_IDS_MAX) chunks.push(ids.slice(i, i + BY_IDS_MAX));
  const results = await Promise.allSettled(chunks.map(fetchStatuses));

  const now = Date.now();
  const changed: SavedEvent[] = [];
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const entry of result.value.events) {
      const current = byId.get(entry.id); // re-read: the user may have removed it meanwhile
      if (!current) continue;
      // A null next means nothing upcoming: keep the last known slot so Saved can file it under Past.
      changed.push({ ...current, title: entry.title || current.title, status: entry.status, next: entry.next ?? current.next, checkedAt: now });
    }
    for (const id of result.value.missing) {
      const current = byId.get(id);
      if (current) changed.push({ ...current, status: "missing", checkedAt: now });
    }
  }
  for (const s of changed) byId.set(s.id, s);

  const ok = results.every((r) => r.status === "fulfilled");
  const db = await getDb();
  if (ok) {
    lastRefresh = now;
    await db.put("settings", LAST_REFRESH_KEY, now);
  }
  if (changed.length > 0 || ok) publish();
  if (changed.length > 0) {
    await db.putMany("saves", changed.map((s) => [s.id, s] as const));
    announce(["saves"]);
  }
  return { ok };
}

/**
 * Refreshes status and next slot for every save (≤ 200 ids per request). Offline or on failure:
 * { ok: false } and nothing is lost; chunks that did succeed are still applied.
 */
export function refresh(): Promise<{ ok: boolean }> {
  refreshing ??= runRefresh()
    .catch(() => ({ ok: false }))
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** Tests only. */
export function resetSavesForTests(): void {
  byId = new Map();
  lastRefresh = null;
  loading = null;
  watching = false;
  refreshing = null;
  savesState.set({ ready: false, saved: [], lastRefresh: null });
}
