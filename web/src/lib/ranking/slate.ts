import type { Candidate, Horizon, SlateBucket, Slot } from "@/lib/contracts";
import { allocate, bucketSchedule, type Allocation } from "./bandit";
import { rankingConfig, type ThemeDefinition } from "./config";
import { clusterTitle, clusterWhen, findCluster } from "./cluster";
import { explain } from "./explain";
import { applyFilters, isFree } from "./filters";
import { confidence, nextSlot, scoreCandidate, type ScoreBreakdown, type ScoreContext } from "./score";
import { weatherOutlook } from "./weather";
import { bucketFor } from "./profile";
import { jitterFor } from "./seed";
import type { BlockKind, Bucket, ClusterSummary, Feed, FeedBlock, FeedItem, Presentation, RankingInput, ScoreTerm } from "./types";

/**
 * Slate composition (RECOMMENDATION_ENGINE §5, UX_DESIGN §3.1, plan D5). Blocks are filled in a
 * priority order (scarce, time-bound blocks first) and shown in a reading order.
 *
 * Global rules: an event appears at most once; at most one event per duplicateGroup; dismissed
 * events never appear. Per block: ≤ 2 per venue; MMR re-rank. Share caps (≤ 40 % one category,
 * ≤ 50 % one source) apply when the block's pool offers an alternative group, and count against
 * the block's full size: a block of 8 holds at most 3 of one category and 4 of one source. When
 * the alternatives run out the block ends shorter rather than over the count. (A cap on the final
 * size can't work here: TPL programs fall in two categories, and ≤ 40 % needs three.) Blocks
 * below their minimum are dropped. Exemptions: theme carousels skip the category cap (a theme
 * is topical by design), the library block skips the source cap, More (the remainder) skips both.
 * The neighbourhood cluster (lib/ranking/cluster.ts) picks by place and time, not by MMR: it keeps
 * ≤ 2 per venue (names within 150 m count as one venue), at most half library programs instead
 * of the per-source cap, and skips the category cap (a gallery hop is a real afternoon out).
 */

const S = rankingConfig.slate;
const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;

export interface Scored {
  candidate: Candidate;
  slot: Slot;
  breakdown: ScoreBreakdown;
  /** Base score + seeded jitter: what ranking sorts by. */
  score: number;
  /** M6 plan D4: familiar / adjacent / wildcard / quality ("quality" for everything at c = 0). */
  bucket: SlateBucket;
}

interface FeedState {
  usedIds: Set<string>;
  usedGroups: Set<string>;
}

interface FillRules {
  target: number;
  min: number;
  venueCap: number;
  categoryShare: number | null;
  sourceShare: number | null;
  /** One item per category regardless of the pool (wildcard). */
  distinctCategories?: boolean;
  /**
   * M6: at most this many familiar-bucket items while other items can still be placed; once they
   * run out the block fills on without it, so the allocation never shortens a block.
   */
  familiarLimit?: number;
  rank?: (s: Scored) => number;
}

/** What a block's pool offered, so tests can check "when alternatives exist" exactly. */
export interface BlockDebug {
  poolCategories: number;
  poolSources: number;
  /** Most items one category may hold in this block; null = uncapped (exempt or no alternative). */
  categoryLimit: number | null;
  sourceLimit: number | null;
}

export interface DetailedBlock extends FeedBlock {
  debug: BlockDebug;
}

export interface DetailedFeed extends Feed {
  blocks: DetailedBlock[];
  /** Personalisation confidence used. */
  c: number;
}

/** max(1, ⌊share·n⌋): how many items of one group a block of n may hold. */
export function capCount(n: number, share: number): number {
  return Math.max(1, Math.floor(share * n + 1e-9));
}

function shareSource(a: Candidate, b: Candidate): boolean {
  return a.sources.some((s) => b.sources.includes(s));
}

/** same category 0.5 + same venue 0.3 + same neighbourhood 0.2 + same source 0.2, capped at 1. */
export function similarity(a: Candidate, b: Candidate): number {
  const w = S.similarity;
  let sim = 0;
  if (a.category === b.category) sim += w.category;
  if (a.venue !== null && a.venue === b.venue) sim += w.venue;
  if (a.neighbourhood !== null && a.neighbourhood === b.neighbourhood) sim += w.neighbourhood;
  if (shareSource(a, b)) sim += w.source;
  return Math.min(1, sim);
}

function isAvailable(s: Scored, state: FeedState): boolean {
  const g = s.candidate.duplicateGroup;
  return !state.usedIds.has(s.candidate.id) && !(g !== null && state.usedGroups.has(g));
}

function place(items: readonly Scored[], state: FeedState): void {
  for (const s of items) {
    state.usedIds.add(s.candidate.id);
    if (s.candidate.duplicateGroup !== null) state.usedGroups.add(s.candidate.duplicateGroup);
  }
}

/** Greedy MMR fill under the block's hard constraints. Dropped below `min`, nothing is placed. */
function fillBlock(pool: readonly Scored[], rules: FillRules, state: FeedState): { items: Scored[]; debug: BlockDebug } {
  const avail = pool.filter((s) => isAvailable(s, state));
  const categories = new Set(avail.map((s) => s.candidate.category));
  const sources = new Set(avail.flatMap((s) => s.candidate.sources));
  const capCat = rules.categoryShare !== null && categories.size > 1;
  const capSrc = rules.sourceShare !== null && sources.size > 1;
  const catLimit = rules.distinctCategories ? 1 : capCat ? capCount(rules.target, rules.categoryShare as number) : Infinity;
  const srcLimit = capSrc ? capCount(rules.target, rules.sourceShare as number) : Infinity;
  const debug: BlockDebug = {
    poolCategories: categories.size,
    poolSources: sources.size,
    categoryLimit: Number.isFinite(catLimit) ? catLimit : null,
    sourceLimit: Number.isFinite(srcLimit) ? srcLimit : null,
  };

  const rank = avail.map(rules.rank ?? ((s) => s.score));
  const maxSim = new Float64Array(avail.length);
  const taken = new Uint8Array(avail.length);
  const venueCount = new Map<string, number>();
  const catCount = new Map<string, number>();
  const srcCount = new Map<string, number>();
  const groups = new Set<string>();
  const picked: Scored[] = [];
  let familiarLimit = rules.familiarLimit ?? Infinity;
  let familiar = 0;

  while (picked.length < rules.target) {
    let best = -1;
    let bestVal = -Infinity;
    for (let i = 0; i < avail.length; i++) {
      if (taken[i]) continue;
      if (avail[i]!.bucket === "familiar" && familiar >= familiarLimit) continue;
      const c = avail[i]!.candidate;
      if (c.venue !== null && (venueCount.get(c.venue) ?? 0) >= rules.venueCap) continue;
      if (c.duplicateGroup !== null && groups.has(c.duplicateGroup)) continue;
      if ((catCount.get(c.category) ?? 0) >= catLimit) continue;
      if (c.sources.some((src) => (srcCount.get(src) ?? 0) >= srcLimit)) continue;
      const val = rank[i]! - S.mmrLambda * maxSim[i]!;
      if (val > bestVal) {
        bestVal = val;
        best = i;
      }
    }
    if (best < 0 && Number.isFinite(familiarLimit)) {
      familiarLimit = Infinity; // nothing else fits: fill on with familiar items
      continue;
    }
    if (best < 0) break;
    taken[best] = 1;
    const chosen = avail[best]!;
    const c = chosen.candidate;
    picked.push(chosen);
    if (chosen.bucket === "familiar") familiar += 1;
    if (c.venue !== null) venueCount.set(c.venue, (venueCount.get(c.venue) ?? 0) + 1);
    if (c.duplicateGroup !== null) groups.add(c.duplicateGroup);
    catCount.set(c.category, (catCount.get(c.category) ?? 0) + 1);
    for (const src of c.sources) srcCount.set(src, (srcCount.get(src) ?? 0) + 1);
    for (let j = 0; j < avail.length; j++) {
      if (!taken[j]) maxSim[j] = Math.max(maxSim[j]!, similarity(avail[j]!.candidate, c));
    }
  }

  if (picked.length < rules.min) return { items: [], debug };
  place(picked, state);
  return { items: picked, debug };
}

function matchesTheme(c: Candidate, theme: ThemeDefinition): boolean {
  return theme.categories.includes(c.category) || c.subcategories.some((s) => theme.subcategories.includes(s));
}

const FEATURE_TITLE: Record<Horizon, string> = { today: "Top pick today", week: "Top pick this week", month: "Worth planning for" };
const MORE_TITLE: Record<Horizon, string> = { today: "More today", week: "More this week", month: "More this month" };

interface Built {
  id: string;
  kind: BlockKind;
  title: string;
  presentation: Presentation;
  items: Scored[];
  debug: BlockDebug;
  cluster?: ClusterSummary;
}

const NO_DEBUG: BlockDebug = { poolCategories: 0, poolSources: 0, categoryLimit: null, sourceLimit: null };

/**
 * Eligible = passes the filters (the walk filter only with an origin), not dismissed (even with
 * personalisation off), has a slot left in the window. Scored and sorted best first; ties by id,
 * so the same input always gives the same order.
 */
export function scoreEligible(input: RankingInput): { scored: Scored[]; c: number } {
  const { now, signals, personalisation, seed } = input;
  const affinity = signals.categoryAffinity;
  const origin = input.origin ?? null;
  const windowEnd = Date.parse(input.window.end);
  const c = confidence(signals, personalisation);
  const weather = weatherOutlook(input.weather);
  const ctx: ScoreContext = { horizon: input.window.horizon, now, windowEnd, signals, personalisation, c, origin, weather };

  const seen = new Set<string>();
  const scored: Scored[] = [];
  for (const candidate of applyFilters(input.candidates, input.filters, origin)) {
    if (signals.dismissed.has(candidate.id) || seen.has(candidate.id)) continue;
    const slot = nextSlot(candidate, now, windowEnd);
    if (!slot) continue;
    seen.add(candidate.id);
    const breakdown = scoreCandidate(candidate, slot, ctx);
    const score = breakdown.total + jitterFor(seed, candidate.id, rankingConfig.score.jitter);
    const bucket = bucketFor(candidate.category, candidate.quality, affinity, c);
    scored.push({ candidate, slot, breakdown, score, bucket });
  }
  scored.sort((a, b) => b.score - a.score || (a.candidate.id < b.candidate.id ? -1 : 1));
  return { scored, c };
}

/**
 * A flat list for the map's sheet and its VoiceOver list (plan D8): every eligible candidate,
 * score-ordered, each with its grounded explanation. No blocks, no caps, no dedup beyond the ids.
 */
export function rankList(input: RankingInput): FeedItem[] {
  const { scored, c } = scoreEligible(input);
  return scored.map((s) => {
    const explanation = explain(
      { candidate: s.candidate, slot: s.slot, bucket: explainBucket(s.bucket, false), breakdown: s.breakdown },
      { now: input.now, c },
    );
    return { candidate: s.candidate, slot: s.slot, score: s.score, bucket: s.bucket, explanation };
  });
}

export function composeFeedDetailed(input: RankingInput): DetailedFeed {
  const { now } = input;
  const horizon = input.window.horizon;
  const nowMs = now.getTime();
  const { scored, c } = scoreEligible(input);
  // M6 plan D5: the bandit's allocation, only once something is known (c = 0 stays the cold start).
  const allocation = c > 0 ? allocate(input.signals.bandit, c, input.seed).allocation : null;

  // Something that started over an hour ago (Today's negative timing) only goes to More.
  const placeable = scored.filter((s) => s.breakdown.terms.timing >= 0);

  const state: FeedState = { usedIds: new Set(), usedGroups: new Set() };
  const caps = { venueCap: S.venueCapPerBlock, categoryShare: S.categoryShare, sourceShare: S.sourceShare };

  // 1. Feature: the best overall, never a possible duplicate.
  const featurePick = placeable.find((s) => s.candidate.duplicateGroup === null);
  const feature: Built | null = featurePick
    ? { id: "feature", kind: "feature", title: FEATURE_TITLE[horizon], presentation: "feature", items: [featurePick], debug: NO_DEBUG }
    : null;
  if (featurePick) place([featurePick], state);

  // 1b. Big this season (every horizon): the City's headline events (facts.featured). Fewer than
  //     two left after the Feature → no block.
  let season: Built | null = null;
  {
    const cfg = S.season;
    const pool = placeable.filter((s) => s.candidate.facts.featured === true);
    // No source cap: every item carries the City source by definition, so a merged City+TPL event
    // would otherwise turn the cap on and stop the block at 3.
    const { items, debug } = fillBlock(pool, { target: cfg.target, min: cfg.min, ...caps, sourceShare: null }, state);
    if (items.length > 0) season ={ id: "season", kind: "season", title: "Big this season", presentation: "carousel", items, debug };
  }

  // 2. Starting soon (Today only).
  let startingSoon: Built | null = null;
  if (horizon === "today") {
    const cfg = S.startingSoon;
    // All-day slots have no start time: tomorrow's exhibition is not "starting soon" at 23:00.
    const pool = placeable.filter((s) => {
      const start = Date.parse(s.slot.start);
      return !s.slot.allDay && start >= nowMs && start - nowMs <= cfg.withinMin * MIN_MS;
    });
    const { items, debug } = fillBlock(pool, { target: cfg.target, min: cfg.min, ...caps }, state);
    if (items.length > 0) {
      items.sort((a, b) => Date.parse(a.slot.start) - Date.parse(b.slot.start));
      const tickets =
        items.length <= cfg.ticketsMax && items.every((s) => Date.parse(s.slot.start) - nowMs <= cfg.ticketsWithinMin * MIN_MS);
      startingSoon = { id: "starting-soon", kind: "starting-soon", title: "Starting soon", presentation: tickets ? "tickets" : "rows", items, debug };
    }
  }

  // 2b. Free & nearby (Today, Week; only with an origin): a stated "free" (never unknown) within a
  //     20-minute estimated walk, closest first. Under three, the block isn't shown.
  let freeNearby: Built | null = null;
  if (horizon !== "month" && input.origin) {
    const cfg = S.freeNearby;
    const pool = placeable.filter(
      (s) => isFree(s.candidate.price) && s.breakdown.walkMin !== null && s.breakdown.walkMin <= cfg.maxWalkMin,
    );
    const { items, debug } = fillBlock(pool, { target: cfg.target, min: cfg.min, ...caps }, state);
    if (items.length > 0) {
      items.sort((a, b) => (a.breakdown.walkMin ?? 0) - (b.breakdown.walkMin ?? 0) || b.score - a.score);
      freeNearby = { id: "free-nearby", kind: "free-nearby", title: "Free & nearby", presentation: "rows", items, debug };
    }
  }

  // 2c. Make an afternoon of it (Today, Week): ≥ 3 events within walking distance of each other,
  //     on together for ≥ 2 h, from what the blocks above left. None qualifies → no block.
  let cluster: Built | null = null;
  if (horizon !== "month") {
    const found = findCluster(
      placeable.filter((s) => isAvailable(s, state)),
      { now, windowEnd: Date.parse(input.window.end) },
    );
    if (found) {
      // Numbered in the order they start, so 1 → N reads as a plan for the afternoon.
      const items = [...found.members].sort((a, b) => Date.parse(a.slot.start) - Date.parse(b.slot.start) || b.score - a.score);
      place(items, state);
      cluster = {
        id: "cluster",
        kind: "cluster",
        title: clusterTitle(found.part),
        presentation: "cluster",
        items,
        debug: {
          poolCategories: found.pool.categories,
          poolSources: found.pool.sources,
          categoryLimit: null,
          sourceLimit: null,
        },
        cluster: { neighbourhood: found.neighbourhood, when: clusterWhen(found), walkMinutes: found.walkMinutes, window: found.window },
      };
    }
  }

  // 3. Ending soon / last chance: runs and series whose final end is inside the window.
  let endingSoon: Built | null = null;
  {
    const cfg = S.endingSoon;
    const pool = placeable.filter((s) => s.breakdown.terms.urgency > 0);
    const { items, debug } = fillBlock(pool, { target: cfg.target, min: cfg.min, ...caps }, state);
    if (items.length > 0) {
      items.sort((a, b) => Date.parse(a.candidate.finalEnd) - Date.parse(b.candidate.finalEnd));
      endingSoon = { id: "ending-soon", kind: "ending-soon", title: "Ending soon", presentation: "carousel", items, debug };
    }
  }

  // 4. Theme carousels: strongest themes first (mean of their top three scores), ≥ 3 events each.
  const themes: Built[] = [];
  {
    const strength = rankingConfig.themes
      .map((theme) => {
        const top = placeable.filter((s) => isAvailable(s, state) && matchesTheme(s.candidate, theme)).slice(0, 3);
        return { theme, value: top.length < 3 ? -Infinity : top.reduce((sum, s) => sum + s.score, 0) / 3 };
      })
      .filter((t) => t.value > -Infinity)
      .sort((a, b) => b.value - a.value);
    for (const { theme } of strength) {
      if (themes.length >= S.themesPerHorizon[horizon]) break;
      const pool = placeable.filter((s) => matchesTheme(s.candidate, theme));
      const rules: FillRules = { target: S.theme.target, min: S.theme.min, venueCap: S.venueCapPerBlock, categoryShare: null, sourceShare: S.sourceShare };
      // The familiar share of a theme follows the allocation once c ≥ 0.5. Below it the theme fills
      // by score: a shrunken familiar limit would push the liked family out of its own theme.
      if (allocation && c >= rankingConfig.bandit.fullFamiliarFromC) rules.familiarLimit = Math.round(allocation.familiar * S.theme.target);
      const { items, debug } = fillBlock(pool, rules, state);
      // A theme made only of library programs repeats "At the library" and brings the 77 % TPL
      // skew back outside it (plan D5). Skip it; its events stay in the library block and More.
      const libraryOnly = items.every((s) => s.candidate.sources.length === 1 && s.candidate.sources[0] === S.library.source);
      if (items.length > 0 && libraryOnly) {
        for (const s of items) {
          state.usedIds.delete(s.candidate.id);
          if (s.candidate.duplicateGroup !== null) state.usedGroups.delete(s.candidate.duplicateGroup);
        }
        continue;
      }
      if (items.length > 0) {
        themes.push({ id: `theme:${theme.id}`, kind: "theme", title: theme.title, presentation: "carousel", items, debug });
      }
    }
  }

  // 5. At the library: worthwhile TPL programs, one-offs first, one per branch.
  let library: Built | null = null;
  {
    const cfg = S.library;
    const pool = placeable.filter((s) => s.candidate.sources.includes(cfg.source));
    const rank = (s: Scored) =>
      s.score +
      (s.candidate.kind === "single" && s.candidate.slotCount === 1 ? cfg.oneOffBonus : 0) +
      cfg.uniquenessBonus * s.candidate.uniqueness;
    const rules = { target: cfg.target, min: cfg.min, venueCap: cfg.venueCap, categoryShare: S.categoryShare, sourceShare: null, rank };
    const { items, debug } = fillBlock(pool, rules, state);
    if (items.length > 0) library = { id: "library", kind: "library", title: "At the library", presentation: "carousel", items, debug };
  }

  // 6. Plan ahead (Week, Month): one-offs at least 3 days out with high uniqueness.
  let planAhead: Built | null = null;
  if (horizon !== "today") {
    const cfg = S.planAhead;
    const pool = placeable.filter(
      (s) =>
        s.candidate.kind === "single" &&
        s.candidate.slotCount === 1 &&
        s.candidate.uniqueness >= cfg.minUniqueness &&
        Date.parse(s.slot.start) - nowMs >= cfg.minDaysOut * DAY_MS,
    );
    const { items, debug } = fillBlock(pool, { target: cfg.target, min: cfg.min, ...caps }, state);
    if (items.length > 0) planAhead = { id: "plan-ahead", kind: "plan-ahead", title: "Plan ahead", presentation: "carousel", items, debug };
  }

  // 7. Wildcard: good quality from a category outside the ones most shown above (and, once we
  //    know enough, outside the ones the person likes).
  let wildcard: Built | null = null;
  {
    const cfg = S.wildcard;
    const shown = new Map<string, number>();
    for (const b of [feature, season, startingSoon, freeNearby, cluster, endingSoon, ...themes, library, planAhead]) {
      for (const s of b?.items ?? []) shown.set(s.candidate.category, (shown.get(s.candidate.category) ?? 0) + 1);
    }
    const top = new Set(
      [...shown.entries()]
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .slice(0, cfg.excludeTopCategories)
        .map(([cat]) => cat),
    );
    // "Outside your usual" is a claim about the person (UX_DESIGN §3.5: a category they haven't
    // engaged with), so with c ≥ 0.5 their liked categories (the familiar bucket) leave the pool.
    // Below that we know too little to say "usual", and the block is just "Something different".
    const personal = c >= rankingConfig.explain.relevanceMinConfidence;
    const pool = placeable.filter(
      (s) =>
        s.candidate.quality >= cfg.minQuality &&
        !top.has(s.candidate.category) &&
        !(personal && s.breakdown.affinity >= rankingConfig.buckets.familiarMinAffinity),
    );
    const { items, debug } = fillBlock(pool, { target: cfg.target, min: cfg.min, ...caps, distinctCategories: true }, state);
    if (items.length > 0) {
      const title = personal ? "A little outside your usual" : "Something different";
      wildcard = { id: "wildcard", kind: "wildcard", title, presentation: "wildcard", items, debug };
    }
  }

  // 8. More: everything else, ranked; MMR on the head so the top of the list is varied.
  let more: Built | null = null;
  {
    const items = composeMore(scored, state, allocation);
    if (items.length > 0) more = { id: "more", kind: "more", title: MORE_TITLE[horizon], presentation: "list", items, debug: NO_DEBUG };
  }

  const ordered = [feature, season, startingSoon, freeNearby, cluster, themes[0], endingSoon, themes[1], library, planAhead, themes[2], ...themes.slice(3), wildcard, more].filter(
    (b): b is Built => b !== null && b !== undefined,
  );

  const blocks: DetailedBlock[] = ordered.map((b) => ({
    id: b.id,
    kind: b.kind,
    title: b.title,
    presentation: b.presentation,
    items: b.items.map((s, i) => toItem(s, b, i, c, now, input)),
    debug: b.debug,
    ...(b.cluster ? { cluster: b.cluster } : {}),
  }));

  return { blocks, eligible: scored.length, thin: scored.length < S.thinBelow, c };
}

/**
 * More: everything not placed above. The head (first 40) is an MMR re-rank; with an allocation
 * (c > 0) each head position is first given a bucket by the allocation's schedule and filled with
 * that bucket's best MMR item (any bucket when it has none left).
 */
function composeMore(scored: readonly Scored[], state: FeedState, allocation: Allocation | null): Scored[] {
  const avail = scored.filter((s) => isAvailable(s, state));
  const out: Scored[] = [];
  const groups = new Set<string>();
  const taken = new Uint8Array(avail.length);
  const maxSim = new Float64Array(avail.length);
  const usable = (i: number) => !taken[i] && !(avail[i]!.candidate.duplicateGroup !== null && groups.has(avail[i]!.candidate.duplicateGroup!));
  const take = (i: number) => {
    taken[i] = 1;
    const s = avail[i]!;
    out.push(s);
    if (s.candidate.duplicateGroup !== null) groups.add(s.candidate.duplicateGroup);
  };

  // "quality" positions are filled by score from any bucket (what c < 0.5 hands over to quality).
  let schedule: SlateBucket[] = [];
  if (allocation) {
    const available: Record<SlateBucket, number> = { familiar: 0, adjacent: 0, wildcard: 0, quality: avail.length };
    for (const s of avail) if (s.bucket !== "quality") available[s.bucket] += 1;
    schedule = bucketSchedule(allocation, Math.min(S.moreMmrDepth, avail.length), available);
  }
  // The wildcard clamp holds for what the head really shows: when another bucket runs dry, its
  // positions go to the rest, but never push wildcards past 35 % while anything else is left.
  const wildMax = rankingConfig.bandit.wildcardMax;
  let wild = 0;

  for (let step = 0; step < S.moreMmrDepth; step++) {
    const want = schedule[step];
    const wildOk = !allocation || wild + 1 <= Math.ceil(wildMax * (step + 1) - 1e-9);
    let best = -1;
    let bestVal = -Infinity;
    let alt = -1;
    let altVal = -Infinity;
    let last = -1;
    let lastVal = -Infinity;
    for (let i = 0; i < avail.length; i++) {
      if (!usable(i)) continue;
      const val = avail[i]!.score - S.mmrLambda * maxSim[i]!;
      if (val > lastVal) {
        lastVal = val;
        last = i;
      }
      const b = avail[i]!.bucket;
      if (b === "wildcard" && !wildOk) continue;
      if (val > altVal) {
        altVal = val;
        alt = i;
      }
      if (want !== undefined && want !== "quality" && b !== want) continue;
      if (val > bestVal) {
        bestVal = val;
        best = i;
      }
    }
    if (best < 0) best = alt >= 0 ? alt : last;
    if (best < 0) break;
    take(best);
    if (avail[best]!.bucket === "wildcard") wild += 1;
    const c = avail[best]!.candidate;
    for (let j = 0; j < avail.length; j++) if (!taken[j]) maxSim[j] = Math.max(maxSim[j]!, similarity(avail[j]!.candidate, c));
  }
  for (let i = 0; i < avail.length; i++) if (usable(i)) take(i);
  place(out, state);
  return out;
}

const EXPLAINED_EVERY_CARD: ReadonlySet<BlockKind> = new Set(["feature", "wildcard"]);

/** The fact a block is about goes first when it is grounded (e.g. "Ends Sunday" in Ending soon). */
const BLOCK_PREFERS: Partial<Record<BlockKind, ScoreTerm>> = {
  season: "featured",
  "starting-soon": "timing",
  "ending-soon": "urgency",
  "plan-ahead": "uniqueness",
};

/** Blocks whose make-up the allocation shapes: an adjacent card there may say why it is there. */
const ALLOCATED: ReadonlySet<BlockKind> = new Set(["theme", "more"]);

/**
 * The bucket explain() sees. A wildcard-bucket card outside the wildcard block was placed by its
 * score, not as a wildcard: it gets the ordinary reasons, never "Something different". An adjacent
 * card's reason is only offered where the allocation placed it.
 */
function explainBucket(bucket: Bucket, allocated: boolean): Bucket {
  if (bucket === "wildcard") return "quality";
  if (bucket === "adjacent" && !allocated) return "quality";
  return bucket;
}

function toItem(s: Scored, block: Built, index: number, c: number, now: Date, input: RankingInput): FeedItem {
  const bucket: Bucket = block.kind === "wildcard" ? "wildcard" : s.bucket;

  const explained =
    EXPLAINED_EVERY_CARD.has(block.kind) ||
    (block.presentation === "carousel" && index % rankingConfig.explain.carouselEvery === 0);
  const forExplain = block.kind === "wildcard" ? "wildcard" : explainBucket(s.bucket, ALLOCATED.has(block.kind));
  const explanation = explained
    ? explain(
        { candidate: s.candidate, slot: s.slot, bucket: forExplain, breakdown: s.breakdown },
        { now, c, prefer: BLOCK_PREFERS[block.kind], profile: input.signals },
      )
    : null;

  return { candidate: s.candidate, slot: s.slot, score: s.score, bucket, explanation };
}
