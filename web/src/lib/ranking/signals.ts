import {
  CATEGORIES,
  PRICE_BANDS,
  TIME_BUCKETS,
  SETTINGS,
  SOCIAL_MODES,
  TOPICS,
  type Category,
  type PriceBand,
  type Setting,
  type SignalEvent,
  type SlateBucket,
  type SocialMode,
  type TimeBucket,
} from "@/lib/contracts";
import { rankingConfig } from "./config";
import type { BucketCounts, ProfileDimension, SignalSummary } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_MS = 60_000;
const cfg = rankingConfig.signals;

function zeroed<K extends string>(keys: readonly K[]): Record<K, number> {
  const out = {} as Record<K, number>;
  for (const k of keys) out[k] = 0;
  return out;
}
const zeroAffinity = () => zeroed<Category>(CATEGORIES);
const DIMENSIONS: readonly ProfileDimension[] = ["category", "subcategory", "price", "time", "neighbourhood", "topic", "setting", "social"];
const BUCKETS: readonly SlateBucket[] = ["familiar", "adjacent", "wildcard", "quality"];

function zeroBandit(): Record<SlateBucket, BucketCounts> {
  const out = {} as Record<SlateBucket, BucketCounts>;
  for (const b of BUCKETS) out[b] = { trials: 0, successes: 0 };
  return out;
}

export const EMPTY_SIGNALS: SignalSummary = {
  dismissed: new Set(),
  venueDampening: new Map(),
  unengagedImpressions: new Map(),
  engaged: new Set(),
  categoryAffinity: zeroAffinity(),
  evidence: 0,
  subcategoryAffinity: new Map(),
  priceAffinity: zeroed<PriceBand>(PRICE_BANDS),
  timeAffinity: zeroed<TimeBucket>(TIME_BUCKETS),
  neighbourhoodAffinity: new Map(),
  dimensionEvidence: zeroed<ProfileDimension>(DIMENSIONS),
  saved: {
    category: zeroAffinity(),
    price: zeroed<PriceBand>(PRICE_BANDS),
    time: zeroed<TimeBucket>(TIME_BUCKETS),
    neighbourhood: new Map(),
  },
  bandit: zeroBandit(),
  topicAffinity: new Map(),
  settingAffinity: zeroed<Setting>(SETTINGS),
  socialAffinity: zeroed<SocialMode>(SOCIAL_MODES),
};

const isTopic = (v: unknown): boolean => (TOPICS as readonly unknown[]).includes(v);
const isSetting = (v: unknown): v is Setting => (SETTINGS as readonly unknown[]).includes(v);
const isSocial = (v: unknown): v is SocialMode => (SOCIAL_MODES as readonly unknown[]).includes(v);

const ENGAGEMENT = new Set<SignalEvent["type"]>(["view_long", "save", "link_out", "directions"]);
/** Plan D5: a bandit success is a save, a link out or a directions tap. */
const BANDIT_SUCCESS = new Set<SignalEvent["type"]>(["save", "link_out", "directions"]);

/** Exponential decay: 1 now, 0.5 after one half-life. Future timestamps count as now. */
function decay(ageMs: number, halfLifeDays: number): number {
  return Math.pow(0.5, Math.max(0, ageMs) / (halfLifeDays * DAY_MS));
}

/** Short and long sums for one value of a dimension. */
interface TwoScale {
  short: number;
  long: number;
}

function add(map: Map<string, TwoScale>, key: string, short: number, long: number): void {
  const v = map.get(key);
  if (v) {
    v.short += short;
    v.long += long;
  } else map.set(key, { short, long });
}

const squash = (v: TwoScale) => Math.tanh((cfg.shortShare * v.short + cfg.longShare * v.long) / cfg.affinityScale);

/** All values → affinity, keeping only the `top` strongest by |affinity| (ties by name). */
function sparse(map: ReadonlyMap<string, TwoScale>, top: number): Map<string, number> {
  const all = [...map.entries()].map(([k, v]) => [k, squash(v)] as const).filter(([, a]) => a !== 0);
  all.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || (a[0] < b[0] ? -1 : 1));
  return new Map(all.slice(0, top));
}

function dense<K extends string>(keys: readonly K[], map: ReadonlyMap<string, TwoScale>): Record<K, number> {
  const out = zeroed<K>(keys);
  for (const k of keys) {
    const v = map.get(k);
    if (v) out[k] = squash(v);
  }
  return out;
}

const isTimeBucket = (v: unknown): v is TimeBucket => (TIME_BUCKETS as readonly unknown[]).includes(v);
const isPriceBand = (v: unknown): v is PriceBand => (PRICE_BANDS as readonly unknown[]).includes(v);

/**
 * Fold the local signal log into what ranking needs (RECOMMENDATION_ENGINE §2–3, M6 plan D1).
 * Pure; the log is not modified. `search` and `filter` are context only and ignored. Entries from
 * before M6 carry only a category: they fold into category affinity and evidence, and add nothing
 * to the other dimensions.
 */
export function summariseSignals(events: readonly SignalEvent[], now: Date): SignalSummary {
  const nowMs = now.getTime();
  // Stable time order (ties keep log order) so undismiss pairs with the dismiss before it.
  const log = events
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.type !== "search" && e.type !== "filter")
    .sort((a, b) => a.e.at - b.e.at || a.i - b.i)
    .map(({ e }) => e);

  // Pass 1: an undismiss cancels the latest open dismiss of the same event; both then carry no weight.
  // Also: which saves still stand (a later unsave of the same event withdraws one).
  const cancelled = new Set<SignalEvent>();
  const openDismisses = new Map<string, SignalEvent[]>();
  const openSaves = new Map<string, SignalEvent[]>();
  const engaged = new Set<string>();
  for (const e of log) {
    if (!e.eventId) continue;
    if (e.type === "dismiss") {
      const stack = openDismisses.get(e.eventId) ?? [];
      stack.push(e);
      openDismisses.set(e.eventId, stack);
    } else if (e.type === "undismiss") {
      const undone = openDismisses.get(e.eventId)?.pop();
      if (undone) cancelled.add(undone);
      cancelled.add(e);
    } else if (e.type === "unsave") {
      openSaves.get(e.eventId)?.pop();
    }
    if (e.type === "save") {
      const stack = openSaves.get(e.eventId) ?? [];
      stack.push(e);
      openSaves.set(e.eventId, stack);
    }
    if (ENGAGEMENT.has(e.type)) engaged.add(e.eventId);
  }
  const dismissed = new Set<string>();
  for (const [id, stack] of openDismisses) if (stack.length > 0) dismissed.add(id);
  const standingSaves = new Set<SignalEvent>();
  for (const stack of openSaves.values()) for (const e of stack) standingSaves.add(e);

  // Pass 2: weights × recency.
  const category = new Map<string, TwoScale>();
  const subcategory = new Map<string, TwoScale>();
  const price = new Map<string, TwoScale>();
  const time = new Map<string, TwoScale>();
  const neighbourhood = new Map<string, TwoScale>();
  const topic = new Map<string, TwoScale>();
  const setting = new Map<string, TwoScale>();
  const social = new Map<string, TwoScale>();
  const dimensionEvidence = zeroed<ProfileDimension>(DIMENSIONS);
  const saved = {
    category: zeroAffinity(),
    price: zeroed<PriceBand>(PRICE_BANDS),
    time: zeroed<TimeBucket>(TIME_BUCKETS),
    neighbourhood: new Map<string, number>(),
  };
  const venueDampening = new Map<string, number>();
  const unengagedImpressions = new Map<string, number>();
  let evidence = 0;

  for (const e of log) {
    if (cancelled.has(e) || e.type === "undismiss") continue;
    const age = nowMs - e.at;

    // Impressions say what the feed showed, not what the person chose: they drive novelty and the
    // repetition penalty per event, and never affinity or evidence. Otherwise scrolling past the
    // many library cards would read as an interest in them (M3 plan D5's skew, fed back).
    if (e.type === "impression") {
      if (e.eventId && !engaged.has(e.eventId) && age <= cfg.impressionMemoryDays * DAY_MS) {
        unengagedImpressions.set(e.eventId, (unengagedImpressions.get(e.eventId) ?? 0) + 1);
      }
      continue;
    }

    const weight: number = cfg.weights[e.type as keyof typeof cfg.weights] ?? 0;
    if (weight === 0) continue;

    const longDecay = decay(age, cfg.halfLifeLongDays);
    const short = weight * decay(age, cfg.halfLifeShortDays);
    const long = weight * longDecay;
    const strength = Math.abs(weight) * longDecay;
    evidence += strength;
    if (e.category) {
      add(category, e.category, short, long);
      dimensionEvidence.category += strength;
    }
    const subs = Array.isArray(e.subcategories) ? [...new Set(e.subcategories.filter((s) => typeof s === "string" && s))] : [];
    for (const s of subs) add(subcategory, s, short, long);
    if (subs.length > 0) dimensionEvidence.subcategory += strength;
    const band = isPriceBand(e.priceBand) ? e.priceBand : null;
    if (band) {
      add(price, band, short, long);
      dimensionEvidence.price += strength;
    }
    const tb = isTimeBucket(e.timeBucket) ? e.timeBucket : null;
    if (tb) {
      add(time, tb, short, long);
      dimensionEvidence.time += strength;
    }
    const hood = typeof e.neighbourhood === "string" && e.neighbourhood ? e.neighbourhood : null;
    if (hood) {
      add(neighbourhood, hood, short, long);
      dimensionEvidence.neighbourhood += strength;
    }
    // M7: the event's ranking features (validated on write; checked again, the log is old data).
    const topics = Array.isArray(e.topics) ? [...new Set(e.topics.filter(isTopic))] : [];
    for (const t of topics) add(topic, t, short, long);
    if (topics.length > 0) dimensionEvidence.topic += strength;
    // Each setting and social mode is its own value, like a category: saving 6 indoor and 3 outdoor
    // events makes both positive (a single axis pushed outdoor down along with the indoor supply).
    if (isSetting(e.setting)) {
      add(setting, e.setting, short, long);
      dimensionEvidence.setting += strength;
    }
    if (isSocial(e.social)) {
      add(social, e.social, short, long);
      dimensionEvidence.social += strength;
    }
    if (standingSaves.has(e)) {
      if (e.category) saved.category[e.category] += longDecay;
      if (band) saved.price[band] += longDecay;
      if (tb) saved.time[tb] += longDecay;
      if (hood) saved.neighbourhood.set(hood, (saved.neighbourhood.get(hood) ?? 0) + longDecay);
    }
    if (e.type === "dismiss" && e.venue) {
      const d = cfg.venueDampeningPerDismiss * decay(age, cfg.venueDampeningHalfLifeDays);
      venueDampening.set(e.venue, Math.min(1, (venueDampening.get(e.venue) ?? 0) + d));
    }
  }

  for (const [venue, d] of venueDampening) if (d < cfg.venueDampeningFloor) venueDampening.delete(venue);

  const P = rankingConfig.profile;
  return {
    dismissed,
    venueDampening,
    unengagedImpressions,
    engaged,
    categoryAffinity: dense<Category>(CATEGORIES, category),
    evidence,
    subcategoryAffinity: sparse(subcategory, P.subcategoryTop),
    priceAffinity: dense<PriceBand>(PRICE_BANDS, price),
    timeAffinity: dense<TimeBucket>(TIME_BUCKETS, time),
    neighbourhoodAffinity: sparse(neighbourhood, P.neighbourhoodTop),
    dimensionEvidence,
    saved,
    bandit: banditCounts(log, nowMs),
    topicAffinity: sparse(topic, TOPICS.length),
    settingAffinity: dense<Setting>(SETTINGS, setting),
    socialAffinity: dense<SocialMode>(SOCIAL_MODES, social),
  };
}

/**
 * Plan D5. Sessions: the log split where two consecutive signals are more than 30 minutes apart.
 * Per session and bucket: one trial if a card of that bucket was seen (an impression, or any signal,
 * carrying the bucket), one success if one was saved, linked out from or given directions to. A
 * success without a bucket (made on the event's page, which isn't ranked) counts for the bucket the
 * same event was shown in earlier in that session; otherwise, like old entries, for nothing. Counts decay with the long half-life by the session's
 * last signal. Impressions are used here (exposure is what a trial is), never for affinity.
 */
export function banditCounts(log: readonly SignalEvent[], nowMs: number): Record<SlateBucket, BucketCounts> {
  const out = zeroBandit();
  const gap = rankingConfig.bandit.sessionGapMin * MIN_MS;
  const halfLife = rankingConfig.bandit.countHalfLifeDays;
  let seen = new Set<SlateBucket>();
  let won = new Set<SlateBucket>();
  let shownAs = new Map<string, SlateBucket>();
  let last = -Infinity;
  const close = () => {
    if (seen.size === 0) return;
    const d = decay(nowMs - last, halfLife);
    for (const b of seen) out[b].trials += d;
    for (const b of won) out[b].successes += d;
  };
  for (const e of log) {
    if (e.at - last > gap) {
      close();
      seen = new Set();
      won = new Set();
      shownAs = new Map();
    }
    last = Math.max(last, e.at);
    const b = e.bucket;
    if (b === undefined || !BUCKETS.includes(b)) {
      const shown = e.eventId ? shownAs.get(e.eventId) : undefined;
      if (shown && BANDIT_SUCCESS.has(e.type)) won.add(shown);
      continue;
    }
    seen.add(b);
    if (e.eventId) shownAs.set(e.eventId, b);
    if (BANDIT_SUCCESS.has(e.type)) won.add(b);
  }
  close();
  return out;
}
