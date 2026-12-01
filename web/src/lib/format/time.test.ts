import { describe, expect, it } from "vitest";
import type { Slot } from "@/lib/contracts";
import { endsDayLabel, formatClock, formatDayHeading, formatSlot, formatVerified, relativeStart, slotsSummary } from "./time";

// Mon 30 Nov 2026, 15:00 EST. Sat 5 Dec 2026.
const now = new Date("2026-11-30T20:00:00Z");
const slot = (start: string, end: string | null = null, allDay = false): Slot => ({ start, end, allDay });
const at = (min: number) => new Date(now.getTime() + min * 60_000).toISOString();

describe("formatClock", () => {
  it.each([
    ["2026-12-01T00:30:00Z", "7:30 pm"],
    ["2026-11-30T19:00:00Z", "2 pm"],
    ["2026-11-30T17:00:00Z", "12 pm"],
    ["2026-12-01T05:00:00Z", "12 am"],
    ["2026-07-01T23:30:00Z", "7:30 pm"], // EDT (UTC−4) in summer
  ])("%s → %s", (iso, text) => {
    expect(formatClock(new Date(iso))).toBe(text);
  });
});

describe("formatSlot", () => {
  it.each([
    ["today", slot("2026-12-01T00:30:00Z"), "Today, 7:30 pm"],
    ["tomorrow", slot("2026-12-01T19:00:00Z"), "Tomorrow, 2 pm"],
    ["later", slot("2026-12-05T19:00:00Z"), "Sat Dec 5, 2 pm"],
    ["range, same meridiem", slot("2026-12-01T00:30:00Z", "2026-12-01T02:00:00Z"), "Today, 7:30–9 pm"],
    ["range across noon", slot("2026-12-05T16:00:00Z", "2026-12-05T18:00:00Z"), "Sat Dec 5, 11 am–1 pm"],
    ["overnight", slot("2026-12-06T03:00:00Z", "2026-12-06T06:00:00Z"), "Sat Dec 5, 10 pm–1 am"],
    ["all day", slot("2026-12-05T05:00:00Z", null, true), "Sat Dec 5, all day"],
    ["a run already open", slot("2026-11-15T14:00:00Z", "2027-02-01T01:30:00Z"), "Until Sun Jan 31"],
    ["a run not yet open", slot("2026-12-01T05:00:00Z", "2026-12-30T05:00:00Z"), "Tue Dec 1 – Tue Dec 29"],
  ])("%s", (_, s, text) => {
    expect(formatSlot(s, now)).toBe(text);
  });

  it("is DST-safe: the same wall time in EDT and EST", () => {
    const summerNow = new Date("2026-07-01T14:00:00Z");
    expect(formatSlot(slot("2026-07-01T23:30:00Z"), summerNow)).toBe("Today, 7:30 pm");
    // 1 Nov 2026: clocks fall back at 02:00; 06:30Z is 01:30 EST on Sunday.
    expect(formatSlot(slot("2026-11-01T06:30:00Z"), new Date("2026-10-31T16:00:00Z"))).toBe("Tomorrow, 1:30 am");
  });
});

describe("relativeStart", () => {
  it.each([
    [slot(at(40)), "in 40 min"],
    [slot(at(80)), "in 1 h 20 min"],
    [slot(at(120)), "in 2 h"],
    [slot(at(241)), null],
    [slot(at(-30), "2026-12-01T02:00:00Z"), "On now · until 9 pm"],
    [slot(at(-30), null), "Started 2:30 pm"],
    [slot(at(-60 * 24 * 10), "2027-01-31T05:00:00Z"), "On now · until Sat Jan 30"],
    [slot(at(-120), at(-10)), null],
  ])("%o → %s", (s, text) => {
    expect(relativeStart(s, now)).toBe(text);
  });

  it("an all-day slot never counts down: tomorrow's at 23:00 is null, today's is on now", () => {
    const late = new Date("2026-12-01T04:00:00Z"); // Mon 23:00 EST
    expect(relativeStart(slot("2026-12-01T05:00:00Z", null, true), late)).toBeNull();
    expect(relativeStart(slot("2026-11-30T05:00:00Z", null, true), late)).toBe("On now · all day");
  });
});

describe("headings and summaries", () => {
  it("formatDayHeading", () => {
    expect(formatDayHeading(new Date("2026-12-05T19:00:00Z"))).toBe("Saturday, Dec 5");
    expect(formatDayHeading(new Date("2026-12-06T04:30:00Z"))).toBe("Saturday, Dec 5"); // 23:30 EST
  });

  it("slotsSummary counts the dates left and names the next", () => {
    const slots = [slot(at(-180), at(-120)), slot("2026-12-05T19:00:00Z"), slot("2026-12-06T19:00:00Z")];
    expect(slotsSummary({ slots, slotCount: 9 }, now, "week")).toBe("8 dates this week · next Sat 2 pm");
    expect(slotsSummary({ slots, slotCount: 9 }, now)).toBe("8 dates · next Sat 2 pm");
    expect(slotsSummary({ slots: [slot("2026-12-01T00:30:00Z"), slot("2026-12-02T00:30:00Z")], slotCount: 2 }, now, "week")).toBe(
      "2 dates this week · next at 7:30 pm",
    );
    expect(slotsSummary({ slots: [slot("2026-12-05T19:00:00Z")], slotCount: 1 }, now)).toBeNull();
  });

  it("formatVerified", () => {
    const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    expect(formatVerified(ago(1), now)).toBe("Checked just now");
    expect(formatVerified(ago(12), now)).toBe("Checked 12 min ago");
    expect(formatVerified(ago(130), now)).toBe("Checked 2 h ago");
    expect(formatVerified(ago(60 * 30), now)).toBe("Checked yesterday");
    expect(formatVerified(ago(60 * 24 * 3), now)).toBe("Checked 3 days ago");
    expect(formatVerified("not a date", now)).toBeNull();
  });

  it("endsDayLabel puts a small-hours end on the night before", () => {
    expect(endsDayLabel(new Date("2026-12-06T07:00:00Z"), now, 6)).toBe("Saturday"); // 02:00 Sunday
    expect(endsDayLabel(new Date("2026-12-07T05:00:00Z"), now, 6)).toBe("Sunday"); // midnight
  });
});
