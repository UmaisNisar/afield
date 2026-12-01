import type { Candidate, Horizon, Slot } from "@/lib/contracts";
import { effectiveEnd } from "@/lib/time/horizon";
import { torontoParts, type TorontoParts } from "@/lib/time/toronto";

/**
 * Display strings for times, always in Toronto time (Intl tz database via torontoParts, so DST is
 * handled). Words and abbreviations are built here rather than by Intl's en-CA patterns, which
 * write "p.m." and vary across ICU versions; the UI wants "7:30 pm" everywhere.
 */

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Days since the epoch of a Toronto calendar date, for "today"/"tomorrow" comparisons. */
function dayNumber(p: TorontoParts): number {
  return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY_MS);
}

function hour12(p: TorontoParts): { h: number; mer: "am" | "pm" } {
  return { h: p.hour % 12 === 0 ? 12 : p.hour % 12, mer: p.hour < 12 ? "am" : "pm" };
}

function clockParts(p: TorontoParts): string {
  const { h } = hour12(p);
  return p.minute === 0 ? `${h}` : `${h}:${String(p.minute).padStart(2, "0")}`;
}

/** "7:30 pm", "2 pm", "12 pm" (noon), "12 am" (midnight). */
export function formatClock(date: Date): string {
  const p = torontoParts(date);
  return `${clockParts(p)} ${hour12(p).mer}`;
}

/** "7:30–9 pm", "11 am–1 pm", "10 pm–1 am". */
function formatRange(start: Date, end: Date): string {
  const a = torontoParts(start);
  const b = torontoParts(end);
  const ma = hour12(a).mer;
  const mb = hour12(b).mer;
  return ma === mb ? `${clockParts(a)}–${clockParts(b)} ${mb}` : `${clockParts(a)} ${ma}–${clockParts(b)} ${mb}`;
}

/** "Sat Dec 5" */
function shortDate(p: TorontoParts): string {
  return `${WEEKDAY_SHORT[p.weekday]} ${MONTH_SHORT[p.month - 1]} ${p.day}`;
}

/** "Today", "Tomorrow" or "Sat Dec 5", by Toronto calendar day. */
function dayLabel(date: Date, now: Date): string {
  const p = torontoParts(date);
  const diff = dayNumber(p) - dayNumber(torontoParts(now));
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  return shortDate(p);
}

/** The last calendar day a slot covers (an end at exactly midnight belongs to the day before). */
function lastDay(end: Date): TorontoParts {
  return torontoParts(new Date(end.getTime() - MIN_MS));
}

function isMultiDay(slot: Slot): boolean {
  if (!slot.end) return false;
  const start = new Date(slot.start);
  const end = new Date(slot.end);
  const longerThanHalfDay = end.getTime() - start.getTime() > 12 * HOUR_MS;
  return longerThanHalfDay && dayNumber(lastDay(end)) > dayNumber(torontoParts(start));
}

/**
 * "Today, 7:30 pm" · "Tomorrow, 2–4 pm" · "Sat Dec 5, 2 pm" · "Today, all day" ·
 * runs: "Until Sat Jan 30" (already open) or "Tue Dec 1 – Sat Jan 30".
 */
export function formatSlot(slot: Slot, now: Date): string {
  const start = new Date(slot.start);
  if (isMultiDay(slot) && slot.end) {
    const last = shortDate(lastDay(new Date(slot.end)));
    return start.getTime() <= now.getTime() ? `Until ${last}` : `${shortDate(torontoParts(start))} – ${last}`;
  }
  const day = dayLabel(start, now);
  if (slot.allDay) return `${day}, all day`;
  if (!slot.end) return `${day}, ${formatClock(start)}`;
  return `${day}, ${formatRange(start, new Date(slot.end))}`;
}

/**
 * "in 40 min" · "in 1 h 20 min" · "On now · until 9 pm" · "Started 7 pm" (no stated end) ·
 * "On now · all day" · null when it starts more than 4 h from now, has ended, or is an all-day
 * slot that hasn't begun (its midnight "start" is not a time anyone shows up at: no countdown).
 */
export function relativeStart(slot: Slot, now: Date): string | null {
  const nowMs = now.getTime();
  const start = Date.parse(slot.start);
  if (start > nowMs) {
    if (slot.allDay) return null;
    const mins = Math.ceil((start - nowMs) / MIN_MS);
    if (mins > 240) return null;
    if (mins < 60) return `in ${mins} min`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
  }
  if (effectiveEnd(slot) <= nowMs) return null;
  if (slot.allDay) return "On now · all day";
  if (!slot.end) return `Started ${formatClock(new Date(start))}`;
  const end = new Date(slot.end);
  if (end.getTime() - nowMs <= DAY_MS) return `On now · until ${formatClock(end)}`;
  return `On now · until ${shortDate(lastDay(end))}`;
}

/** "Saturday, Dec 5" */
export function formatDayHeading(date: Date): string {
  const p = torontoParts(date);
  return `${WEEKDAY_LONG[p.weekday]}, ${MONTH_SHORT[p.month - 1]} ${p.day}`;
}

const HORIZON_PHRASE: Record<Horizon, string> = { today: "today", week: "this week", month: "this month" };

/**
 * For events with several dates: "8 dates this week · next Sat 2 pm". null for a single date
 * (show formatSlot instead) or when nothing is left. Ended slots are not counted.
 */
export function slotsSummary(
  candidate: Pick<Candidate, "slots" | "slotCount">,
  now: Date,
  horizon?: Horizon,
): string | null {
  const nowMs = now.getTime();
  const remaining = candidate.slots.filter((s) => effectiveEnd(s) > nowMs);
  const count = candidate.slotCount - (candidate.slots.length - remaining.length);
  const next = remaining[0];
  if (!next || count <= 1) return null;
  const head = horizon ? `${count} dates ${HORIZON_PHRASE[horizon]}` : `${count} dates`;
  return `${head} · ${nextLabel(next, now)}`;
}

function nextLabel(slot: Slot, now: Date): string {
  const start = new Date(slot.start);
  if (start.getTime() <= now.getTime()) return "on now";
  const p = torontoParts(start);
  const diff = dayNumber(p) - dayNumber(torontoParts(now));
  const clock = slot.allDay ? "all day" : formatClock(start);
  if (diff === 0) return slot.allDay ? "next today" : `next at ${clock}`;
  if (diff === 1) return `next tomorrow ${clock}`;
  if (diff <= 6) return `next ${WEEKDAY_SHORT[p.weekday]} ${clock}`;
  return `next ${shortDate(p)}, ${clock}`;
}

/** "Checked just now" · "Checked 12 min ago" · "Checked 2 h ago" · "Checked yesterday" · "Checked 3 days ago". */
export function formatVerified(iso: string, now: Date): string | null {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  const ago = now.getTime() - at;
  if (ago < 2 * MIN_MS) return "Checked just now";
  if (ago < HOUR_MS) return `Checked ${Math.floor(ago / MIN_MS)} min ago`;
  if (ago < DAY_MS) return `Checked ${Math.floor(ago / HOUR_MS)} h ago`;
  if (ago < 2 * DAY_MS) return "Checked yesterday";
  return `Checked ${Math.floor(ago / DAY_MS)} days ago`;
}

/** "Sunday" within six days, else "Sun Dec 13": the last day a time range covers (for "Ends …"). */
export function endsDayLabel(end: Date, now: Date, weekdayWithinDays: number): string {
  let p = lastDay(end);
  // An end in the small hours belongs to the night before (the 05:00 going-out day).
  if (p.hour < 5) p = torontoParts(new Date(end.getTime() - MIN_MS - 5 * HOUR_MS));
  const diff = dayNumber(p) - dayNumber(torontoParts(now));
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  return diff <= weekdayWithinDays ? WEEKDAY_LONG[p.weekday]! : shortDate(p);
}
