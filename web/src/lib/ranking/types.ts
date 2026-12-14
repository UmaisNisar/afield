/**
 * Input and output of the on-device ranker (RECOMMENDATION_ENGINE.md). Part of the M3 contract:
 * the UI renders `Feed`, the ranking library produces it. Pure data, no DOM.
 */
import type { Candidate, Category, HorizonWindow, PriceBand, Setting, SignalEvent, SlateBucket, Slot, SocialMode, TimeBucket } from "@/lib/contracts";
import type { LatLng } from "@/lib/geo/distance";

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
  /**
   * Max estimated walk in minutes ("Near me", MAP_AND_LOCATION §3), or null = any distance.
   * Applies only when there is an origin: without one there is nothing to measure from.
   */
  walk: number | null;
}

export const NO_FILTERS: FeedFilters = { free: false, under25: false, categories: [], neighbourhood: null, walk: null };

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

  /* M6 profile dimensions (plan D1): same weights × two half-lives as categories, −1…+1. */
  /** Sparse: the 24 strongest subcategories only. Absent = 0. */
  subcategoryAffinity: ReadonlyMap<string, number>;
  /** Per stated price band. Unknown prices carry no band and teach nothing. */
  priceAffinity: Readonly<Record<PriceBand, number>>;
  /** Time of day × weekday/weekend of the slot the person engaged with. */
  timeAffinity: Readonly<Record<TimeBucket, number>>;
  /** Sparse: the 10 strongest City neighbourhoods (of venues, never of the person). Absent = 0. */
  neighbourhoodAffinity: ReadonlyMap<string, number>;
  /** Σ |weight| × long decay of the signals that carried each dimension: its own evidence. */
  dimensionEvidence: Readonly<Record<ProfileDimension, number>>;
  /** Net saves (not later unsaved), long-decayed, per value: what may be called "you save". */
  saved: SavedTallies;
  /** Per-bucket bandit counts (plan D5), long-decayed. */
  bandit: Readonly<Record<SlateBucket, BucketCounts>>;

  /*
   * M7 (RECOMMENDATION_ENGINE §3), from the events' ranking features (AI labels included). Ranking
   * only: describeProfile never names them, since an AI label must not become a claim on screen.
   */
  /** Per topic of the fixed vocabulary. Absent = 0. */
  topicAffinity: ReadonlyMap<string, number>;
  /**
   * Per setting, each from its own signals (−1…+1), as for categories. Not one indoor ↔ outdoor
   * axis: with a mostly indoor supply, that pushed outdoor down for people who save both.
   */
  settingAffinity: Readonly<Record<Setting, number>>;
  /** Per social mode, each from its own signals. */
  socialAffinity: Readonly<Record<SocialMode, number>>;
}

export type ProfileDimension = "category" | "subcategory" | "price" | "time" | "neighbourhood" | "topic" | "setting" | "social";

/** M7: one hour of the forecast the device already fetches (GET /api/weather, ECCC). */
export interface WeatherHour {
  /** ISO instant of the hour's start. */
  at: string;
  /** Likelihood of precipitation, percent; null = not given. */
  precipChance: number | null;
  temperatureC: number | null;
}

/**
 * M7: why an hour counts as bad weather (RECOMMENDATION_ENGINE §4). "precipitation": ECCC's
 * likelihood covers rain and snow alike. No severe-alert input exists yet.
 */
export type BadWeather = "precipitation" | "cold" | "heat";

export interface SavedTallies {
  category: Readonly<Record<Category, number>>;
  price: Readonly<Record<PriceBand, number>>;
  time: Readonly<Record<TimeBucket, number>>;
  neighbourhood: ReadonlyMap<string, number>;
}

/**
 * A trial is a session (signals split at 30-minute gaps) in which a card from the bucket was seen;
 * a success is a session in which one was saved, linked out from or given directions to.
 */
export interface BucketCounts {
  trials: number;
  successes: number;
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
  /**
   * Where walks are measured from (a GPS fix or a chosen start point; it never leaves the device).
   * null or absent: no proximity (a weak centrality term instead), no walk filter, no "Free & nearby".
   */
  origin?: LatLng | null;
  /**
   * M7: the hourly forecast (next ~24 h) for weather_fit. null or absent: weather_fit is 0. Slots
   * outside the forecast's hours get 0 too: no forecast, no guess.
   */
  weather?: readonly WeatherHour[] | null;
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
  | "dampening"
  /** exp(−walk/25) from the origin; 0 without one. */
  | "proximity"
  /** Closeness to downtown, only without an origin (RECOMMENDATION_ENGINE §4). Never explained. */
  | "centrality"
  /** M6: price_fit × 0.3·c, the profile's lean for the stated price band. */
  | "price"
  /** M7: weather_fit × 0.3 from the event's setting feature and the forecast at its slot. */
  | "weather"
  /** big-events D5: 0.25 when facts.featured (the City's headline events), else 0. */
  | "featured";

/** A grounded, one-line reason. Its facts come from the same fields the score used. */
export interface Explanation {
  /** "adjacent" (M6): "Close to the … you save" or "A little outside your usual". */
  /** "weather" (M7): only for a source/venue-stated indoor setting (facts.setting), never an AI one. */
  /** "featured": only for facts.featured, which only a source can state. */
  term: "timing" | "urgency" | "uniqueness" | "price" | "relevance" | "wildcard" | "adjacent" | "weather" | "featured";
  text: string;
}

export type Bucket = SlateBucket;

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
  /** big-events D6: "Big this season", the City's featured events. */
  | "season"
  | "starting-soon"
  | "free-nearby"
  | "cluster"
  | "theme"
  | "library"
  | "ending-soon"
  | "plan-ahead"
  | "wildcard"
  | "more";

/** How the UI should lay a block out. Card types are DESIGN_SYSTEM §6. */
export type Presentation = "feature" | "tickets" | "rows" | "carousel" | "wildcard" | "list" | "cluster";

/** What a "Make an afternoon of it" card needs beyond its items (M5 plan D6). */
export interface ClusterSummary {
  /** The majority City neighbourhood of its events. */
  neighbourhood: string;
  /** "this afternoon", "tonight", "Saturday afternoon". */
  when: string;
  /** Longest estimated walk between any two of its events: render as an estimate. */
  walkMinutes: number;
  /** The ≥ 2 h window all its events share. ISO instants. */
  window: { start: string; end: string };
}

export interface FeedBlock {
  /** Stable within a horizon (e.g. "theme:music-nightlife"), for React keys and impressions. */
  id: string;
  kind: BlockKind;
  /** Plain, sentence-case heading, e.g. "Starting soon", "Live music", "At the library". */
  title: string;
  presentation: Presentation;
  items: FeedItem[];
  /** Set on the "cluster" block only. */
  cluster?: ClusterSummary;
}

export interface Feed {
  blocks: FeedBlock[];
  /** Eligible candidates after filters and dismissals. */
  eligible: number;
  /** True when eligible < 5: the UI shows the thin state and offers a wider horizon. */
  thin: boolean;
}

export type { SignalEvent };
