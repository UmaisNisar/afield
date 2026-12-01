import { describe, expect, it } from "vitest";
import { parseCityPage, WeatherUnavailableError } from "@/lib/server/weather";

const en = <T,>(v: T) => ({ en: v, fr: v });
// Trimmed from a real api.weather.gc.ca citypageweather-realtime response (on-143, 2026-11-30).
const payload = {
  type: "FeatureCollection",
  features: [{
    type: "Feature",
    properties: {
      identifier: "on-143",
      url: en("https://weather.gc.ca/en/location/index.html?coords=43.65,-79.38"),
      currentConditions: {
        iconCode: { format: "gif", value: 2, url: "https://weather.gc.ca/weathericons/02.gif" },
        timestamp: en("2026-11-30T14:00:00Z"),
        condition: en("Partly Cloudy"),
        temperature: { units: en("C"), value: en(4.8) },
      },
      hourlyForecastGroup: {
        hourlyForecasts: [
          { condition: en("Chance of showers"), temperature: { value: en(7) }, iconCode: { value: 12 },
            lop: { units: en("%"), value: en(30) }, timestamp: "2026-11-30T15:00:00Z" },
          { condition: en(""), temperature: { value: en("x") }, iconCode: { value: 999 }, timestamp: "2026-11-30T16:00:00Z" },
          { condition: en("Clear"), timestamp: "not a time" },
        ],
      },
    },
  }],
};

describe("parseCityPage", () => {
  const fetchedAt = new Date("2026-11-30T15:05:00Z");

  it("maps current conditions and hourly forecasts", () => {
    const w = parseCityPage(payload, fetchedAt);
    expect(w.observedAt).toBe("2026-11-30T14:00:00.000Z");
    expect(w.now).toEqual({ temperatureC: 4.8, condition: "Partly Cloudy", iconCode: 2 });
    expect(w.hours[0]).toEqual({ at: "2026-11-30T15:00:00.000Z", temperatureC: 7, condition: "Chance of showers", iconCode: 12, precipChance: 30 });
    expect(w.attribution).toMatch(/Environment and Climate Change Canada/);
    expect(w.url).toMatch(/^https:\/\/weather\.gc\.ca\//);
    expect(w.fetchedAt).toBe("2026-11-30T15:05:00.000Z");
  });

  it("nulls bad values and skips hours without a valid time", () => {
    const w = parseCityPage(payload, fetchedAt);
    expect(w.hours).toHaveLength(2);
    expect(w.hours[1]).toEqual({ at: "2026-11-30T16:00:00.000Z", temperatureC: null, condition: null, iconCode: null, precipChance: null });
  });

  it("throws WeatherUnavailableError on an unexpected shape", () => {
    expect(() => parseCityPage({ features: [] }, fetchedAt)).toThrow(WeatherUnavailableError);
    expect(() => parseCityPage("<html>", fetchedAt)).toThrow(WeatherUnavailableError);
  });
});
