import { describe, expect, it } from "vitest";
import type { SignalEvent } from "@/lib/contracts";
import { describeProfile } from "./describe";
import { EMPTY_SIGNALS, summariseSignals } from "./signals";

const now = new Date("2026-11-30T15:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
let n = 0;
const ev = (type: SignalEvent["type"], extra: Partial<SignalEvent> = {}, daysAgo = 0): SignalEvent => ({
  type,
  at: now.getTime() - daysAgo * DAY,
  eventId: `e${n++}`,
  category: "music-nightlife",
  venue: null,
  ...extra,
});
const many = (k: number, type: SignalEvent["type"], extra: Partial<SignalEvent> = {}) => Array.from({ length: k }, () => ev(type, extra));
const jazzFree = { subcategories: ["jazz"], priceBand: "free" as const, timeBucket: "weekday-evening" as const, neighbourhood: "Kensington-Chinatown" };

describe("describeProfile (plan D7)", () => {
  it("says nothing with personalisation off, or below c = 0.5", () => {
    const s = summariseSignals(many(20, "save", jazzFree), now);
    expect(describeProfile(s, false)).toBeNull();
    expect(describeProfile(summariseSignals(many(10, "save", jazzFree), now), true)).toBeNull(); // c = 0.4
    expect(describeProfile(EMPTY_SIGNALS, true)).toBeNull();
  });

  it("names the strongest family, price lean, neighbourhood and time of day, and whether saves back them", () => {
    const d = describeProfile(summariseSignals(many(20, "save", jazzFree), now), true)!;
    expect(d.categories.map((c) => [c.value, c.saved])).toEqual([["music-nightlife", true]]);
    expect(d.price).toMatchObject({ value: "free", saved: true });
    expect(d.neighbourhood).toMatchObject({ value: "Kensington-Chinatown", saved: true });
    expect(d.time).toMatchObject({ value: "weekday-evening", dayType: "weekday", dayPart: "evening", saved: true });
  });

  it("one standing save, even a month old, is 'saving'; an unsaved one is not", () => {
    const links = many(12, "link_out", { ...jazzFree, category: "family" });
    const d = describeProfile(summariseSignals([...links, ev("save", { category: "family" }, 30)], now), true)!;
    expect(d.categories[0]).toMatchObject({ value: "family", saved: true });
    const withdrawn = [...links, ev("save", { category: "family", eventId: "w" }, 30), ev("unsave", { category: "family", eventId: "w" }, 29)];
    expect(describeProfile(summariseSignals(withdrawn, now), true)!.categories[0]).toMatchObject({ value: "family", saved: false });
  });

  it("does not call long views and link-outs 'saving'", () => {
    const d = describeProfile(summariseSignals([...many(30, "view_long", jazzFree), ...many(10, "link_out", jazzFree)], now), true)!;
    expect(d.categories[0]).toMatchObject({ value: "music-nightlife", saved: false });
    expect(d.price?.saved).toBe(false);
  });

  it("leaves out a dimension without enough evidence of its own (old entries carry only a category)", () => {
    const oldLog = many(26, "save"); // pre-M6: no price, time or neighbourhood
    const withOne = [...oldLog, ev("save", { priceBand: "over60", neighbourhood: "Annex" })]; // 1 < 2 evidence
    const d = describeProfile(summariseSignals(withOne, now), true)!;
    expect(d.categories).toHaveLength(1);
    expect(d.price).toBeNull();
    expect(d.neighbourhood).toBeNull();
    expect(d.time).toBeNull();
  });

  it("leaves out families under 0.3, keeps at most three, strongest first, never a disliked one", () => {
    const log = [
      ...many(12, "save", { category: "food-markets" }),
      ...many(8, "save", { category: "arts-exhibitions" }),
      ...many(5, "save", { category: "family" }),
      ...many(4, "save", { category: "learn-make" }),
      ev("view", { category: "outdoors-active" }), // 0.05: far under the bar
      ...many(6, "dismiss", { category: "stage-screen" }),
    ];
    const d = describeProfile(summariseSignals(log, now), true)!;
    expect(d.categories.map((c) => c.value)).toEqual(["food-markets", "arts-exhibitions", "family"]);
  });

  it("impressions never count, however many", () => {
    const base = many(26, "save");
    const scrolled = [...base, ...Array.from({ length: 500 }, () => ev("impression", { ...jazzFree, category: "learn-make", bucket: "wildcard" }))];
    expect(describeProfile(summariseSignals(scrolled, now), true)).toEqual(describeProfile(summariseSignals(base, now), true));
  });
});
