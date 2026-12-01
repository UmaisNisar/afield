import "server-only";
import { httpsUrl, isoOrNull, numberOrNull } from "./mappers";
import { memoize } from "./memo";

/**
 * Toronto weather from ECCC MSC GeoMet City Page Weather (keyless, commercial use allowed,
 * TECHNICAL_ARCHITECTURE §3). Verified 2026-11-30: 200 without a key, ~35 KB, ~0.1 s.
 *
 * NOTE: contracts.ts has no weather type yet; WeatherResponse lives here until the coordinator
 * moves it there.
 */

export interface WeatherHour {
  at: string;
  temperatureC: number | null;
  condition: string | null;
  /** ECCC icon code (0–48). */
  iconCode: number | null;
  /** Likelihood of precipitation, percent. */
  precipChance: number | null;
}

export interface WeatherResponse {
  /** When ECCC observed the current conditions. */
  observedAt: string | null;
  now: Omit<WeatherHour, "at" | "precipChance"> | null;
  /** The next hourly forecasts, up to 24. */
  hours: WeatherHour[];
  /** Required credit line. */
  attribution: string;
  /** https only */
  url: string | null;
  fetchedAt: string;
}

const ENDPOINT =
  "https://api.weather.gc.ca/collections/citypageweather-realtime/items?f=json&lang=en&identifier=on-143&limit=1";
const ATTRIBUTION = "Data Source: Environment and Climate Change Canada";

export class WeatherUnavailableError extends Error {
  constructor(readonly code: string) {
    super(`weather unavailable (${code})`);
    this.name = "WeatherUnavailableError";
  }
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
/** ECCC wraps localised values as {"en": ..., "fr": ...}. */
const en = (v: unknown): unknown => obj(v)?.en ?? null;
const text = (v: unknown): string | null => {
  const s = en(v);
  return typeof s === "string" && s.trim() ? s.trim().slice(0, 80) : null;
};
const icon = (v: unknown): number | null => {
  const n = numberOrNull(obj(v)?.value);
  return n !== null && Number.isInteger(n) && n >= 0 && n <= 99 ? n : null;
};
const valueOf = (v: unknown): number | null => numberOrNull(en(obj(v)?.value));

/** Parse the third-party payload defensively: anything unexpected becomes null or is skipped. */
export function parseCityPage(payload: unknown, fetchedAt: Date): WeatherResponse {
  const feature = (obj(payload)?.features as unknown[] | undefined)?.[0];
  const p = obj(obj(feature)?.properties);
  if (!p) throw new WeatherUnavailableError("SHAPE");

  const current = obj(p.currentConditions);
  const now = current
    ? { temperatureC: valueOf(current.temperature), condition: text(current.condition), iconCode: icon(current.iconCode) }
    : null;

  const hours: WeatherHour[] = [];
  const hourly = obj(p.hourlyForecastGroup)?.hourlyForecasts;
  if (Array.isArray(hourly)) {
    for (const h of hourly) {
      const hour = obj(h);
      const at = isoOrNull(hour?.timestamp);
      if (!hour || !at) continue;
      hours.push({
        at,
        temperatureC: valueOf(hour.temperature),
        condition: text(hour.condition),
        iconCode: icon(hour.iconCode),
        precipChance: valueOf(hour.lop),
      });
      if (hours.length === 24) break;
    }
  }

  return {
    observedAt: isoOrNull(en(current?.timestamp)),
    now,
    hours,
    attribution: ATTRIBUTION,
    url: httpsUrl(en(p.url)),
    fetchedAt: fetchedAt.toISOString(),
  };
}

async function fetchWeather(): Promise<WeatherResponse> {
  // Tests (e2e) switch the live ECCC call off so runs don't depend on an outside service.
  if (process.env.AFIELD_WEATHER_DISABLED === "1") throw new WeatherUnavailableError("DISABLED");
  let res: Response;
  try {
    res = await fetch(ENDPOINT, { signal: AbortSignal.timeout(5_000), cache: "no-store" });
  } catch (err) {
    throw new WeatherUnavailableError(err instanceof Error ? err.name : "FETCH");
  }
  if (!res.ok) throw new WeatherUnavailableError(`HTTP_${res.status}`);
  return parseCityPage(await res.json(), new Date());
}

export const WEATHER_TTL_MS = 30 * 60 * 1000;
const cached = memoize(() => fetchWeather(), WEATHER_TTL_MS);

export function getWeather(): Promise<WeatherResponse> {
  return cached("toronto");
}
