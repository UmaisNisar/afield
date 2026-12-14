import { describe, expect, it } from "vitest";
import type { Slot } from "@/lib/contracts";
import { makeCandidate } from "./__fixtures__/make";
import { EMPTY_SIGNALS, summariseSignals } from "./signals";
import { rankingConfig } from "./config";
import {
  confidence,
  nextSlot,
  noveltyScore,
  priceFit,
  relevanceParts,
  relevanceScore,
  repetitionScore,
  scoreCandidate,
  timingScore,
  urgencyScore,
  type ScoreContext,
} from "./score";

// Mon 30 Nov 2026, 15:00 EST (20:00Z). Sat 5 Dec is the weekend.
const now = new Date("2026-11-30T20:00:00Z");
const MIN = 60_000;
const at = (offsetMin: number) => new Date(now.getTime() + offsetMin * MIN).toISOString();
const slot = (startMin: number, endMin: number | null, allDay = false): Slot => ({
  start: at(startMin),
  end: endMin === null ? null : at(endMin),
  allDay,
});

describe("timing(today)", () => {
  const single = makeCandidate();
  it.each([
    ["starting in 10 min", slot(10, 70), 0.7],
    ["starting in 90 min (peak)", slot(90, 150), 1],
    ["starting in 4 h (peak edge)", slot(240, 300), 1],
    ["on now, started 30 min ago, 2 h left", slot(-30, 120), 1],
    ["on now, 30 min left", slot(-30, 30), 0.3],
    ["started 2 h ago", slot(-120, 120), -0.5],
  ])("%s → %s", (_, s, expected) => {
    expect(timingScore(single, s, "today", now)).toBeCloseTo(expected);
  });

  it("decays after the peak toward 0.2", () => {
    const later = timingScore(single, slot(360, 420), "today", now);
    expect(later).toBeLessThan(1);
    expect(later).toBeGreaterThan(0.2);
    expect(timingScore(single, slot(900, 960), "today", now)).toBeCloseTo(0.2);
  });

  it("gives an all-day slot that hasn't begun no peak: tomorrow's at 23:00 is not 'in 1 h'", () => {
    const late = new Date("2026-12-01T04:00:00Z"); // Mon 23:00 EST
    const tomorrow: Slot = { start: "2026-12-01T05:00:00Z", end: null, allDay: true };
    expect(timingScore(single, tomorrow, "today", late)).toBeCloseTo(0.2);
    const timed: Slot = { start: "2026-12-01T05:00:00Z", end: "2026-12-01T06:00:00Z", allDay: false };
    expect(timingScore(single, timed, "today", late)).toBe(1); // a real midnight start still peaks
  });

  it("does not penalise a run that opened days ago", () => {
    const run = makeCandidate({ kind: "run" });
    expect(timingScore(run, slot(-5 * 24 * 60, 30 * 24 * 60), "today", now)).toBeCloseTo(0.6);
  });

  // A daily 10 am–9 pm market (the Distillery Winter Village) is a series of long slots: open
  // hours you can drop into, not a start you missed. Before this it scored -0.5 after 11 am and
  // left every Today block.
  it("treats a long open slot (≥ dropInMinHours) as drop-in, a shorter one as started", () => {
    const series = makeCandidate({ kind: "series" });
    const h = rankingConfig.timing.today.dropInMinHours * 60;
    expect(timingScore(series, slot(-180, h - 180), "today", now)).toBeCloseTo(0.6); // open 3 h, still open
    expect(timingScore(series, slot(-180, h - 180 - 1), "today", now)).toBeCloseTo(-0.5); // a minute short
    expect(timingScore(series, slot(-180, null), "today", now)).toBeCloseTo(-0.5); // no stated end
    expect(timingScore(series, slot(-(h - 30), 30), "today", now)).toBeCloseTo(0.2); // closing in 30 min
  });
});

describe("timing(week)", () => {
  const c = makeCandidate();
  const s = (iso: string): Slot => ({ start: iso, end: null, allDay: false });
  it.each([
    ["Tue 2 pm", "2026-12-01T19:00:00Z", 0.2],
    ["Tue 8 pm (evening)", "2026-12-02T01:00:00Z", 0.7],
    ["Fri 2 pm", "2026-12-04T19:00:00Z", 0.2],
    ["Fri 8 pm (evening, weekend)", "2026-12-05T01:00:00Z", 1],
    ["Sat 2 pm (weekend)", "2026-12-05T19:00:00Z", 0.5],
    ["Sat 8 pm", "2026-12-06T01:00:00Z", 1],
    ["1 am Sunday counts as Saturday night", "2026-12-06T06:00:00Z", 1],
  ])("%s → %s", (_, iso, expected) => {
    expect(timingScore(c, s(iso), "week", now)).toBeCloseTo(expected);
  });

  it("adds a little for events needing booking", () => {
    const booked = makeCandidate({ facts: { booking: "required" } });
    expect(timingScore(booked, s("2026-12-01T19:00:00Z"), "week", now)).toBeCloseTo(0.3);
  });
});

describe("timing(month)", () => {
  it("is flat across dates and favours one-offs", () => {
    const oneOff = makeCandidate();
    const series = makeCandidate({ kind: "series", slotCount: 4 });
    expect(timingScore(oneOff, slot(60, 120), "month", now)).toBeCloseTo(0.8);
    expect(timingScore(oneOff, slot(20 * 24 * 60, 20 * 24 * 60 + 60), "month", now)).toBeCloseTo(0.8);
    expect(timingScore(series, slot(60, 120), "month", now)).toBeCloseTo(0.5);
  });
});

describe("urgency", () => {
  const windowEnd = Date.parse("2026-12-07T10:00:00Z");
  it("is grounded only on finalEnd for runs and series", () => {
    const base = { kind: "series" as const, slotCount: 3 };
    expect(urgencyScore(makeCandidate({ ...base, finalEnd: "2026-12-06T23:00:00Z" }), now, windowEnd)).toBe(0.6);
    expect(urgencyScore(makeCandidate({ ...base, finalEnd: "2026-12-02T23:00:00Z" }), now, windowEnd)).toBe(1); // < 72 h
    expect(urgencyScore(makeCandidate({ ...base, finalEnd: "2026-12-20T23:00:00Z" }), now, windowEnd)).toBe(0);
    expect(urgencyScore(makeCandidate({ kind: "run", slotCount: 1, finalEnd: "2026-12-06T23:00:00Z" }), now, windowEnd)).toBe(1); // last date
    expect(urgencyScore(makeCandidate({ kind: "single", finalEnd: "2026-12-01T23:00:00Z" }), now, windowEnd)).toBe(0);
  });
});

describe("novelty and repetition", () => {
  const withImpressions = (n: number, engaged = false) => ({
    ...EMPTY_SIGNALS,
    unengagedImpressions: new Map([["e", n]]),
    engaged: new Set(engaged ? ["e"] : []),
  });
  it.each([
    [0, 1, 0],
    [2, 1 / 3, 0],
    [3, 0, 1 / 3],
    [5, 0, 1],
    [9, 0, 1],
  ])("%i unengaged impressions → novelty %s, repetition %s", (n, novelty, repetition) => {
    expect(noveltyScore("e", withImpressions(n))).toBeCloseTo(novelty);
    expect(repetitionScore("e", withImpressions(n))).toBeCloseTo(repetition);
  });
  it("an engaged event is not novel", () => {
    expect(noveltyScore("e", withImpressions(0, true))).toBe(0);
  });
});

describe("scoreCandidate", () => {
  const windowEnd = Date.parse("2026-12-07T10:00:00Z");
  const ctx = (overrides: Partial<ScoreContext> = {}): ScoreContext => ({
    horizon: "month",
    now,
    windowEnd,
    signals: EMPTY_SIGNALS,
    personalisation: true,
    c: 0,
    ...overrides,
  });
  const c = makeCandidate({ id: "e", quality: 0.8, uniqueness: 0.5, category: "music-nightlife", venue: "Massey Hall" });
  const s = c.slots[0]!;

  it("weights quality 0.9, uniqueness 0.4, novelty 0.3, timing 1.0; total is the sum", () => {
    const b = scoreCandidate(c, s, ctx());
    expect(b.terms.quality).toBeCloseTo(0.72);
    expect(b.terms.uniqueness).toBeCloseTo(0.2);
    expect(b.terms.novelty).toBeCloseTo(0.3);
    expect(b.terms.timing).toBeCloseTo(0.8);
    expect(b.terms.relevance).toBe(0);
    expect(b.terms.proximity).toBe(0); // no origin
    expect(b.terms.centrality).toBeGreaterThan(0);
    expect(b.total).toBeCloseTo(0.72 + 0.2 + 0.3 + 0.8 + b.terms.centrality);
  });

  // M6 plan D3 changed this from c × affinity: a category-only (pre-M6) log fills only the
  // category part of the mix, weighted 0.50; the other parts have no evidence and stay 0.
  it("relevance is c × (0.50 × category affinity) for a category-only log, and zero at cold start", () => {
    const signals = summariseSignals(
      Array.from({ length: 10 }, (_, i) => ({ type: "save" as const, at: now.getTime(), eventId: `s${i}`, category: "music-nightlife" as const, venue: null })),
      now,
    );
    const conf = confidence(signals, true);
    expect(conf).toBeCloseTo(0.4);
    const b = scoreCandidate(c, s, ctx({ signals, c: conf }));
    expect(b.terms.relevance).toBeCloseTo(0.4 * 0.5 * signals.categoryAffinity["music-nightlife"]);
    expect(b.affinity).toBeGreaterThan(0.9);
  });

  it("subtracts repetition × 0.5 and venue dampening × 0.6", () => {
    const signals = { ...EMPTY_SIGNALS, unengagedImpressions: new Map([["e", 5]]), venueDampening: new Map([["Massey Hall", 0.5]]) };
    const b = scoreCandidate(c, s, ctx({ signals }));
    expect(b.terms.repetition).toBeCloseTo(-0.5);
    expect(b.terms.dampening).toBeCloseTo(-0.3);
    expect(b.terms.novelty).toBe(0);
  });

  it("personalisation off ignores every learned signal", () => {
    const signals = { ...EMPTY_SIGNALS, unengagedImpressions: new Map([["e", 5]]), venueDampening: new Map([["Massey Hall", 1]]), evidence: 100 };
    expect(confidence(signals, false)).toBe(0);
    const off = scoreCandidate(c, s, ctx({ signals, personalisation: false }));
    expect(off.total).toBeCloseTo(scoreCandidate(c, s, ctx()).total);
  });

  it("big-events D5: featured adds 0.25 for facts.featured, and nothing without it", () => {
    expect(rankingConfig.score.weights.featured).toBe(0.25);
    const plain = scoreCandidate(c, s, ctx());
    expect(plain.terms.featured).toBe(0);
    const featured = scoreCandidate({ ...c, facts: { featured: true } }, s, ctx());
    expect(featured.terms.featured).toBe(0.25);
    expect(featured.total - plain.total).toBeCloseTo(0.25);
  });
});

describe("nextSlot", () => {
  const windowEnd = Date.parse("2026-12-07T10:00:00Z");
  it("is the first slot in the window that hasn't ended", () => {
    const c = makeCandidate({ slots: [slot(-180, -60), slot(-30, 60), slot(600, 660)] });
    expect(nextSlot(c, now, windowEnd)).toEqual(c.slots[1]);
    const ended = makeCandidate({ slots: [slot(-180, -60)] });
    expect(nextSlot(ended, now, windowEnd)).toBeNull();
    const unknownEnd = makeCandidate({ slots: [slot(-120, null)] }); // counts as start + 3 h
    expect(nextSlot(unknownEnd, now, windowEnd)).toEqual(unknownEnd.slots[0]);
  });
});

describe("M6 relevance and price fit (plan D3)", () => {
  const windowEnd = Date.parse("2026-12-07T10:00:00Z");
  const evening: Slot = { start: "2026-12-02T00:00:00Z", end: "2026-12-02T02:00:00Z", allDay: false }; // Tue 7 pm
  const morning: Slot = { start: "2026-12-05T15:00:00Z", end: "2026-12-05T17:00:00Z", allDay: false }; // Sat 10 am
  const free = { status: "free" as const, min: null, max: null, currency: null };
  const jazz = makeCandidate({ id: "j", category: "music-nightlife", subcategories: ["jazz", "music"], neighbourhood: "Annex", price: free });
  const profile = summariseSignals(
    Array.from({ length: 30 }, (_, i) => ({
      type: "save" as const,
      at: now.getTime(),
      eventId: `p${i}`,
      category: "music-nightlife" as const,
      venue: null,
      subcategories: ["jazz"],
      priceBand: "free" as const,
      timeBucket: "weekday-evening" as const,
      neighbourhood: "Annex",
    })),
    now,
  );
  const ctx = (c: number): ScoreContext => ({ horizon: "week", now, windowEnd, signals: profile, personalisation: true, c });

  it("mixes category 0.50, subcategory 0.20, time 0.15, neighbourhood 0.15", () => {
    const a = profile.categoryAffinity["music-nightlife"];
    const parts = relevanceParts(jazz, evening, profile);
    // "music" is not in the profile: the subcategory part is the mean over the ones it knows.
    expect(parts).toEqual({ category: a, subcategory: a, time: a, neighbourhood: a, topic: 0, setting: 0, social: 0 });
    expect(relevanceScore(parts)).toBeCloseTo(a);
    const elsewhere = relevanceParts({ ...jazz, neighbourhood: "Rexdale" }, morning, profile);
    expect(elsewhere.time).toBe(0);
    expect(elsewhere.neighbourhood).toBe(0);
    expect(relevanceScore(elsewhere)).toBeCloseTo(0.7 * a);
    const R = rankingConfig.relevance;
    expect(R.category + R.subcategory + R.time + R.neighbourhood).toBeCloseTo(1);
  });

  it("clamps to −1…+1 and does not redistribute the weight of a dimension without evidence", () => {
    const none = { topic: 0, setting: 0, social: 0 };
    expect(relevanceScore({ category: 1, subcategory: 1, time: 1, neighbourhood: 1, ...none })).toBe(1);
    expect(relevanceScore({ category: -1, subcategory: -1, time: -1, neighbourhood: -1, ...none })).toBe(-1);
    expect(relevanceScore({ category: 1, subcategory: 0, time: 0, neighbourhood: 0, ...none })).toBe(0.5);
  });

  it("scores relevance × c and price fit × 0.3·c; both exactly 0 at c = 0 and with personalisation off", () => {
    const b = scoreCandidate(jazz, evening, ctx(1));
    expect(b.terms.relevance).toBeCloseTo(relevanceScore(relevanceParts(jazz, evening, profile)));
    expect(b.terms.price).toBeCloseTo(0.3 * priceFit(jazz, profile));
    expect(priceFit(jazz, profile)).toBeCloseTo(profile.priceAffinity.free);
    expect(scoreCandidate(jazz, evening, ctx(0.5)).terms.price).toBeCloseTo(0.15 * profile.priceAffinity.free);
    const cold = scoreCandidate(jazz, evening, ctx(0));
    expect(cold.terms.relevance).toBe(0);
    expect(cold.terms.price).toBe(0);
    const off = scoreCandidate(jazz, evening, { ...ctx(0), personalisation: false });
    expect(off.total).toBe(cold.total);
  });

  it("an unknown price has no band and no price fit", () => {
    const unknown = { ...jazz, price: { status: "unknown" as const, min: null, max: null, currency: null } };
    expect(priceFit(unknown, profile)).toBe(0);
  });
});
