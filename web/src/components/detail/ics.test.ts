import { describe, expect, it } from "vitest";
import { buildIcs, escapeText, foldLine, icsFileName } from "./ics";

const now = new Date("2026-11-30T15:00:00Z");
const base = { eventId: "11111111-2222-3333-4444-555555555555", title: "Jazz, live; at the Rex", location: null, url: null, now };

const lines = (ics: string) => ics.split("\r\n");

describe("buildIcs", () => {
  it("writes a timed slot in UTC with its end", () => {
    const ics = buildIcs({ ...base, slot: { start: "2026-12-06T00:00:00Z", end: "2026-12-06T02:30:00Z", allDay: false } });
    expect(ics.endsWith("\r\n")).toBe(true);
    expect(lines(ics)).toContain("DTSTART:20261206T000000Z");
    expect(lines(ics)).toContain("DTEND:20261206T023000Z");
    expect(lines(ics)).toContain("SUMMARY:Jazz\\, live\\; at the Rex");
    expect(lines(ics)).toContain("DTSTAMP:20261130T150000Z");
    expect(lines(ics)).toContain(`UID:${base.eventId}-20261206T000000Z@afield`);
  });

  it("never invents an end the source didn't give", () => {
    const ics = buildIcs({ ...base, slot: { start: "2026-12-06T00:00:00Z", end: null, allDay: false } });
    expect(ics).not.toContain("DTEND");
  });

  it("writes all-day slots as Toronto dates with an exclusive end", () => {
    // 5 Dec 00:00 Toronto (EST, UTC-5) to the next Toronto midnight.
    const ics = buildIcs({ ...base, slot: { start: "2026-12-05T05:00:00Z", end: "2026-12-06T05:00:00Z", allDay: true } });
    expect(lines(ics)).toContain("DTSTART;VALUE=DATE:20261205");
    expect(lines(ics)).toContain("DTEND;VALUE=DATE:20261206");
  });

  it("all-day with no end covers the start day only", () => {
    const ics = buildIcs({ ...base, slot: { start: "2026-12-05T05:00:00Z", end: null, allDay: true } });
    expect(lines(ics)).toContain("DTEND;VALUE=DATE:20261206");
  });

  it("includes location and url when given", () => {
    const ics = buildIcs({
      ...base,
      location: "The Rex, 194 Queen St W",
      url: "https://afield.example/e/x/jazz",
      slot: { start: "2026-12-06T00:00:00Z", end: null, allDay: false },
    });
    expect(lines(ics)).toContain("LOCATION:The Rex\\, 194 Queen St W");
    expect(lines(ics)).toContain("URL:https://afield.example/e/x/jazz");
  });
});

describe("helpers", () => {
  it("escapes backslashes and newlines", () => {
    expect(escapeText("a\\b\nc")).toBe("a\\\\b\\nc");
  });

  it("folds long lines at 75 octets without splitting a character", () => {
    const folded = foldLine(`SUMMARY:${"é".repeat(80)}`);
    const parts = folded.split("\r\n");
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    expect(parts.slice(1).every((p) => p.startsWith(" "))).toBe(true);
    expect(parts.map((p, i) => (i === 0 ? p : p.slice(1))).join("")).toBe(`SUMMARY:${"é".repeat(80)}`);
  });

  it("makes safe file names", () => {
    expect(icsFileName("Café Jazz: Live at the Rex!")).toBe("cafe-jazz-live-at-the-rex.ics");
    expect(icsFileName("!!!")).toBe("event.ics");
  });
});
