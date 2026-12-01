import type { Category, Horizon, SignalType } from "@/lib/contracts";

/**
 * Every ranking weight and threshold in one place (RECOMMENDATION_ENGINE §4: no scattered
 * constants). Values are starting points, tuned later by offline replay (§7).
 */

export interface ThemeDefinition {
  /** Stable id; the block id is `theme:<id>`. */
  id: string;
  title: string;
  /** An event matches when its category is listed here… */
  categories: readonly Category[];
  /** …or when any of its subcategories is listed here. */
  subcategories: readonly string[];
}

export const rankingConfig = {
  /**
   * RECOMMENDATION_ENGINE §2. `search` and `filter` are context only and carry no weight.
   * Deviation from §2: impressions carry no affinity weight and no evidence (they only drive
   * novelty and repetition per event), because exposure is decided by the feed, not the person.
   */
  signals: {
    weights: {
      view: 0.05,
      view_long: 0.3,
      save: 1.0,
      unsave: -0.6,
      link_out: 1.2,
      dismiss: -1.0,
    } satisfies Partial<Record<SignalType, number>>,
    halfLifeShortDays: 7,
    halfLifeLongDays: 90,
    shortShare: 0.35,
    longShare: 0.65,
    /** affinity = tanh(raw / scale): one recent save ≈ 0.32, three ≈ 0.76. */
    affinityScale: 3,
    /** Impressions older than this no longer count toward novelty or repetition. */
    impressionMemoryDays: 14,
    /** Each dismissal adds this to its venue's dampening (capped at 1), decaying with the half-life. */
    venueDampeningPerDismiss: 0.5,
    venueDampeningHalfLifeDays: 30,
    /** Dampening below this is dropped from the summary. */
    venueDampeningFloor: 0.01,
  },

  score: {
    /** c = min(1, evidence / evidenceForFullConfidence). */
    evidenceForFullConfidence: 25,
    weights: {
      relevance: 1.0, // multiplied by c
      timing: 1.0,
      quality: 0.9,
      uniqueness: 0.4,
      novelty: 0.3,
      urgency: 0.3,
      repetition: 0.5, // subtracted
      dampening: 0.6, // subtracted, × venue dampening 0–1
      proximity: 0.8, // with an origin (M4 plan D8)
      centrality: 0.2, // without one, in proximity's place (RECOMMENDATION_ENGINE §4)
      weather: 0, // no weather input in M3 (plan D7)
    },
    /** Impressions without engagement at which novelty reaches 0 and repetition starts. */
    repetitionFrom: 3,
    /** Impressions beyond `repetitionFrom` at which repetition reaches 1. */
    repetitionRamp: 3,
    /** Seeded jitter range: ± this much. */
    jitter: 0.05,
  },

  proximity: {
    /** proximity = exp(−walk_min / τ), τ = the default distance tolerance (§4). */
    tauMin: 25,
    /**
     * Without an origin: centrality = exp(−km from Union Station / this). Transit converges on the
     * core, so when we don't know where someone is, downtown is what most people reach most easily.
     * 8 km is about the old City of Toronto's reach: 2 km → 0.78, 8 km → 0.37, 20 km → 0.08.
     * Weighted 0.2 (proximity's 0.8 is four times that), so it only nudges near-ties.
     */
    centralityScaleKm: 8,
  },

  timing: {
    today: {
      peakFromMin: 30,
      peakToMin: 240,
      /** Starting in under 30 min: good, but a rush. */
      soonValue: 0.7,
      /** Starting later than the peak: falls linearly from 1 to `lateFloor` over this many minutes. */
      lateDecayMin: 480,
      lateFloor: 0.2,
      /** On now and started at most this long ago… */
      onNowGraceMin: 60,
      /** …with at least this long left. */
      onNowMinLeftMin: 60,
      onNowValue: 1.0,
      onNowEndingValue: 0.3,
      /** Started more than `onNowGraceMin` ago (not a run or all-day). */
      startedLongAgo: -0.5,
      /** Runs and all-day slots that are on now. */
      runOnNowValue: 0.6,
      runEndingValue: 0.2,
      /** An all-day slot that hasn't begun (tomorrow's, seen before 05:00): no peak, no countdown. */
      allDayNotYetValue: 0.2,
    },
    week: {
      base: 0.2,
      evening: 0.5,
      weekend: 0.3,
      booking: 0.1,
      /** Local hour from which a start counts as evening (until the 05:00 day boundary). */
      eveningFromHour: 17,
    },
    month: {
      base: 0.5,
      /** kind single with one slot: Month favours one-offs. */
      oneOff: 0.3,
    },
  },

  urgency: {
    /** A run/series whose final end falls inside the window. */
    endsInWindow: 0.6,
    /** …and either its last date is the only slot left, or it ends within this many hours. */
    endsVerySoonHours: 72,
    endsVerySoon: 1.0,
  },

  slate: {
    /** MMR λ and similarity parts (RECOMMENDATION_ENGINE §5, plus source per plan D5). */
    mmrLambda: 0.3,
    similarity: { category: 0.5, venue: 0.3, neighbourhood: 0.2, source: 0.2 },
    venueCapPerBlock: 2,
    categoryShare: 0.4,
    sourceShare: 0.5,
    /** Fewer eligible events than this = thin state. */
    thinBelow: 5,
    themesPerHorizon: { today: 2, week: 3, month: 3 } satisfies Record<Horizon, number>,
    theme: { target: 8, min: 3 },
    startingSoon: { target: 6, min: 1, withinMin: 180, ticketsWithinMin: 120, ticketsMax: 2 },
    library: {
      source: "tpl-events",
      target: 8,
      min: 3,
      /** Varied branches: one program per branch. */
      venueCap: 1,
      oneOffBonus: 0.3,
      uniquenessBonus: 0.2,
    },
    endingSoon: { target: 6, min: 3 },
    /** Today and Week, only with an origin: stated-free events within this estimated walk. */
    freeNearby: { target: 6, min: 3, maxWalkMin: 20 },
    planAhead: { target: 6, min: 3, minDaysOut: 3, minUniqueness: 0.7 },
    /**
     * "Make an afternoon of it" (MAP_AND_LOCATION §6, M5 plan D6), Today and Week only. DBSCAN
     * over events (eps metres, haversine; a core needs minPts events counting itself), then a
     * subset on at the same time for ≥ minOverlapMin inside one going-out day.
     */
    cluster: {
      epsM: 500,
      minPts: 3,
      minQuality: 0.5,
      minOverlapMin: 120,
      maxEvents: 5,
      /** One building is not "an afternoon out" (a TPL branch's programs): ≥ 2 venues… */
      minVenues: 2,
      /** …and the usual ≤ 2 per venue, so 3 events always span 2 venues. */
      venueCap: 2,
      /**
       * Two venue names this close count as one venue (TPL's "<branch> - Closed" listings, the
       * St. Lawrence Market's tents): a venue is a place, not a spelling.
       */
      samePlaceM: 150,
      /**
       * Library programs (slate.library.source) are at most half of a cluster: 1 of 3, 2 of 4 or 5.
       * Not the generic ≤ 50 %-per-source cap: with two sources that would hold every mixed
       * cluster to 4, and one library program in the pool would shrink a City cluster.
       */
      libraryShare: 0.5,
      /**
       * Slots longer than this (multi-week exhibit spans) or all-day carry no daily hours, so
       * "on at the same time" would be a guess. They stay out of clusters.
       */
      maxSlotHours: 12,
      /** Day part of the shared window's start (Toronto): before noon "day", from 17:00 "evening". */
      afternoonFromHour: 12,
      eveningFromHour: 17,
    },
    wildcard: { target: 2, min: 1, minQuality: 0.6, excludeTopCategories: 3 },
    /** MMR is applied to the first this-many items of More; the rest follow by score. */
    moreMmrDepth: 40,
  },

  themes: [
    { id: "live-music", title: "Live music", categories: ["music-nightlife"], subcategories: ["music", "concert", "jazz"] },
    { id: "exhibitions", title: "Exhibitions", categories: ["arts-exhibitions"], subcategories: ["arts-exhibits", "exhibits", "museum"] },
    { id: "stage-screen", title: "Stage & screen", categories: ["stage-screen"], subcategories: ["theatre", "film", "comedy", "dance"] },
    { id: "markets-food", title: "Markets & food", categories: ["food-markets"], subcategories: ["farmers-market", "food-culinary"] },
    { id: "outdoors", title: "Outdoors", categories: ["outdoors-active"], subcategories: ["run-walk", "environmental", "nature-and-the-environment"] },
    {
      id: "talks-workshops",
      title: "Talks & workshops",
      categories: [],
      subcategories: [
        "author-talks-and-lectures",
        "talks",
        "seminars-workshops",
        "crafts-and-hobbies",
        "3d-printing",
        "coding-and-robotics",
        "fabrication-studio",
      ],
    },
    { id: "community", title: "Community & culture", categories: ["community-culture"], subcategories: ["celebrations", "street-festival"] },
    { id: "family", title: "For families", categories: ["family"], subcategories: ["family-children", "reading-programs-and-storytimes"] },
  ] satisfies readonly ThemeDefinition[] as readonly ThemeDefinition[],

  explain: {
    /** Carousel cards at index 0, 4, 8… may carry an explanation. */
    carouselEvery: 4,
    /** "Starts in N min" only within this many minutes. */
    startsWithinMin: 240,
    relevanceMinConfidence: 0.5,
    relevanceMinAffinity: 0.3,
    /** "Ends Sunday" names the weekday within this many days, else the date. */
    endsWeekdayWithinDays: 6,
  },

  buckets: {
    familiarMinAffinity: 0.3,
  },
} as const;

export type RankingConfig = typeof rankingConfig;
