import { describe, expect, it } from "vitest";
import { contextualTitle, torontoParts } from "./toronto";

// 2026 DST in Toronto: starts Sun 8 Mar 02:00 EST → 03:00 EDT; ends Sun 1 Nov 02:00 EDT → 01:00 EST.
const at = (iso: string) => new Date(iso);

describe("torontoParts", () => {
  it("reads wall-clock time in Toronto, not UTC", () => {
    const p = torontoParts(at("2026-11-29T03:30:00Z")); // 22:30 EST on Sat 28 Nov
    expect(p).toMatchObject({ year: 2026, month: 11, day: 28, hour: 22, minute: 30, weekday: 6 });
  });

  it("uses midnight as hour 0, not 24", () => {
    expect(torontoParts(at("2026-12-01T05:00:00Z")).hour).toBe(0);
  });
});

describe("today titles", () => {
  it.each([
    ["2026-12-02T09:59:00Z", "Tonight in Toronto"], // 04:59 EST
    ["2026-12-02T10:00:00Z", "This morning"], // 05:00 EST
    ["2026-12-02T16:59:00Z", "This morning"], // 11:59 EST
    ["2026-12-02T17:00:00Z", "This afternoon"], // 12:00 EST
    ["2026-12-02T21:59:00Z", "This afternoon"], // 16:59 EST
    ["2026-12-02T22:00:00Z", "Tonight in Toronto"], // 17:00 EST
    ["2026-12-03T04:30:00Z", "Tonight in Toronto"], // 23:30 EST
  ])("%s → %s", (iso, title) => {
    expect(contextualTitle("today", at(iso))).toBe(title);
  });

  it("follows the DST spring-forward edge (same UTC instant, different wall clock)", () => {
    // 16:30Z is 11:30 EST on Sat 7 Mar, but 12:30 EDT on Sun 8 Mar.
    expect(contextualTitle("today", at("2026-03-07T16:30:00Z"))).toBe("This morning");
    expect(contextualTitle("today", at("2026-03-08T16:30:00Z"))).toBe("This afternoon");
  });

  it("follows the DST fall-back edge", () => {
    // 16:30Z is 12:30 EDT on Sat 31 Oct, but 11:30 EST on Sun 1 Nov.
    expect(contextualTitle("today", at("2026-10-31T16:30:00Z"))).toBe("This afternoon");
    expect(contextualTitle("today", at("2026-11-01T16:30:00Z"))).toBe("This morning");
  });

  it("handles the repeated 01:xx hour on fall-back night", () => {
    expect(contextualTitle("today", at("2026-11-01T05:30:00Z"))).toBe("Tonight in Toronto"); // 01:30 EDT
    expect(contextualTitle("today", at("2026-11-01T06:30:00Z"))).toBe("Tonight in Toronto"); // 01:30 EST
  });
});

describe("week titles: the Thursday-noon weekend switch", () => {
  it.each([
    ["2026-11-30T05:00:00Z", "This week"], // Mon 30 Nov 00:00 EST
    ["2026-12-03T16:59:00Z", "This week"], // Thu 3 Dec 11:59 EST
    ["2026-12-03T17:00:00Z", "This weekend"], // Thu 3 Dec 12:00 EST
    ["2026-12-04T15:00:00Z", "This weekend"], // Fri
    ["2026-12-05T15:00:00Z", "This weekend"], // Sat
    ["2026-12-07T04:59:00Z", "This weekend"], // Sun 6 Dec 23:59 EST
    ["2026-12-07T05:00:00Z", "This week"], // Mon 7 Dec 00:00 EST
  ])("%s → %s", (iso, title) => {
    expect(contextualTitle("week", at(iso))).toBe(title);
  });

  it("switches at noon Toronto time in summer (EDT, UTC-4)", () => {
    expect(contextualTitle("week", at("2026-03-12T15:59:00Z"))).toBe("This week"); // Thu 11:59 EDT
    expect(contextualTitle("week", at("2026-03-12T16:00:00Z"))).toBe("This weekend"); // Thu 12:00 EDT
  });

  it("uses the Toronto date, not the UTC date, near midnight", () => {
    // Mon 7 Dec 03:00Z is still Sunday 22:00 in Toronto.
    expect(contextualTitle("week", at("2026-12-07T03:00:00Z"))).toBe("This weekend");
  });
});

describe("month titles", () => {
  it.each([
    ["2026-11-23T17:00:00Z", "This month"], // 23 Nov: 7 days left
    ["2026-11-24T17:00:00Z", "Coming up in December"], // 24 Nov: 6 days left
    ["2026-12-25T17:00:00Z", "Coming up in January"], // year rollover
    ["2026-02-22T17:00:00Z", "Coming up in March"], // 28-day February
    ["2026-02-21T17:00:00Z", "This month"],
  ])("%s → %s", (iso, title) => {
    expect(contextualTitle("month", at(iso))).toBe(title);
  });

  it("uses the Toronto date at month end", () => {
    // 1 Dec 03:00Z is 30 Nov 22:00 in Toronto: still November, so "Coming up in December".
    expect(contextualTitle("month", at("2026-12-01T03:00:00Z"))).toBe("Coming up in December");
    // 1 Dec 06:00Z is 1 Dec 01:00 in Toronto.
    expect(contextualTitle("month", at("2026-12-01T06:00:00Z"))).toBe("This month");
  });
});
