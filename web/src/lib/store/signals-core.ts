/**
 * The on-device interaction log (docs/PRIVACY.md §1, RECOMMENDATION_ENGINE §2).
 *
 * - Stored only in IndexedDB ("signals", auto-increment keys = time order). Never sent anywhere.
 * - Rolling 180 days, at most 5,000 entries (oldest dropped first).
 * - Personalisation off: only dismiss / undismiss are recorded (they hide events, which is a
 *   control, not profiling).
 * - `search` and `filter` carry no event, no venue and never any query text: entries are rebuilt
 *   field by field, so extra properties a caller passes are dropped.
 */
import { CATEGORIES, type Category, type SignalEvent, type SignalType } from "@/lib/contracts";
import { observable } from "./external";
import { announce, getDb, onStoreChange } from "./idb";
import { personalisationOn } from "./settings-core";

export const SIGNAL_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;
export const SIGNAL_CAP = 5000;

const SIGNAL_TYPES: readonly SignalType[] = [
  "impression",
  "view",
  "view_long",
  "save",
  "unsave",
  "link_out",
  "dismiss",
  "undismiss",
  "search",
  "filter",
];
/** Recorded even with personalisation off. */
const CONTROL_SIGNALS: ReadonlySet<SignalType> = new Set(["dismiss", "undismiss"]);
const CONTEXT_ONLY: ReadonlySet<SignalType> = new Set(["search", "filter"]);

interface Entry {
  key: IDBValidKey | null; // null = the write failed; kept in memory for this page only
  event: SignalEvent;
}

export interface SignalLogState {
  ready: boolean;
  log: readonly SignalEvent[];
}

export const signalLog = observable<SignalLogState>({ ready: false, log: [] });

let entries: Entry[] = [];
let loading: Promise<void> | null = null;
let watching = false;
let queue: Promise<void> = Promise.resolve();

function publish(): void {
  signalLog.set({ ready: true, log: entries.map((e) => e.event) });
}

function shortString(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length > 0 ? value.slice(0, max) : null;
}

/** Rebuilds a signal from known fields only. null = not a valid signal. */
export function sanitiseSignal(input: Omit<SignalEvent, "at">, at: number): SignalEvent | null {
  if (!input || !SIGNAL_TYPES.includes(input.type)) return null;
  if (CONTEXT_ONLY.has(input.type)) return { type: input.type, at, eventId: null, category: null, venue: null };
  const category = (CATEGORIES as readonly unknown[]).includes(input.category) ? (input.category as Category) : null;
  return { type: input.type, at, eventId: shortString(input.eventId, 64), category, venue: shortString(input.venue, 200) };
}

/** Oldest-first keys to drop: past retention, then over the cap. */
function overflow(list: readonly Entry[], now: number): number {
  const cutoff = now - SIGNAL_RETENTION_MS;
  let drop = 0;
  while (drop < list.length && (list[drop] as Entry).event.at < cutoff) drop++;
  return Math.max(drop, list.length - SIGNAL_CAP);
}

async function dropOldest(count: number): Promise<void> {
  if (count <= 0) return;
  const removed = entries.slice(0, count);
  entries = entries.slice(count);
  const keys = removed.map((e) => e.key).filter((k): k is IDBValidKey => k !== null);
  await (await getDb()).deleteKeys("signals", keys);
}

async function reload(): Promise<void> {
  const rows = await (await getDb()).entries<SignalEvent>("signals");
  entries = rows
    .filter(([, e]) => e && typeof e.at === "number" && SIGNAL_TYPES.includes(e.type))
    .map(([key, event]) => ({ key, event }));
  await dropOldest(overflow(entries, Date.now()));
  publish();
}

/** Loads the log once per page (and again when another tab or a reset changes it). */
export function loadSignals(): Promise<void> {
  if (!watching) {
    watching = true;
    onStoreChange("signals", () => {
      // Queued after pending writes, so a reset can't be undone by a write already in flight.
      // (Not assigned to `loading`: a queued write awaits `loading`, which would deadlock.)
      queue = queue.then(reload).catch(() => {});
    });
  }
  loading ??= reload().catch(() => {});
  return loading;
}

async function write(event: SignalEvent): Promise<void> {
  await loadSignals();
  if (!CONTROL_SIGNALS.has(event.type) && !(await personalisationOn())) return;
  const key = await (await getDb()).add("signals", event);
  entries.push({ key, event });
  await dropOldest(overflow(entries, Date.now()));
  publish();
  announce(["signals"]);
}

/** Fire and forget. Writes run in order; failures are swallowed (a lost signal costs little). */
export function recordSignal(input: Omit<SignalEvent, "at">): void {
  const event = sanitiseSignal(input, Date.now());
  if (!event) return;
  queue = queue.then(() => write(event)).catch(() => {});
}

/**
 * Removes the newest `type` signal for `eventId` recorded within `withinMs` (undo of an action,
 * e.g. restoring a removed save retracts its unsave). Returns whether one was removed.
 */
export function retractSignal(type: SignalType, eventId: string, withinMs: number): Promise<boolean> {
  const result = queue.then(async () => {
    await loadSignals();
    const cutoff = Date.now() - withinMs;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i] as Entry;
      if (entry.event.at < cutoff) break;
      if (entry.event.type !== type || entry.event.eventId !== eventId) continue;
      entries.splice(i, 1);
      if (entry.key !== null) await (await getDb()).deleteKeys("signals", [entry.key]);
      publish();
      announce(["signals"]);
      return true;
    }
    return false;
  });
  queue = result.then(
    () => {},
    () => {},
  );
  return result.catch(() => false);
}

/** Resolves when every signal recorded so far has been written (tests, page-hide flushes). */
export function flushSignals(): Promise<void> {
  return queue;
}

/** Tests only. */
export function resetSignalsForTests(): void {
  entries = [];
  loading = null;
  watching = false;
  queue = Promise.resolve();
  signalLog.set({ ready: false, log: [] });
}
