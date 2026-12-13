import { describe, expect, it } from "vitest";
import { CATEGORIES, type Category, type Price, type SignalEvent, type Slot } from "@/lib/contracts";
import { makeCandidate } from "./__fixtures__/make";
import { rankingConfig } from "./config";
import { bucketFor, neighbours, priceBand, savedNeighbour, signalFields, timeBucket } from "./profile";
import { summariseSignals } from "./signals";

const price = (status: Price["status"], min: number | null = null, max: number | null = null): Price => ({ status, min, max, currency: "CAD" });
const at = (iso: string, hours = 2): Slot => ({ start: iso, end: new Date(Date.parse(iso) + hours * 3600_000).toISOString(), allDay: false });
const aff = (values: Partial<Record<Category, number>>): Record<Category, number> => {
  const out = {} as Record<Category, number>;
  for (const c of CATEGORIES) out[c] = values[c] ?? 0;
  return out;
};

describe("priceBand", () => {
  it.each([
    [price("free"), "free"],
    [price("paid", 10, 25), "under25"],
    [price("paid", 30, null), "under60"],
    [price("paid", 20, 60), "under25"], // the cheapest stated price sets the band
    [price("paid", 10, 100), "under25"], // review: not "over $60"
    [price("paid", 45, 120), "under60"],
    [price("paid", null, 80), "over60"], // no min: the max
    [price("paid", 0, 0), "under25"], // a "paid" $0 is not the source saying free
    [price("paid"), null], // no stated amount
    [price("unknown"), null], // unknown is never free
    [price("pwyc", 5, null), null],
  ])("%j → %s", (p, band) => {
    expect(priceBand(p)).toBe(band);
  });
});

describe("timeBucket (Toronto, going-out day)", () => {
  it.each([
    ["Tue 7 pm", "2026-12-02T00:00:00Z", "weekday-evening"],
    ["Tue 10:30 pm", "2026-12-02T03:30:00Z", "weekday-late"],
    ["2 am Wednesday is Tuesday late", "2026-12-02T07:00:00Z", "weekday-late"],
    ["Fri 2 pm", "2026-12-04T19:00:00Z", "weekday-afternoon"],
    ["Fri 6 pm counts as weekend", "2026-12-04T23:00:00Z", "weekend-evening"],
    ["Sat 10 am", "2026-12-05T15:00:00Z", "weekend-morning"],
    ["1 am Monday is Sunday late", "2026-12-07T06:00:00Z", "weekend-late"],
    ["Mon 5 am starts a weekday", "2026-12-07T10:00:00Z", "weekday-morning"],
  ])("%s → %s", (_, iso, expected) => {
    expect(timeBucket(at(iso))).toBe(expected);
  });

  it("has no time of day for all-day slots or spans over 12 h", () => {
    expect(timeBucket({ start: "2026-12-05T05:00:00Z", end: null, allDay: true })).toBeNull();
    expect(timeBucket(at("2026-12-05T15:00:00Z", 13))).toBeNull();
    expect(timeBucket({ start: "2026-12-05T15:00:00Z", end: null, allDay: false })).toBe("weekend-morning");
  });
});

describe("signalFields", () => {
  it("records the event's own subcategories, price band, time bucket and neighbourhood", () => {
    const c = makeCandidate({ subcategories: ["music", "jazz"], price: price("free"), neighbourhood: "Annex" });
    expect(signalFields(c, at("2026-12-02T00:00:00Z"), "adjacent")).toEqual({
      subcategories: ["music", "jazz"],
      priceBand: "free",
      timeBucket: "weekday-evening",
      neighbourhood: "Annex",
      bucket: "adjacent",
    });
  });

  it("caps subcategories at 6 × 64 chars, leaves out an unknown bucket, and has no time without a slot", () => {
    const c = makeCandidate({ subcategories: ["a", "b", "c", "d", "e", "f", "g", "x".repeat(80)], price: price("unknown"), neighbourhood: null });
    const f = signalFields(c, null);
    expect(f.subcategories).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(f.priceBand).toBeNull();
    expect(f.timeBucket).toBeNull();
    expect(f.neighbourhood).toBeNull();
    expect("bucket" in f).toBe(false);
    const long = signalFields(makeCandidate({ subcategories: ["x".repeat(80)] }), null);
    expect(long.subcategories[0]).toHaveLength(rankingConfig.profile.subcategoryMaxLength);
  });
});

describe("adjacency graph", () => {
  it("is symmetric, covers all 8 families, and never links a family to itself", () => {
    for (const c of CATEGORIES) {
      expect(neighbours(c).length).toBeGreaterThanOrEqual(2);
      expect(neighbours(c)).not.toContain(c);
      for (const n of neighbours(c)) expect(neighbours(n)).toContain(c);
    }
  });
});

describe("bucketFor (plan D4)", () => {
  const music = aff({ "music-nightlife": 0.6 });
  it("is quality for everything at c = 0, and while no family reaches 0.3", () => {
    for (const c of CATEGORIES) expect(bucketFor(c, 0.9, music, 0)).toBe("quality");
    for (const c of CATEGORIES) expect(bucketFor(c, 0.9, aff({ "music-nightlife": 0.29 }), 0.4)).toBe("quality");
  });

  it("familiar ≥ 0.3; adjacent = a neighbour of a liked family; wildcard = the rest with quality ≥ 0.6", () => {
    expect(bucketFor("music-nightlife", 0.6, music, 0.5)).toBe("familiar");
    for (const n of neighbours("music-nightlife")) expect(bucketFor(n, 0.6, music, 0.5)).toBe("adjacent");
    const far = CATEGORIES.filter((c) => c !== "music-nightlife" && !neighbours("music-nightlife").includes(c));
    expect(far.length).toBeGreaterThan(0);
    for (const c of far) {
      expect(bucketFor(c, 0.6, music, 0.5)).toBe("wildcard");
      expect(bucketFor(c, 0.59, music, 0.5)).toBe("quality");
    }
  });

  it("a disliked family next to a liked one is still adjacent, never familiar", () => {
    const n = neighbours("music-nightlife")[0]!;
    expect(bucketFor(n, 0.8, aff({ "music-nightlife": 0.6, [n]: -0.5 }), 1)).toBe("adjacent");
  });
});

describe("savedNeighbour", () => {
  it("names a liked neighbour only when it really has saves; most saves wins", () => {
    const [a, b] = neighbours("family");
    const affinity = aff({ [a!]: 0.5, [b!]: 0.5 });
    expect(savedNeighbour("family", affinity, aff({}))).toBeNull(); // liked from long views only
    expect(savedNeighbour("family", affinity, aff({ [a!]: 0.4 }))).toBeNull(); // under half a save
    // One current save grounds "Close to the … you save"; a save then unsave doesn't.
    const t = Date.parse("2026-12-01T12:00:00Z");
    const save: SignalEvent = { type: "save", at: t - 86_400_000, eventId: "x", category: a!, venue: null };
    const one = summariseSignals([save], new Date(t)).saved.category;
    expect(savedNeighbour("family", affinity, one)).toBe(a);
    const withdrawn = summariseSignals([save, { ...save, type: "unsave", at: t - 3_600_000 }], new Date(t)).saved.category;
    expect(savedNeighbour("family", affinity, withdrawn)).toBeNull();
    expect(savedNeighbour("family", affinity, aff({ [a!]: 1.2, [b!]: 2 }))).toBe(b);
    expect(savedNeighbour("family", aff({ [a!]: 0.2 }), aff({ [a!]: 3 }))).toBeNull(); // saves but not liked overall
  });
});
