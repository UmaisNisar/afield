/**
 * Input and output of the on-device ranker (RECOMMENDATION_ENGINE.md). Part of the M3 contract:
 * the UI renders `Feed`, the ranking library produces it. Pure data, no DOM.
 */
import type { Candidate, Category, HorizonWindow, SignalEvent, Slot } from "@/lib/contracts";

/** Client-side filters over a horizon's candidates (the URL's DiscoveryContext). */
export interface FeedFilters {
  /** price.status === "free" only. Unknown prices never count as free. */
  free: boolean;
  /** free, or paid with a stated max (or min when no max) ≤ 25. Unknown never qualifies. */
  under25: boolean;
  /** Empty = all categories. */
  categories: Category[];
  /** null = anywhere. Matches Candidate.neighbourhood exactly. */
  neighbourhood: string | null;
}

export const NO_FILTERS: FeedFilters = { free: false, under25: false, categories: [], neighbourhood: null };

/** What the device has learned, folded from the local signal log. Never leaves the device. */
export interface SignalSummary {
  /** Events dismissed ("Not for me") and not undone: hidden from feed and blocks. */
  dismissed: ReadonlySet<string>;
  /** Venue → dampening 0–1 from dismissals there (decays). */
  venueDampening: ReadonlyMap<string, number>;
  /** Event → impressions without engagement (drives novelty and the repetition penalty). */
  unengagedImpressions: ReadonlyMap<string, number>;
  /** Events the user engaged with (view_long, save, link_out). */
  engaged: ReadonlySet<string>;
  /** −1…+1 per category. 0 when nothing is known. */
  categoryAffinity: Readonly<Record<Category, number>>;
  /** Weighted interaction total; confidence c = min(1, evidence / 25). */
  evidence: number;
}

export interface RankingInput {
  candidates: readonly Candidate[];
  window: HorizonWindow;
  now: Date;
  filters: FeedFilters;
  signals: SignalSummary;
  /** Ids saved on this device (shown with a filled heart; not hidden). */
  saved: ReadonlySet<string>;
  /** Daily device seed + pull-to-refresh increment. Same seed + same input = same feed. */
  seed: number;
  /** Turned off in Privacy: rank as cold start, ignore signals except dismissals. */
  personalisation: boolean;
}

/** The score's top terms, for explanations and debugging. */
export type ScoreTerm =
  | "timing"
  | "quality"
  | "uniqueness"
  | "novelty"
  | "urgency"
  | "relevance"
  | "repetition"
  | "dampening";

/** A grounded, one-line reason. Its facts come from the same fields the score used. */
export interface Explanation {
  term: "timing" | "urgency" | "uniqueness" | "price" | "relevance" | "wildcard";
  text: string;
}

export type Bucket = "familiar" | "adjacent" | "wildcard" | "quality";

export interface FeedItem {
  candidate: Candidate;
  /** The slot this placement is about (e.g. the next one in the window). */
  slot: Slot;
  score: number;
  bucket: Bucket;
  /** At most one per card, and only where RECOMMENDATION_ENGINE §6 allows. */
  explanation: Explanation | null;
}

export type BlockKind =
  | "feature"
  | "starting-soon"
  | "theme"
  | "library"
  | "ending-soon"
  | "plan-ahead"
  | "wildcard"
  | "more";

/** How the UI should lay a block out. Card types are DESIGN_SYSTEM §6. */
export type Presentation = "feature" | "tickets" | "rows" | "carousel" | "wildcard" | "list";

export interface FeedBlock {
  /** Stable within a horizon (e.g. "theme:music-nightlife"), for React keys and impressions. */
  id: string;
  kind: BlockKind;
  /** Plain, sentence-case heading, e.g. "Starting soon", "Live music", "At the library". */
  title: string;
  presentation: Presentation;
  items: FeedItem[];
}

export interface Feed {
  blocks: FeedBlock[];
  /** Eligible candidates after filters and dismissals. */
  eligible: number;
  /** True when eligible < 5: the UI shows the thin state and offers a wider horizon. */
  thin: boolean;
}

export type { SignalEvent };
