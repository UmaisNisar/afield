import "server-only";
import type { EventDetail, EventStatusEntry, EventStatusResponse, Slot, SourceRef } from "@/lib/contracts";
import { query } from "@/lib/db/pool";
import {
  compareStrings,
  httpsUrl,
  isCategory,
  isEventStatus,
  isoOrNull,
  stringArray,
  toFacts,
  toImage,
  toKind,
  toPrice,
  toParking,
  toSlot,
  toTransit,
} from "./mappers";
import { parseUuid } from "./validate";

interface DetailRow {
  event_id: string;
  slug: string;
  title: string;
  summary: string | null;
  summary_provenance: string | null;
  description: string | null;
  category: string;
  subcategories: string[] | null;
  kind: string;
  status: string;
  venue_name: string | null;
  venue_address: string | null;
  venue_website: string | null;
  lat: number | null;
  lng: number | null;
  neighbourhood_name: string | null;
  price_status: string;
  price_min: string | null;
  price_max: string | null;
  currency: string | null;
  image: unknown;
  primary_url: string | null;
  ticket_url: string | null;
  fact_attributes: unknown;
  occurrences: unknown;
  sources: unknown;
  last_verified_at: Date | null;
  transit: unknown;
  parking: unknown;
}

// transit/parking (M5, migration 0006) are read through to_jsonb(d), so a database without 0006
// returns NULL for them (→ null, "not known") instead of failing the page with "column does not
// exist". With 0006 the view itself is NULL until the reference has loaded.
const DETAIL_SQL = `
SELECT d.event_id, d.slug, d.title, d.summary, d.summary_provenance, d.description, d.category,
       d.subcategories, d.kind, d.status, d.venue_name, d.venue_address, d.venue_website, d.lat, d.lng,
       d.neighbourhood_name, d.price_status, d.price_min, d.price_max, d.currency, d.image,
       d.primary_url, d.ticket_url, d.fact_attributes, d.occurrences, d.sources, d.last_verified_at,
       to_jsonb(d) -> 'transit' AS transit, to_jsonb(d) -> 'parking' AS parking
FROM v_event_detail d
WHERE d.event_id = $1::uuid`;

/** Full detail for one event, any status. null for a malformed or unknown id. */
export async function getEventDetail(id: string): Promise<EventDetail | null> {
  const uuid = parseUuid(id);
  if (!uuid) return null;
  const [r] = await query<DetailRow>(DETAIL_SQL, [uuid]);
  if (!r || !isCategory(r.category) || !isEventStatus(r.status)) return null;
  return {
    id: r.event_id,
    slug: r.slug,
    title: r.title,
    summary: r.summary,
    summaryProvenance: r.summary ? r.summary_provenance : null,
    description: r.description,
    category: r.category,
    subcategories: stringArray(r.subcategories),
    kind: toKind(r.kind),
    status: r.status,
    venue: r.venue_name,
    venueAddress: r.venue_address,
    venueWebsite: httpsUrl(r.venue_website),
    lat: r.lat,
    lng: r.lng,
    neighbourhood: r.neighbourhood_name,
    price: toPrice(r.price_status, r.price_min, r.price_max, r.currency),
    image: toImage(r.image, r.title),
    primaryUrl: httpsUrl(r.primary_url),
    ticketUrl: httpsUrl(r.ticket_url),
    // The view already keeps only source/venue provenance; toFacts checks again.
    facts: toFacts(r.fact_attributes),
    slots: toSlots(r.occurrences),
    sources: toSourceRefs(r.sources),
    verifiedAt: isoOrNull(r.last_verified_at),
    // Venue → stop/lot distances from public data; no coordinate of the person is involved.
    // Without a point nothing was searched, so nothing is known (null), not "none nearby".
    transit: r.lat !== null && r.lng !== null ? toTransit(r.transit) : null,
    parking: r.lat !== null && r.lng !== null ? toParking(r.parking) : null,
  };
}

function toSlots(occurrences: unknown): Slot[] {
  if (!Array.isArray(occurrences)) return [];
  const slots: Slot[] = [];
  for (const o of occurrences) {
    if (!o || typeof o !== "object") continue;
    const { starts_at, ends_at, all_day } = o as Record<string, unknown>;
    const slot = toSlot(starts_at, ends_at, all_day);
    if (slot) slots.push(slot);
  }
  return slots.sort((a, b) => compareStrings(a.start, b.start)).slice(0, 60);
}

function toSourceRefs(sources: unknown): SourceRef[] {
  if (!Array.isArray(sources)) return [];
  const refs: SourceRef[] = [];
  for (const s of sources) {
    if (!s || typeof s !== "object") continue;
    const { key, name, attribution, url } = s as Record<string, unknown>;
    if (typeof key !== "string" || typeof name !== "string") continue;
    refs.push({ key, name, attribution: typeof attribution === "string" ? attribution : null, url: httpsUrl(url) });
  }
  return refs;
}

interface StatusRow {
  event_id: string;
  title: string;
  status: string;
  next_starts_at: Date | null;
  next_ends_at: Date | null;
  next_all_day: boolean | null;
  last_verified_at: Date | null;
}

// v_event_status has no all-day flag; the next occurrence's flag comes from v_event_detail's
// first occurrence (same definition: earliest that hasn't ended). The ANY() in the ON clause is
// pushed into the detail view, so it only builds rows for the requested ids.
const STATUS_SQL = `
SELECT s.event_id, s.title, s.status, s.next_starts_at, s.next_ends_at, s.last_verified_at,
       (d.occurrences -> 0 ->> 'all_day')::boolean AS next_all_day
FROM v_event_status s
LEFT JOIN v_event_detail d ON d.event_id = s.event_id AND d.event_id = ANY($1::uuid[])
WHERE s.event_id = ANY($1::uuid[])
ORDER BY s.event_id`;

/** Status refresh for saved events. `ids` must be validated UUIDs (parseIdsBody). */
export async function getEventStatuses(ids: readonly string[]): Promise<EventStatusResponse> {
  const rows = ids.length === 0 ? [] : await query<StatusRow>(STATUS_SQL, [ids]);
  const events: EventStatusEntry[] = [];
  const found = new Set<string>();
  for (const r of rows) {
    if (!isEventStatus(r.status)) continue;
    found.add(r.event_id);
    events.push({
      id: r.event_id,
      title: r.title,
      status: r.status,
      next: toSlot(r.next_starts_at, r.next_ends_at, r.next_all_day === true),
      verifiedAt: isoOrNull(r.last_verified_at),
    });
  }
  return { events, missing: ids.filter((id) => !found.has(id)) };
}
