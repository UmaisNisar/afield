import { describe, expect, it } from "vitest";
import {
  DOWNTOWN,
  coarsen,
  haversineM,
  isOutsideToronto,
  isValidLatLng,
  walkEstimate,
  walkMinutes,
  type LatLng,
} from "./distance";

/** A point `metres` due north of `from` (1° of latitude ≈ 111.195 km on this sphere). */
const north = (from: LatLng, metres: number): LatLng => ({ lat: from.lat + metres / 111_195, lng: from.lng });

describe("haversineM", () => {
  it("is zero for the same point and symmetric", () => {
    const a = { lat: 43.6547, lng: -79.4005 };
    expect(haversineM(a, a)).toBe(0);
    expect(haversineM(a, DOWNTOWN)).toBeCloseTo(haversineM(DOWNTOWN, a), 6);
  });

  it("matches known Toronto distances", () => {
    // Union Station → Bloor-Yonge station: about 3.0 km straight line.
    expect(haversineM(DOWNTOWN, { lat: 43.6709, lng: -79.3857 })).toBeGreaterThan(2_800);
    expect(haversineM(DOWNTOWN, { lat: 43.6709, lng: -79.3857 })).toBeLessThan(3_000);
    expect(haversineM(DOWNTOWN, north(DOWNTOWN, 1_000))).toBeCloseTo(1_000, 0);
  });
});

describe("walk estimate", () => {
  it("is round(metres × 1.3 / 80) minutes, never below 1", () => {
    expect(walkMinutes(DOWNTOWN, DOWNTOWN)).toBe(1);
    expect(walkMinutes(DOWNTOWN, north(DOWNTOWN, 615))).toBe(10); // 615 × 1.3 / 80 = 9.99
    expect(walkMinutes(DOWNTOWN, north(DOWNTOWN, 1_000))).toBe(16); // 16.25
    expect(walkMinutes(DOWNTOWN, north(DOWNTOWN, 1_046))).toBe(17); // 16.997
  });

  it("labels minutes with ≈ up to 45 min, then kilometres", () => {
    expect(walkEstimate(DOWNTOWN, north(DOWNTOWN, 615)).label).toBe("≈ 10 min walk");
    const at45 = walkEstimate(DOWNTOWN, north(DOWNTOWN, 2_769)); // 44.996
    expect(at45.minutes).toBe(45);
    expect(at45.label).toBe("≈ 45 min walk");
    const at46 = walkEstimate(DOWNTOWN, north(DOWNTOWN, 2_800));
    expect(at46.minutes).toBe(46);
    expect(at46.label).toBe("≈ 2.8 km");
    expect(walkEstimate(DOWNTOWN, north(DOWNTOWN, 12_400)).label).toBe("≈ 12 km");
    for (const m of [10, 615, 2_800, 12_400]) expect(walkEstimate(DOWNTOWN, north(DOWNTOWN, m)).label.startsWith("≈ ")).toBe(true);
  });
});

describe("coarsen", () => {
  it("rounds to 3 decimals (~110 m)", () => {
    expect(coarsen({ lat: 43.6547891, lng: -79.4005123 })).toEqual({ lat: 43.655, lng: -79.401 });
    expect(coarsen({ lat: 43.6544999, lng: -79.4004999 })).toEqual({ lat: 43.654, lng: -79.4 });
  });
});

describe("isOutsideToronto", () => {
  it("is true only beyond 30 km of Union Station", () => {
    expect(isOutsideToronto(DOWNTOWN)).toBe(false);
    expect(isOutsideToronto(north(DOWNTOWN, 29_900))).toBe(false);
    expect(isOutsideToronto(north(DOWNTOWN, 30_100))).toBe(true);
    expect(isOutsideToronto({ lat: 43.2557, lng: -79.8711 })).toBe(true); // Hamilton
    expect(isOutsideToronto({ lat: 43.7764, lng: -79.2318 })).toBe(false); // Scarborough Town Centre
  });
});

describe("isValidLatLng", () => {
  it("accepts finite coordinates in range and rejects the rest", () => {
    expect(isValidLatLng({ lat: 43.6, lng: -79.4 })).toBe(true);
    expect(isValidLatLng({ lat: 91, lng: 0 })).toBe(false);
    expect(isValidLatLng({ lat: 0, lng: -181 })).toBe(false);
    expect(isValidLatLng({ lat: Number.NaN, lng: 0 })).toBe(false);
    expect(isValidLatLng({ lat: "43", lng: 0 })).toBe(false);
    expect(isValidLatLng(null)).toBe(false);
  });
});
