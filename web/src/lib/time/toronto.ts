import type { Horizon } from "@/lib/discovery-context";

/**
 * The contextual large title on Discover (UX_DESIGN §3.1), computed in Toronto time.
 * Pure: give it a Date, get a string. DST is handled by Intl's tz database, not by offsets.
 */

export const TORONTO_TZ = "America/Toronto";

export interface TorontoParts {
  readonly year: number;
  /** 1–12 */
  readonly month: number;
  readonly day: number;
  /** 0–23 */
  readonly hour: number;
  readonly minute: number;
  /** 0 = Sunday … 6 = Saturday */
  readonly weekday: number;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TORONTO_TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  weekday: "short",
});

const monthNameFormatter = new Intl.DateTimeFormat("en-CA", { month: "long", timeZone: "UTC" });

export function torontoParts(date: Date): TorontoParts {
  const parts = partsFormatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
  const weekday = WEEKDAYS.indexOf(get("weekday") as (typeof WEEKDAYS)[number]);
  if (weekday < 0) throw new Error("Unexpected weekday from Intl");
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    weekday,
  };
}

/** Morning 05:00–11:59, afternoon 12:00–16:59, tonight 17:00–04:59 (late night counts as tonight). */
export function todayTitle(p: TorontoParts): string {
  if (p.hour >= 5 && p.hour < 12) return "This morning";
  if (p.hour >= 12 && p.hour < 17) return "This afternoon";
  return "Tonight in Toronto";
}

/** "This weekend" from Thursday 12:00 through the end of Sunday; "This week" otherwise. */
export function weekTitle(p: TorontoParts): string {
  const weekend = (p.weekday === 4 && p.hour >= 12) || p.weekday === 5 || p.weekday === 6 || p.weekday === 0;
  return weekend ? "This weekend" : "This week";
}

/** In the last 7 days of a month the month horizon mostly covers next month, so say so. */
export const MONTH_LOOKAHEAD_DAYS = 7;

export function monthTitle(p: TorontoParts): string {
  const daysInMonth = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  if (daysInMonth - p.day < MONTH_LOOKAHEAD_DAYS) {
    const nextMonth = new Date(Date.UTC(p.year, p.month, 15)); // month index p.month = next month
    return `Coming up in ${monthNameFormatter.format(nextMonth)}`;
  }
  return "This month";
}

export function contextualTitle(horizon: Horizon, now: Date): string {
  const p = torontoParts(now);
  switch (horizon) {
    case "today":
      return todayTitle(p);
    case "week":
      return weekTitle(p);
    case "month":
      return monthTitle(p);
  }
}
