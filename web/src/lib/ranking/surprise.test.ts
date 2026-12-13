import { describe, expect, it } from "vitest";
import type { Candidate, Category, Price, Slot } from "@/lib/contracts";
import { DOWNTOWN, haversineM, walkMinutes, type LatLng } from "@/lib/geo/distance";
import { effectiveEnd, nextDayBoundary } from "@/lib/time/horizon";
import { torontoParts } from "@/lib/time/toronto";
import { makeCandidate, weekInput, weekNow, windowOf } from "./__fixtures__/make";
import { assertGrounded } from "./__fixtures__/grounding";
import { EMPTY_SIGNALS, summariseSignals } from "./signals";
import { surprise, type SurpriseKind, type SurpriseSlot } from "./surprise";
import type { RankingInput } from "./types";

// Mon 30 Nov 2026, 15:00 EST.
const now = new Date("2026-11-30T20:00:00Z");
const MIN = 60_000;
const at = (min: number, from = now) => new Date(from.getTime() + min * MIN).toISOString();
const slotIn = (startMin: number, lenMin = 120, from = now): Slot => ({ start: at(startMin, from), end: at(startMin + lenMin, from), allDay: false });
const PAID: Price = { status: "paid", min: 20, max: 20, currency: "CAD" };
const FREE: Price = { status: "free", min: null, max: null, currency: null };
const UNKNOWN: Price = { status: "unknown", min: null, max: null, currency: null };
const HOME: LatLng = { lat: 43.65, lng: -79.38 };
/** A point `km` north of HOME. */
const north = (km: number) => ({ lat: HOME.lat + km / 111.2, lng: HOME.lng });

let n = 0;
const ev = (over: Partial<Candidate> & { startMin?: number; km?: number }) => {
  n += 1;
  const { startMin = 60, km = 0, ...rest } = over;
  return makeCandidate({ id: `s${n}`, venue: `Venue ${n}`, slots: [slotIn(startMin)], price: PAID, quality: 0.8, uniqueness: 0.5, ...north(km), ...rest });
};
const input = (candidates: Candidate[], over: Partial<RankingInput> = {}): RankingInput =>
  weekInput({ candidates, now, window: windowOf("week", now.toISOString(), "2026-12-07T10:00:00Z"), ...over });
const pick = (slots: SurpriseSlot[], kind: SurpriseKind) => slots.find((s) => s.kind === kind)!.item;

describe("surprise: shape", () => {
  it("always returns the three slots in order, empty ones as null (never filled with junk)", () => {
    const slots = surprise(input([]));
    expect(slots.map((s) => s.kind)).toEqual(["close-by", "different", "worth-the-trip"]);
    expect(slots.every((s) => s.item === null)).toBe(true);
  });
});

describe("surprise: Close by", () => {
  it("with an origin: within 15 min walk, starting within 4 h", () => {
    const near = ev({ km: 0.3 });
    const far = ev({ km: 2.5, quality: 0.95 });
    const later = ev({ km: 0.2, startMin: 300 });
    const s = pick(surprise(input([near, far, later], { origin: HOME })), "close-by");
    expect(s?.candidate.id).toBe(near.id);
    expect(walkMinutes(HOME, far)).toBeGreaterThan(15);
  });

  it("on now counts; started over an hour ago does not", () => {
    const onNow = ev({ km: 0.2, startMin: -30, slots: [slotIn(-30, 180)] });
    const stale = ev({ km: 0.1, startMin: -90, slots: [slotIn(-90, 240)], quality: 0.95 });
    expect(pick(surprise(input([onNow, stale], { origin: HOME })), "close-by")?.candidate.id).toBe(onNow.id);
    expect(pick(surprise(input([stale], { origin: HOME })), "close-by")).toBeNull();
  });

  it("without an origin: the central neighbourhoods (within 3 km of Union Station)", () => {
    const central = ev({ lat: DOWNTOWN.lat + 0.01, lng: DOWNTOWN.lng });
    const suburb = ev({ lat: DOWNTOWN.lat + 0.1, lng: DOWNTOWN.lng, quality: 0.95 });
    expect(haversineM(suburb, DOWNTOWN)).toBeGreaterThan(3000);
    expect(pick(surprise(input([central, suburb])), "close-by")?.candidate.id).toBe(central.id);
  });
});

describe("surprise: Something different", () => {
  const likes = (category: Category) =>
    summariseSignals(
      Array.from({ length: 20 }, (_, i) => ({ type: "save" as const, at: now.getTime(), eventId: `p${i}`, category, venue: null })),
      now,
    );

  it("is a family the person hasn't engaged with, quality ≥ 0.6, labelled 'Something different'", () => {
    const music = ev({ category: "music-nightlife", quality: 0.95, km: 20 });
    const low = ev({ category: "outdoors-active", quality: 0.5, km: 20 });
    const art = ev({ category: "arts-exhibitions", quality: 0.7, km: 20 });
    const item = pick(surprise(input([music, low, art], { signals: likes("music-nightlife") })), "different");
    expect(item?.candidate.id).toBe(art.id);
    expect(item?.bucket).toBe("wildcard");
    expect(item?.explanation).toEqual({ term: "wildcard", text: "Something different" });
  });

  it("is empty when every decent event is in a family the person engages with", () => {
    const music = [ev({ category: "music-nightlife", km: 20 }), ev({ category: "music-nightlife", km: 21 })];
    expect(pick(surprise(input(music, { signals: likes("music-nightlife") })), "different")).toBeNull();
  });

  it("differs in family from the other two picks", () => {
    const slots = surprise(input([ev({ category: "family", km: 0.1, uniqueness: 0.9 }), ev({ category: "family", km: 20, uniqueness: 0.9 }), ev({ category: "learn-make", km: 20 })], { origin: HOME }));
    const cats = slots.map((s) => s.item?.candidate.category).filter(Boolean);
    expect(pick(slots, "different")?.candidate.category).toBe("learn-make");
    expect(cats.filter((c) => c === "learn-make")).toHaveLength(1);
  });
});

describe("surprise: Worth the trip", () => {
  it("high quality and uniqueness, any distance, today or tomorrow only", () => {
    const tomorrow = ev({ km: 25, quality: 0.8, uniqueness: 0.9, startMin: 24 * 60 });
    const thursday = ev({ km: 1, quality: 0.9, uniqueness: 0.95, startMin: 3 * 24 * 60 });
    const plain = ev({ km: 1, quality: 0.8, uniqueness: 0.5 });
    const item = pick(surprise(input([tomorrow, thursday, plain])), "worth-the-trip");
    expect(item?.candidate.id).toBe(tomorrow.id);
    expect(Date.parse(item!.slot.start)).toBeLessThan(nextDayBoundary(nextDayBoundary(now)).getTime());
  });
});

describe("surprise: rules across slots", () => {
  it("after 22:00 Toronto only nightlife, or nothing", () => {
    const late = new Date("2026-12-01T03:30:00Z"); // Mon 22:30 EST
    const gig = ev({ category: "music-nightlife", slots: [slotIn(30, 120, late)], uniqueness: 0.9 });
    const talk = ev({ category: "learn-make", slots: [slotIn(30, 120, late)], uniqueness: 0.9 });
    const lateInput = (cs: Candidate[]) => weekInput({ candidates: cs, now: late, window: windowOf("week", late.toISOString(), "2026-12-07T10:00:00Z") });
    const items = surprise(lateInput([gig, talk])).flatMap((s) => (s.item ? [s.item] : []));
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.candidate.category === "music-nightlife")).toBe(true);
    expect(surprise(lateInput([talk])).every((s) => s.item === null)).toBe(true);
  });

  it("makes one pick free when a stated-free event can take a slot; unknown never counts", () => {
    const best = ev({ km: 0.1, quality: 0.95 });
    const freeNear = ev({ km: 0.2, quality: 0.6, price: FREE });
    const unknownNear = ev({ km: 0.2, quality: 0.9, price: UNKNOWN });
    const close = pick(surprise(input([best, freeNear, unknownNear], { origin: HOME })), "close-by");
    expect(close?.candidate.id).toBe(freeNear.id);
    // Without a free option nothing changes, and an unknown price is not passed off as free.
    expect(pick(surprise(input([best, unknownNear], { origin: HOME })), "close-by")?.candidate.id).toBe(best.id);
  });

  it("never repeats an event, a duplicate group or a venue across the three", () => {
    const shared = { venue: "Same Hall", duplicateGroup: "g" };
    const a = ev({ km: 0.1, uniqueness: 0.9, ...shared, category: "family" });
    const b = ev({ km: 0.1, uniqueness: 0.9, ...shared, category: "learn-make" });
    const slots = surprise(input([a, b], { origin: HOME }));
    expect(slots.filter((s) => s.item !== null)).toHaveLength(1);
  });

  it("Shuffle: the exclusion set never shows an event twice, until nothing honest is left", () => {
    const pool = Array.from({ length: 9 }, (_, i) =>
      ev({ km: (i % 3) * 0.2, uniqueness: 0.9, category: (["family", "learn-make", "stage-screen"] as const)[i % 3] }),
    );
    const shown = new Set<string>();
    for (let round = 0; round < 6; round++) {
      const items = surprise(input(pool, { origin: HOME }), { exclude: shown }).flatMap((s) => (s.item ? [s.item] : []));
      for (const i of items) {
        expect(shown.has(i.candidate.id)).toBe(false);
        shown.add(i.candidate.id);
      }
    }
    expect(shown.size).toBe(9);
    expect(surprise(input(pool, { origin: HOME }), { exclude: shown }).every((s) => s.item === null)).toBe(true);
  });

  it("is deterministic for the same input and seed", () => {
    const pool = Array.from({ length: 12 }, (_, i) => ev({ km: i * 0.1, uniqueness: 0.5 + (i % 5) / 10 }));
    expect(surprise(input(pool, { seed: 4 }))).toEqual(surprise(input(pool, { seed: 4 })));
  });
});

describe("surprise on the real week", () => {
  it.each([1, 2, 3])("seed %i: each pick meets its slot's rule and its reason is grounded", (seed) => {
    const base = weekInput({ seed, signals: EMPTY_SIGNALS });
    const slots = surprise(base);
    const nowMs = weekNow.getTime();
    const endOfTomorrow = nextDayBoundary(nextDayBoundary(weekNow)).getTime();
    expect(torontoParts(weekNow).hour).toBeLessThan(22);
    const items = slots.flatMap((s) => (s.item ? [{ kind: s.kind, item: s.item }] : []));
    expect(items.length).toBeGreaterThanOrEqual(2);
    for (const { kind, item } of items) {
      const c = item.candidate;
      expect(Date.parse(item.slot.start)).toBeLessThan(endOfTomorrow);
      expect(effectiveEnd(item.slot)).toBeGreaterThan(nowMs);
      if (kind === "close-by") {
        expect(haversineM(c, DOWNTOWN)).toBeLessThanOrEqual(3000);
        expect(Date.parse(item.slot.start) - nowMs).toBeLessThanOrEqual(240 * MIN);
      }
      if (kind === "different") expect(c.quality).toBeGreaterThanOrEqual(0.6);
      if (kind === "worth-the-trip") expect(c.quality >= 0.7 && c.uniqueness >= 0.7).toBe(true);
      assertGrounded(item, weekNow, 0);
    }
    expect(new Set(items.map((i) => i.item.candidate.id)).size).toBe(items.length);
    const free = items.some((i) => i.item.candidate.price.status === "free");
    const anyFreeEligible = weekInput().candidates.some((c) => c.price.status === "free" && Date.parse(c.slots[0]!.start) < endOfTomorrow);
    if (anyFreeEligible) expect(free).toBe(true);
  });
});

describe("surprise: no engagement means neither way", () => {
  it("a family the person keeps dismissing is not offered as 'Something different'", () => {
    const disliked = summariseSignals(
      [
        ...Array.from({ length: 20 }, (_, i) => ({ type: "save" as const, at: now.getTime(), eventId: `p${i}`, category: "music-nightlife" as const, venue: null })),
        ...Array.from({ length: 4 }, (_, i) => ({ type: "dismiss" as const, at: now.getTime(), eventId: `d${i}`, category: "family" as const, venue: null })),
      ],
      now,
    );
    const kids = ev({ category: "family", quality: 0.95, km: 20 });
    const art = ev({ category: "arts-exhibitions", quality: 0.7, km: 21 });
    expect(pick(surprise(input([kids, art], { signals: disliked })), "different")?.candidate.id).toBe(art.id);
    expect(pick(surprise(input([kids], { signals: disliked })), "different")).toBeNull();
  });
});
