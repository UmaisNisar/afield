import type { SavedEvent, Slot } from "@/lib/contracts";
import { slotHasEnded } from "@/components/detail/slots";
import { torontoParts } from "@/lib/time/toronto";

export interface DayGroup {
  /** Toronto date, "2026-12-05". */
  key: string;
  /** An instant on that day, for formatDayHeading. */
  dayIso: string;
  items: SavedEvent[];
}

export interface SavedGroups {
  upcoming: DayGroup[];
  past: SavedEvent[];
}

export function torontoDayKey(date: Date): string {
  const p = torontoParts(date);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Upcoming = its (last known) next slot hasn't ended. Anything else, including no slot, is Past. */
export function isUpcoming(saved: SavedEvent, now: Date): boolean {
  return saved.next !== null && !slotHasEnded(saved.next, now);
}

/**
 * Upcoming saves grouped by Toronto day, earliest first; something already on now files under
 * today. Past saves are newest first, with the ones that never had a slot last.
 */
export function groupSaved(saved: readonly SavedEvent[], now: Date): SavedGroups {
  const upcoming = saved
    .filter((s) => isUpcoming(s, now))
    .sort((a, b) => (a.next as Slot).start.localeCompare((b.next as Slot).start) || a.title.localeCompare(b.title));
  const groups: DayGroup[] = [];
  for (const s of upcoming) {
    const start = new Date((s.next as Slot).start);
    const day = start.getTime() < now.getTime() ? now : start;
    const key = torontoDayKey(day);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(s);
    else groups.push({ key, dayIso: day.toISOString(), items: [s] });
  }
  const past = saved
    .filter((s) => !isUpcoming(s, now))
    .sort((a, b) => {
      if (!a.next || !b.next) return a.next ? -1 : b.next ? 1 : b.savedAt - a.savedAt;
      return b.next.start.localeCompare(a.next.start);
    });
  return { upcoming: groups, past };
}

/** The quiet inline status from the last refresh (UX_DESIGN §3.4). null = nothing to say. */
export function statusLine(saved: SavedEvent): string | null {
  switch (saved.status) {
    case "cancelled":
      return "Cancelled";
    case "postponed":
      return "Postponed";
    case "sold_out":
      return "Sold out";
    case "moved_online":
      return "Moved online";
    case "unlisted":
    case "missing":
      return "No longer listed";
    default:
      return null;
  }
}

/**
 * Saves whose next slot moved during a refresh: the slot seen before hadn't ended yet, and the
 * refreshed one starts at a different time. (A series rolling on to its next date after one ends
 * is not a change.) Returns id → the slot before and after.
 */
export interface SlotChange {
  from: Slot;
  to: Slot;
}

export function detectSlotChanges(
  before: readonly SavedEvent[],
  after: readonly SavedEvent[],
  at: Date,
): Map<string, SlotChange> {
  const previous = new Map(before.map((s) => [s.id, s.next]));
  const changes = new Map<string, SlotChange>();
  for (const s of after) {
    const was = previous.get(s.id);
    if (!was || !s.next || slotHasEnded(was, at)) continue;
    if (Date.parse(was.start) !== Date.parse(s.next.start)) changes.set(s.id, { from: was, to: s.next });
  }
  return changes;
}

/** "Time changed to 8 pm" on the same Toronto day, otherwise "Date changed to Sat, Dec 12". */
export function changeLine(
  change: SlotChange,
  formatTime: (iso: string) => string,
  formatDay: (iso: string) => string,
): string {
  const sameDay = torontoDayKey(new Date(change.from.start)) === torontoDayKey(new Date(change.to.start));
  return sameDay ? `Time changed to ${formatTime(change.to.start)}` : `Date changed to ${formatDay(change.to.start)}`;
}
