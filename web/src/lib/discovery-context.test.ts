import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONTEXT,
  MAX_QUERY_LENGTH,
  clearFilters,
  hasFilters,
  parseDiscoveryContext,
  serialiseDiscoveryContext,
  toFeedFilters,
  toggleFilter,
  withWalkThreshold,
  withWalk,
  withPrice,
  priceChoice,
  sheetFilterCount,
  withCategories,
  withContext,
  withNeighbourhood,
  withQuery,
  type DiscoveryContext,
} from "./discovery-context";

const parse = (query: string) => parseDiscoveryContext(new URLSearchParams(query));
const ctx = (over: Partial<DiscoveryContext>): DiscoveryContext => ({ ...DEFAULT_CONTEXT, ...over });

describe("parseDiscoveryContext", () => {
  it("defaults to today with no filters, categories, neighbourhood or query", () => {
    expect(parse("")).toEqual(DEFAULT_CONTEXT);
  });

  it("reads a known horizon and filters", () => {
    expect(parse("h=week&f=free,under25")).toEqual(ctx({ horizon: "week", filters: ["free", "under25"] }));
  });

  it("still parses old URLs carrying the removed near filter, dropping it", () => {
    expect(parse("h=week&f=free,near")).toEqual(ctx({ horizon: "week", filters: ["free"] }));
    expect(parse("f=near").filters).toEqual([]);
  });

  it("reads the walk filter and its threshold (10, 20 or 30; default 20)", () => {
    expect(parse("f=walk")).toEqual(ctx({ filters: ["walk"], walkThreshold: 20 }));
    expect(parse("f=walk&w=10").walkThreshold).toBe(10);
    expect(parse("f=walk&w=30").walkThreshold).toBe(30);
    for (const bad of ["15", "0", "-10", "10.0", " 10", "abc", ""]) expect(parse(`f=walk&w=${encodeURIComponent(bad)}`).walkThreshold).toBe(20);
    // Without the walk filter a threshold means nothing.
    expect(parse("w=10")).toEqual(DEFAULT_CONTEXT);
    expect(parse("f=free,walk,under25").filters).toEqual(["free", "under25", "walk"]);
  });

  it("rejects an unknown horizon", () => {
    expect(parse("h=year").horizon).toBe("today");
    expect(parse("h=WEEK").horizon).toBe("today");
    expect(parse("h=").horizon).toBe("today");
  });

  it("drops unknown filters, duplicates and blanks, and sorts canonically", () => {
    expect(parse("f=under25,,evil,free,under25, near").filters).toEqual(["free", "under25"]);
    expect(parse("f=%3Cscript%3E").filters).toEqual([]);
  });

  it("reads categories in canonical order and drops unknown ones", () => {
    expect(parse("c=family,music-nightlife,jazz,family").categories).toEqual(["music-nightlife", "family"]);
    expect(parse("c=").categories).toEqual([]);
  });

  it("accepts real neighbourhood names and rejects anything else", () => {
    expect(parse("n=Yonge-St.Clair").neighbourhood).toBe("Yonge-St.Clair");
    expect(parse("n=L'Amoreaux").neighbourhood).toBe("L'Amoreaux");
    expect(parse("n=Mimico+(includes+Humber+Bay+Shores)").neighbourhood).toBe("Mimico (includes Humber Bay Shores)");
    expect(parse("n=%20%20Kensington-Chinatown%20").neighbourhood).toBe("Kensington-Chinatown");
    expect(parse("n=%3Cscript%3E").neighbourhood).toBeNull();
    expect(parse(`n=${"a".repeat(81)}`).neighbourhood).toBeNull();
    expect(parse("n=").neighbourhood).toBeNull();
  });

  it("trims the query, strips control characters and caps its length", () => {
    expect(parse("q=%20jazz%20night%20").query).toBe("jazz night");
    expect(parse("q=a%00b").query).toBe("a b");
    expect(parse(`q=${"x".repeat(150)}`).query).toHaveLength(MAX_QUERY_LENGTH);
  });

  it("uses the first value when a key repeats", () => {
    expect(parse("h=month&h=week").horizon).toBe("month");
  });

  it("accepts Next's searchParams record shape", () => {
    expect(parseDiscoveryContext({ h: ["week", "month"], f: "under25", c: "family", n: "Annex", q: "x" })).toEqual(
      ctx({ horizon: "week", filters: ["under25"], categories: ["family"], neighbourhood: "Annex", query: "x" }),
    );
    expect(parseDiscoveryContext({})).toEqual(DEFAULT_CONTEXT);
  });
});

describe("serialiseDiscoveryContext", () => {
  it("omits defaults", () => {
    expect(serialiseDiscoveryContext(DEFAULT_CONTEXT)).toBe("");
  });

  it("writes a canonical, readable query", () => {
    const value = ctx({
      horizon: "month",
      filters: ["under25", "free"],
      categories: ["family", "learn-make"],
      neighbourhood: "The Annex",
      query: "  jazz  ",
    });
    expect(serialiseDiscoveryContext(value)).toBe("h=month&f=free,under25&c=learn-make,family&n=The+Annex&q=jazz");
  });

  it("writes w only when the walk filter is on and the threshold is not the default", () => {
    expect(serialiseDiscoveryContext(ctx({ filters: ["walk"] }))).toBe("f=walk");
    expect(serialiseDiscoveryContext(ctx({ filters: ["walk"], walkThreshold: 10 }))).toBe("f=walk&w=10");
    expect(serialiseDiscoveryContext(ctx({ filters: ["free"], walkThreshold: 30 }))).toBe("f=free");
    expect(serialiseDiscoveryContext(ctx({ horizon: "week", filters: ["free", "walk"], walkThreshold: 30, query: "jazz" }))).toBe(
      "h=week&f=free,walk&w=30&q=jazz",
    );
  });

  it("never writes an invalid neighbourhood", () => {
    expect(serialiseDiscoveryContext(ctx({ neighbourhood: "<b>" }))).toBe("");
  });

  it("round-trips horizon, filter, category, neighbourhood and query combinations", () => {
    for (const horizon of ["today", "week", "month"] as const) {
      for (const filters of [[], ["free"], ["under25"], ["free", "under25"], ["walk"], ["free", "walk"]] as const) {
        for (const categories of [[], ["stage-screen"], ["music-nightlife", "family"]] as const) {
          for (const neighbourhood of [null, "Church-Wellesley"]) {
            for (const query of ["", "drag brunch"]) {
              for (const walkThreshold of (filters as readonly string[]).includes("walk") ? ([10, 20, 30] as const) : ([20] as const)) {
                const value = ctx({ horizon, filters: [...filters], categories: [...categories], neighbourhood, query, walkThreshold });
                expect(parse(serialiseDiscoveryContext(value))).toEqual(value);
              }
            }
          }
        }
      }
    }
  });
});

describe("helpers", () => {
  it("toggleFilter adds and removes, keeping canonical order", () => {
    const on = toggleFilter(toggleFilter(DEFAULT_CONTEXT, "under25"), "free");
    expect(on.filters).toEqual(["free", "under25"]);
    expect(toggleFilter(on, "free").filters).toEqual(["under25"]);
  });

  it("turning the walk filter off drops its threshold; withWalkThreshold sets it", () => {
    const on = withWalkThreshold(toggleFilter(DEFAULT_CONTEXT, "walk"), 10);
    expect(on).toEqual(ctx({ filters: ["walk"], walkThreshold: 10 }));
    expect(toggleFilter(on, "walk")).toEqual(DEFAULT_CONTEXT);
    expect(toggleFilter(on, "free").walkThreshold).toBe(10);
    expect(withWalkThreshold(on, 15 as unknown as 10).walkThreshold).toBe(20);
  });

  it("withCategories, withNeighbourhood and withQuery normalise their input", () => {
    expect(withCategories(DEFAULT_CONTEXT, ["family", "arts-exhibitions"]).categories).toEqual([
      "arts-exhibitions",
      "family",
    ]);
    expect(withNeighbourhood(DEFAULT_CONTEXT, " Annex ").neighbourhood).toBe("Annex");
    expect(withNeighbourhood(DEFAULT_CONTEXT, null).neighbourhood).toBeNull();
    expect(withQuery(DEFAULT_CONTEXT, "  pottery ").query).toBe("pottery");
  });

  it("hasFilters and clearFilters ignore the horizon and the query", () => {
    const value = ctx({ horizon: "week", filters: ["free", "walk"], walkThreshold: 30, categories: ["family"], neighbourhood: "Annex", query: "x" });
    expect(hasFilters(value)).toBe(true);
    expect(clearFilters(value)).toEqual(ctx({ horizon: "week", query: "x" }));
    expect(hasFilters(clearFilters(value))).toBe(false);
    expect(hasFilters(ctx({ query: "x" }))).toBe(false);
  });

  it("an inert walk filter (no origin) doesn't count as filtering", () => {
    const walk = ctx({ filters: ["walk"] });
    expect(hasFilters(walk)).toBe(true);
    expect(hasFilters(walk, true)).toBe(true);
    expect(hasFilters(walk, false)).toBe(false);
    expect(hasFilters(ctx({ filters: ["free", "walk"] }), false)).toBe(true);
  });

  it("toFeedFilters maps to the ranking library's shape", () => {
    expect(toFeedFilters(ctx({ filters: ["under25"], categories: ["family"], neighbourhood: "Annex" }))).toEqual({
      free: false,
      under25: true,
      categories: ["family"],
      neighbourhood: "Annex",
      walk: null,
    });
    expect(toFeedFilters(ctx({ filters: ["walk"] })).walk).toBe(20);
    expect(toFeedFilters(ctx({ filters: ["free", "walk"], walkThreshold: 10 }))).toMatchObject({ free: true, walk: 10 });
  });

  it("withContext appends the query only when there is one", () => {
    expect(withContext("/map", DEFAULT_CONTEXT)).toBe("/map");
    expect(withContext("/map", ctx({ horizon: "week", filters: ["free"] }))).toBe("/map?h=week&f=free");
  });
});

describe("filter sheet helpers (M8 S2)", () => {
  it("withWalk turns the walk filter on at a threshold, or off, keeping other filters", () => {
    expect(withWalk(DEFAULT_CONTEXT, 10)).toEqual(ctx({ filters: ["walk"], walkThreshold: 10 }));
    expect(serialiseDiscoveryContext(withWalk(ctx({ filters: ["free"] }), 30))).toBe("f=free,walk&w=30");
    expect(withWalk(ctx({ filters: ["free", "walk"], walkThreshold: 30 }), 20)).toEqual(ctx({ filters: ["free", "walk"] }));
    expect(withWalk(ctx({ filters: ["free", "walk"], walkThreshold: 10 }), null)).toEqual(ctx({ filters: ["free"] }));
    // Idempotent: applying the same choice twice (a double tap) never toggles it back off.
    expect(withWalk(withWalk(DEFAULT_CONTEXT, 10), 10)).toEqual(withWalk(DEFAULT_CONTEXT, 10));
    expect(withWalk(DEFAULT_CONTEXT, 15 as unknown as 10).walkThreshold).toBe(20);
  });

  it("price is one choice: Free and Under $25 replace each other, Any clears both", () => {
    expect(withPrice(DEFAULT_CONTEXT, "free").filters).toEqual(["free"]);
    expect(withPrice(ctx({ filters: ["free", "walk"] }), "under25").filters).toEqual(["under25", "walk"]);
    expect(withPrice(ctx({ filters: ["under25", "walk"] }), "any").filters).toEqual(["walk"]);
    expect(priceChoice(DEFAULT_CONTEXT)).toBe("any");
    expect(priceChoice(ctx({ filters: ["under25"] }))).toBe("under25");
    // An old URL with both reads as Free (the stricter), and choosing again writes one.
    const both = parse("f=free,under25");
    expect(priceChoice(both)).toBe("free");
    expect(serialiseDiscoveryContext(withPrice(both, "under25"))).toBe("f=under25");
  });

  it("sheetFilterCount counts the sheet's groups, walk only with an origin", () => {
    expect(sheetFilterCount(DEFAULT_CONTEXT)).toBe(0);
    expect(sheetFilterCount(ctx({ query: "jazz", horizon: "week" }))).toBe(0);
    const all = parse("f=free,under25,walk&w=10&c=family,stage-screen,jazz&n=Annex");
    expect(sheetFilterCount(all)).toBe(4);
    expect(sheetFilterCount(all, false)).toBe(3);
    expect(sheetFilterCount(parse("c=family,stage-screen"))).toBe(1);
    expect(sheetFilterCount(parse("c=jazz"))).toBe(0); // unknown categories are dropped, so they count for nothing
  });
});
