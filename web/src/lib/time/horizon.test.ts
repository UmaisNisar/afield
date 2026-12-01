import { describe, expect, it } from "vitest";
import { effectiveEnd, horizonWindow, nextDayBoundary, slotOverlaps, torontoWallTime } from "./horizon";

const iso = (d: Date) => d.toISOString();

describe("torontoWallTime", () => {
  it("resolves EST and EDT wall times", () => {
    expect(iso(torontoWallTime(2026, 12, 5, 19, 0))).toBe("2026-12-06T00:00:00.000Z"); // EST −5
    expect(iso(torontoWallTime(2026, 7, 1, 19, 0))).toBe("2026-07-01T23:00:00.000Z"); // EDT −4
  });

  it("normalises calendar overflow", () => {
    expect(iso(torontoWallTime(2026, 12, 32, 5))).toBe("2027-01-01T10:00:00.000Z");
  });

  it("maps a wall time skipped by spring-forward to the hour after", () => {
    // 2026-03-08 02:30 doesn't exist in Toronto; clocks read 03:30 EDT = 07:30Z.
    expect(iso(torontoWallTime(2026, 3, 8, 2, 30))).toBe("2026-03-08T07:30:00.000Z");
  });
});

describe("nextDayBoundary", () => {
  it("is 05:00 tomorrow during the day", () => {
    expect(iso(nextDayBoundary(new Date("2026-11-30T14:40:00Z")))).toBe("2026-12-01T10:00:00.000Z");
  });

  it("is 05:00 today in the small hours (late night counts as the previous going-out day)", () => {
    // 01:30 Toronto on Dec 1 = 06:30Z
    expect(iso(nextDayBoundary(new Date("2026-12-01T06:30:00Z")))).toBe("2026-12-01T10:00:00.000Z");
  });

  it("moves to the next day exactly at the boundary", () => {
    expect(iso(nextDayBoundary(new Date("2026-12-01T10:00:00Z")))).toBe("2026-12-02T10:00:00.000Z");
  });
});

describe("horizonWindow", () => {
  const now = new Date("2026-11-30T14:40:31Z"); // Mon 09:40 Toronto

  it("starts at the request minute", () => {
    expect(horizonWindow("today", now).start).toBe("2026-11-30T14:40:00.000Z");
  });

  it("today ends at the next 05:00, week 6 days later, month 29 days later", () => {
    expect(horizonWindow("today", now).end).toBe("2026-12-01T10:00:00.000Z");
    expect(horizonWindow("week", now).end).toBe("2026-12-07T10:00:00.000Z");
    expect(horizonWindow("month", now).end).toBe("2026-12-30T10:00:00.000Z");
  });

  it("keeps 05:00 local across the fall-back transition (a 25-hour day)", () => {
    // Fri 2026-10-30 12:00 EDT; DST ends Sun 2026-11-01 02:00.
    const w = horizonWindow("week", new Date("2026-10-30T16:00:00Z"));
    expect(w.end).toBe("2026-11-06T10:00:00.000Z"); // 05:00 EST
  });

  it("keeps 05:00 local across the spring-forward transition (a 23-hour day)", () => {
    // Fri 2026-03-06 12:00 EST; DST starts Sun 2026-03-08.
    const w = horizonWindow("week", new Date("2026-03-06T17:00:00Z"));
    expect(w.end).toBe("2026-03-13T09:00:00.000Z"); // 05:00 EDT
  });

  it("month always fits inside the 35-day read model", () => {
    const w = horizonWindow("month", now);
    expect(Date.parse(w.end) - Date.parse(w.start)).toBeLessThan(35 * 24 * 3600 * 1000);
  });
});

describe("slotOverlaps and effectiveEnd", () => {
  const window = { start: "2026-11-30T14:40:00Z", end: "2026-12-01T10:00:00Z" };

  it("counts a slot on now (started earlier, ends later)", () => {
    expect(slotOverlaps({ start: "2026-11-30T14:00:00Z", end: "2026-11-30T16:00:00Z", allDay: false }, window)).toBe(true);
  });

  it("excludes a slot that ended before the window and one that starts at its end", () => {
    expect(slotOverlaps({ start: "2026-11-30T12:00:00Z", end: "2026-11-30T14:40:00Z", allDay: false }, window)).toBe(false);
    expect(slotOverlaps({ start: "2026-12-01T10:00:00Z", end: null, allDay: false }, window)).toBe(false);
  });

  it("gives unknown ends 3 hours and all-day slots 24 hours", () => {
    expect(effectiveEnd({ start: "2026-11-30T12:00:00Z", end: null, allDay: false })).toBe(Date.parse("2026-11-30T15:00:00Z"));
    expect(effectiveEnd({ start: "2026-11-30T05:00:00Z", end: null, allDay: true })).toBe(Date.parse("2026-12-01T05:00:00Z"));
    expect(slotOverlaps({ start: "2026-11-30T12:00:00Z", end: null, allDay: false }, window)).toBe(true);
  });
});
