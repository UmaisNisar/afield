import "server-only";
import type { SearchResponse, SearchResult } from "@/lib/contracts";
import { query } from "@/lib/db/pool";
import { isCategory, stringArray, toKind, toPrice, toSlot } from "./mappers";
import { prefixTsQuery } from "./validate";

const LIMIT = 30;
/** pg_trgm word_similarity floor for typo matches on the title (one wrong letter in a word ≈ 0.5–0.7). */
const TYPO_SIMILARITY = 0.5;

interface SearchRow {
  event_id: string;
  slug: string;
  title: string;
  category: string;
  kind: string;
  venue_name: string | null;
  neighbourhood_name: string | null;
  next_starts_at: Date;
  next_ends_at: Date | null;
  next_all_day: boolean;
  price_status: string;
  price_min: string | null;
  price_max: string | null;
  currency: string | null;
  lat: number | null;
  lng: number | null;
  source_keys: string[] | null;
}

// $1 the query as typed (websearch syntax: quotes, -word, or), $2 a prefix tsquery built from
// sanitised tokens (as-you-type on the last word) or NULL, $3 the typo threshold.
// Rank: the better of the two text ranks, plus title word similarity; then the next start.
const SEARCH_SQL = `
WITH q AS (
  SELECT websearch_to_tsquery('english', $1) AS wq,
         CASE WHEN $2::text IS NULL THEN NULL ELSE to_tsquery('english', $2::text) END AS pq
)
SELECT s.event_id, s.slug, s.title, s.category, s.kind, s.venue_name, s.neighbourhood_name,
       s.next_starts_at, s.next_ends_at, s.next_all_day, s.price_status, s.price_min, s.price_max,
       s.currency, s.lat, s.lng, s.source_keys
FROM v_search s CROSS JOIN q
WHERE s.search @@ q.wq
   OR (q.pq IS NOT NULL AND s.search @@ q.pq)
   OR word_similarity($1, s.title) >= $3
ORDER BY greatest(ts_rank(s.search, q.wq), coalesce(ts_rank(s.search, q.pq), 0))
         + word_similarity($1, s.title) DESC,
         s.next_starts_at, s.event_id
LIMIT ${LIMIT}`;

/** `q` must already be normalised by parseSearchQuery (trimmed, 2–80 characters). */
export async function searchEvents(q: string): Promise<SearchResponse> {
  const rows = await query<SearchRow>(SEARCH_SQL, [q, prefixTsQuery(q), TYPO_SIMILARITY]);
  const results: SearchResult[] = [];
  for (const r of rows) {
    const next = toSlot(r.next_starts_at, r.next_ends_at, r.next_all_day);
    if (!next || !isCategory(r.category)) continue;
    results.push({
      id: r.event_id,
      slug: r.slug,
      title: r.title,
      category: r.category,
      kind: toKind(r.kind),
      venue: r.venue_name,
      neighbourhood: r.neighbourhood_name,
      next,
      price: toPrice(r.price_status, r.price_min, r.price_max, r.currency),
      lat: r.lat,
      lng: r.lng,
      sources: stringArray(r.source_keys),
    });
  }
  return { query: q, results };
}
