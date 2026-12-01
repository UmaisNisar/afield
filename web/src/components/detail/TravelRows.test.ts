import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ParkingLot, TransitStop } from "@/lib/contracts";
import { TravelRows } from "./TravelRows";

const stop: TransitStop = { name: "Bathurst", mode: "subway", routes: ["Line 2 Bloor-Danforth"], metres: 412, lat: 43.666, lng: -79.411 };
const lot: ParkingLot = {
  name: "20 Charles St E", number: "CP1", kind: "garage", capacity: 646, peakPct: 16, period: "2026 Q3",
  rate: "$2.50 / Half Hour", rateAsOf: "2019", metres: 140, lat: 43.669, lng: -79.385,
};
const html = (transit: TransitStop[] | null, parking: ParkingLot[] | null) =>
  renderToStaticMarkup(createElement(TravelRows, { transit, parking, estimateTagUsed: false }));

describe("TravelRows: unknown is never shown as none", () => {
  it("null hides that group and its none-state; [] says none", () => {
    const parkingUnknown = html([], null);
    expect(parkingUnknown).toContain("No subway or LRT station");
    expect(parkingUnknown).not.toContain("Parking");
    expect(parkingUnknown).not.toContain("No Green P");
    expect(parkingUnknown).toContain("Transit: TTC GTFS. Open Government Licence");

    const transitUnknown = html(null, [lot]);
    expect(transitUnknown).not.toContain("Transit<");
    expect(transitUnknown).not.toContain("No subway");
    expect(transitUnknown).toContain("Green P · 20 Charles St E");
    expect(transitUnknown).not.toContain("TTC GTFS");

    expect(html(null, null)).toBe("");
    expect(html([stop], [])).toContain("No Green P lot listed within 600 m");
  });
});
