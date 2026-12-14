import { describe, expect, it } from "vitest";
import { httpsUrl, isoOrNull, numberOrNull, toFacts, toFeatures, toImage, toParking, toPrice, toSlot, toTransit } from "./mappers";

describe("httpsUrl", () => {
  it("passes absolute https URLs only", () => {
    expect(httpsUrl("https://www.toronto.ca/x?a=1")).toBe("https://www.toronto.ca/x?a=1");
    for (const bad of ["http://www.toronto.ca", "javascript:alert(1)", "//evil.test", "/relative", "ftp://x", "", null, 5, `https://x.ca/${"a".repeat(2100)}`]) {
      expect(httpsUrl(bad)).toBeNull();
    }
  });
});

describe("value helpers", () => {
  it("turns Dates and ISO strings into UTC ISO", () => {
    expect(isoOrNull(new Date("2026-12-05T19:00:00-05:00"))).toBe("2026-12-06T00:00:00.000Z");
    expect(isoOrNull("2026-12-06T00:00:00Z")).toBe("2026-12-06T00:00:00.000Z");
    expect(isoOrNull(null)).toBeNull();
    expect(isoOrNull("soon")).toBeNull();
  });

  it("parses numeric strings", () => {
    expect(numberOrNull("12.50")).toBe(12.5);
    expect(numberOrNull("")).toBeNull();
    expect(numberOrNull("NaN")).toBeNull();
    expect(numberOrNull(null)).toBeNull();
  });

  it("builds slots, null end meaning no stated end", () => {
    expect(toSlot("2026-12-06T00:00:00Z", null, false)).toEqual({ start: "2026-12-06T00:00:00.000Z", end: null, allDay: false });
    expect(toSlot("2026-12-06T05:00:00Z", "2026-12-07T05:00:00Z", true)?.allDay).toBe(true);
    expect(toSlot(null, null, false)).toBeNull();
  });
});

describe("toPrice", () => {
  it("keeps unknown unknown, with no currency", () => {
    expect(toPrice("unknown", null, null, "CAD")).toEqual({ status: "unknown", min: null, max: null, currency: null });
  });

  it("treats an unrecognised status as unknown, never free", () => {
    expect(toPrice("gratis", null, null, "CAD").status).toBe("unknown");
    expect(toPrice(null, null, null, null).status).toBe("unknown");
  });

  it("carries amounts and currency when the source gave them", () => {
    expect(toPrice("paid", "25.00", "40.00", "CAD")).toEqual({ status: "paid", min: 25, max: 40, currency: "CAD" });
    expect(toPrice("free", "0", null, "CAD")).toEqual({ status: "free", min: 0, max: null, currency: "CAD" });
  });
});

describe("toFacts", () => {
  it("shows source and venue provenance only", () => {
    const facts = toFacts({
      age: { v: "19+", p: "source" },
      accessibility: { v: ["accessible_event"], p: "venue" },
      booking: { v: "required", p: "ai:2026-12" },
      setting: { v: "indoor", p: "rule:venue-kind" },
      language: { v: ["English"], p: "source" },
      solo_friendly: { v: true, p: "source" },
    });
    expect(facts).toEqual({ age: "19+", accessibility: ["accessible_event"], languages: ["English"] });
  });

  it("maps setting and drops values of the wrong shape", () => {
    expect(toFacts({ setting: { v: "outdoor", p: "venue" } })).toEqual({ setting: "outdoor" });
    expect(toFacts({ setting: { v: "rooftop", p: "venue" }, age: { v: 19, p: "source" }, booking: { v: "", p: "source" } })).toEqual({});
    expect(toFacts({ age: { v: "19+" } })).toEqual({});
    expect(toFacts(null)).toEqual({});
    expect(toFacts([1, 2])).toEqual({});
  });

  it("big-events D4: featured only as boolean true with source provenance", () => {
    expect(toFacts({ featured: { v: true, p: "source" } })).toEqual({ featured: true });
    // The explanation names the City's calendar, so a venue's own "featured" is not this fact.
    expect(toFacts({ featured: { v: true, p: "venue" } })).toEqual({});
    for (const v of [false, "true", "Yes", 1, null]) expect(toFacts({ featured: { v, p: "source" } }), String(v)).toEqual({});
    expect(toFacts({ featured: { v: true, p: "ai:gemini-2.5-flash-lite@2026-12" } })).toEqual({});
    expect(toFacts({ featured: { v: true, p: "rule:x" } })).toEqual({});
    expect(toFacts({ featured: { v: true } })).toEqual({});
    expect(toFacts({ age: { v: "19+", p: "source" } })).toEqual({ age: "19+" });
  });
});

describe("M7: facts vs ranking features (hard rule 5)", () => {
  const AI = "ai:gemini-2.5-flash-lite@2026-12";
  const enriched = {
    age: { v: "19+", p: "source" },
    topics: { v: ["live-music", "social-meetups"], p: AI },
    setting: { v: "outdoor", p: AI },
    social: { v: "social", p: AI },
  };

  it("an AI label is a feature, never a fact", () => {
    expect(toFacts(enriched)).toEqual({ age: "19+" });
    expect(toFeatures(enriched)).toEqual({ topics: ["live-music", "social-meetups"], setting: "outdoor", social: "social" });
  });

  it("a source or venue setting is both a fact and the feature; a rule: one only a feature", () => {
    const venue = { setting: { v: "indoor", p: "venue" } };
    expect(toFacts(venue)).toEqual({ setting: "indoor" });
    expect(toFeatures(venue)).toEqual({ setting: "indoor" });
    const rule = { setting: { v: "indoor", p: "rule:venue-kind" } };
    expect(toFacts(rule)).toEqual({});
    expect(toFeatures(rule)).toEqual({ setting: "indoor" });
  });

  it("is strict: unknown provenance, enums or topics drop the key; nothing known = no features at all", () => {
    expect(toFeatures({ setting: { v: "indoor" } })).toBeUndefined();
    expect(toFeatures({ setting: { v: "indoor", p: "guess" } })).toBeUndefined();
    expect(toFeatures({ setting: { v: "indoor", p: "ai:" } })).toBeUndefined();
    expect(toFeatures({ setting: { v: "rooftop", p: AI }, social: { v: "high", p: AI } })).toBeUndefined();
    expect(toFeatures({ topics: { v: ["religion"], p: AI } })).toBeUndefined();
    expect(toFeatures({ topics: { v: [], p: AI } })).toBeUndefined();
    expect(toFeatures({ topics: { v: ["film", "theatre", "comedy", "dance-performance"], p: AI } })).toBeUndefined();
    expect(toFeatures({ topics: { v: ["film", "film"], p: AI } })).toBeUndefined();
    expect(toFeatures({ topics: { v: "film", p: AI } })).toBeUndefined();
    expect(toFeatures({ topics: { v: ["film"], p: AI }, social: { v: "loud", p: AI } })).toEqual({ topics: ["film"] });
    expect(toFeatures(null)).toBeUndefined();
    expect(toFeatures([1])).toBeUndefined();
    expect(toFeatures({ booking: { v: "required", p: "source" } })).toBeUndefined();
  });
});

describe("toImage", () => {
  const ok = { url: "https://s1.ticketm.net/a.jpg", width: 1024, height: 576, dominant: "#1A2B3C", credit: " Photo: X ", status: "ok" };

  it("maps an ok https image", () => {
    expect(toImage(ok, "Show")).toEqual({
      kind: "event", url: "https://s1.ticketm.net/a.jpg", width: 1024, height: 576, color: "#1a2b3c", alt: "Show", credit: "Photo: X",
    });
  });

  it("rejects non-https, non-ok and malformed images", () => {
    expect(toImage({ ...ok, url: "http://s1.ticketm.net/a.jpg" }, null)).toBeNull();
    expect(toImage({ ...ok, status: "pending" }, null)).toBeNull();
    expect(toImage(null, null)).toBeNull();
    expect(toImage({ ...ok, width: -1, height: "x", dominant: "red" }, null)).toMatchObject({ width: null, height: null, color: null });
  });
});

describe("toTransit", () => {
  const stop = (over: Record<string, unknown> = {}) => ({
    name: "Bathurst", mode: "subway", routes: ["Line 2 Bloor-Danforth"], metres: 412, lat: 43.666, lng: -79.411, ...over,
  });

  it("maps the view's JSON, rapid first, then nearest", () => {
    const car = stop({ name: "Spadina Ave at College St", mode: "streetcar", routes: ["510 Spadina"], metres: 90 });
    expect(toTransit([car, stop()])).toEqual([
      { name: "Bathurst", mode: "subway", routes: ["Line 2 Bloor-Danforth"], metres: 412, lat: 43.666, lng: -79.411 },
      { name: "Spadina Ave at College St", mode: "streetcar", routes: ["510 Spadina"], metres: 90, lat: 43.666, lng: -79.411 },
    ]);
  });

  it("drops unknown modes and out-of-range or malformed values, and keeps at most 2", () => {
    const rows = [
      stop({ mode: "go" }), stop({ mode: "bus" }), stop({ mode: null }),
      stop({ metres: -1 }), stop({ metres: 5001 }), stop({ metres: 12.5 }), stop({ metres: "far" }),
      stop({ lat: 91 }), stop({ lng: null }), stop({ name: "  " }), stop({ name: 7 }), null, "x", [],
    ];
    // Every entry rejected proves nothing about what is nearby: unknown, not "none".
    expect(toTransit(rows)).toBeNull();
    expect(toTransit([stop({ mode: "go" }), stop()])).toHaveLength(1);
    expect(toTransit([stop({ metres: 0 }), stop({ metres: "5000" })])!.map((s) => s.metres)).toEqual([0, 5000]);
    expect(toTransit([stop({ mode: "lrt" }), stop(), stop({ mode: "streetcar" })])).toHaveLength(2);
  });

  it("keeps only string routes", () => {
    expect(toTransit([stop({ routes: ["510 Spadina", 5, "", null] })])![0]?.routes).toEqual(["510 Spadina"]);
    expect(toTransit([stop({ routes: "Line 1" })])![0]?.routes).toEqual([]);
  });

  it("is null (not known) for a missing column, SQL NULL or a non-array; [] only for a real empty list", () => {
    for (const v of [undefined, null, {}, "[]", 3]) expect(toTransit(v)).toBeNull();
    expect(toTransit([])).toEqual([]);
  });
});

describe("toParking", () => {
  const lot = (over: Record<string, unknown> = {}) => ({
    name: "20 Charles St E", number: "CP1", kind: "garage", capacity: 646, peak_pct: 16, period: "2026 Q3",
    rate: "$2.50 / Half Hour", rate_as_of: "2019", metres: 140, lat: 43.669, lng: -79.385, ...over,
  });

  it("maps snake_case to the contract", () => {
    expect(toParking([lot()])).toEqual([
      {
        name: "20 Charles St E", number: "CP1", kind: "garage", capacity: 646, peakPct: 16, period: "2026 Q3",
        rate: "$2.50 / Half Hour", rateAsOf: "2019", metres: 140, lat: 43.669, lng: -79.385,
      },
    ]);
  });

  it("drops lots with an unknown kind or a bad distance or point, nearest first, at most 3", () => {
    expect(toParking([lot({ kind: "on_street" }), lot({ kind: "valet" }), lot({ metres: 5001 }), lot({ lat: "x" })])).toBeNull();
    expect(toParking([lot({ kind: "on_street" }), lot()])).toHaveLength(1);
    const four = [lot({ metres: 400 }), lot({ metres: 10, kind: "surface" }), lot({ metres: 300 }), lot({ metres: 20 })];
    expect(toParking(four)!.map((l) => l.metres)).toEqual([10, 20, 300]);
  });

  it("drops only the fact that is out of range", () => {
    const [l] = toParking([lot({ capacity: -5, peak_pct: 101, period: "Q3", rate: 2.5, rate_as_of: "old" })])!;
    expect(l).toEqual(expect.objectContaining({ capacity: null, peakPct: null, period: null, rate: null, rateAsOf: null }));
    expect(toParking([lot({ capacity: 0, peak_pct: 0 })])![0]).toEqual(expect.objectContaining({ capacity: 0, peakPct: 0 }));
    expect(toParking([lot({ peak_pct: 16.5 })])![0]?.peakPct).toBeNull();
  });

  it("never carries a live-availability field; null when not known, [] only for a real empty list", () => {
    const [l] = toParking([lot({ free_spaces: 12, available: 3 })])!;
    expect(Object.keys(l!).sort()).toEqual(
      ["capacity", "kind", "lat", "lng", "metres", "name", "number", "peakPct", "period", "rate", "rateAsOf"].sort(),
    );
    for (const v of [undefined, null, {}, "x"]) expect(toParking(v)).toBeNull();
    expect(toParking([])).toEqual([]);
  });
});
