import { describe, expect, it } from "vitest";
import { mapsProviderFor, placeUrl, transitDirectionsUrl, walkingDirectionsUrl, type MapsPlace } from "./maps";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

const place: MapsPlace = { lat: 43.6547, lng: -79.4005, venue: "Kensington Market", venueAddress: "Augusta Ave", title: "Pedestrian Sunday" };

describe("mapsProviderFor", () => {
  it("is Apple Maps on Apple devices and Google Maps elsewhere", () => {
    expect(mapsProviderFor(IPHONE)).toBe("apple");
    expect(mapsProviderFor(IPAD)).toBe("apple");
    expect(mapsProviderFor(ANDROID)).toBe("google");
    expect(mapsProviderFor(WINDOWS)).toBe("google");
  });
});

describe("walkingDirectionsUrl", () => {
  it("names the destination only, in walking mode", () => {
    expect(walkingDirectionsUrl(place as { lat: number; lng: number }, "apple")).toBe(
      "https://maps.apple.com/directions?destination=43.6547,-79.4005&mode=walking",
    );
    expect(walkingDirectionsUrl(place as { lat: number; lng: number }, "google")).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=43.6547,-79.4005&travelmode=walking",
    );
    for (const provider of ["apple", "google"] as const) {
      const url = new URL(walkingDirectionsUrl({ lat: 43.6547, lng: -79.4005 }, provider));
      for (const key of ["origin", "saddr", "source", "from"]) expect(url.searchParams.has(key)).toBe(false);
    }
  });
});

describe("placeUrl", () => {
  it("uses coordinates when there are some", () => {
    expect(placeUrl(place, "apple")).toBe("https://maps.apple.com/?ll=43.6547%2C-79.4005&q=Kensington+Market");
    expect(placeUrl(place, "google")).toBe("https://www.google.com/maps/search/?api=1&query=43.6547%2C-79.4005");
  });

  it("falls back to the address, and to nothing", () => {
    const noPoint = { ...place, lat: null, lng: null };
    expect(placeUrl(noPoint, "apple")).toBe("https://maps.apple.com/?address=Augusta+Ave&q=Kensington+Market");
    expect(placeUrl(noPoint, "google")).toBe("https://www.google.com/maps/search/?api=1&query=Augusta+Ave");
    expect(placeUrl({ ...noPoint, venueAddress: null }, "apple")).toBeNull();
  });
});

describe("transitDirectionsUrl", () => {
  it("names the destination only, in transit mode", () => {
    const to = { lat: 43.6547, lng: -79.4005 };
    expect(transitDirectionsUrl(to, "apple")).toBe("https://maps.apple.com/directions?destination=43.6547,-79.4005&mode=transit");
    expect(transitDirectionsUrl(to, "google")).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=43.6547,-79.4005&travelmode=transit",
    );
    for (const provider of ["apple", "google"] as const) {
      const url = new URL(transitDirectionsUrl(to, provider));
      for (const key of ["origin", "saddr", "source", "from"]) expect(url.searchParams.has(key)).toBe(false);
    }
  });
});
