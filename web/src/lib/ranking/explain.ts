import type { Candidate, Slot } from "@/lib/contracts";
import { endsDayLabel, formatClock, relativeStart } from "@/lib/format/time";
import { nextDayBoundary } from "@/lib/time/horizon";
import { rankingConfig } from "./config";
import type { ScoreBreakdown } from "./score";
import type { Bucket, Explanation, FeedItem, ScoreTerm } from "./types";

/**
 * Grounded one-line reasons (RECOMMENDATION_ENGINE §6). Every text is built from a field of the
 * candidate or its slot, and only these facts are allowed:
 *   timing      "Starts in 40 min" / "On now until 9 pm"   (the slot)
 *   urgency     "Last chance" / "Ends Sunday"              (finalEnd)
 *   uniqueness  "One date only"                            (kind single, slotCount 1)
 *   relevance   "You might enjoy this"                     (c ≥ 0.5 and a liked category)
 *   wildcard    "Something different"                      (wildcard bucket)
 *   price       "Free"                                     (price.status free; fallback)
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
    default:
      return null;
  }
}

/** Terms that have a template. Quality and novelty explain nothing a person can check. */
const EXPLAINABLE: readonly ScoreTerm[] = ["timing", "urgency", "uniqueness", "relevance"];

/**
 * The explanation for one card: the wildcard label, else the block's preferred term, else the
 * strongest of the top two explainable score terms that has a grounded fact, else "Free" when the
 * price says so.
 */
export function explain(input: ExplainInput, ctx: ExplainContext): Explanation | null {
  if (input.bucket === "wildcard") return { term: "wildcard", text: "Something different" };
  if (ctx.prefer) {
    const preferred = factFor(ctx.prefer, input, ctx);
    if (preferred) return preferred;
  }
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
    case "wildcard":
      return "Something different";
  }
}
