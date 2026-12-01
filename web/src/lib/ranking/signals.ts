import { CATEGORIES, type Category, type SignalEvent } from "@/lib/contracts";
import { rankingConfig } from "./config";
import type { SignalSummary } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const cfg = rankingConfig.signals;

function zeroAffinity(): Record<Category, number> {
  const out = {} as Record<Category, number>;
  for (const c of CATEGORIES) out[c] = 0;
  return out;
}

export const EMPTY_SIGNALS: SignalSummary = {
  dismissed: new Set(),
  venueDampening: new Map(),
  unengagedImpressions: new Map(),
  engaged: new Set(),
  categoryAffinity: zeroAffinity(),
  evidence: 0,
};

const ENGAGEMENT = new Set<SignalEvent["type"]>(["view_long", "save", "link_out"]);

/** Exponential decay: 1 now, 0.5 after one half-life. Future timestamps count as now. */
function decay(ageMs: number, halfLifeDays: number): number {
  return Math.pow(0.5, Math.max(0, ageMs) / (halfLifeDays * DAY_MS));
}

/**
 * Fold the local signal log into what ranking needs (RECOMMENDATION_ENGINE §2, plan D6: category
 * affinity only). Pure; the log is not modified. `search` and `filter` are context only and ignored.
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
  const cancelled = new Set<SignalEvent>();
  const openDismisses = new Map<string, SignalEvent[]>();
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
    } else if (ENGAGEMENT.has(e.type)) {
      engaged.add(e.eventId);
    }
  }
  const dismissed = new Set<string>();
  for (const [id, stack] of openDismisses) if (stack.length > 0) dismissed.add(id);

  // Pass 2: weights × recency.
  const short = zeroAffinity();
  const long = zeroAffinity();
  const venueDampening = new Map<string, number>();
  const unengagedImpressions = new Map<string, number>();
  let evidence = 0;

  for (const e of log) {
    if (cancelled.has(e) || e.type === "undismiss") continue;
    const age = nowMs - e.at;

    // Impressions say what the feed showed, not what the person chose: they drive novelty and the
    // repetition penalty per event, and never category affinity or evidence. Otherwise scrolling
    // past the many library cards would read as an interest in them (plan D5's skew, fed back).
    if (e.type === "impression") {
      if (e.eventId && !engaged.has(e.eventId) && age <= cfg.impressionMemoryDays * DAY_MS) {
        unengagedImpressions.set(e.eventId, (unengagedImpressions.get(e.eventId) ?? 0) + 1);
      }
      continue;
    }

    const weight: number = cfg.weights[e.type as keyof typeof cfg.weights] ?? 0;
    if (weight === 0) continue;

    const longDecay = decay(age, cfg.halfLifeLongDays);
    evidence += Math.abs(weight) * longDecay;
    if (e.category) {
      short[e.category] += weight * decay(age, cfg.halfLifeShortDays);
      long[e.category] += weight * longDecay;
    }
    if (e.type === "dismiss" && e.venue) {
      const add = cfg.venueDampeningPerDismiss * decay(age, cfg.venueDampeningHalfLifeDays);
      venueDampening.set(e.venue, Math.min(1, (venueDampening.get(e.venue) ?? 0) + add));
    }
  }

  for (const [venue, d] of venueDampening) if (d < cfg.venueDampeningFloor) venueDampening.delete(venue);

  const categoryAffinity = zeroAffinity();
  for (const c of CATEGORIES) {
    const raw = cfg.shortShare * short[c] + cfg.longShare * long[c];
    categoryAffinity[c] = Math.tanh(raw / cfg.affinityScale);
  }

  return { dismissed, venueDampening, unengagedImpressions, engaged, categoryAffinity, evidence };
}
