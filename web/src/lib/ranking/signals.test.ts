import { describe, expect, it } from "vitest";
import type { SignalEvent } from "@/lib/contracts";
import { EMPTY_SIGNALS, summariseSignals } from "./signals";

const now = new Date("2026-11-30T15:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => now.getTime() - days * DAY;

function sig(type: SignalEvent["type"], daysAgo = 0, extra: Partial<SignalEvent> = {}): SignalEvent {
  return { type, at: ago(daysAgo), eventId: "e1", category: "music-nightlife", venue: "Massey Hall", ...extra };
}

const squash = (raw: number) => Math.tanh(raw / 3);

describe("summariseSignals", () => {
  it("an empty log is the empty summary", () => {
    const s = summariseSignals([], now);
    expect(s.evidence).toBe(0);
    expect(s.categoryAffinity).toEqual(EMPTY_SIGNALS.categoryAffinity);
    expect(s.dismissed.size + s.engaged.size + s.venueDampening.size + s.unengagedImpressions.size).toBe(0);
  });

  it("a save today weighs 1.0 on both time scales", () => {
    const s = summariseSignals([sig("save")], now);
    expect(s.evidence).toBeCloseTo(1);
    expect(s.categoryAffinity["music-nightlife"]).toBeCloseTo(squash(1));
    expect(s.categoryAffinity["learn-make"]).toBe(0);
    expect(s.engaged.has("e1")).toBe(true);
  });

  it("decays with a 7-day short and a 90-day long half-life, mixed 0.35 / 0.65", () => {
    const week = summariseSignals([sig("save", 7)], now);
    expect(week.categoryAffinity["music-nightlife"]).toBeCloseTo(squash(0.35 * 0.5 + 0.65 * Math.pow(0.5, 7 / 90)));
    const quarter = summariseSignals([sig("save", 90)], now);
    expect(quarter.categoryAffinity["music-nightlife"]).toBeCloseTo(squash(0.35 * Math.pow(0.5, 90 / 7) + 0.65 * 0.5));
    expect(quarter.evidence).toBeCloseTo(0.5); // evidence decays on the long scale
  });

  it("uses the §2 weights and stays within −1…+1", () => {
    const linkOut = summariseSignals([sig("link_out")], now);
    expect(linkOut.evidence).toBeCloseTo(1.2);
    const unsave = summariseSignals([sig("save"), sig("unsave")], now);
    expect(unsave.categoryAffinity["music-nightlife"]).toBeCloseTo(squash(0.4));
    expect(unsave.evidence).toBeCloseTo(1.6);
    const many = summariseSignals(Array.from({ length: 200 }, (_, i) => sig("dismiss", 0, { eventId: `d${i}` })), now);
    expect(many.categoryAffinity["music-nightlife"]).toBeGreaterThanOrEqual(-1);
    expect(many.categoryAffinity["music-nightlife"]).toBeLessThan(-0.99);
  });

  it("impressions count toward novelty and repetition only, never affinity or evidence", () => {
    const five = summariseSignals(Array.from({ length: 5 }, () => sig("impression")), now);
    expect(five.unengagedImpressions.get("e1")).toBe(5);
    expect(five.categoryAffinity).toEqual(EMPTY_SIGNALS.categoryAffinity);
    expect(five.evidence).toBe(0);
    const engaged = summariseSignals([...Array.from({ length: 5 }, () => sig("impression")), sig("view_long")], now);
    expect(engaged.unengagedImpressions.has("e1")).toBe(false);
    expect(engaged.categoryAffinity["music-nightlife"]).toBeCloseTo(squash(0.3));
    expect(engaged.evidence).toBeCloseTo(0.3);
  });

  it("scrolling alone never reaches personalisation: 700 impressions of library programs", () => {
    const scrolled = Array.from({ length: 700 }, (_, i) =>
      sig("impression", (i % 14) / 2, { eventId: `tpl-${i % 140}`, category: "learn-make", venue: null }),
    );
    const s = summariseSignals(scrolled, now);
    expect(s.evidence).toBe(0);
    expect(s.categoryAffinity["learn-make"]).toBe(0);
    expect(s.unengagedImpressions.get("tpl-0")).toBe(5);
  });

  it("forgets impressions older than 14 days for novelty", () => {
    const s = summariseSignals([sig("impression", 20), sig("impression", 1)], now);
    expect(s.unengagedImpressions.get("e1")).toBe(1);
  });

  it("an undismiss cancels the dismiss before it, wherever it sits in the array", () => {
    const undone = summariseSignals([sig("undismiss", 1), sig("dismiss", 2)], now);
    expect(undone.dismissed.size).toBe(0);
    expect(undone.venueDampening.size).toBe(0);
    expect(undone.evidence).toBe(0);
    expect(undone.categoryAffinity["music-nightlife"]).toBe(0);
    const again = summariseSignals([sig("dismiss", 3), sig("undismiss", 2), sig("dismiss", 1)], now);
    expect([...again.dismissed]).toEqual(["e1"]);
  });

  it("an undismiss with nothing to undo is ignored", () => {
    expect(summariseSignals([sig("undismiss")], now).evidence).toBe(0);
  });

  it("dismissals dampen their venue, decaying over 30 days and capped at 1", () => {
    expect(summariseSignals([sig("dismiss")], now).venueDampening.get("Massey Hall")).toBeCloseTo(0.5);
    expect(summariseSignals([sig("dismiss", 30)], now).venueDampening.get("Massey Hall")).toBeCloseTo(0.25);
    const three = [sig("dismiss"), sig("dismiss", 0, { eventId: "e2" }), sig("dismiss", 0, { eventId: "e3" })];
    expect(summariseSignals(three, now).venueDampening.get("Massey Hall")).toBe(1);
    expect(summariseSignals([sig("dismiss", 400)], now).venueDampening.size).toBe(0);
  });

  it("search and filter are context only: they change nothing", () => {
    const base = [sig("save"), sig("impression", 1)];
    const ctx = [...base, sig("search", 0, { eventId: null, category: null }), sig("filter", 0, { eventId: null, category: null })];
    expect(summariseSignals(ctx, now)).toEqual(summariseSignals(base, now));
  });
});
