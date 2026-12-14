import type { Candidate, Slot } from "@/lib/contracts";
import { endsDayLabel, formatClock, relativeStart } from "@/lib/format/time";
import { nextDayBoundary } from "@/lib/time/horizon";
import { rankingConfig } from "./config";
import { savedNeighbour } from "./profile";
import type { ScoreBreakdown } from "./score";
import type { Bucket, Explanation, FeedItem, ScoreTerm, SignalSummary } from "./types";

/**
 * Grounded one-line reasons (RECOMMENDATION_ENGINE §6). Every text is built from a field of the
 * candidate or its slot, and only these facts are allowed:
 *   timing      "Starts in 40 min" / "On now until 9 pm"   (the slot)
 *   urgency     "Last chance" / "Ends Sunday"              (finalEnd)
 *   uniqueness  "One date only"                            (kind single, slotCount 1)
 *   relevance   "You might enjoy this"                     (c ≥ 0.5 and a liked category)
 *   wildcard    "Something different"                      (wildcard bucket)
 *   adjacent    "Close to the music and nightlife you save" (M6: adjacent bucket where the
 *               allocation placed it, c ≥ 0.5, and that neighbour family really has saves)
 *               else "A little outside your usual"
 *   price       "Free"                                     (price.status free; fallback)
 *   weather     "Indoors, with rain or snow likely"        (M7: facts.setting indoor, which only a
 *               source or venue can state, and a bad forecast hour at the slot. An AI setting moves
 *               the score (weather_fit) but is never put into words: hard rule 5)
 *   featured    "Featured on the City of Toronto's events calendar"  (facts.featured, source-stated)
 * Never popularity, never "rarely in Toronto" (no data proves it). Never the walk: it is an
 * estimate, so it renders only through <ConfidenceText state="estimated"> ("≈ 8 min walk", the
 * cards' WalkText), never as plain reason text. Proximity ranks; it doesn't explain.
 */

const cfg = rankingConfig.explain;
const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;

export interface ExplainInput {
  candidate: Candidate;
  slot: Slot;
  bucket: Bucket;
  breakdown: ScoreBreakdown;
}

export interface ExplainContext {
  now: Date;
  /** Personalisation confidence. */
  c: number;
  /** A term to try first (the block's subject), if it has a grounded fact. */
  prefer?: ScoreTerm;
  /** M6: the folded profile, to ground the adjacent reason. Without it, no adjacent reason. */
  profile?: Pick<SignalSummary, "categoryAffinity" | "saved">;
}

export function timingFact(slot: Slot, now: Date): string | null {
  const nowMs = now.getTime();
  const start = Date.parse(slot.start);
  if (start > nowMs) {
    // An all-day slot has no start time to count down to.
    if (slot.allDay || start - nowMs > cfg.startsWithinMin * MIN_MS) return null;
    const rel = relativeStart(slot, now);
    return rel ? `Starts ${rel}` : null;
  }
  if (slot.allDay || !slot.end) return null;
  const end = Date.parse(slot.end);
  if (end <= nowMs || end - nowMs > DAY_MS) return null;
  return `On now until ${formatClock(new Date(end))}`;
}

export function urgencyFact(candidate: Candidate, now: Date): string | null {
  if (candidate.kind === "single") return null;
  const finalEnd = Date.parse(candidate.finalEnd);
  if (finalEnd <= now.getTime()) return null;
  if (finalEnd <= nextDayBoundary(now).getTime()) return "Last chance";
  const day = endsDayLabel(new Date(finalEnd), now, cfg.endsWeekdayWithinDays);
  return `Ends ${day}`;
}

export function uniquenessFact(candidate: Candidate): string | null {
  return candidate.kind === "single" && candidate.slotCount === 1 ? "One date only" : null;
}

/**
 * Worded by what triggered it (weather.ts badWeather). ECCC's likelihood of precipitation doesn't
 * say rain or snow, so neither is claimed alone; cold is below −10 °C, heat above 32 °C.
 */
export const WEATHER_TEXT = {
  precipitation: "Indoors, with rain or snow likely",
  cold: "Indoors, on a bitterly cold day",
  heat: "Indoors, on a very hot day",
} as const;

/**
 * M7: the weather reason. Reads `facts.setting` (source/venue only), never `features.setting`, which
 * may be an AI label. The bad weather is exactly what the score used (breakdown.badWeather, from the
 * slot's representative hours). The text is fixed at ranking time: the feed is a snapshot that stays
 * stable within a session, so a forecast that changes later doesn't rewrite it.
 */
export function weatherFact(input: Pick<ExplainInput, "candidate" | "breakdown">): Explanation | null {
  const bad = input.breakdown.badWeather;
  if (input.candidate.facts.setting !== "indoor" || !bad) return null;
  return { term: "weather", text: WEATHER_TEXT[bad] };
}

/** big-events D5: the City's own headline flag (facts.featured: source provenance only). */
export const FEATURED_TEXT = "Featured on the City of Toronto's events calendar";

function factFor(term: ScoreTerm, input: ExplainInput, ctx: ExplainContext): Explanation | null {
  switch (term) {
    case "timing": {
      const text = timingFact(input.slot, ctx.now);
      return text ? { term: "timing", text } : null;
    }
    case "urgency": {
      const text = urgencyFact(input.candidate, ctx.now);
      return text ? { term: "urgency", text } : null;
    }
    case "uniqueness": {
      const text = uniquenessFact(input.candidate);
      return text ? { term: "uniqueness", text } : null;
    }
    case "relevance":
      return ctx.c >= cfg.relevanceMinConfidence && input.breakdown.affinity >= cfg.relevanceMinAffinity
        ? { term: "relevance", text: "You might enjoy this" }
        : null;
    case "weather":
      return weatherFact(input);
    case "featured":
      return input.candidate.facts.featured ? { term: "featured", text: FEATURED_TEXT } : null;
    default:
      return null;
  }
}

/** Terms that have a template. Quality and novelty explain nothing a person can check. */
const EXPLAINABLE: readonly ScoreTerm[] = ["timing", "urgency", "uniqueness", "relevance", "weather", "featured"];

/**
 * M6: why an adjacent card is here. It names the neighbour family only when the profile really holds
 * saves there (decayed net saves ≥ 1, affinity ≥ 0.3); otherwise the unnamed form. null below
 * c = 0.5: too little is known to talk about "your usual".
 */
export function adjacentFact(input: ExplainInput, ctx: ExplainContext): Explanation | null {
  if (input.bucket !== "adjacent" || !ctx.profile || ctx.c < cfg.relevanceMinConfidence) return null;
  const via = savedNeighbour(input.candidate.category, ctx.profile.categoryAffinity, ctx.profile.saved.category);
  if (via) return { term: "adjacent", text: `Close to the ${rankingConfig.adjacency.phrases[via]} you save` };
  return { term: "adjacent", text: "A little outside your usual" };
}

/**
 * The explanation for one card: the wildcard label, else the block's preferred term, else (M6) the
 * adjacent reason, else the strongest of the top two explainable score terms that has a grounded
 * fact, else "Free" when the price says so.
 */
export function explain(input: ExplainInput, ctx: ExplainContext): Explanation | null {
  if (input.bucket === "wildcard") return { term: "wildcard", text: "Something different" };
  if (ctx.prefer) {
    const preferred = factFor(ctx.prefer, input, ctx);
    if (preferred) return preferred;
  }
  const adjacent = adjacentFact(input, ctx);
  if (adjacent) return adjacent;
  const ranked = EXPLAINABLE.filter((t) => input.breakdown.terms[t] > 0)
    .sort((a, b) => input.breakdown.terms[b] - input.breakdown.terms[a])
    .slice(0, 2);
  for (const term of ranked) {
    const fact = factFor(term, input, ctx);
    if (fact) return fact;
  }
  return input.candidate.price.status === "free" ? { term: "price", text: "Free" } : null;
}

/**
 * The reason to show on a card now. The feed is a snapshot ranked once, but cards live for hours:
 * the stored text ("Starts in 40 min") goes stale while the time line moves on. This rebuilds it
 * from the same facts at render time, and returns null once the fact no longer holds (a timing
 * reason after the slot ended, an urgency reason after the final end). Relevance and wildcard
 * reasons were grounded at ranking time and stay true for the snapshot.
 */
export function explanationText(item: FeedItem, now: Date): string | null {
  const e = item.explanation;
  if (!e) return null;
  switch (e.term) {
    case "timing":
      return timingFact(item.slot, now);
    case "urgency":
      return urgencyFact(item.candidate, now);
    case "uniqueness":
      return uniquenessFact(item.candidate);
    case "price":
      return item.candidate.price.status === "free" ? "Free" : null;
    case "relevance":
      return "You might enjoy this";
    case "featured":
      return item.candidate.facts.featured ? FEATURED_TEXT : null;
    case "wildcard":
      return "Something different";
    case "adjacent":
    case "weather": // grounded at ranking time in a stated setting and the forecast then
      return e.text;
  }
}
