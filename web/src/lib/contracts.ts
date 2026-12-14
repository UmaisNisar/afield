/**
 * The shared contract for M3. Owned by the coordinator: workstreams import from here and never
 * redefine these shapes. Changing a type here is a cross-team change (see .claude/plans/m3).
 *
 * Server → client JSON (API routes) and the on-device pieces (ranking, storage, UI) all meet here.
 * Dates are ISO-8601 UTC strings on the wire ("2026-12-05T19:00:00Z").
 */

/* ---------------------------------------------------------------- domain vocabulary */

export const HORIZONS = ["today", "week", "month"] as const;
export type Horizon = (typeof HORIZONS)[number];

/** The eight families (DESIGN_SYSTEM §1), as stored in the `event_category` enum. */
export const CATEGORIES = [
  "music-nightlife",
  "arts-exhibitions",
  "stage-screen",
  "food-markets",
  "outdoors-active",
  "learn-make",
  "community-culture",
  "family",
] as const;
export type Category = (typeof CATEGORIES)[number];

export type EventKind = "single" | "run" | "series";
export type EventStatus = "scheduled" | "cancelled" | "postponed" | "sold_out" | "moved_online" | "unlisted";
export type PriceStatus = "free" | "paid" | "pwyc" | "unknown";

/** Source keys as in the `sources` table. Unknown keys may appear later: treat as opaque strings. */
export const SOURCE_KEYS = { city: "toronto-open-data-events", tpl: "tpl-events", ticketmaster: "ticketmaster" } as const;
export type SourceKey = string;

/* ---------------------------------------------------------------- shared value objects */

/** One time slot. `end` null = the source gave no end. All-day slots run to the next Toronto midnight. */
export interface Slot {
  start: string;
  end: string | null;
  allDay: boolean;
}

/**
 * Price as the source states it. `unknown` is NOT free: it renders as "Price not listed".
 * min/max are only set when the source gave amounts.
 */
export interface Price {
  status: PriceStatus;
  min: number | null;
  max: number | null;
  currency: string | null;
}

/**
 * An image we may display (DESIGN_SYSTEM §7, CLAUDE.md hard rule 3).
 * kind "event": the event's own image (today: Ticketmaster only). kind "venue": a credited photo
 * of the venue. No image at all → the UI renders a typographic poster; never anything else.
 */
export interface DisplayImage {
  kind: "event" | "venue";
  url: string;
  width: number | null;
  height: number | null;
  /** Dominant colour "#rrggbb" for the loading background, when known. */
  color: string | null;
  alt: string | null;
  /** Required for kind "venue"; shown wherever the image is shown. */
  credit: string | null;
}

/* ---------------------------------------------------------------- M7: ranking-only features */

export const SETTINGS = ["indoor", "outdoor", "mixed"] as const;
export type Setting = (typeof SETTINGS)[number];
export const SOCIAL_MODES = ["solo-friendly", "social"] as const;
export type SocialMode = (typeof SOCIAL_MODES)[number];

/**
 * M7: the AI topic vocabulary (31), grouped by family. Mirrors
 * ingest/Afield.Ingest/Enrichment/Vocabulary.cs; lib/server/vocabulary.test.ts fails when they drift.
 */
export const TOPICS_BY_FAMILY = {
  "music-nightlife": ["live-music", "classical-music", "dj-dance-party", "music-making"],
  "arts-exhibitions": ["visual-art", "museums-history", "design-architecture"],
  "stage-screen": ["theatre", "comedy", "film", "dance-performance"],
  "food-markets": ["food-drink", "markets-fairs", "cooking"],
  "outdoors-active": ["nature-parks", "sports-fitness", "walks-tours", "gardening"],
  "learn-make": ["books-reading", "writing", "technology", "crafts-making", "talks-lectures", "languages", "science"],
  "community-culture": ["festivals-celebrations", "social-meetups", "games-hobbies"],
  family: ["kids-activities", "storytime", "teens"],
} as const satisfies Record<Category, readonly string[]>;
export type Topic = (typeof TOPICS_BY_FAMILY)[Category][number];
export const TOPICS: readonly Topic[] = Object.values(TOPICS_BY_FAMILY).flat();

/**
 * M7: what ranking may use about an event beyond its facts, from attributes of any known provenance
 * (source, venue, rule:…, ai:…; ingestion lets source/venue win). NEVER rendered and never the
 * ground of an explanation (hard rule 5, EVENT_DATA_MODEL §2): a sentence about the setting reads
 * `facts.setting`, which only source/venue can fill. Absent keys = unknown.
 */
export interface CandidateFeatures {
  setting?: Setting;
  social?: SocialMode;
  /** 1–3 from TOPICS. */
  topics?: Topic[];
}

/** Facts with source/venue provenance only (rule/ai attributes never reach the UI as fact). */
export interface EventFacts {
  /** As the source writes it, e.g. "19+". */
  age?: string;
  /** Source codes, e.g. ["accessible_event", "accessible_washroom", "accessible_parking"]; lib/format labels them. */
  accessibility?: string[];
  /** Source code, e.g. "required" | "none" (others possible; label unknown codes generically or not at all). */
  booking?: string;
  /** e.g. ["English", "French"] */
  languages?: string[];
  setting?: Setting;
  /** The City marks it a headline event (featured_event = Yes). Source-stated only; never false. */
  featured?: true;
}

/* ---------------------------------------------------------------- GET /api/candidates?h= */

/**
 * One event in a horizon. Built from v_feed_candidates (one row per occurrence) grouped by event.
 */
export interface Candidate {
  id: string;
  slug: string;
  title: string;
  category: Category;
  subcategories: string[];
  kind: EventKind;
  /** Slots overlapping the horizon window, earliest first, at most 4. Never empty. */
  slots: Slot[];
  /** How many slots overlap the window (may exceed slots.length). */
  slotCount: number;
  /**
   * Effective end of the event's LAST slot across all its slots (v_feed_candidates.final_ends_at,
   * not limited to the 35-day view). Grounds "Ends Sunday" / "Last chance" for runs and series.
   */
  finalEnd: string;
  lat: number;
  lng: number;
  venue: string | null;
  neighbourhood: string | null;
  price: Price;
  image: DisplayImage | null;
  /** Ingestion scores, 0–1 (EVENT_DATA_MODEL §5). */
  quality: number;
  uniqueness: number;
  sources: SourceKey[];
  /** Set on both events of a possible-duplicate pair; never show two with the same group together. */
  duplicateGroup: string | null;
  facts: EventFacts;
  /** M7: ranking-only, absent when nothing is known. Never shown (see CandidateFeatures). */
  features?: CandidateFeatures;
  /** When ingestion last saw this event at its source. */
  verifiedAt: string;
}

export interface HorizonWindow {
  horizon: Horizon;
  /** Inclusive start (the request time, rounded down to the minute). */
  start: string;
  /** Exclusive end, a Toronto-local boundary (see lib/time/horizon.ts). */
  end: string;
}

export interface CandidatesResponse {
  window: HorizonWindow;
  /** When this payload was built (CDN-cached for up to 10 min). */
  generatedAt: string;
  /** The newest verifiedAt in the read model: how fresh the data is. null if empty. */
  dataAsOf: string | null;
  candidates: Candidate[];
}

/* ---------------------------------------------------------------- GET /api/search?q= */

export interface SearchResult {
  id: string;
  slug: string;
  title: string;
  category: Category;
  kind: EventKind;
  venue: string | null;
  neighbourhood: string | null;
  next: Slot;
  price: Price;
  lat: number | null;
  lng: number | null;
  sources: SourceKey[];
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
}

/* ---------------------------------------------------------------- event detail (page + /api/e/[id]) */

export interface SourceRef {
  key: SourceKey;
  name: string;
  attribution: string | null;
  /** https only; null when the source gave none or it failed validation. */
  url: string | null;
}

export interface EventDetail {
  id: string;
  slug: string;
  title: string;
  /** Plain text. `summaryProvenance` "ai:…" must be labelled as a summary, never as fact. */
  summary: string | null;
  summaryProvenance: string | null;
  /** Plain text from the source (sanitised at ingestion), or null. */
  description: string | null;
  category: Category;
  subcategories: string[];
  kind: EventKind;
  status: EventStatus;
  venue: string | null;
  venueAddress: string | null;
  /** https only */
  venueWebsite: string | null;
  lat: number | null;
  lng: number | null;
  neighbourhood: string | null;
  price: Price;
  image: DisplayImage | null;
  /** https only */
  primaryUrl: string | null;
  /** https only */
  ticketUrl: string | null;
  facts: EventFacts;
  /** Upcoming slots (not ended), earliest first, at most 60. Empty = nothing upcoming. */
  slots: Slot[];
  sources: SourceRef[];
  verifiedAt: string | null;
  /**
   * M5: at most 2, rapid (subway/LRT) first. `[]` = the TTC reference is loaded and nothing is in
   * range. `null` = not known (no point, reference not loaded, or a read model without M5): the UI
   * then says nothing about transit, never "no stop nearby".
   */
  transit: TransitStop[] | null;
  /** M5: at most 3 Green P lots within 600 m, nearest first. `[]` and `null` as for `transit`. */
  parking: ParkingLot[] | null;
}

export type TransitMode = "subway" | "lrt" | "streetcar";

/** A TTC stop near the venue (TTC GTFS). Name and routes are verified; `metres` is straight-line. */
export interface TransitStop {
  name: string;
  mode: TransitMode;
  /** Route names as GTFS gives them, e.g. ["Line 2 Bloor-Danforth"] or ["510 Spadina"]. */
  routes: string[];
  /** Integer straight-line metres from the event's point, 0–5000. */
  metres: number;
  lat: number;
  lng: number;
}

export type ParkingKind = "garage" | "surface";

/**
 * A Green P lot present in both the 2019 locations and the latest occupancy quarter (plan D1).
 * Live free spaces don't exist in any public data and are never part of this shape.
 */
export interface ParkingLot {
  name: string;
  /** Car-park number, e.g. "CP1". */
  number: string | null;
  kind: ParkingKind;
  capacity: number | null;
  /** Average daily peak occupancy, 0–100, for `period`. An average, never live. */
  peakPct: number | null;
  /** e.g. "2026 Q3" */
  period: string | null;
  /** The 2019 rate text as published, e.g. "$2.50 / Half Hour". An estimate today. */
  rate: string | null;
  /** e.g. "2019" */
  rateAsOf: string | null;
  metres: number;
  lat: number;
  lng: number;
}

/* ---------------------------------------------------------------- POST /api/events/by-ids */

/** Request body: { ids: string[] } with 1–200 UUIDs. */
export interface EventStatusEntry {
  id: string;
  title: string;
  status: EventStatus;
  /** The next slot that hasn't ended (its start may be past for something on now). null = nothing upcoming. */
  next: Slot | null;
  verifiedAt: string | null;
}

/** Ids not in `events` are gone from the read model (archived or removed at the source). */
export interface EventStatusResponse {
  events: EventStatusEntry[];
  missing: string[];
}

/* ---------------------------------------------------------------- on-device: signals (PRIVACY.md) */

/**
 * Interaction signals, stored only in IndexedDB on the device. `search` and `filter` carry no
 * event and no query text: only that the feature was used.
 */
export type SignalType =
  | "impression" // card ≥ 50 % visible for ≥ 1 s
  | "view" // detail opened
  | "view_long" // detail open ≥ 15 s
  | "save"
  | "unsave"
  | "link_out" // opened the source / tickets link
  | "dismiss" // "Not for me"
  | "undismiss" // undo of a dismiss
  | "search"
  | "filter"
  | "directions" // M6: a transit/parking directions link (+1.00)
  | "map_select"; // M6: map marker → card (+0.10)

/** M6: stated price, banded. Unknown (and pay-what-you-can) has no band: it is never "free". */
export type PriceBand = "free" | "under25" | "under60" | "over60";
export const PRICE_BANDS: readonly PriceBand[] = ["free", "under25", "under60", "over60"];

/** M6: Toronto time of day of the slot's start, on the going-out day (05:00 boundary). */
export type DayPart = "morning" | "afternoon" | "evening" | "late";
export type DayType = "weekday" | "weekend";
export type TimeBucket = `${DayType}-${DayPart}`;
export const TIME_BUCKETS: readonly TimeBucket[] = (["weekday", "weekend"] as const).flatMap((d) =>
  (["morning", "afternoon", "evening", "late"] as const).map((p): TimeBucket => `${d}-${p}`),
);

/** M6: the slate bucket a card was shown in (RECOMMENDATION_ENGINE §5). */
export type SlateBucket = "familiar" | "adjacent" | "wildcard" | "quality";

export interface SignalEvent {
  type: SignalType;
  /** Epoch milliseconds. */
  at: number;
  eventId: string | null;
  /** Captured at signal time so the profile can be folded without the candidate list. */
  category: Category | null;
  venue: string | null;
  /*
   * M6, all optional: entries written before M6 have none of them and fold by category only.
   * Built by `signalFields` in lib/ranking/profile.ts from the candidate and the slot shown.
   */
  /** The event's source subcategories (at most 6). */
  subcategories?: string[];
  /** null = the price is unknown or pay-what-you-can. */
  priceBand?: PriceBand | null;
  /** null = no time of day (all-day, or a slot longer than 12 h). */
  timeBucket?: TimeBucket | null;
  /** City neighbourhood name of the venue, null when unknown. Never the person's location. */
  neighbourhood?: string | null;
  /** The bucket the card was shown in, when the card came from a ranked slate. */
  bucket?: SlateBucket;
  /*
   * M7, optional: the event's ranking features (Candidate.features) where the signal came from a
   * candidate that has them. Properties of the event, never of the person.
   */
  /** At most 3, from TOPICS. */
  topics?: Topic[];
  setting?: Setting | null;
  social?: SocialMode | null;
}

/* ---------------------------------------------------------------- on-device: saved events */

/** What the device keeps for a saved event, so Saved works offline and when the event is gone. */
export interface SavedEvent {
  id: string;
  slug: string;
  title: string;
  category: Category;
  venue: string | null;
  neighbourhood: string | null;
  /** The slot the user saw when saving (or the latest refreshed next slot). */
  next: Slot | null;
  price: Price;
  savedAt: number;
  /** From the last status refresh; null until the first refresh. */
  status: EventStatus | "missing" | null;
  /** Epoch ms of the last successful status refresh. */
  checkedAt: number | null;
}
