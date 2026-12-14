import type { Category, Horizon, SignalType, SlateBucket } from "@/lib/contracts";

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
      directions: 1.0, // M6
      map_select: 0.1, // M6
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
      weather: 0.3, // M7: weather_fit, only with a forecast and a setting feature (§4)
      price: 0.3, // M6: price_fit, multiplied by c (RECOMMENDATION_ENGINE §4)
      featured: 0.25, // big-events D5: × 1 when the City marks it a headline event (facts.featured)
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
      /**
       * A slot at least this long is open hours you drop into (a market, fair or exhibition open
       * 10–9), so it counts as run-like: not "started long ago" an hour after opening.
       */
      dropInMinHours: 5,
      /** Runs, all-day slots and long (drop-in) slots that are on now. */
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
    /** big-events D6: "Big this season", the City's featured events, every horizon. Under `min`, no block. */
    season: { target: 6, min: 2 },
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
    /** M6 plan D4: adjacent = own affinity below familiar, and a graph neighbour at or above this. */
    adjacentNeighbourMinAffinity: 0.3,
    /** M6 plan D4: everything else is a wildcard when its quality is at least this (else "quality"). */
    wildcardMinQuality: 0.6,
  },

  /** M6 plan D1: the profile dimensions beyond category. Same weights × two half-lives. */
  profile: {
    /** Sparse: only the strongest this-many subcategories are kept (by |affinity|). */
    subcategoryTop: 24,
    neighbourhoodTop: 10,
    /** A signal records at most this many subcategories, each at most this long. */
    subcategoriesPerSignal: 6,
    subcategoryMaxLength: 64,
    /** M7: a signal records at most this many topics (the enricher writes 1–3). */
    topicsPerSignal: 3,
    /** A slot longer than this (a multi-week span) or all-day has no time of day. */
    maxTimedSlotHours: 12,
    /** Toronto start hour of each part of the going-out day (late runs to the 05:00 boundary). */
    dayParts: { morning: 5, afternoon: 12, evening: 17, late: 22 },
    /** Stated price bands: free, ≤ $25, ≤ $60, > $60. Unknown and pwyc have none. */
    priceBands: { under25: 25, under60: 60 },
  },

  /**
   * M6 plan D3: relevance = clamp(Σ weight × affinity, −1, 1). A dimension with no evidence gives 0
   * and its weight is not redistributed. M7 adds topic (a cleaner companion to the source tags),
   * setting and social on top, so an event without features ranks exactly as in M6.
   */
  relevance: { category: 0.5, subcategory: 0.2, time: 0.15, neighbourhood: 0.15, topic: 0.15, setting: 0.1, social: 0.1 },

  /**
   * M7 weather_fit (RECOMMENDATION_ENGINE §4): an hour is bad at ≥ 60 % likelihood of precipitation
   * (any kind), below −10 °C or above 32 °C; a slot is bad when most of its representative hours are
   * (all-day: 12:00 and 15:00 Toronto; otherwise hourly from the start up to min(end, start + 3 h)).
   * Outdoor −0.6, indoor +0.2, mixed 0. Nothing is hidden because of weather.
   */
  weather: {
    rainFromPct: 60,
    coldBelowC: -10,
    heatAboveC: 32,
    allDayHours: [12, 15],
    slotHours: 3,
    outdoor: -0.6,
    indoor: 0.2,
    mixed: 0,
  },

  /**
   * M6 plan D4: a hand-made adjacency graph over the 8 families (undirected). "Close to" means a
   * person who likes one end may well like the other; it never says anything about the person.
   */
  adjacency: {
    edges: [
      ["music-nightlife", "stage-screen"],
      ["music-nightlife", "community-culture"],
      ["music-nightlife", "food-markets"],
      ["arts-exhibitions", "stage-screen"],
      ["arts-exhibitions", "learn-make"],
      ["arts-exhibitions", "community-culture"],
      ["stage-screen", "family"],
      ["food-markets", "community-culture"],
      ["food-markets", "outdoors-active"],
      ["outdoors-active", "family"],
      ["learn-make", "family"],
      ["community-culture", "family"],
    ] satisfies readonly (readonly [Category, Category])[] as readonly (readonly [Category, Category])[],
    /** "Close to the {phrase} you save": a plain noun phrase per family. */
    phrases: {
      "music-nightlife": "music and nightlife",
      "arts-exhibitions": "art and exhibitions",
      "stage-screen": "stage and screen events",
      "food-markets": "markets and food",
      "outdoors-active": "outdoor events",
      "learn-make": "talks and workshops",
      "community-culture": "community events",
      family: "family events",
    } satisfies Record<Category, string> as Readonly<Record<Category, string>>,
    /**
     * Decayed net saves in the neighbour family needed to say "you save": 0.5 = one current save
     * from the last 90 days (a save decays below 1 within milliseconds, so 1 needed two).
     */
    savedMin: 0.5,
  },

  /** M6 plan D5: a Beta(1,1)-Bernoulli bandit per bucket, blended with the prior and clamped. */
  bandit: {
    /** Signals more than this far apart start a new session. */
    sessionGapMin: 30,
    /** Trials and successes decay with the long half-life, so old sessions fade. */
    countHalfLifeDays: 90,
    prior: { familiar: 0.6, adjacent: 0.25, wildcard: 0.15 },
    /**
     * Blend: share = (1 − β)·prior + β·sample, with β = sessions / (sessions + this). Ten sessions of
     * evidence weigh as much as the prior.
     */
    priorSessions: 10,
    wildcardMin: 0.1,
    wildcardMax: 0.35,
    /** Below this c the familiar share shrinks linearly towards 0 and quality fills the rest. */
    fullFamiliarFromC: 0.5,
  },

  /** M6: where the allocation applies (plan D5). */
  allocation: {
    /** Buckets the head of More is drawn from, in tie order. */
    buckets: ["familiar", "adjacent", "wildcard", "quality"] satisfies readonly SlateBucket[] as readonly SlateBucket[],
  },

  /** M6 plan D6, UX_DESIGN §3.5: three slots, each with an honest pick or none. */
  surprise: {
    closeBy: {
      /** With an origin: estimated walk at most this. */
      maxWalkMin: 15,
      /** Without one: within this many km of Union Station (the central neighbourhoods). */
      centralKm: 3,
      /** Starting within this many minutes, or on now. */
      startsWithinMin: 240,
    },
    different: { minQuality: 0.6, /** A family counts as engaged at this affinity or above. */ engagedMinAffinity: 0.05 },
    worthTheTrip: { minQuality: 0.7, minUniqueness: 0.7, /** rank = quality + uniqueness + this × score */ scoreShare: 0.1 },
    /** Toronto hour from which only nightlife is offered, until the 05:00 boundary. */
    nightFromHour: 22,
    nightCategory: "music-nightlife" satisfies Category as Category,
  },

  /** M6 plan D7: what "Why am I seeing this" may name. Impressions never count. */
  describe: {
    minConfidence: 0.5,
    minAffinity: 0.3,
    /** A dimension is named only with at least this much weighted evidence of its own. */
    minDimensionEvidence: 2,
    maxCategories: 3,
    /** Decayed net saves behind a value before it may be called "saving": 0.5 = one standing save from the last 90 days. */
    savedMin: 0.5,
  },
} as const;

export type RankingConfig = typeof rankingConfig;
