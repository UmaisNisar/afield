import "server-only";
import type { Candidate, CandidatesResponse, Horizon } from "@/lib/contracts";
import { query } from "@/lib/db/pool";
import { horizonWindow, nextDayBoundary, slotOverlaps } from "@/lib/time/horizon";
import { compareStrings, isCategory, isoOrNull, numberOrNull, stringArray, toFacts, toFeatures, toImage, toKind, toPrice, toSlot } from "./mappers";
import { memoize } from "./memo";

/** Slots per candidate on the wire; slotCount still counts all of them. */
const MAX_SLOTS = 4;

interface FeedRow {
  event_id: string;
  slug: string;
  title: string;
  category: string;
  subcategories: string[] | null;
  kind: string;
  starts_at: Date;
  ends_at: Date | null;
  all_day: boolean;
  lat: number | null;
  lng: number | null;
  venue_name: string | null;
  neighbourhood_name: string | null;
  price_status: string;
  price_min: string | null;
  price_max: string | null;
  currency: string | null;
  image: unknown;
  quality: string;
  uniqueness: string | null;
  attributes: unknown;
  duplicate_group: string | null;
  source_keys: string[] | null;
  last_verified_at: Date | null;
  final_ends_at: Date;
}

// One row per occurrence overlapping [start, end). effective_ends_at mirrors effectiveEnd() in
// lib/time/horizon.ts (unknown end = start + 3 h, all-day without end = 24 h).
const FEED_SQL = `
SELECT event_id, slug, title, category, subcategories, kind, starts_at, ends_at, all_day,
       lat, lng, venue_name, neighbourhood_name, price_status, price_min, price_max, currency,
       image, quality, uniqueness, attributes, duplicate_group, source_keys, last_verified_at,
       final_ends_at
FROM v_feed_candidates
WHERE starts_at < $2::timestamptz AND effective_ends_at > $1::timestamptz
ORDER BY event_id, starts_at, occurrence_id`;

/** Everything happening in a horizon, grouped by event. Uncached: see getCandidatesCached. */
export async function getCandidates(horizon: Horizon, now: Date = new Date()): Promise<CandidatesResponse> {
  const window = horizonWindow(horizon, now);
  const rows = await query<FeedRow>(FEED_SQL, [window.start, window.end]);

  const byEvent = new Map<string, { first: FeedRow; slots: Candidate["slots"] }>();
  let dataAsOf: number | null = null;
  for (const row of rows) {
    const slot = toSlot(row.starts_at, row.ends_at, row.all_day);
    if (!slot || !slotOverlaps(slot, window)) continue;
    const entry = byEvent.get(row.event_id);
    if (entry) entry.slots.push(slot);
    else byEvent.set(row.event_id, { first: row, slots: [slot] });
    const verified = row.last_verified_at?.getTime();
    if (verified !== undefined && (dataAsOf === null || verified > dataAsOf)) dataAsOf = verified;
  }

  const candidates: Candidate[] = [];
  for (const { first: r, slots } of byEvent.values()) {
    const candidate = toCandidate(r, slots);
    if (candidate) candidates.push(candidate);
  }
  candidates.sort((a, b) => compareStrings(a.slots[0]!.start, b.slots[0]!.start) || compareStrings(a.id, b.id));

  return {
    window,
    generatedAt: now.toISOString(),
    dataAsOf: dataAsOf === null ? null : new Date(dataAsOf).toISOString(),
    candidates,
  };
}

function toCandidate(r: FeedRow, slots: Candidate["slots"]): Candidate | null {
  // Rows that can't satisfy the contract are dropped, never patched with invented values.
  const finalEnd = isoOrNull(r.final_ends_at);
  const verifiedAt = isoOrNull(r.last_verified_at);
  const quality = numberOrNull(r.quality);
  if (!isCategory(r.category) || r.lat === null || r.lng === null || !finalEnd || !verifiedAt || quality === null) return null;
  slots.sort((a, b) => compareStrings(a.start, b.start));
  const features = toFeatures(r.attributes);
  return {
    id: r.event_id,
    slug: r.slug,
    title: r.title,
    category: r.category,
    subcategories: stringArray(r.subcategories),
    kind: toKind(r.kind),
    slots: slots.slice(0, MAX_SLOTS),
    slotCount: slots.length,
    finalEnd,
    lat: r.lat,
    lng: r.lng,
    venue: r.venue_name,
    neighbourhood: r.neighbourhood_name,
    price: toPrice(r.price_status, r.price_min, r.price_max, r.currency),
    image: toImage(r.image, r.title),
    quality,
    // A ranking input only, never displayed; an unscored (NULL) event ranks as not unique.
    uniqueness: numberOrNull(r.uniqueness) ?? 0,
    sources: stringArray(r.source_keys),
    duplicateGroup: r.duplicate_group,
    facts: toFacts(r.attributes),
    // M7: ranking-only; the key is left out when nothing is known (payload size).
    ...(features ? { features } : {}),
    verifiedAt,
  };
}

/** Rebuild a horizon at most every 10 minutes per server instance (the CDN caches it too). */
export const CANDIDATES_TTL_MS = 10 * 60 * 1000;

/**
 * The 10-minute memo, scoped to one going-out day. Every horizon's window ends on a 05:00 boundary,
 * so when the next boundary moves the whole memo is dropped: a "today" built at 04:58 (ending 05:00)
 * is never served at 05:00 or later.
 */
export function candidatesMemo(
  load: (horizon: Horizon, now: Date) => Promise<CandidatesResponse>,
  clock: () => number = Date.now,
): (horizon: Horizon) => Promise<CandidatesResponse> {
  let day: { boundary: number; get: (horizon: Horizon) => Promise<CandidatesResponse> } | null = null;
  return (horizon) => {
    const boundary = nextDayBoundary(new Date(clock())).getTime();
    if (day?.boundary !== boundary) {
      day = { boundary, get: memoize((h: Horizon) => load(h, new Date(clock())), CANDIDATES_TTL_MS, clock) };
    }
    return day.get(horizon);
  };
}

const cached = candidatesMemo(getCandidates);

export function getCandidatesCached(horizon: Horizon): Promise<CandidatesResponse> {
  return cached(horizon);
}

const CDN_FRESH_S = 600;
const CDN_STALE_S = 3600;

/**
 * Cache-Control for a candidates payload. Browsers never reuse it (max-age=0). The CDN keeps it for
 * up to 10 minutes but never past window.end; "today" gets no stale-while-revalidate (a stale today
 * is an empty Today), week and month get it capped so fresh + stale still ends before window.end.
 * On Vercel, s-maxage and stale-while-revalidate are consumed by the CDN and not sent to browsers.
 */
export function candidatesCacheControl(response: CandidatesResponse, now: number = Date.now()): string {
  const remaining = Math.floor((Date.parse(response.window.end) - now) / 1000);
  const fresh = Math.max(1, Math.min(CDN_FRESH_S, remaining));
  if (response.window.horizon === "today") return `public, max-age=0, s-maxage=${fresh}, must-revalidate`;
  const stale = Math.min(CDN_STALE_S, remaining - fresh);
  return stale > 0
    ? `public, max-age=0, s-maxage=${fresh}, stale-while-revalidate=${stale}`
    : `public, max-age=0, s-maxage=${fresh}`;
}
