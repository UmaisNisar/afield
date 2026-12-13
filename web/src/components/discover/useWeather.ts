"use client";

import { useEffect, useSyncExternalStore } from "react";
import { toHours, type WeatherHour } from "@/lib/ranking";
import type { WeatherResponse } from "@/lib/server/weather";

export const WEATHER_CREDIT = "Data Source: Environment and Climate Change Canada";

export interface WeatherLine {
  /** "4° · Light snow" */
  text: string;
  attribution: string;
}

function toLine(body: unknown): WeatherLine | null {
  const w = body as Partial<WeatherResponse> | null;
  const now = w?.now;
  if (!now || typeof now.temperatureC !== "number" || !Number.isFinite(now.temperatureC)) return null;
  const temp = `${Math.round(now.temperatureC)}°`;
  const condition = typeof now.condition === "string" && now.condition.trim() ? now.condition.trim() : null;
  return {
    text: condition ? `${temp} · ${condition}` : temp,
    attribution: typeof w.attribution === "string" && w.attribution ? w.attribution : WEATHER_CREDIT,
  };
}

export interface WeatherSnapshot {
  line: WeatherLine | null;
  /** M7: the hourly forecast for weather_fit; null = none known yet (weather_fit is then 0). */
  hours: WeatherHour[] | null;
}

const EMPTY: WeatherSnapshot = { line: null, hours: null };
const REFRESH_MS = 30 * 60 * 1000;

/**
 * One GET /api/weather per page for every screen that needs it (Discover's line, the forecast for
 * weather_fit in later ranks and in Surprise), refetched on the next use after 30 min; a failure is
 * retried on the next use and keeps what was known. Nothing ever waits on it: ranking takes whatever
 * forecast is known at that moment (the page's own, `prime`d from the server render, or this one).
 * Exported for tests with an injected fetcher and clock.
 */
export function createWeatherSource(fetchBody: () => Promise<unknown>, clock: () => number = Date.now) {
  let state = EMPTY;
  let fetchedAt = -Infinity;
  const listeners = new Set<() => void>();
  const set = (next: WeatherSnapshot) => {
    state = next;
    for (const l of listeners) l();
  };
  return {
    get: (): WeatherSnapshot => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** The forecast the server rendered with the page, until a fetched one replaces it. */
    prime(hours: readonly WeatherHour[] | null): void {
      if (!state.hours && hours && hours.length > 0) set({ ...state, hours: [...hours] });
    },
    /** Starts a fetch unless one ran in the last 30 min. Resolves when it has settled. */
    ensure(): Promise<void> {
      if (clock() - fetchedAt < REFRESH_MS) return Promise.resolve();
      fetchedAt = clock();
      return fetchBody().then(
        (body) => set({ line: toLine(body), hours: toHours(body) ?? state.hours }),
        () => {
          fetchedAt = -Infinity; // retried on the next screen that asks, as before M7
        },
      );
    },
  };
}

const source = createWeatherSource(() =>
  fetch("/api/weather").then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<unknown>;
  }),
);

function useWeatherSnapshot(): WeatherSnapshot {
  useEffect(() => {
    source.ensure().catch(() => {});
  }, []);
  return useSyncExternalStore(source.subscribe, source.get, () => EMPTY);
}

/** Current Toronto conditions from GET /api/weather (ECCC). null while loading or when it fails. */
export function useWeather(): WeatherLine | null {
  return useWeatherSnapshot().line;
}

/** M7: the forecast known right now (never waited for); null when none is. */
export function useWeatherForecast(): WeatherHour[] | null {
  return useWeatherSnapshot().hours;
}

/** M7: hand the page's server-rendered forecast to the shared source (Surprise reads it too). */
export function primeForecast(hours: readonly WeatherHour[] | null): void {
  source.prime(hours);
}
