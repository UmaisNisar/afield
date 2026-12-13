import type { Setting, Slot } from "@/lib/contracts";
import { torontoWallTime } from "@/lib/time/horizon";
import { torontoParts } from "@/lib/time/toronto";
import { rankingConfig } from "./config";
import type { BadWeather, WeatherHour } from "./types";

/**
 * M7 weather_fit (RECOMMENDATION_ENGINE §4). Pure. The forecast is the hourly ECCC one the app already
 * fetches for the weather line (GET /api/weather; the Discover page also ships it with the HTML). An
 * instant outside its hours has no forecast and so no weather_fit (never a guess). Nothing is ever
 * hidden because of weather: this only moves scores.
 */

const HOUR_MS = 60 * 60 * 1000;
const W = rankingConfig.weather;

/** Hour start (epoch ms) → why that hour is bad, or null when it isn't. */
export type WeatherOutlook = ReadonlyMap<number, BadWeather | null>;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const num = (v: unknown, min: number, max: number): number | null => (finite(v) && v >= min && v <= max ? v : null);
const floorHour = (ms: number) => Math.floor(ms / HOUR_MS) * HOUR_MS;

/**
 * The forecast hours of a GET /api/weather body (WeatherResponse), validated: at most 24, a readable
 * time each, precipitation 0–100 %, temperature −80…60 °C (else null). null = no usable forecast.
 */
export function toHours(body: unknown): WeatherHour[] | null {
  const hours = body && typeof body === "object" ? (body as { hours?: unknown }).hours : undefined;
  if (!Array.isArray(hours)) return null;
  const out: WeatherHour[] = [];
  for (const h of hours.slice(0, 24)) {
    const at = h && typeof h === "object" ? (h as { at?: unknown }).at : undefined;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    const { precipChance, temperatureC } = h as Partial<WeatherHour>;
    out.push({ at, precipChance: num(precipChance, 0, 100), temperatureC: num(temperatureC, -80, 60) });
  }
  return out.length > 0 ? out : null;
}

/**
 * What makes one forecast hour bad. ECCC's likelihood of precipitation covers every kind (rain,
 * snow, flurries), so it is "precipitation", never "rain". Precipitation first, then cold, then heat.
 */
export function badWeather(hour: Pick<WeatherHour, "precipChance" | "temperatureC">): BadWeather | null {
  if (finite(hour.precipChance) && hour.precipChance >= W.rainFromPct) return "precipitation";
  if (finite(hour.temperatureC) && hour.temperatureC < W.coldBelowC) return "cold";
  if (finite(hour.temperatureC) && hour.temperatureC > W.heatAboveC) return "heat";
  return null;
}

/** Index the forecast by hour once per ranking. Hours with an unreadable time are skipped. */
export function weatherOutlook(hours: readonly WeatherHour[] | null | undefined): WeatherOutlook | null {
  if (!hours || hours.length === 0) return null;
  const out = new Map<number, BadWeather | null>();
  for (const h of hours) {
    const ms = Date.parse(h.at);
    if (Number.isFinite(ms)) out.set(floorHour(ms), badWeather(h));
  }
  return out.size > 0 ? out : null;
}

/**
 * The hours that stand for a slot: all-day → 12:00 and 15:00 Toronto on its day, or today's for
 * an all-day slot already on (those not yet past; now, when both are); otherwise each hour from the start (or now, if on now) up to
 * min(end, start + 3 h), at least one.
 */
export function representativeHours(slot: Slot, nowMs: number): number[] {
  const start = Date.parse(slot.start);
  const nowHour = floorHour(nowMs);
  if (slot.allDay) {
    const p = torontoParts(new Date(Math.max(start, nowMs)));
    const ahead = W.allDayHours.map((h) => torontoWallTime(p.year, p.month, p.day, h).getTime()).filter((t) => t >= nowHour);
    return ahead.length > 0 ? ahead : [nowMs];
  }
  const from = Math.max(start, nowMs);
  const capped = start + W.slotHours * HOUR_MS;
  const to = Math.min(slot.end !== null ? Date.parse(slot.end) : capped, capped);
  const out = [from];
  for (let t = floorHour(from) + HOUR_MS; t < to; t += HOUR_MS) out.push(t);
  return out;
}

/**
 * The forecast for a slot: bad when more than half of its representative hours the forecast covers
 * are bad (the reason: the most common one, ties in precipitation, cold, heat order), null when
 * not, undefined when the forecast covers none of them.
 */
export function slotWeather(outlook: WeatherOutlook | null, slot: Slot, nowMs: number): BadWeather | null | undefined {
  if (!outlook) return undefined;
  let covered = 0;
  const counts: Record<BadWeather, number> = { precipitation: 0, cold: 0, heat: 0 };
  for (const t of representativeHours(slot, nowMs)) {
    const v = outlook.get(floorHour(t));
    if (v === undefined) continue;
    covered += 1;
    if (v) counts[v] += 1;
  }
  if (covered === 0) return undefined;
  const badHours = counts.precipitation + counts.cold + counts.heat;
  if (badHours * 2 <= covered) return null;
  return (["precipitation", "cold", "heat"] as const).reduce((a, b) => (counts[b] > counts[a] ? b : a));
}

/** Outdoor −0.6 and indoor +0.2 in bad weather; mixed, unknown setting or fine weather 0. */
export function weatherFit(setting: Setting | undefined, bad: BadWeather | null | undefined): number {
  if (!bad || !setting) return 0;
  return W[setting];
}
