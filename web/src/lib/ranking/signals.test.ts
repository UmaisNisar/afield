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

describe("summariseSignals: M6 profile dimensions", () => {
  const rich = (type: SignalEvent["type"], daysAgo = 0, extra: Partial<SignalEvent> = {}): SignalEvent =>
    sig(type, daysAgo, { subcategories: ["music", "jazz"], priceBand: "free", timeBucket: "weekday-evening", neighbourhood: "Annex", ...extra });

  it("a pre-M6 entry (category only) folds into category and evidence and nothing else", () => {
    const s = summariseSignals([sig("save")], now);
    expect(s.categoryAffinity["music-nightlife"]).toBeCloseTo(squash(1));
    expect(s.subcategoryAffinity.size).toBe(0);
    expect(s.neighbourhoodAffinity.size).toBe(0);
    expect(s.priceAffinity).toEqual(EMPTY_SIGNALS.priceAffinity);
    expect(s.timeAffinity).toEqual(EMPTY_SIGNALS.timeAffinity);
    expect(s.dimensionEvidence).toEqual({ category: 1, subcategory: 0, price: 0, time: 0, neighbourhood: 0, topic: 0, setting: 0, social: 0 });
    expect(s.bandit).toEqual(EMPTY_SIGNALS.bandit);
  });

  it("folds every dimension with the same weights and two half-lives as categories", () => {
    const s = summariseSignals([rich("save", 7), rich("link_out")], now);
    const expected = squash(0.35 * (0.5 + 1.2) + 0.65 * (Math.pow(0.5, 7 / 90) + 1.2));
    expect(s.categoryAffinity["music-nightlife"]).toBeCloseTo(expected);
    expect(s.subcategoryAffinity.get("music")).toBeCloseTo(expected);
    expect(s.subcategoryAffinity.get("jazz")).toBeCloseTo(expected);
    expect(s.priceAffinity.free).toBeCloseTo(expected);
    expect(s.timeAffinity["weekday-evening"]).toBeCloseTo(expected);
    expect(s.neighbourhoodAffinity.get("Annex")).toBeCloseTo(expected);
    expect(s.priceAffinity.over60).toBe(0);
  });

  it("weighs directions +1.00 and map select +0.10, and a dismissal pushes each dimension negative", () => {
    expect(summariseSignals([rich("directions")], now).evidence).toBeCloseTo(1);
    expect(summariseSignals([rich("map_select")], now).neighbourhoodAffinity.get("Annex")).toBeCloseTo(squash(0.1));
    const no = summariseSignals([rich("dismiss")], now);
    expect(no.priceAffinity.free).toBeCloseTo(squash(-1));
    expect(no.subcategoryAffinity.get("jazz")).toBeCloseTo(squash(-1));
  });

  it("impressions never reach any dimension, however many", () => {
    const s = summariseSignals(Array.from({ length: 300 }, (_, i) => rich("impression", 0, { eventId: `i${i}`, bucket: "wildcard" })), now);
    expect(s.evidence).toBe(0);
    expect(s.subcategoryAffinity.size + s.neighbourhoodAffinity.size).toBe(0);
    expect(s.priceAffinity).toEqual(EMPTY_SIGNALS.priceAffinity);
    expect(s.timeAffinity).toEqual(EMPTY_SIGNALS.timeAffinity);
    expect(s.dimensionEvidence).toEqual(EMPTY_SIGNALS.dimensionEvidence);
  });

  it("keeps only the 24 strongest subcategories and the 10 strongest neighbourhoods", () => {
    const log = Array.from({ length: 40 }, (_, i) =>
      rich("save", 0, { eventId: `e${i}`, subcategories: [`sub-${String(i).padStart(2, "0")}`], neighbourhood: `Hood ${i}` }),
    );
    log.push(rich("save", 0, { eventId: "x", subcategories: ["sub-39"], neighbourhood: "Hood 39" })); // the strongest
    const s = summariseSignals(log, now);
    expect(s.subcategoryAffinity.size).toBe(24);
    expect(s.neighbourhoodAffinity.size).toBe(10);
    expect(s.subcategoryAffinity.has("sub-39")).toBe(true);
    expect(s.neighbourhoodAffinity.has("Hood 39")).toBe(true);
  });

  it("tallies standing saves per value: an unsave withdraws one; long views never count as saves", () => {
    const s = summariseSignals([rich("save", 1), rich("unsave"), rich("save", 0, { eventId: "e2" }), rich("view_long", 0, { eventId: "e3", neighbourhood: "Junction" })], now);
    expect(s.saved.category["music-nightlife"]).toBeCloseTo(1);
    expect(s.saved.price.free).toBeCloseTo(1);
    expect(s.saved.time["weekday-evening"]).toBeCloseTo(1);
    expect(s.saved.neighbourhood.get("Annex")).toBeCloseTo(1);
    expect(s.saved.neighbourhood.has("Junction")).toBe(false);
  });

  it("ignores malformed optional fields instead of folding them", () => {
    const bad = sig("save", 0, { priceBand: "cheap" as never, timeBucket: "noon" as never, subcategories: [""], neighbourhood: "" });
    const s = summariseSignals([bad], now);
    expect(s.dimensionEvidence).toEqual({ category: 1, subcategory: 0, price: 0, time: 0, neighbourhood: 0, topic: 0, setting: 0, social: 0 });
  });
});

describe("bandit counts (plan D5)", () => {
  const MIN = 60_000;
  const at = (min: number, type: SignalEvent["type"], bucket?: SignalEvent["bucket"], eventId = "e1"): SignalEvent => ({
    type,
    at: now.getTime() - 3 * DAY + min * MIN,
    eventId,
    category: "music-nightlife",
    venue: null,
    ...(bucket ? { bucket } : {}),
  });
  const decay3 = Math.pow(0.5, 3 / 90);

  it("one trial per session and bucket seen, one success per session with a save, link out or directions", () => {
    const log = [
      at(0, "impression", "familiar"),
      at(1, "impression", "familiar", "e2"),
      at(2, "impression", "wildcard", "e3"),
      at(3, "save", "familiar"),
      at(4, "link_out", "familiar", "e2"),
      at(20, "view_long", "wildcard", "e3"), // engagement, but not a bandit success
    ];
    const b = summariseSignals(log, now).bandit;
    expect(b.familiar.trials).toBeCloseTo(decay3);
    expect(b.familiar.successes).toBeCloseTo(decay3);
    expect(b.wildcard.trials).toBeCloseTo(decay3);
    expect(b.wildcard.successes).toBe(0);
    expect(b.adjacent.trials).toBe(0);
  });

  it("splits sessions at gaps over 30 minutes; a chain of shorter gaps stays one session", () => {
    const chain = [at(0, "impression", "adjacent"), at(25, "impression", "adjacent", "e2"), at(50, "directions", "adjacent", "e2")];
    expect(summariseSignals(chain, now).bandit.adjacent.trials).toBeCloseTo(decay3);
    const split = [at(0, "impression", "adjacent"), at(31, "impression", "adjacent", "e2"), at(32, "directions", "adjacent", "e2")];
    const b = summariseSignals(split, now).bandit.adjacent;
    expect(b.trials).toBeCloseTo(2 * decay3, 2);
    expect(b.successes).toBeCloseTo(decay3, 2);
  });

  it("entries without a bucket (pre-M6, Saved, search results) count for nothing", () => {
    expect(summariseSignals([at(0, "impression"), at(1, "save")], now).bandit).toEqual(EMPTY_SIGNALS.bandit);
  });

  it("a success on the event's page (no bucket) counts for the bucket that event was shown in, that session only", () => {
    const log = [
      at(0, "impression", "wildcard", "e1"),
      at(1, "impression", "familiar", "e2"),
      at(2, "view", undefined, "e1"),
      at(3, "link_out", undefined, "e1"), // from the detail page
      at(4, "directions", undefined, "e9"), // never shown this session: nothing
    ];
    const b = summariseSignals(log, now).bandit;
    expect(b.wildcard.successes).toBeCloseTo(decay3);
    expect(b.familiar.successes).toBe(0);
    // The next session: the earlier impression no longer grounds it.
    const later = summariseSignals([at(0, "impression", "adjacent", "e1"), at(40, "save", undefined, "e1")], now).bandit;
    expect(later.adjacent.successes).toBe(0);
  });
});
