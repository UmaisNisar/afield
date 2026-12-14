import { describe, expect, it } from "vitest";
import type { Candidate, Price } from "@/lib/contracts";
import { haversineM, walkMinutes, type LatLng } from "@/lib/geo/distance";
import { horizonWindow } from "@/lib/time/horizon";
import { assertGrounded } from "./__fixtures__/grounding";
import { makeCandidate, weekInput, weekNow, weekReal } from "./__fixtures__/make";
import { explain } from "./explain";
import { applyFilters, matchesFilters } from "./filters";
import { composeFeed, rankList } from "./index";
import { centralityScore, proximityScore, scoreCandidate, type ScoreContext } from "./score";
import { EMPTY_SIGNALS, summariseSignals } from "./signals";
import { NO_FILTERS } from "./types";

/*
 * M4 location in ranking (plan D7, D8): the walk filter, proximity vs centrality, the proximity
 * explanation, "Free & nearby" and rankList.
 */

const UNION: LatLng = { lat: 43.6453, lng: -79.3806 };
const FREE: Price = { status: "free", min: null, max: null, currency: null };
const UNKNOWN: Price = { status: "unknown", min: null, max: null, currency: null };

/** A point due north of Union Station whose estimated walk is exactly `min` minutes. */
function walkNorth(min: number): LatLng {
  const metres = (min * 80) / 1.3;
  return { lat: UNION.lat + metres / 111_195, lng: UNION.lng };
}

function placed(min: number, overrides: Partial<Candidate> = {}): Candidate {
  return makeCandidate({ ...walkNorth(min), ...overrides });
}

describe("walk filter", () => {
  const near = placed(8);
  const edge = placed(20);
  const far = placed(21);

  it("the fixture helper lands on the minute it asks for", () => {
    expect([near, edge, far].map((c) => walkMinutes(UNION, c))).toEqual([8, 20, 21]);
  });

  it("keeps events within the threshold (inclusive) of the origin", () => {
    expect(applyFilters([near, edge, far], { ...NO_FILTERS, walk: 20 }, UNION)).toEqual([near, edge]);
    expect(applyFilters([near, edge, far], { ...NO_FILTERS, walk: 10 }, UNION)).toEqual([near]);
  });

  it("does nothing without an origin, or without the filter", () => {
    expect(applyFilters([near, edge, far], { ...NO_FILTERS, walk: 10 })).toEqual([near, edge, far]);
    expect(applyFilters([near, edge, far], { ...NO_FILTERS, walk: 10 }, null)).toEqual([near, edge, far]);
    expect(applyFilters([near, edge, far], NO_FILTERS, UNION)).toEqual([near, edge, far]);
  });

  it("combines with the other filters (AND)", () => {
    const freeNear = placed(5, { price: FREE });
    expect(applyFilters([near, freeNear, far], { ...NO_FILTERS, walk: 10, free: true }, UNION)).toEqual([freeNear]);
    expect(matchesFilters(placed(5, { price: FREE }), { ...NO_FILTERS, walk: 10, free: true }, walkNorth(40))).toBe(false);
  });
});

describe("proximity and centrality", () => {
  const windowEnd = Date.parse(weekReal.window.end);
  const ctx = (origin: LatLng | null): ScoreContext => ({
    horizon: "week",
    now: weekNow,
    windowEnd,
    signals: EMPTY_SIGNALS,
    personalisation: true,
    c: 0,
    origin,
  });

  it("proximity = 0.8 × exp(−walk/25) with an origin, and no centrality", () => {
    const c = placed(10);
    const b = scoreCandidate(c, c.slots[0]!, ctx(UNION));
    expect(b.walkMin).toBe(10);
    expect(b.terms.proximity).toBeCloseTo(0.8 * Math.exp(-10 / 25), 10);
    expect(b.terms.centrality).toBe(0);
    expect(proximityScore(0)).toBe(1);
    expect(proximityScore(25)).toBeCloseTo(Math.exp(-1), 10);
  });

  it("centrality = 0.2 × exp(−km from Union Station / 8) without one, and no proximity", () => {
    const c = makeCandidate({ lat: 43.7764, lng: -79.2318 }); // Scarborough Town Centre, ~19 km
    const b = scoreCandidate(c, c.slots[0]!, ctx(null));
    const km = haversineM(c, UNION) / 1000;
    expect(km).toBeGreaterThan(15);
    expect(b.walkMin).toBeNull();
    expect(b.terms.proximity).toBe(0);
    expect(b.terms.centrality).toBeCloseTo(0.2 * Math.exp(-km / 8), 10);
    expect(centralityScore(UNION)).toBe(1);
  });

  it("all else equal, the nearer event ranks first, and the origin decides which that is", () => {
    const north = placed(6, { id: "north" });
    const south = makeCandidate({ id: "south", lat: UNION.lat - 0.004, lng: UNION.lng });
    const order = (origin: LatLng) => rankList(weekInput({ candidates: [north, south], origin, seed: 3 })).map((i) => i.candidate.id);
    expect(order(walkNorth(8))).toEqual(["north", "south"]);
    expect(order({ lat: UNION.lat - 0.006, lng: UNION.lng })).toEqual(["south", "north"]);
  });

  it("the walk term outweighs centrality: 0.8 vs 0.2 at the same place", () => {
    const c = placed(0);
    const withOrigin = scoreCandidate(c, c.slots[0]!, ctx(UNION));
    const without = scoreCandidate(c, c.slots[0]!, ctx(null));
    expect(withOrigin.walkMin).toBe(1); // an estimate is never below a minute
    expect(withOrigin.total - without.total).toBeCloseTo(0.8 * Math.exp(-1 / 25) - 0.2 * centralityScore(c), 10);
  });
});

describe("the walk is never a reason (hard rule 1: it renders only in the estimated style)", () => {
  it("even when proximity is the strongest term, the reason is another grounded fact or none", () => {
    const c = placed(8, { kind: "series", slotCount: 3 }); // no uniqueness fact
    const terms = { timing: 0.2, quality: 0.7, uniqueness: 0, novelty: 0.3, urgency: 0, relevance: 0, repetition: 0, dampening: 0, centrality: 0, price: 0, weather: 0, featured: 0 };
    const input = (proximity: number, walkMin: number | null) => ({
      candidate: c,
      slot: c.slots[0]!,
      bucket: "quality" as const,
      breakdown: { terms: { ...terms, proximity }, total: 0, affinity: 0, walkMin },
    });
    for (const walkMin of [1, 3, 8]) {
      const e = explain(input(0.8 * Math.exp(-walkMin / 25), walkMin), { now: weekNow, c: 0 });
      expect(e?.text ?? "").not.toMatch(/walk|corner|≈/i);
    }
  });
});

describe("Free & nearby", () => {
  // A paid, high-quality event close by takes the Feature, so the block is judged on the rest.
  const feature = () => placed(2, { quality: 1, uniqueness: 1, price: { status: "paid", min: 30, max: 30, currency: "CAD" } });
  const freeNear = (min: number) => placed(min, { price: FREE, quality: 0.5 });

  const block = (candidates: Candidate[], overrides: Parameters<typeof weekInput>[0] = {}) =>
    composeFeed(weekInput({ candidates, origin: UNION, ...overrides })).blocks.find((b) => b.kind === "free-nearby");

  it("holds stated-free events within 20 min, closest first", () => {
    const a = freeNear(15);
    const b = freeNear(4);
    const c = freeNear(9);
    const tooFar = freeNear(21);
    const unknownNear = placed(3, { price: UNKNOWN, quality: 0.5 }); // a library program: never "free"
    const found = block([feature(), a, b, c, tooFar, unknownNear]);
    expect(found?.title).toBe("Free & nearby");
    expect(found?.items.map((i) => i.candidate.id)).toEqual([b.id, c.id, a.id]);
  });

  it("is not shown with fewer than 3 items", () => {
    expect(block([feature(), freeNear(4), freeNear(9), freeNear(25)])).toBeUndefined();
  });

  it("needs an origin, and is Today and Week only", () => {
    const set = () => [feature(), freeNear(4), freeNear(9), freeNear(12)];
    expect(block(set())).toBeDefined();
    expect(block(set(), { origin: null })).toBeUndefined();
    expect(block(set(), { window: { ...weekReal.window, horizon: "month" } })).toBeUndefined();
    // Fri 10:00; all slots at 19:00 that night (past Starting soon's 3 h, so it doesn't claim them).
    const now = new Date("2026-12-04T15:00:00Z");
    const today = set().map((c) => ({ ...c, slots: [{ start: "2026-12-05T00:00:00Z", end: "2026-12-05T02:00:00Z", allDay: false }] }));
    expect(block(today, { now, window: horizonWindow("today", now) })).toBeDefined();
  });

  it("never repeats an event placed in another block", () => {
    const feed = composeFeed(weekInput({ origin: UNION }));
    const ids = feed.blocks.flatMap((b) => b.items.map((i) => i.candidate.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("rankList", () => {
  const dismissed = weekReal.candidates.slice(0, 5);
  const signals = summariseSignals(
    dismissed.map((c) => ({ type: "dismiss" as const, at: weekNow.getTime(), eventId: c.id, category: c.category, venue: c.venue })),
    weekNow,
  );

  it("is every eligible candidate after filters and dismissals, score-ordered", () => {
    const input = weekInput({ signals });
    const list = rankList(input);
    expect(list.length).toBe(composeFeed(input).eligible);
    const ids = new Set(list.map((i) => i.candidate.id));
    for (const c of dismissed) expect(ids.has(c.id)).toBe(false);
    for (let i = 1; i < list.length; i++) expect(list[i - 1]!.score).toBeGreaterThanOrEqual(list[i]!.score);
  });

  it("is deterministic for the same input", () => {
    const input = weekInput({ origin: UNION, seed: 42 });
    expect(rankList(input)).toEqual(rankList(input));
    expect(rankList(input).map((i) => i.candidate.id)).not.toEqual(rankList(weekInput({ origin: UNION, seed: 43 })).map((i) => i.candidate.id));
  });

  it("applies the walk filter with an origin, and each item carries a grounded explanation", () => {
    const input = weekInput({ origin: UNION, filters: { ...NO_FILTERS, walk: 20 } });
    const list = rankList(input);
    expect(list.length).toBeGreaterThan(0);
    expect(list.length).toBeLessThan(weekReal.candidates.length);
    for (const item of list) {
      expect(walkMinutes(UNION, item.candidate)).toBeLessThanOrEqual(20);
      assertGrounded(item, input.now, 0);
    }
    expect(list.some((i) => i.explanation !== null)).toBe(true);
  });
});
