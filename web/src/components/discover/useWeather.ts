"use client";

import { useEffect, useState } from "react";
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

/** Current Toronto conditions from GET /api/weather (ECCC). null while loading or when it fails. */
export function useWeather(): WeatherLine | null {
  const [line, setLine] = useState<WeatherLine | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/weather", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: unknown) => setLine(toLine(body)))
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return line;
}
