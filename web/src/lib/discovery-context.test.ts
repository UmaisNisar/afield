import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONTEXT,
  parseDiscoveryContext,
  serialiseDiscoveryContext,
  toggleFilter,
  withContext,
  type DiscoveryContext,
} from "./discovery-context";

const parse = (query: string) => parseDiscoveryContext(new URLSearchParams(query));

describe("parseDiscoveryContext", () => {
  it("defaults to today with no filters", () => {
    expect(parse("")).toEqual(DEFAULT_CONTEXT);
  });

  it("reads a known horizon and filters", () => {
    expect(parse("h=week&f=free,near")).toEqual({ horizon: "week", filters: ["free", "near"] });
  });

  it("rejects an unknown horizon", () => {
    expect(parse("h=year").horizon).toBe("today");
    expect(parse("h=WEEK").horizon).toBe("today");
    expect(parse("h=").horizon).toBe("today");
  });

  it("drops unknown filters, duplicates and blanks, and sorts canonically", () => {
    expect(parse("f=near,,evil,free,near, under25").filters).toEqual(["free", "near", "under25"]);
    expect(parse("f=%3Cscript%3E").filters).toEqual([]);
  });

  it("uses the first value when a key repeats", () => {
    expect(parse("h=month&h=week").horizon).toBe("month");
  });

  it("accepts Next's searchParams record shape", () => {
    expect(parseDiscoveryContext({ h: ["week", "month"], f: "under25" })).toEqual({
      horizon: "week",
      filters: ["under25"],
    });
    expect(parseDiscoveryContext({})).toEqual(DEFAULT_CONTEXT);
  });
});

describe("serialiseDiscoveryContext", () => {
  it("omits defaults", () => {
    expect(serialiseDiscoveryContext(DEFAULT_CONTEXT)).toBe("");
  });

  it("writes a canonical, readable query", () => {
    const ctx: DiscoveryContext = { horizon: "month", filters: ["under25", "free"] };
    expect(serialiseDiscoveryContext(ctx)).toBe("h=month&f=free,under25");
  });

  it("round-trips every horizon and filter combination", () => {
    for (const horizon of ["today", "week", "month"] as const) {
      for (const filters of [[], ["free"], ["near", "under25"], ["free", "near", "under25"]] as const) {
        const ctx: DiscoveryContext = { horizon, filters: [...filters] };
        expect(parse(serialiseDiscoveryContext(ctx))).toEqual(ctx);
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

  it("withContext appends the query only when there is one", () => {
    expect(withContext("/map", DEFAULT_CONTEXT)).toBe("/map");
    expect(withContext("/map", { horizon: "week", filters: ["free"] })).toBe("/map?h=week&f=free");
  });
});
