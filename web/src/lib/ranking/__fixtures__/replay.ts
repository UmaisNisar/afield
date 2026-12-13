import { TOPICS_BY_FAMILY, type Candidate, type Category, type SignalEvent, type SignalType, type Slot } from "@/lib/contracts";
import { allocate } from "../bandit";
import { signalFields, timeBucket } from "../profile";
import { unitFor } from "../seed";
import { EMPTY_SIGNALS, summariseSignals } from "../signals";
import { composeFeedDetailed, rankList, type DetailedFeed } from "../slate";
import type { FeedItem, SignalSummary } from "../types";
import { weekInput, weekNow, weekReal } from "./make";

/**
 * Offline replay (RECOMMENDATION_ENGINE §7, M6 plan D8). Scripted personas browse the real week
 * (2026-11-30 payload): each session they see the top of the feed, save what matches their taste
 * with a fixed probability from a seeded RNG, and their signals fold back into the next session.
 * Deterministic: every random draw is unitFor(seed, key).
 */

export interface Persona {
  name: string;
  /** What this persona would save, given the chance. */
  likes: (c: Candidate, slot: Slot) => boolean;
  /** Probability of saving a liked card that was seen. */
  saveP: (c: Candidate, slot: Slot) => number;
}

const has = (c: Candidate, ...subs: string[]) => c.subcategories.some((s) => subs.includes(s));
const tb = (slot: Slot) => timeBucket(slot) ?? "";

export const PERSONAS: readonly Persona[] = [
  {
    name: "music + free",
    likes: (c) => c.category === "music-nightlife" || has(c, "music", "live-performances"),
    saveP: (c) => (c.price.status === "free" ? 0.7 : 0.45),
  },
  {
    name: "family weekends",
    likes: (c) => c.category === "family" || has(c, "family-children", "reading-programs-and-storytimes"),
    saveP: (_c, slot) => (tb(slot).startsWith("weekend") ? 0.7 : 0.35),
  },
  {
    name: "learn-make evenings",
    likes: (c, slot) => c.category === "learn-make" && tb(slot) === "weekday-evening",
    saveP: () => 0.5,
  },
  {
    name: "markets & food",
    likes: (c) => c.category === "food-markets" || has(c, "farmers-market", "food-culinary"),
    saveP: (c) => (c.price.status === "free" ? 0.6 : 0.45),
  },
];

/** A stray save on something outside the taste, per card seen: about one per 10 sessions (people aren't perfectly consistent). */
const NOISE_SAVE = 0.0025;
const LONG_VIEW = 0.3;
const HELD_OUT_SHARE = 0.3;
const SESSION_SPACING_MS = 8 * 60 * 60 * 1000;
const STEP_MS = 15_000;

/** How much of each block a person actually looks at in one session. */
const SEEN_PER_BLOCK: Record<string, number> = { carousel: 3, rows: 4, tickets: 2, cluster: 3, wildcard: 2, feature: 1, list: 12 };

export function seenItems(feed: DetailedFeed): FeedItem[] {
  return feed.blocks.flatMap((b) => b.items.slice(0, SEEN_PER_BLOCK[b.presentation] ?? 3));
}

/** Reading order: every block's items, top to bottom, as the screen lays them out. */
export function readingOrder(feed: DetailedFeed): FeedItem[] {
  return feed.blocks.flatMap((b) => b.items);
}

export function ndcgAt(ranked: readonly string[], relevant: ReadonlySet<string>, k: number): number {
  let dcg = 0;
  ranked.slice(0, k).forEach((id, i) => {
    if (relevant.has(id)) dcg += 1 / Math.log2(i + 2);
  });
  let ideal = 0;
  for (let i = 0; i < Math.min(k, relevant.size); i++) ideal += 1 / Math.log2(i + 2);
  return ideal === 0 ? 0 : dcg / ideal;
}

export interface SessionTrace {
  c: number;
  /** The allocation's wildcard share this session (null at c = 0: no allocation). */
  wildcardShare: number | null;
  /** Wildcard-bucket items in the first 40 of More, and how many were available there. */
  moreHeadWildcard: number;
  moreHeadSize: number;
  moreWildcardAvailable: number;
  /** Non-wildcard items anywhere in More: the head could have used them instead. */
  moreOtherAvailable: number;
  saves: number;
}

export interface ReplayResult {
  persona: string;
  log: SignalEvent[];
  signals: SignalSummary;
  liked: Set<string>;
  heldOut: Set<string>;
  sessions: SessionTrace[];
  /** Ids saved during the replay (excluded from evaluation). */
  savedIds: Set<string>;
}

function record(log: SignalEvent[], type: SignalType, at: number, item: FeedItem): void {
  const c = item.candidate;
  log.push({ type, at, eventId: c.id, category: c.category, venue: c.venue, ...signalFields(c, item.slot, item.bucket) });
}

export function replay(persona: Persona, sessions: number, seed: number, all: readonly Candidate[] = weekReal.candidates): ReplayResult {
  const nowMs = weekNow.getTime();
  const liked = new Set(all.filter((c) => persona.likes(c, c.slots[0]!)).map((c) => c.id));
  const heldOut = new Set([...liked].filter((id) => unitFor(seed, `${persona.name}|held|${id}`) < HELD_OUT_SHARE));
  const training = all.filter((c) => !heldOut.has(c.id));

  const log: SignalEvent[] = [];
  const savedIds = new Set<string>();
  const traces: SessionTrace[] = [];
  const t0 = nowMs - sessions * SESSION_SPACING_MS;

  for (let k = 0; k < sessions; k++) {
    let at = t0 + k * SESSION_SPACING_MS;
    const signals = summariseSignals(log, new Date(at));
    const input = weekInput({ candidates: training, signals, saved: savedIds, seed: seed * 1000 + k });
    const feed = composeFeedDetailed(input);
    const wildcardShare = feed.c > 0 ? allocate(signals.bandit, feed.c, input.seed).allocation.wildcard : null;
    const more = feed.blocks.find((b) => b.kind === "more")?.items ?? [];
    const head = more.slice(0, 40);
    let saves = 0;
    for (const item of seenItems(feed)) {
      at += STEP_MS;
      record(log, "impression", at, item);
      const id = item.candidate.id;
      if (savedIds.has(id)) continue;
      const u = unitFor(seed, `${persona.name}|${k}|${id}`);
      const p = liked.has(id) ? persona.saveP(item.candidate, item.slot) : NOISE_SAVE;
      if (u < p) {
        at += STEP_MS;
        record(log, "save", at, item);
        savedIds.add(id);
        saves += 1;
      } else if (liked.has(id) && u < p + LONG_VIEW * (1 - p)) {
        at += STEP_MS;
        record(log, "view_long", at, item);
      }
    }
    traces.push({
      c: feed.c,
      wildcardShare,
      moreHeadWildcard: head.filter((i) => i.bucket === "wildcard").length,
      moreHeadSize: head.length,
      moreWildcardAvailable: more.filter((i) => i.bucket === "wildcard").length,
      moreOtherAvailable: more.filter((i) => i.bucket !== "wildcard").length,
      saves,
    });
  }
  return { persona: persona.name, log, signals: summariseSignals(log, weekNow), liked, heldOut, sessions: traces, savedIds };
}

export interface Ndcg {
  personalised: number;
  coldStart: number;
}

export interface Evaluation {
  /** The Week feed as read, block by block (what the person sees). */
  reading: Ndcg;
  /** The flat score order (rankList, the map's list): what the ranker learned, without slate structure. */
  ranked: Ndcg;
}

/**
 * NDCG@10 over the reading order of the full week (held-out events back in), with the replay's
 * saves removed from the ranking. The personalised run keeps the learned profile but forgets the
 * impression history: held-out events were never shown, so their novelty would otherwise favour
 * them for a reason that has nothing to do with taste.
 */
export function evaluate(result: ReplayResult, seed: number, candidates: readonly Candidate[] = weekReal.candidates): Evaluation {
  const profileOnly: SignalSummary = { ...result.signals, unengagedImpressions: new Map(), engaged: new Set() };
  const unsaved = (items: readonly FeedItem[]) => items.map((i) => i.candidate.id).filter((id) => !result.savedIds.has(id));
  const reading = (signals: SignalSummary) => unsaved(readingOrder(composeFeedDetailed(weekInput({ candidates, signals, seed }))));
  const ranked = (signals: SignalSummary) => unsaved(rankList(weekInput({ candidates, signals, seed })));
  return {
    reading: { personalised: ndcgAt(reading(profileOnly), result.heldOut, 10), coldStart: ndcgAt(reading(EMPTY_SIGNALS), result.heldOut, 10) },
    ranked: { personalised: ndcgAt(ranked(profileOnly), result.heldOut, 10), coldStart: ndcgAt(ranked(EMPTY_SIGNALS), result.heldOut, 10) },
  };
}

/** The families on the curated part of the Week feed (every block except More). */
export function curatedCategories(feed: DetailedFeed): Set<Category> {
  return new Set(feed.blocks.filter((b) => b.kind !== "more").flatMap((b) => b.items.map((i) => i.candidate.category)));
}

/**
 * M7, SYNTHETIC LABELS: a copy of the real week with made-up features, because the real-data
 * fixture has no ai: attributes yet. Setting ~30 % outdoor / 60 % indoor / 10 % mixed and social
 * 50/50, drawn per event from a fixed hash (independent of category), plus one topic from the
 * event's own family. Never written back to any fixture; used only to show the M7 dimensions learn.
 */
export function withSyntheticFeatures(candidates: readonly Candidate[]): Candidate[] {
  return candidates.map((c) => {
    const u = unitFor(7, `setting|${c.id}`);
    const topics = TOPICS_BY_FAMILY[c.category];
    return {
      ...c,
      features: {
        setting: u < 0.3 ? "outdoor" : u < 0.9 ? "indoor" : "mixed",
        social: unitFor(7, `social|${c.id}`) < 0.5 ? "social" : "solo-friendly",
        topics: [topics[Math.floor(unitFor(7, `topic|${c.id}`) * topics.length)]!],
      },
    };
  });
}

/** M7: a persona whose taste exists only in the (synthetic) features: outdoor and social, any family. */
export const FEATURE_PERSONA: Persona = {
  name: "outdoors & social (synthetic features)",
  likes: (c) => c.features?.setting === "outdoor" && c.features.social === "social",
  saveP: () => 0.5,
};

/** The same log with the M7 fields removed: what an M6 profile could learn from it. */
export function withoutFeatureFields(log: readonly SignalEvent[]): SignalEvent[] {
  return log.map((e) => {
    const copy = { ...e };
    delete copy.topics;
    delete copy.setting;
    delete copy.social;
    return copy;
  });
}
