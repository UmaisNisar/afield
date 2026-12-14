import { composeFeedDetailed } from "./slate";
import type { Feed, RankingInput } from "./types";

/**
 * The on-device ranker's public surface (RECOMMENDATION_ENGINE.md). Pure: no DOM, no network,
 * no randomness beyond the seed in the input.
 */
export function composeFeed(input: RankingInput): Feed {
  const detailed = composeFeedDetailed(input);
  return {
    eligible: detailed.eligible,
    thin: detailed.thin,
    blocks: detailed.blocks.map(({ id, kind, title, presentation, items, cluster }) =>
      cluster ? { id, kind, title, presentation, items, cluster } : { id, kind, title, presentation, items },
    ),
  };
}

export { rankList } from "./slate";
export { applyFilters, isFree, isUnder25, matchesFilters, withinWalk } from "./filters";
export { explanationText } from "./explain";
export { feedKey, windowEnded } from "./feed-key";
export { nextSlot } from "./score";
export { EMPTY_SIGNALS, summariseSignals } from "./signals";
export { dailySeed } from "./seed";
export { rankingConfig } from "./config";
// M6
export { signalFields, priceBand, timeBucket, bucketFor, neighbours, type SignalFields } from "./profile";
// Surprise and describeProfile are imported from their own modules ("./surprise", "./describe"):
// re-exported here they stayed in Discover's first load although only lazy sheets use them (M8 S6).
export { allocate, type Allocation } from "./bandit";
// M7
export { badWeather, slotWeather, toHours, weatherFit, weatherOutlook } from "./weather";
export * from "./types";
