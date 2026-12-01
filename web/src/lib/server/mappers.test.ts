import { describe, expect, it } from "vitest";
import { httpsUrl, isoOrNull, numberOrNull, toFacts, toImage, toPrice, toSlot } from "./mappers";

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
