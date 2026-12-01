import { describe, expect, it } from "vitest";
import type { Price } from "@/lib/contracts";
import { makeCandidate, weekReal } from "./__fixtures__/make";
import { applyFilters, isFree, isUnder25 } from "./filters";
import { NO_FILTERS } from "./types";

const price = (status: Price["status"], min: number | null = null, max: number | null = null): Price => ({
  status,
  min,
  max,
  currency: "CAD",
});

describe("price filters", () => {
  it("free means a stated free price only; unknown is never free", () => {
    expect(isFree(price("free"))).toBe(true);
    expect(isFree(price("unknown"))).toBe(false);
    expect(isFree(price("pwyc"))).toBe(false);
    expect(isFree(price("paid", 0, 0))).toBe(false);
  });

  it.each([
    [price("free"), true],
    [price("paid", 20, 20), true],
    [price("paid", 10, 25), true],
    [price("paid", 10, 30), false], // the max decides
    [price("paid", 15, null), true], // min when there is no max
    [price("paid", null, null), false], // paid, amount not stated
    [price("unknown"), false],
    [price("pwyc"), false],
  ])("under $25: %o → %s", (p, expected) => {
    expect(isUnder25(p)).toBe(expected);
  });

  it("no TPL event (all prices unknown) passes Free or Under $25", () => {
    const tpl = weekReal.candidates.filter((c) => c.sources.includes("tpl-events"));
    expect(tpl.length).toBeGreaterThan(400);
    expect(applyFilters(tpl, { ...NO_FILTERS, free: true })).toHaveLength(0);
    expect(applyFilters(tpl, { ...NO_FILTERS, under25: true })).toHaveLength(0);
  });
});

describe("applyFilters", () => {
  const a = makeCandidate({ category: "music-nightlife", neighbourhood: "Annex", price: price("free") });
  const b = makeCandidate({ category: "learn-make", neighbourhood: "Annex", price: price("unknown") });
  const c = makeCandidate({ category: "music-nightlife", neighbourhood: "Moss Park", price: price("paid", 40, 40) });

  it("no filters keeps everything", () => {
    expect(applyFilters([a, b, c], NO_FILTERS)).toEqual([a, b, c]);
  });

  it("categories, neighbourhood (exact) and price combine with AND", () => {
    expect(applyFilters([a, b, c], { ...NO_FILTERS, categories: ["music-nightlife"] })).toEqual([a, c]);
    expect(applyFilters([a, b, c], { ...NO_FILTERS, neighbourhood: "Annex" })).toEqual([a, b]);
    expect(applyFilters([a, b, c], { ...NO_FILTERS, neighbourhood: "annex" })).toEqual([]);
    expect(applyFilters([a, b, c], { ...NO_FILTERS, free: true, categories: ["music-nightlife"] })).toEqual([a]);
  });
});
