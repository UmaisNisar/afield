import { CATEGORIES, PRICE_BANDS, TIME_BUCKETS, type Category, type DayPart, type DayType, type PriceBand, type TimeBucket } from "@/lib/contracts";
import { rankingConfig } from "./config";
import { splitTimeBucket } from "./profile";
import { confidence } from "./score";
import type { SignalSummary } from "./types";

/**
 * "Why am I seeing this?" inputs (PRIVACY §3, M6 plan D7): the profile's strongest dimensions, as
 * data. The UI writes the sentence ("You've been saving live music and free things around
 * Kensington-Chinatown"). A dimension is named only with real evidence of its own (≥ 2 weighted
 * interactions carrying it) and an affinity ≥ 0.3. Impressions never count: they are not folded into
 * any dimension (lib/ranking/signals.ts). `saved` says whether standing saves back the value (≥ 0.5
 * decayed net saves: one save from the last 90 days), so "saving" is only said when true; otherwise the UI says what was counted
 * (saves, time spent on an event's page, links and directions followed).
 */

export interface Described<T> {
  value: T;
  /** −1…+1 */
  affinity: number;
  /** True when standing saves back it, so the text may say "saving". */
  saved: boolean;
}

export interface ProfileDescription {
  /** Strongest first, at most 3. Empty when no family clears the bar. */
  categories: Described<Category>[];
  /** The price band leaned towards (e.g. "free"), or null. */
  price: Described<PriceBand> | null;
  /** The City neighbourhood (of venues) leaned towards, or null. */
  neighbourhood: Described<string> | null;
  /** The time of day leaned towards, or null. */
  /**
   * The time of day leaned towards, or null. `share`: its part of the positive time-of-day affinity
   * (0–1), so "mostly" is said only of a real majority (> 0.5).
   */
  time: (Described<TimeBucket> & { dayPart: DayPart; dayType: DayType; share: number }) | null;
}

const D = rankingConfig.describe;

function best<K extends string>(keys: Iterable<K>, affinity: (k: K) => number): { key: K; affinity: number } | null {
  let out: { key: K; affinity: number } | null = null;
  for (const k of keys) {
    const a = affinity(k);
    if (a >= D.minAffinity && (out === null || a > out.affinity)) out = { key: k, affinity: a };
  }
  return out;
}

/**
 * null: nothing personal to say (personalisation off, or c < 0.5). Otherwise each dimension that has
 * real evidence; a dimension without it is empty/null rather than guessed.
 */
export function describeProfile(summary: SignalSummary, personalisation: boolean): ProfileDescription | null {
  if (!personalisation || confidence(summary, true) < D.minConfidence) return null;
  const ev = summary.dimensionEvidence;
  const saved = summary.saved;
  const enough = (dim: keyof typeof ev) => ev[dim] >= D.minDimensionEvidence;

  const categories = enough("category")
    ? CATEGORIES.filter((c) => summary.categoryAffinity[c] >= D.minAffinity)
        .sort((a, b) => summary.categoryAffinity[b] - summary.categoryAffinity[a])
        .slice(0, D.maxCategories)
        .map((c) => ({ value: c, affinity: summary.categoryAffinity[c], saved: saved.category[c] >= D.savedMin }))
    : [];

  const p = enough("price") ? best(PRICE_BANDS, (b) => summary.priceAffinity[b]) : null;
  const n = enough("neighbourhood") ? best(summary.neighbourhoodAffinity.keys(), (k) => summary.neighbourhoodAffinity.get(k) ?? 0) : null;
  const t = enough("time") ? best(TIME_BUCKETS, (b) => summary.timeAffinity[b]) : null;

  return {
    categories,
    price: p ? { value: p.key, affinity: p.affinity, saved: saved.price[p.key] >= D.savedMin } : null,
    neighbourhood: n ? { value: n.key, affinity: n.affinity, saved: (saved.neighbourhood.get(n.key) ?? 0) >= D.savedMin } : null,
    time: t
      ? {
          value: t.key,
          affinity: t.affinity,
          saved: saved.time[t.key] >= D.savedMin,
          share: t.affinity / TIME_BUCKETS.reduce((sum, b) => sum + Math.max(0, summary.timeAffinity[b]), 0),
          ...splitTimeBucket(t.key),
        }
      : null,
  };
}
