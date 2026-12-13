import type { Category } from "@/lib/contracts";
import { DOWNTOWN, haversineM } from "@/lib/geo/distance";
import { DAY_BOUNDARY_HOUR, nextDayBoundary } from "@/lib/time/horizon";
import { torontoParts } from "@/lib/time/toronto";
import { rankingConfig } from "./config";
import { explain } from "./explain";
import { isFree } from "./filters";
import { scoreEligible, type Scored } from "./slate";
import type { Bucket, FeedItem, RankingInput, ScoreTerm } from "./types";

/**
 * "Surprise me" (UX_DESIGN §3.5, M6 plan D6): three slots, each with an honest pick or none.
 *
 *   close-by        best score within ~15 min walk (without an origin: within 3 km of Union
 *                   Station), starting in the next 4 h or on now (and not started over an hour ago)
 *   different       best-scoring event from a family the person hasn't engaged with, quality ≥ 0.6
 *   worth-the-trip  quality ≥ 0.7 and uniqueness ≥ 0.7, any distance, today or tomorrow
 *
 * After 22:00 Toronto (until the 05:00 boundary) only nightlife qualifies, or nothing. One of the
 * three is free when a free event can take a slot without breaking its rule (stated free only:
 * unknown is never free). `exclude` holds the ids already shown this session (Shuffle). No slot is
 * ever filled with something that doesn't meet its rule. Weather (M7): with a forecast in the input,
 * weather_fit is part of the score, so in bad weather indoor events (by the setting feature, AI
 * labels included) rank higher in every slot. No label or copy says indoor/outdoor from that: the
 * slot names are fixed, and explain() words a setting only from facts.setting (source/venue).
 *
 * Pass the Week payload (it covers today and tomorrow) and the filters to respect, usually none.
 */

export type SurpriseKind = "close-by" | "different" | "worth-the-trip";
export const SURPRISE_KINDS: readonly SurpriseKind[] = ["close-by", "different", "worth-the-trip"];

export interface SurpriseSlot {
  kind: SurpriseKind;
  /** null: nothing honest to offer in this slot right now. */
  item: FeedItem | null;
}

export interface SurpriseOptions {
  /** Event ids already shown in this session's Surprise sheet: never offered again. */
  exclude?: ReadonlySet<string>;
}

const X = rankingConfig.surprise;
const MIN_MS = 60_000;

interface SlotRule {
  kind: SurpriseKind;
  pool: Scored[];
  rank: (s: Scored) => number;
  bucket: (s: Scored) => Bucket;
  prefer?: ScoreTerm;
}

function lateNight(now: Date): boolean {
  const h = torontoParts(now).hour;
  return h >= X.nightFromHour || h < DAY_BOUNDARY_HOUR;
}

export function surprise(input: RankingInput, options: SurpriseOptions = {}): SurpriseSlot[] {
  const { now } = input;
  const nowMs = now.getTime();
  const exclude = options.exclude ?? new Set<string>();
  // Score as Today: "now-ish" timing (peaks 30 min – 4 h) whatever payload is passed.
  const { scored, c } = scoreEligible({ ...input, window: { ...input.window, horizon: "today" } });
  const night = lateNight(now);
  // The end of tomorrow's going-out day (the second 05:00 boundary from now).
  const endOfTomorrow = nextDayBoundary(nextDayBoundary(now)).getTime();

  const base = scored.filter(
    (s) =>
      !exclude.has(s.candidate.id) &&
      Date.parse(s.slot.start) < endOfTomorrow &&
      (!night || s.candidate.category === X.nightCategory),
  );

  const origin = input.origin ?? null;
  const near = (s: Scored) =>
    origin
      ? s.breakdown.walkMin !== null && s.breakdown.walkMin <= X.closeBy.maxWalkMin
      : haversineM(s.candidate, DOWNTOWN) <= X.closeBy.centralKm * 1000;
  const soonOrNow = (s: Scored) => {
    const start = Date.parse(s.slot.start);
    // Today's timing is negative for something that started over an hour ago: not "on now" enough.
    return start - nowMs <= X.closeBy.startsWithinMin * MIN_MS && s.breakdown.terms.timing >= 0 && !(s.slot.allDay && start > nowMs);
  };
  const affinity = input.personalisation ? input.signals.categoryAffinity : null;
  // No engagement either way: a family the person keeps dismissing is not "something different".
  const unengaged = (cat: Category) => affinity === null || Math.abs(affinity[cat]) < X.different.engagedMinAffinity;

  const rules: SlotRule[] = [
    {
      kind: "close-by",
      pool: base.filter((s) => near(s) && soonOrNow(s)),
      rank: (s) => s.score,
      bucket: (s) => s.bucket,
      prefer: "timing",
    },
    {
      kind: "different",
      pool: base.filter((s) => s.candidate.quality >= X.different.minQuality && unengaged(s.candidate.category)),
      rank: (s) => s.score,
      bucket: () => "wildcard",
    },
    {
      kind: "worth-the-trip",
      pool: base.filter((s) => s.candidate.quality >= X.worthTheTrip.minQuality && s.candidate.uniqueness >= X.worthTheTrip.minUniqueness),
      rank: (s) => s.candidate.quality + s.candidate.uniqueness + X.worthTheTrip.scoreShare * s.score,
      bucket: (s) => s.bucket,
      prefer: "uniqueness",
    },
  ];
  for (const r of rules) r.pool.sort((a, b) => r.rank(b) - r.rank(a) || (a.candidate.id < b.candidate.id ? -1 : 1));

  /** Two picks conflict on the same event, duplicate group or venue. "different" must also differ in family. */
  const clashes = (s: Scored, kind: SurpriseKind, picks: readonly (Scored | null)[], kinds: readonly SurpriseKind[]) =>
    picks.some((p, i) => {
      if (!p) return false;
      const a = s.candidate;
      const b = p.candidate;
      if (a.id === b.id) return true;
      if (a.duplicateGroup !== null && a.duplicateGroup === b.duplicateGroup) return true;
      if (a.venue !== null && a.venue === b.venue) return true;
      return (kind === "different" || kinds[i] === "different") && a.category === b.category;
    });

  const kinds = rules.map((r) => r.kind);
  const picks: (Scored | null)[] = [null, null, null];
  rules.forEach((r, i) => {
    const others = picks.filter((_, j) => j !== i);
    const otherKinds = kinds.filter((_, j) => j !== i);
    // Prefer a family not already picked; fall back to any that doesn't clash.
    const usedCats = new Set(others.filter((p): p is Scored => p !== null).map((p) => p.candidate.category));
    picks[i] =
      r.pool.find((s) => !clashes(s, r.kind, others, otherKinds) && !usedCats.has(s.candidate.category)) ??
      r.pool.find((s) => !clashes(s, r.kind, others, otherKinds)) ??
      null;
  });

  // One free when possible: swap the slot whose best free alternative costs the least rank.
  if (!picks.some((p) => p !== null && isFree(p.candidate.price))) {
    let swap: { i: number; s: Scored; loss: number } | null = null;
    rules.forEach((r, i) => {
      const others = picks.filter((_, j) => j !== i);
      const otherKinds = kinds.filter((_, j) => j !== i);
      const alt = r.pool.find((s) => isFree(s.candidate.price) && !clashes(s, r.kind, others, otherKinds));
      if (!alt) return;
      const current = picks[i];
      const loss = current ? r.rank(current) - r.rank(alt) : -Infinity; // an empty slot gains most
      if (swap === null || loss < swap.loss) swap = { i, s: alt, loss };
    });
    const chosen = swap as { i: number; s: Scored; loss: number } | null;
    if (chosen) picks[chosen.i] = chosen.s;
  }

  return rules.map((r, i) => {
    const s = picks[i];
    if (!s) return { kind: r.kind, item: null };
    const bucket = r.bucket(s);
    // Outside the wildcard slot a wildcard-bucket event gets the ordinary reasons.
    const forExplain: Bucket = bucket === "wildcard" && r.kind !== "different" ? "quality" : bucket === "adjacent" ? "quality" : bucket;
    const explanation = explain({ candidate: s.candidate, slot: s.slot, bucket: forExplain, breakdown: s.breakdown }, { now, c, prefer: r.prefer });
    return { kind: r.kind, item: { candidate: s.candidate, slot: s.slot, score: s.score, bucket, explanation } };
  });
}
