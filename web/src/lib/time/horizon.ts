import type { Horizon, HorizonWindow } from "@/lib/contracts";
import { TORONTO_TZ, torontoParts } from "./toronto";

/**
 * Horizon windows in Toronto time. Server (candidate query) and device (ranking, labels) both use
 * this module so they agree on what "today" means.
 *
 * A Toronto "day" here is a *going-out day* that ends at 05:00, not midnight: at 23:30 "Today"
 * still covers the 1 am set, and the large title already treats late night as "tonight"
 * (toronto.ts). Windows start at the request time (minute precision) and end on a 05:00 boundary:
 *
 *   today  now → the next 05:00
 *   week   now → the 05:00 six days after that (7 going-out days including today)
 *   month  now → the 05:00 twenty-nine days after that (30 going-out days)
 *
 * The read model holds 35 days, so the month window always fits inside it.
 * DST is handled by resolving local wall times through Intl, never by fixed offsets.
 */

export const DAY_BOUNDARY_HOUR = 5;

const EXTRA_DAYS: Record<Horizon, number> = { today: 0, week: 6, month: 29 };

/** The UTC instant of a Toronto wall-clock time. Calendar overflow (day 32) is normalised. */
export function torontoWallTime(year: number, month: number, day: number, hour = 0, minute = 0): Date {
  // Start from the wall time read as UTC, then correct by the zone offset at that instant. Two
  // passes settle DST transitions; a wall time that doesn't exist (02:30 on spring-forward day)
  // resolves to the instant one hour later, which is what clocks show.
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  let guess = naive;
  for (let i = 0; i < 2; i++) {
    const p = torontoParts(new Date(guess));
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess = naive - (asUtc - guess);
  }
  // A skipped wall time settles an hour early (01:30 EST for 02:30); clocks read the hour after.
  const p = torontoParts(new Date(guess));
  const target = new Date(naive);
  if (p.hour !== target.getUTCHours() || p.minute !== target.getUTCMinutes()) guess += 60 * 60 * 1000;
  return new Date(guess);
}

/** The first 05:00 Toronto boundary strictly after `now`. */
export function nextDayBoundary(now: Date): Date {
  const p = torontoParts(now);
  const todayBoundary = torontoWallTime(p.year, p.month, p.day, DAY_BOUNDARY_HOUR);
  if (todayBoundary.getTime() > now.getTime()) return todayBoundary;
  return torontoWallTime(p.year, p.month, p.day + 1, DAY_BOUNDARY_HOUR);
}

/** Add whole Toronto calendar days to a 05:00 boundary (23 or 25 hours across DST). */
function addBoundaryDays(boundary: Date, days: number): Date {
  if (days === 0) return boundary;
  const p = torontoParts(boundary);
  return torontoWallTime(p.year, p.month, p.day + days, DAY_BOUNDARY_HOUR);
}

export function horizonWindow(horizon: Horizon, now: Date): HorizonWindow {
  const start = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const end = addBoundaryDays(nextDayBoundary(now), EXTRA_DAYS[horizon]);
  return { horizon, start: start.toISOString(), end: end.toISOString() };
}

/** Does a slot overlap the window? Unknown ends count as start + 3 h; all-day as the whole day. */
export function slotOverlaps(
  slot: { start: string; end: string | null; allDay: boolean },
  window: Pick<HorizonWindow, "start" | "end">,
): boolean {
  const start = Date.parse(slot.start);
  const end = effectiveEnd(slot);
  return start < Date.parse(window.end) && end > Date.parse(window.start);
}

export const UNKNOWN_END_MS = 3 * 60 * 60 * 1000;
export const ALL_DAY_MS = 24 * 60 * 60 * 1000;

/** Mirrors the database's effective_ends_at (0004). */
export function effectiveEnd(slot: { start: string; end: string | null; allDay: boolean }): number {
  if (slot.end) return Date.parse(slot.end);
  return Date.parse(slot.start) + (slot.allDay ? ALL_DAY_MS : UNKNOWN_END_MS);
}

export { TORONTO_TZ };
