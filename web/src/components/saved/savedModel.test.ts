import { describe, expect, it } from "vitest";
import type { SavedEvent, Slot } from "@/lib/contracts";
import { changeLine, detectSlotChanges, groupSaved, statusLine } from "./savedModel";

const now = new Date("2026-12-05T17:00:00Z"); // Sat 5 Dec, 12:00 Toronto

function saved(id: string, next: Slot | null, extra: Partial<SavedEvent> = {}): SavedEvent {
  return {
    id,
    slug: id,
    title: `Event ${id}`,
    category: "music-nightlife",
    venue: null,
    neighbourhood: null,
    next,
    price: { status: "unknown", min: null, max: null, currency: null },
    savedAt: 1,
    status: null,
    checkedAt: null,
    ...extra,
  };
}

const at = (start: string, end: string | null = null): Slot => ({ start, end, allDay: false });

describe("groupSaved", () => {
  it("groups upcoming by Toronto day and files past and slotless saves under Past", () => {
    const list = [
      saved("late", at("2026-12-06T04:30:00Z")), // 23:30 Sat Toronto, still Saturday
      saved("sun", at("2026-12-06T15:00:00Z")),
      saved("sat", at("2026-12-05T23:00:00Z")),
      saved("gone", at("2026-12-04T23:00:00Z", "2026-12-05T01:00:00Z")),
      saved("none", null),
    ];
    const { upcoming, past } = groupSaved(list, now);
    expect(upcoming.map((g) => [g.key, g.items.map((s) => s.id)])).toEqual([
      ["2026-12-05", ["sat", "late"]],
      ["2026-12-06", ["sun"]],
    ]);
    expect(past.map((s) => s.id)).toEqual(["gone", "none"]);
  });

  it("files something on now under today, and an open-ended slot ends 3 h after its start", () => {
    const list = [
      saved("running", at("2026-12-04T14:00:00Z", "2026-12-06T02:00:00Z")),
      saved("openEnded", at("2026-12-05T15:00:00Z")), // started 2 h ago, no end: still on
      saved("openEndedOld", at("2026-12-05T13:00:00Z")), // started 4 h ago, no end: over
    ];
    const { upcoming, past } = groupSaved(list, now);
    expect(upcoming).toHaveLength(1);
    expect(upcoming[0]?.key).toBe("2026-12-05");
    expect(upcoming[0]?.items.map((s) => s.id).sort()).toEqual(["openEnded", "running"]);
    expect(past.map((s) => s.id)).toEqual(["openEndedOld"]);
  });
});

describe("statusLine", () => {
  it("says nothing for scheduled or never-refreshed saves", () => {
    expect(statusLine(saved("a", null))).toBeNull();
    expect(statusLine(saved("a", null, { status: "scheduled" }))).toBeNull();
  });
  it("names each refreshed status", () => {
    expect(statusLine(saved("a", null, { status: "cancelled" }))).toBe("Cancelled");
    expect(statusLine(saved("a", null, { status: "sold_out" }))).toBe("Sold out");
    expect(statusLine(saved("a", null, { status: "missing" }))).toBe("No longer listed");
  });
});

describe("detectSlotChanges", () => {
  it("reports a moved slot that hadn't happened yet", () => {
    const before = [saved("a", at("2026-12-06T00:00:00Z"))];
    const after = [saved("a", at("2026-12-06T01:00:00Z"))];
    const changes = detectSlotChanges(before, after, now);
    expect(changes.get("a")?.to.start).toBe("2026-12-06T01:00:00Z");
    const line = changeLine(changes.get("a")!, () => "8 pm", () => "Sun, Dec 6");
    expect(line).toBe("Time changed to 8 pm");
  });

  it("ignores a series rolling on after its slot ended, and unchanged slots", () => {
    const before = [saved("series", at("2026-12-04T23:00:00Z", "2026-12-05T01:00:00Z")), saved("same", at("2026-12-06T00:00:00Z"))];
    const after = [saved("series", at("2026-12-11T23:00:00Z")), saved("same", at("2026-12-06T00:00:00.000Z"))];
    expect(detectSlotChanges(before, after, now).size).toBe(0);
  });

  it("says the date when the day moved", () => {
    const change = { from: at("2026-12-06T00:00:00Z"), to: at("2026-12-13T00:00:00Z") };
    expect(changeLine(change, () => "7 pm", () => "Sat, Dec 12")).toBe("Date changed to Sat, Dec 12");
  });
});
