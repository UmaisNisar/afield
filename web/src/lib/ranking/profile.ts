import { CATEGORIES, type Candidate, type Category, type DayPart, type DayType, type Price, type PriceBand, type SignalEvent, type SlateBucket, type Slot, type TimeBucket } from "@/lib/contracts";
import { DAY_BOUNDARY_HOUR } from "@/lib/time/horizon";
import { torontoParts, type TorontoParts } from "@/lib/time/toronto";
import { rankingConfig } from "./config";

/**
 * M6 profile helpers (plan D1, D2, D4): the extra fields a signal records, and the bucket a card
 * falls in. Pure. Every field is a property of the *event* (its price, its time, its venue's
 * neighbourhood), never of the person: no location, no inferred trait (PRIVACY §2).
 */

const P = rankingConfig.profile;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Stated price only: free, ≤ $25, ≤ $60, > $60, by the cheapest stated price (`min`, else `max`), so
 * a $10–$100 event is "under $25", not "over $60". Unknown and pay-what-you-can → null (never free).
 */
export function priceBand(price: Price): PriceBand | null {
  if (price.status === "free") return "free";
  if (price.status !== "paid") return null;
  const stated = price.min ?? price.max;
  if (stated === null) return null;
  // A "paid" $0 stays a paid band: only the source's own "free" status is free (as in isFree).
  if (stated <= P.priceBands.under25) return "under25";
  if (stated <= P.priceBands.under60) return "under60";
  return "over60";
}

function dayPartOf(hour: number): DayPart {
  const d = P.dayParts;
  if (hour >= d.late || hour < DAY_BOUNDARY_HOUR) return "late";
  if (hour >= d.evening) return "evening";
  if (hour >= d.afternoon) return "afternoon";
  return "morning";
}

const partsCache = new Map<number, TorontoParts>();
function cachedParts(ms: number): TorontoParts {
  let p = partsCache.get(ms);
  if (!p) {
    if (partsCache.size > 4096) partsCache.clear();
    p = torontoParts(new Date(ms));
    partsCache.set(ms, p);
  }
  return p;
}

/**
 * The slot's start as time of day × weekday/weekend, in Toronto, on the going-out day: 01:00 Sunday
 * is Saturday late. Friday evening and late count as weekend (as in timing(week)). All-day slots and
 * slots over 12 h have no time of day: null.
 */
export function timeBucket(slot: Slot): TimeBucket | null {
  if (slot.allDay) return null;
  const start = Date.parse(slot.start);
  if (slot.end !== null && Date.parse(slot.end) - start > P.maxTimedSlotHours * HOUR_MS) return null;
  const p = cachedParts(start);
  const part = dayPartOf(p.hour);
  const dayOf = p.hour < DAY_BOUNDARY_HOUR ? (p.weekday + 6) % 7 : p.weekday;
  const weekend = dayOf === 6 || dayOf === 0 || (dayOf === 5 && (part === "evening" || part === "late"));
  return `${weekend ? "weekend" : "weekday"}-${part}`;
}

const DAY_PARTS: readonly DayPart[] = ["morning", "afternoon", "evening", "late"];
const SPLIT = new Map<TimeBucket, { dayType: DayType; dayPart: DayPart }>(
  (["weekday", "weekend"] as const).flatMap((dayType) => DAY_PARTS.map((dayPart) => [`${dayType}-${dayPart}`, { dayType, dayPart }] as const)),
);

/** "weekend-evening" → { dayType: "weekend", dayPart: "evening" }. */
export function splitTimeBucket(bucket: TimeBucket): { dayType: DayType; dayPart: DayPart } {
  return SPLIT.get(bucket)!;
}

export type SignalFields = Required<Pick<SignalEvent, "subcategories" | "priceBand" | "timeBucket" | "neighbourhood">> &
  Pick<SignalEvent, "bucket" | "topics" | "setting" | "social">;

/**
 * The M6 fields for a signal about `candidate`, as shown in `slot` (null when the signal isn't about
 * one placement, e.g. from the detail page without a slot: no time of day then). `bucket` is the
 * FeedItem's bucket when the card came from a ranked slate; leave it out otherwise.
 *
 *   recordSignal({ type: "save", eventId: c.id, category: c.category, venue: c.venue,
 *                  ...signalFields(c, item.slot, item.bucket) })
 */
export function signalFields(
  candidate: Pick<Candidate, "subcategories" | "price" | "neighbourhood" | "features">,
  slot: Slot | null,
  bucket?: SlateBucket,
): SignalFields {
  const subcategories = candidate.subcategories
    .filter((s) => typeof s === "string" && s.length > 0)
    .slice(0, P.subcategoriesPerSignal)
    .map((s) => s.slice(0, P.subcategoryMaxLength));
  const fields: SignalFields = {
    subcategories,
    priceBand: priceBand(candidate.price),
    timeBucket: slot ? timeBucket(slot) : null,
    neighbourhood: candidate.neighbourhood,
  };
  if (bucket) fields.bucket = bucket;
  // M7: the ranking features, only where the candidate has them (the event page has none).
  const f = candidate.features;
  if (f?.topics?.length) fields.topics = f.topics.slice(0, P.topicsPerSignal);
  if (f?.setting) fields.setting = f.setting;
  if (f?.social) fields.social = f.social;
  return fields;
}

/* ---------------------------------------------------------------- adjacency and buckets */

const NEIGHBOURS: Readonly<Record<Category, readonly Category[]>> = (() => {
  const out = {} as Record<Category, Category[]>;
  for (const c of CATEGORIES) out[c] = [];
  for (const [a, b] of rankingConfig.adjacency.edges) {
    if (!out[a].includes(b)) out[a].push(b);
    if (!out[b].includes(a)) out[b].push(a);
  }
  return out;
})();

/** The families next to `category` in the hand-made graph (config.adjacency.edges), both ways. */
export function neighbours(category: Category): readonly Category[] {
  return NEIGHBOURS[category];
}

/**
 * Plan D4. With c = 0 nothing is known and every card is "quality" (the cold-start feed).
 *   familiar  affinity ≥ 0.3
 *   adjacent  affinity < 0.3 and a graph neighbour with affinity ≥ 0.3
 *   wildcard  everything else with quality ≥ 0.6
 *   quality   the rest
 * Also "quality" while no family reaches 0.3: a wildcard is "outside the usual", and with no
 * familiar family there is no usual yet (one long view would otherwise make every card a wildcard).
 */
export function bucketFor(category: Category, quality: number, affinity: Readonly<Record<Category, number>>, c: number): SlateBucket {
  const B = rankingConfig.buckets;
  if (c <= 0 || !CATEGORIES.some((k) => affinity[k] >= B.familiarMinAffinity)) return "quality";
  if (affinity[category] >= B.familiarMinAffinity) return "familiar";
  if (NEIGHBOURS[category].some((n) => affinity[n] >= B.adjacentNeighbourMinAffinity)) return "adjacent";
  if (quality >= B.wildcardMinQuality) return "wildcard";
  return "quality";
}

/**
 * The liked neighbour that grounds "Close to the … you save": a graph neighbour of `category` with
 * affinity ≥ 0.3 *and* at least one decayed net save. The one with most saves wins (ties: graph
 * order). null = no neighbour can be named truthfully.
 */
export function savedNeighbour(
  category: Category,
  affinity: Readonly<Record<Category, number>>,
  savedByCategory: Readonly<Record<Category, number>>,
): Category | null {
  let best: Category | null = null;
  for (const n of NEIGHBOURS[category]) {
    if (affinity[n] < rankingConfig.buckets.adjacentNeighbourMinAffinity) continue;
    if (savedByCategory[n] < rankingConfig.adjacency.savedMin) continue;
    if (best === null || savedByCategory[n] > savedByCategory[best]) best = n;
  }
  return best;
}
