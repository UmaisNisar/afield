import type { Candidate, Horizon, Slot } from "@/lib/contracts";
import { DAY_BOUNDARY_HOUR, effectiveEnd } from "@/lib/time/horizon";
import { torontoParts, type TorontoParts } from "@/lib/time/toronto";
import { DOWNTOWN, haversineM, walkMinutes, type LatLng } from "@/lib/geo/distance";
import { rankingConfig } from "./config";
import { priceBand, timeBucket } from "./profile";
import type { BadWeather, ScoreTerm, SignalSummary } from "./types";
import { slotWeather, weatherFit, type WeatherOutlook } from "./weather";

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const W = rankingConfig.score.weights;

/** The slot a placement is about: the first one in the window that hasn't ended. null = nothing left. */
export function nextSlot(candidate: Candidate, now: Date, windowEnd: number): Slot | null {
  const nowMs = now.getTime();
  for (const slot of candidate.slots) {
    if (effectiveEnd(slot) > nowMs && Date.parse(slot.start) < windowEnd) return slot;
  }
  return null;
}

/** Personalisation confidence c = min(1, evidence / 25). */
export function confidence(signals: SignalSummary, personalisation: boolean): number {
  if (!personalisation) return 0;
  return Math.min(1, signals.evidence / rankingConfig.score.evidenceForFullConfidence);
}

/** Runs, all-day slots and long open slots (a market open 10–9): on now means you can still drop in. */
const isRunLike = (candidate: Candidate, slot: Slot) =>
  candidate.kind === "run" ||
  slot.allDay ||
  (slot.end !== null && Date.parse(slot.end) - Date.parse(slot.start) >= rankingConfig.timing.today.dropInMinHours * 60 * MIN_MS);

function timingToday(candidate: Candidate, slot: Slot, now: Date): number {
  const t = rankingConfig.timing.today;
  const nowMs = now.getTime();
  const start = Date.parse(slot.start);
  if (start > nowMs) {
    // An all-day slot that hasn't begun opens at midnight: not a start time to peak on.
    if (slot.allDay) return t.allDayNotYetValue;
    const inMin = (start - nowMs) / MIN_MS;
    if (inMin < t.peakFromMin) return t.soonValue;
    if (inMin <= t.peakToMin) return 1;
    const late = Math.min(1, (inMin - t.peakToMin) / t.lateDecayMin);
    return 1 - late * (1 - t.lateFloor);
  }
  const leftMin = (effectiveEnd(slot) - nowMs) / MIN_MS;
  const startedMin = (nowMs - start) / MIN_MS;
  if (isRunLike(candidate, slot)) return leftMin >= t.onNowMinLeftMin ? t.runOnNowValue : t.runEndingValue;
  if (startedMin > t.onNowGraceMin) return t.startedLongAgo;
  return leftMin >= t.onNowMinLeftMin ? t.onNowValue : t.onNowEndingValue;
}

/** torontoParts is an Intl call (~3 µs); many events share start times, so memoise by instant. */
const partsCache = new Map<number, TorontoParts>();
function cachedParts(ms: number): TorontoParts {
  let p = partsCache.get(ms);
  if (!p) {
    if (partsCache.size > 4096) partsCache.clear();
    p = torontoParts(new Date(ms));
    partsCache.set(ms, p);
  }
  return p;
}

function timingWeek(candidate: Candidate, slot: Slot, now: Date): number {
  const t = rankingConfig.timing.week;
  const p = cachedParts(Math.max(Date.parse(slot.start), now.getTime()));
  // The going-out day: 01:00 Sunday belongs to Saturday night.
  const dayOf = p.hour < DAY_BOUNDARY_HOUR ? (p.weekday + 6) % 7 : p.weekday;
  const evening = !slot.allDay && (p.hour >= t.eveningFromHour || p.hour < DAY_BOUNDARY_HOUR);
  const weekend = dayOf === 6 || dayOf === 0 || (dayOf === 5 && evening);
  let v = t.base;
  if (evening) v += t.evening;
  if (weekend) v += t.weekend;
  if (candidate.facts.booking === "required") v += t.booking;
  return Math.min(1, v);
}

function timingMonth(candidate: Candidate): number {
  const t = rankingConfig.timing.month;
  return t.base + (candidate.kind === "single" && candidate.slotCount === 1 ? t.oneOff : 0);
}

/** timing(h), RECOMMENDATION_ENGINE §4. Roughly −0.5…1. */
export function timingScore(candidate: Candidate, slot: Slot, horizon: Horizon, now: Date): number {
  switch (horizon) {
    case "today":
      return timingToday(candidate, slot, now);
    case "week":
      return timingWeek(candidate, slot, now);
    case "month":
      return timingMonth(candidate);
  }
}

/**
 * Urgency from data only: a run or series whose final end (finalEnd) falls inside the window.
 * Stronger when it ends within 72 h or only its last date is left. Singles get none: being a
 * one-off is uniqueness, not urgency.
 */
export function urgencyScore(candidate: Candidate, now: Date, windowEnd: number): number {
  if (candidate.kind === "single") return 0;
  const u = rankingConfig.urgency;
  const finalEnd = Date.parse(candidate.finalEnd);
  if (!(finalEnd > now.getTime() && finalEnd <= windowEnd)) return 0;
  const verySoon = finalEnd - now.getTime() <= u.endsVerySoonHours * HOUR_MS;
  return verySoon || candidate.slotCount === 1 ? u.endsVerySoon : u.endsInWindow;
}

/** 1 for never seen, falling to 0 at 3 unengaged impressions; 0 once engaged. */
export function noveltyScore(id: string, signals: SignalSummary): number {
  if (signals.engaged.has(id)) return 0;
  const n = signals.unengagedImpressions.get(id) ?? 0;
  return Math.max(0, 1 - n / rankingConfig.score.repetitionFrom);
}

/** 0 below 3 unengaged impressions, then ramps to 1. */
export function repetitionScore(id: string, signals: SignalSummary): number {
  const s = rankingConfig.score;
  const n = signals.unengagedImpressions.get(id) ?? 0;
  if (n < s.repetitionFrom) return 0;
  return Math.min(1, (n - s.repetitionFrom + 1) / s.repetitionRamp);
}

/** exp(−walk_min / τ): 1 next door, 0.45 at 20 min, 0.09 at an hour (RECOMMENDATION_ENGINE §4). */
export function proximityScore(walkMin: number): number {
  return Math.exp(-walkMin / rankingConfig.proximity.tauMin);
}

/** Without an origin: exp(−km from Union Station / 8). See rankingConfig.proximity. */
export function centralityScore(place: LatLng): number {
  return Math.exp(-haversineM(place, DOWNTOWN) / 1000 / rankingConfig.proximity.centralityScaleKm);
}

/** The profile's affinity per dimension for one placement (M6 plan D3). 0 where nothing is known. */
export interface RelevanceParts {
  category: number;
  subcategory: number;
  time: number;
  neighbourhood: number;
  /** M7, from Candidate.features (0 without them): mean topic affinity, the setting's and the social mode's affinity. */
  topic: number;
  setting: number;
  social: number;
}


/** Mean affinity of the profile-known values among `keys`; 0 when none is known. */
function meanKnown(keys: readonly string[] | undefined, affinity: ReadonlyMap<string, number>): number {
  if (!keys || affinity.size === 0) return 0;
  let sum = 0;
  let n = 0;
  for (const k of keys) {
    const a = affinity.get(k);
    if (a !== undefined) {
      sum += a;
      n += 1;
    }
  }
  return n > 0 ? sum / n : 0;
}

/**
 * Subcategory: the mean affinity of the event's subcategories that the (sparse) profile holds, so an
 * event isn't diluted by tags the person never met. Time: the slot's time-of-day bucket.
 * Neighbourhood: the venue's City neighbourhood.
 */
export function relevanceParts(candidate: Candidate, slot: Slot, signals: SignalSummary): RelevanceParts {
  const tb = timeBucket(slot);
  const f = candidate.features;
  return {
    category: signals.categoryAffinity[candidate.category],
    subcategory: meanKnown(candidate.subcategories, signals.subcategoryAffinity),
    time: tb ? signals.timeAffinity[tb] : 0,
    neighbourhood: candidate.neighbourhood ? (signals.neighbourhoodAffinity.get(candidate.neighbourhood) ?? 0) : 0,
    topic: meanKnown(f?.topics, signals.topicAffinity),
    setting: f?.setting ? signals.settingAffinity[f.setting] : 0,
    social: f?.social ? signals.socialAffinity[f.social] : 0,
  };
}

/**
 * relevance = clamp(0.50·category + 0.20·subcategory + 0.15·time + 0.15·neighbourhood
 *                   + 0.15·topic + 0.10·setting + 0.10·social, −1, 1)   (M7 adds the last three).
 */
export function relevanceScore(parts: RelevanceParts): number {
  const R = rankingConfig.relevance;
  const raw =
    R.category * parts.category +
    R.subcategory * parts.subcategory +
    R.time * parts.time +
    R.neighbourhood * parts.neighbourhood +
    R.topic * parts.topic +
    R.setting * parts.setting +
    R.social * parts.social;
  return Math.max(-1, Math.min(1, raw));
}

/** price_fit: the profile's affinity for the event's stated price band; 0 for unknown prices. */
export function priceFit(candidate: Candidate, signals: SignalSummary): number {
  const band = priceBand(candidate.price);
  return band ? signals.priceAffinity[band] : 0;
}

export interface ScoreContext {
  horizon: Horizon;
  now: Date;
  windowEnd: number;
  signals: SignalSummary;
  personalisation: boolean;
  /** Precomputed confidence(signals, personalisation). */
  c: number;
  /** Where walks are measured from; null or absent = centrality instead of proximity. */
  origin?: LatLng | null;
  /** M7: the forecast by hour (weatherOutlook); null or absent = weather_fit 0. */
  weather?: WeatherOutlook | null;
}

export interface ScoreBreakdown {
  /** Signed, weighted contribution of each term. */
  terms: Record<ScoreTerm, number>;
  total: number;
  /** The raw category affinity used for relevance (0 when personalisation is off). */
  affinity: number;
  /** M6: the relevance mix before × c, −1…+1 (0 when personalisation is off). */
  relevance?: number;
  /** Estimated walk from the origin in minutes (proximity and its explanation use it); null without one. */
  walkMin: number | null;
  /** M7: the forecast at the slot (bad weather, or null when fine or not covered). Grounds the weather reason. */
  badWeather?: BadWeather | null;
}

/** score(candidate, slot) per RECOMMENDATION_ENGINE §4 (weather_fit 0 without a forecast for the slot). */
export function scoreCandidate(candidate: Candidate, slot: Slot, ctx: ScoreContext): ScoreBreakdown {
  const personal = ctx.personalisation;
  const affinity = personal ? ctx.signals.categoryAffinity[candidate.category] : 0;
  // With c = 0 both personal terms are exactly 0, so the cold-start feed is unchanged.
  const relevance = personal && ctx.c > 0 ? relevanceScore(relevanceParts(candidate, slot, ctx.signals)) : 0;
  const fit = personal && ctx.c > 0 ? priceFit(candidate, ctx.signals) : 0;
  const novelty = personal ? noveltyScore(candidate.id, ctx.signals) : 1;
  const repetition = personal ? repetitionScore(candidate.id, ctx.signals) : 0;
  const damp = personal && candidate.venue ? (ctx.signals.venueDampening.get(candidate.venue) ?? 0) : 0;
  const walkMin = ctx.origin ? walkMinutes(ctx.origin, candidate) : null;
  // The forecast over the slot's representative hours (weather.ts), from now for something already on.
  const bad = ctx.weather ? (slotWeather(ctx.weather, slot, ctx.now.getTime()) ?? null) : null;

  const terms: Record<ScoreTerm, number> = {
    relevance: W.relevance * ctx.c * relevance,
    timing: W.timing * timingScore(candidate, slot, ctx.horizon, ctx.now),
    quality: W.quality * candidate.quality,
    uniqueness: W.uniqueness * candidate.uniqueness,
    novelty: W.novelty * novelty,
    urgency: W.urgency * urgencyScore(candidate, ctx.now, ctx.windowEnd),
    repetition: -W.repetition * repetition,
    dampening: -W.dampening * damp,
    proximity: walkMin !== null ? W.proximity * proximityScore(walkMin) : 0,
    centrality: walkMin === null ? W.centrality * centralityScore(candidate) : 0,
    price: W.price * ctx.c * fit,
    weather: W.weather * weatherFit(candidate.features?.setting, bad),
    featured: candidate.facts.featured ? W.featured : 0,
  };
  let total = 0;
  for (const v of Object.values(terms)) total += v;
  return { terms, total, affinity, walkMin, relevance, badWeather: bad };
}

