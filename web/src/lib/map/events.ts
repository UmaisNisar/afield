/**
 * What the map plots: one shape for ranked candidates, search results, saved events and a single
 * fetched event (`?e=`). Pure, no DOM. Only events with real coordinates reach the map: nothing is
 * placed at a guessed position (CLAUDE.md hard rule 1).
 */
import { isValidLatLng } from "@/lib/geo/distance";
import type { Candidate, Category, DisplayImage, EventDetail, Price, SearchResult, Slot, SourceKey } from "@/lib/contracts";
import type { FeedItem } from "@/lib/ranking/types";

export interface MapEvent {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly category: Category;
  readonly lat: number;
  readonly lng: number;
  readonly venue: string | null;
  readonly neighbourhood: string | null;
  readonly price: Price;
  readonly image: DisplayImage | null;
  readonly sources: readonly SourceKey[];
  /** The slot to show (the ranked slot, a search result's next one). null = nothing upcoming known. */
  readonly slot: Slot | null;
  /** Set for ranked candidates: "8 dates this week · next Sat 2 pm". */
  readonly candidate: Candidate | null;
}

function placed(lat: number | null, lng: number | null): { lat: number; lng: number } | null {
  const point = { lat, lng };
  return isValidLatLng(point) ? point : null;
}

export function fromFeedItem(item: FeedItem): MapEvent | null {
  const c = item.candidate;
  const at = placed(c.lat, c.lng);
  if (!at) return null;
  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    category: c.category,
    ...at,
    venue: c.venue,
    neighbourhood: c.neighbourhood,
    price: c.price,
    image: c.image,
    sources: c.sources,
    slot: item.slot,
    candidate: c,
  };
}

/** Search results without coordinates can't be plotted; the caller says how many were left out. */
export function fromSearchResult(r: SearchResult): MapEvent | null {
  const at = placed(r.lat, r.lng);
  if (!at) return null;
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    category: r.category,
    ...at,
    venue: r.venue,
    neighbourhood: r.neighbourhood,
    price: r.price,
    image: null,
    sources: r.sources,
    slot: r.next,
    candidate: null,
  };
}

/** A single event from /api/e/{id}; its first upcoming slot, or null when nothing is upcoming. */
export function fromDetail(d: EventDetail): MapEvent | null {
  const at = placed(d.lat, d.lng);
  if (!at) return null;
  return {
    id: d.id,
    slug: d.slug,
    title: d.title,
    category: d.category,
    ...at,
    venue: d.venue,
    neighbourhood: d.neighbourhood,
    price: d.price,
    image: d.image,
    sources: d.sources.map((s) => s.key),
    slot: d.slots[0] ?? null,
    candidate: null,
  };
}

/** A minimal shape check for a /api/e/{id} body before it is trusted. */
export function isEventDetail(body: unknown): body is EventDetail {
  if (!body || typeof body !== "object") return false;
  const d = body as Partial<EventDetail>;
  return (
    typeof d.id === "string" &&
    typeof d.slug === "string" &&
    typeof d.title === "string" &&
    typeof d.category === "string" &&
    Array.isArray(d.slots) &&
    Array.isArray(d.sources) &&
    !!d.price &&
    typeof d.price === "object"
  );
}
