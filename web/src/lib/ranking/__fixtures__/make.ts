import type { Candidate, CandidatesResponse, HorizonWindow } from "@/lib/contracts";
import { EMPTY_SIGNALS } from "../signals";
import { NO_FILTERS, type RankingInput } from "../types";
import weekJson from "./week-real.json";

/** The real week payload (2026-11-30): 592 events, 437 TPL + 155 City. */
export const weekReal = weekJson as unknown as CandidatesResponse;
export const weekNow = new Date(weekReal.window.start);

export function weekInput(overrides: Partial<RankingInput> = {}): RankingInput {
  return {
    candidates: weekReal.candidates,
    window: weekReal.window,
    now: weekNow,
    filters: NO_FILTERS,
    signals: EMPTY_SIGNALS,
    saved: new Set(),
    seed: 1,
    personalisation: true,
    ...overrides,
  };
}

let counter = 0;

/** A hand-built candidate with neutral defaults; override what the test is about. */
export function makeCandidate(overrides: Partial<Candidate> = {}): Candidate {
  counter += 1;
  return {
    id: `c${counter}`,
    slug: `c${counter}`,
    title: `Event ${counter}`,
    category: "arts-exhibitions",
    subcategories: [],
    kind: "single",
    slots: [{ start: "2026-12-05T00:00:00Z", end: "2026-12-05T02:00:00Z", allDay: false }],
    slotCount: 1,
    finalEnd: "2026-12-05T02:00:00Z",
    lat: 43.65,
    lng: -79.38,
    venue: `Venue ${counter}`,
    neighbourhood: `Hood ${counter}`,
    price: { status: "paid", min: 20, max: 20, currency: "CAD" },
    image: null,
    quality: 0.8,
    uniqueness: 0.5,
    sources: ["toronto-open-data-events"],
    duplicateGroup: null,
    facts: {},
    verifiedAt: "2026-11-30T07:00:00Z",
    ...overrides,
  };
}

export function windowOf(horizon: HorizonWindow["horizon"], start: string, end: string): HorizonWindow {
  return { horizon, start, end };
}

/** `n` candidates cloned from the real fixture with fresh ids (for performance runs). */
export function scaledCandidates(n: number): Candidate[] {
  const base = weekReal.candidates;
  return Array.from({ length: n }, (_, i) => {
    const c = base[i % base.length]!;
    return { ...c, id: `${c.id}#${i}`, slug: `${c.slug}-${i}` };
  });
}
