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

  it("never writes an invalid neighbourhood", () => {
    expect(serialiseDiscoveryContext(ctx({ neighbourhood: "<b>" }))).toBe("");
  });

  it("round-trips horizon, filter, category, neighbourhood and query combinations", () => {
    for (const horizon of ["today", "week", "month"] as const) {
      for (const filters of [[], ["free"], ["under25"], ["free", "under25"]] as const) {
        for (const categories of [[], ["stage-screen"], ["music-nightlife", "family"]] as const) {
          for (const neighbourhood of [null, "Church-Wellesley"]) {
            for (const query of ["", "drag brunch"]) {
              const value = ctx({ horizon, filters: [...filters], categories: [...categories], neighbourhood, query });
              expect(parse(serialiseDiscoveryContext(value))).toEqual(value);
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
    const value = ctx({ horizon: "week", filters: ["free"], categories: ["family"], neighbourhood: "Annex", query: "x" });
    expect(hasFilters(value)).toBe(true);
    expect(clearFilters(value)).toEqual(ctx({ horizon: "week", query: "x" }));
    expect(hasFilters(clearFilters(value))).toBe(false);
    expect(hasFilters(ctx({ query: "x" }))).toBe(false);
  });

  it("toFeedFilters maps to the ranking library's shape", () => {
    expect(toFeedFilters(ctx({ filters: ["under25"], categories: ["family"], neighbourhood: "Annex" }))).toEqual({
      free: false,
      under25: true,
      categories: ["family"],
      neighbourhood: "Annex",
    });
  });

  it("withContext appends the query only when there is one", () => {
    expect(withContext("/map", DEFAULT_CONTEXT)).toBe("/map");
    expect(withContext("/map", ctx({ horizon: "week", filters: ["free"] }))).toBe("/map?h=week&f=free");
  });
});
