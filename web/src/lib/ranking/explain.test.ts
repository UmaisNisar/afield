import { describe, expect, it } from "vitest";
import type { Candidate } from "@/lib/contracts";
import { makeCandidate, weekInput } from "./__fixtures__/make";
import { explain, explanationText, timingFact, uniquenessFact, urgencyFact, type ExplainInput } from "./explain";
import { composeFeed } from "./index";
import type { ScoreBreakdown } from "./score";
import { summariseSignals } from "./signals";
import type { Explanation, FeedItem, ScoreTerm } from "./types";

const now = new Date("2026-11-30T20:00:00Z"); // Mon 15:00 EST
const at = (min: number) => new Date(now.getTime() + min * 60_000).toISOString();

function breakdown(terms: Partial<Record<ScoreTerm, number>>, affinity = 0, walkMin: number | null = null): ScoreBreakdown {
  const all = { timing: 0, quality: 0, uniqueness: 0, novelty: 0, urgency: 0, relevance: 0, repetition: 0, dampening: 0, proximity: 0, centrality: 0, price: 0, weather: 0, featured: 0, ...terms };
  return { terms: all, total: Object.values(all).reduce((a, b) => a + b, 0), affinity, walkMin };
}

describe("facts", () => {
  it("timing: starts in N min (≤ 4 h) or on now until H", () => {
    expect(timingFact({ start: at(40), end: at(100), allDay: false }, now)).toBe("Starts in 40 min");
    expect(timingFact({ start: at(300), end: null, allDay: false }, now)).toBeNull();
    expect(timingFact({ start: at(-30), end: "2026-12-01T02:00:00Z", allDay: false }, now)).toBe("On now until 9 pm");
    expect(timingFact({ start: at(-30), end: null, allDay: false }, now)).toBeNull(); // no stated end
  });

  it("urgency: last chance today, else the day it ends; never for singles", () => {
    const series = (finalEnd: string) => makeCandidate({ kind: "series", slotCount: 2, finalEnd });
    expect(urgencyFact(series("2026-12-01T03:00:00Z"), now)).toBe("Last chance"); // 22:00 tonight
    expect(urgencyFact(series("2026-12-07T05:00:00Z"), now)).toBe("Ends Sunday"); // midnight → Sunday
    expect(urgencyFact(series("2026-12-01T22:00:00Z"), now)).toBe("Ends tomorrow");
    expect(urgencyFact(series("2026-12-20T05:00:00Z"), now)).toBe("Ends Sat Dec 19");
    expect(urgencyFact(makeCandidate({ kind: "single", finalEnd: "2026-12-01T03:00:00Z" }), now)).toBeNull();
  });

  it("uniqueness: one date only for a single with one slot", () => {
    expect(uniquenessFact(makeCandidate())).toBe("One date only");
    expect(uniquenessFact(makeCandidate({ kind: "series", slotCount: 1 }))).toBeNull();
  });
});

describe("explain", () => {
  const input = (over: Partial<ExplainInput> = {}): ExplainInput => {
    const candidate = makeCandidate({ slots: [{ start: at(40), end: at(120), allDay: false }] });
    return { candidate, slot: candidate.slots[0]!, bucket: "quality", breakdown: breakdown({ timing: 1, quality: 0.8 }), ...over };
  };

  it("uses the strongest explainable term with a grounded fact", () => {
    expect(explain(input(), { now, c: 0 })).toEqual({ term: "timing", text: "Starts in 40 min" });
  });

  it("the wildcard label wins on wildcard cards", () => {
    expect(explain(input({ bucket: "wildcard" }), { now, c: 0 })?.text).toBe("Something different");
  });

  it("relevance only when c ≥ 0.5 and the category is liked", () => {
    const liked = input({ breakdown: breakdown({ relevance: 0.6, uniqueness: 0.1 }, 0.9) });
    expect(explain(liked, { now, c: 0.6 })?.text).toBe("You might enjoy this");
    expect(explain(liked, { now, c: 0.4 })?.text).toBe("One date only");
  });

  it("falls back to Free only for a stated free price, else nothing", () => {
    const series = makeCandidate({ kind: "series", slotCount: 3, finalEnd: "2027-01-30T00:00:00Z" });
    const base = { candidate: series, slot: series.slots[0]!, bucket: "quality" as const, breakdown: breakdown({ quality: 0.8 }) };
    expect(explain(base, { now, c: 0 })).toBeNull();
    const free = { ...series, price: { status: "free" as const, min: null, max: null, currency: null } };
    expect(explain({ ...base, candidate: free }, { now, c: 0 })).toEqual({ term: "price", text: "Free" });
    const unknown = { ...series, price: { status: "unknown" as const, min: null, max: null, currency: null } };
    expect(explain({ ...base, candidate: unknown }, { now, c: 0 })).toBeNull();
  });

  it("an all-day slot that hasn't begun gets no countdown", () => {
    // 23:00 Toronto; tomorrow's all-day exhibition "starts" at midnight, an hour away.
    const late = new Date("2026-12-01T04:00:00Z");
    const tomorrow = { start: "2026-12-01T05:00:00Z", end: null, allDay: true };
    expect(timingFact(tomorrow, late)).toBeNull();
    const candidate = makeCandidate({ slots: [tomorrow] });
    const b = { candidate, slot: tomorrow, bucket: "quality" as const, breakdown: breakdown({ timing: 1, uniqueness: 0.3 }) };
    expect(explain(b, { now: late, c: 0, prefer: "timing" })?.text).toBe("One date only");
  });

  it("a block's preferred term goes first when grounded", () => {
    const series = makeCandidate({ kind: "series", slotCount: 3, finalEnd: "2026-12-04T03:00:00Z" });
    const b = { candidate: series, slot: series.slots[0]!, bucket: "quality" as const, breakdown: breakdown({ uniqueness: 0.3, urgency: 0.1 }) };
    expect(explain(b, { now, c: 0, prefer: "urgency" })?.text).toBe("Ends Thursday");
  });

  it("big-events D5: the featured reason, only for facts.featured", () => {
    const series = makeCandidate({ kind: "series", slotCount: 3, finalEnd: "2027-01-30T00:00:00Z", facts: { featured: true } });
    const b = { candidate: series, slot: series.slots[0]!, bucket: "quality" as const, breakdown: breakdown({ quality: 0.8, featured: 0.25 }) };
    const e = explain(b, { now, c: 0 });
    expect(e).toEqual({ term: "featured", text: "Featured on the City of Toronto's events calendar" });
    expect(explain({ ...b, candidate: { ...series, facts: {} } }, { now, c: 0 })).toBeNull();
    // Preferred (the season block) even when a stronger term has a fact.
    const one = makeCandidate({ facts: { featured: true } });
    const strong = { candidate: one, slot: one.slots[0]!, bucket: "quality" as const, breakdown: breakdown({ uniqueness: 0.4, featured: 0.25 }) };
    expect(explain(strong, { now, c: 0 })?.term).toBe("uniqueness");
    expect(explain(strong, { now, c: 0, prefer: "featured" })?.term).toBe("featured");
    expect(explanationText({ candidate: series, slot: series.slots[0]!, score: 1, bucket: "quality", explanation: e }, now)).toBe(e!.text);
  });
});

describe("explanationText (render time)", () => {
  const later = (min: number) => new Date(now.getTime() + min * 60_000);
  const item = (candidate: Candidate, explanation: Explanation): FeedItem => ({
    candidate,
    slot: candidate.slots[0]!,
    score: 1,
    bucket: "quality",
    explanation,
  });

  it("matches the ranked text at ranking time, for every explained card of the real week", () => {
    const input = weekInput();
    for (const i of composeFeed(input).blocks.flatMap((b) => b.items)) {
      if (i.explanation) expect(explanationText(i, input.now)).toBe(i.explanation.text);
      else expect(explanationText(i, input.now)).toBeNull();
    }
  });

  it("follows the clock: the countdown moves, turns into on-now, then goes away", () => {
    const c = makeCandidate({ slots: [{ start: at(40), end: at(120), allDay: false }] });
    const ranked = explain({ candidate: c, slot: c.slots[0]!, bucket: "quality", breakdown: breakdown({ timing: 1 }) }, { now, c: 0 })!;
    expect(ranked.text).toBe("Starts in 40 min");
    const it_ = item(c, ranked);
    expect(explanationText(it_, later(30))).toBe("Starts in 10 min");
    expect(explanationText(it_, later(60))).toBe("On now until 5 pm");
    expect(explanationText(it_, later(121))).toBeNull();
  });

  it("an on-now reason without a stated end disappears once started, never a stale countdown", () => {
    const c = makeCandidate({ slots: [{ start: at(10), end: null, allDay: false }] });
    expect(explanationText(item(c, { term: "timing", text: "Starts in 10 min" }), later(20))).toBeNull();
  });

  it("urgency rolls from the weekday to Last chance, then nothing after the final end", () => {
    const c = makeCandidate({ kind: "series", slotCount: 2, finalEnd: "2026-12-02T03:00:00Z" }); // Tue 22:00
    const it_ = item(c, { term: "urgency", text: "Ends tomorrow" });
    expect(explanationText(it_, now)).toBe("Ends tomorrow");
    expect(explanationText(it_, new Date("2026-12-01T15:00:00Z"))).toBe("Last chance");
    expect(explanationText(it_, new Date("2026-12-02T04:00:00Z"))).toBeNull();
  });
});

describe("M6: the adjacent reason", () => {
  const profile = (saves: number) =>
    summariseSignals(
      [
        // Long views make music liked on their own; saves are what may be called "you save".
        ...Array.from({ length: 12 }, (_, i) => ({ type: "view_long" as const, at: now.getTime(), eventId: `v${i}`, category: "music-nightlife" as const, venue: null })),
        ...Array.from({ length: saves }, (_, i) => ({ type: "save" as const, at: now.getTime(), eventId: `s${i}`, category: "music-nightlife" as const, venue: null })),
      ],
      now,
    );
  const stage = makeCandidate({ category: "stage-screen", kind: "series", slotCount: 3, slots: [{ start: at(600), end: at(700), allDay: false }] });
  const adjacent = (): ExplainInput => ({ candidate: stage, slot: stage.slots[0]!, bucket: "adjacent", breakdown: breakdown({ quality: 0.7 }) });

  it("names the neighbour family only when the profile really saves it", () => {
    expect(explain(adjacent(), { now, c: 1, profile: profile(2) })).toEqual({ term: "adjacent", text: "Close to the music and nightlife you save" });
    // Liked from long views only: no claim about saving.
    expect(profile(0).categoryAffinity["music-nightlife"]).toBeGreaterThanOrEqual(0.3);
    expect(explain(adjacent(), { now, c: 1, profile: profile(0) })).toEqual({ term: "adjacent", text: "A little outside your usual" });
  });

  it("says nothing about 'your usual' below c = 0.5, without a profile, or off the adjacent bucket", () => {
    expect(explain(adjacent(), { now, c: 0.4, profile: profile(2) })?.term).not.toBe("adjacent");
    expect(explain(adjacent(), { now, c: 1 })?.term).not.toBe("adjacent");
    expect(explain({ ...adjacent(), bucket: "familiar" }, { now, c: 1, profile: profile(2) })?.term).not.toBe("adjacent");
  });

  it("a grounded block fact still comes first, and the text survives re-rendering", () => {
    const urgent = makeCandidate({ category: "stage-screen", kind: "series", slotCount: 2, finalEnd: "2026-12-01T03:00:00Z" });
    const first = explain({ ...adjacent(), candidate: urgent }, { now, c: 1, profile: profile(2), prefer: "urgency" });
    expect(first?.term).toBe("urgency");
    const e = explain(adjacent(), { now, c: 1, profile: profile(2) })!;
    expect(explanationText({ candidate: stage, slot: stage.slots[0]!, score: 1, bucket: "adjacent", explanation: e }, now)).toBe(e.text);
  });
});
