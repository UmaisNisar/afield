import { describe, expect, it } from "vitest";
import type { ParkingLot, TransitStop } from "@/lib/contracts";
import { lotFacts, lotLabel, peakLine, rateLine, rateText, stopLabel, venueWalk } from "./travel";

const subway: TransitStop = { name: "Bathurst", mode: "subway", routes: ["Line 2 Bloor-Danforth"], metres: 412, lat: 43.666, lng: -79.411 };
const lot: ParkingLot = {
  name: "20 Charles St E", number: "CP1", kind: "garage", capacity: 646, peakPct: 16, period: "2026 Q3",
  rate: "$2.50 / Half Hour", rateAsOf: "2019", metres: 140, lat: 43.669, lng: -79.385,
};

describe("transit wording", () => {
  it("names stations and streetcar stops with their lines", () => {
    expect(stopLabel(subway)).toBe("Bathurst station · Line 2 Bloor-Danforth");
    expect(stopLabel({ ...subway, name: "Union Station" })).toBe("Union Station · Line 2 Bloor-Danforth");
    expect(stopLabel({ ...subway, mode: "lrt", name: "Eglinton", routes: [] })).toBe("Eglinton station");
    const car: TransitStop = { ...subway, mode: "streetcar", name: "Spadina Ave at College St", routes: ["510 Spadina"] };
    expect(stopLabel(car)).toBe("Spadina Ave at College St · 510 Spadina streetcar");
    expect(stopLabel({ ...car, routes: ["506 Carlton", "510 Spadina"] })).toBe("Spadina Ave at College St · 506 Carlton, 510 Spadina streetcars");
    expect(stopLabel({ ...car, routes: ["510 Spadina streetcar"] })).toBe("Spadina Ave at College St · 510 Spadina streetcar");
    expect(stopLabel({ ...car, routes: [] })).toBe("Spadina Ave at College St · streetcar stop");
  });

  it("walks use the M4 formula from straight-line metres, venue-based", () => {
    expect(venueWalk(412)).toBe("7 min walk from the venue"); // 412 × 1.3 / 80 = 6.7
    expect(venueWalk(0)).toBe("1 min walk from the venue");
    expect(venueWalk(2000)).toBe("33 min walk from the venue");
  });
});

describe("parking wording", () => {
  it("states name, kind and capacity", () => {
    expect(lotLabel(lot)).toBe("Green P · 20 Charles St E");
    expect(lotFacts(lot)).toBe("Garage · 646 spaces");
    expect(lotFacts({ ...lot, kind: "surface", capacity: 1250 })).toBe("Surface lot · 1,250 spaces");
    expect(lotFacts({ ...lot, capacity: null })).toBe("Garage");
  });

  it("words occupancy as an average for its quarter", () => {
    expect(peakLine(lot)).toBe("Usually ~16 % full at peak (2026 Q3 average)");
    expect(peakLine({ ...lot, period: null })).toBe("Usually ~16 % full at peak (recent average)");
    expect(peakLine({ ...lot, peakPct: null })).toBeNull();
  });

  it("converts the 2019 rate, falls back to the text as given, and omits a missing one", () => {
    expect(rateText("$2.50 / Half Hour")).toBe("$2.50 / 30 min");
    expect(rateText("$3.00/half hour")).toBe("$3.00 / 30 min");
    expect(rateText("$4 / Hour")).toBe("$4 / hour");
    expect(rateText("Flat rate after 6pm $7")).toBe("Flat rate after 6pm $7");
    expect(rateText("$2.50 / Quarter Moon")).toBe("$2.50 / Quarter Moon");
    expect(rateLine(lot)).toBe("$2.50 / 30 min · 2019 rate, check signage");
    expect(rateLine({ ...lot, rateAsOf: null })).toBe("$2.50 / 30 min · old rate, check signage");
    expect(rateLine({ ...lot, rate: null })).toBeNull();
  });
});
