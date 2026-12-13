import { describe, expect, it } from "vitest";
import { createWeatherSource } from "./useWeather";

/** M7 review W1: the shared forecast source. Nothing waits on it; it only holds what is known. */
const body = (precipChance: number) => ({
  now: { temperatureC: 4, condition: "Snow", iconCode: 16 },
  hours: [{ at: "2026-12-01T15:00:00.000Z", temperatureC: -4, condition: "Flurries", iconCode: 16, precipChance }],
  attribution: "Data Source: Environment and Climate Change Canada",
});

describe("createWeatherSource", () => {
  it("starts empty, takes the page's forecast, and a fetched one replaces it", async () => {
    let answer: unknown = body(70);
    const source = createWeatherSource(() => Promise.resolve(answer));
    expect(source.get()).toEqual({ line: null, hours: null });
    source.prime([{ at: "2026-12-01T14:00:00.000Z", precipChance: 10, temperatureC: 1 }]);
    expect(source.get().hours?.[0]?.precipChance).toBe(10);
    await source.ensure();
    expect(source.get().line?.text).toBe("4° · Snow");
    expect(source.get().hours).toEqual([{ at: "2026-12-01T15:00:00.000Z", precipChance: 70, temperatureC: -4 }]);
    source.prime([{ at: "2026-12-01T14:00:00.000Z", precipChance: 10, temperatureC: 1 }]); // never overrides a fetched one
    expect(source.get().hours?.[0]?.precipChance).toBe(70);
    answer = body(5);
    await source.ensure(); // within 30 min: no second fetch
    expect(source.get().hours?.[0]?.precipChance).toBe(70);
  });

  it("after a failure keeps what it knew (the page's forecast) and retries on the next use", async () => {
    let calls = 0;
    let fail = true;
    const source = createWeatherSource(() => {
      calls += 1;
      return fail ? Promise.reject(new Error("HTTP 503")) : Promise.resolve(body(80));
    });
    source.prime([{ at: "2026-12-01T14:00:00.000Z", precipChance: 65, temperatureC: 2 }]);
    await source.ensure();
    expect(calls).toBe(1);
    expect(source.get()).toEqual({ line: null, hours: [{ at: "2026-12-01T14:00:00.000Z", precipChance: 65, temperatureC: 2 }] });
    fail = false;
    await source.ensure();
    expect(calls).toBe(2);
    expect(source.get().hours?.[0]?.precipChance).toBe(80);
  });

  it("refetches after 30 minutes; a body without hours keeps the last forecast", async () => {
    let t = 0;
    let answer: unknown = body(70);
    const source = createWeatherSource(() => Promise.resolve(answer), () => t);
    await source.ensure();
    answer = { error: "Weather unavailable" };
    t = 31 * 60 * 1000;
    await source.ensure();
    expect(source.get().line).toBeNull();
    expect(source.get().hours?.[0]?.precipChance).toBe(70);
  });
});
