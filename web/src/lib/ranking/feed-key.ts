import type { CandidatesResponse } from "@/lib/contracts";

export interface FeedKeyInput {
  /** The serialised DiscoveryContext without the search query (horizon + filters). */
  context: string;
  data: Pick<CandidatesResponse, "window" | "generatedAt" | "candidates">;
  seed: number;
  personalisation: boolean;
  now: Date;
  /** Origin.key ("gps:…" / "start:…"), or null/absent without one. Only its change re-ranks. */
  origin?: string | null;
}

/** Has this payload's window ended? An ended window describes nothing that is still on. */
export function windowEnded(window: CandidatesResponse["window"], now: Date): boolean {
  return Date.parse(window.end) <= now.getTime();
}

/**
 * The identity of a ranked feed. Discover re-ranks when it changes and keeps the on-screen
 * snapshot otherwise (impressions, saves and clock ticks never reshuffle what is on screen).
 * null = don't rank: an ended window is never ranked, or it would read as "nothing on today".
 */
export function feedKey({ context, data, seed, personalisation, now, origin = null }: FeedKeyInput): string | null {
  if (windowEnded(data.window, now)) return null;
  const w = data.window;
  return [context, w.horizon, w.start, w.end, data.generatedAt, data.candidates.length, seed, personalisation, origin ?? ""].join("|");
}
