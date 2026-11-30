# Event Data Model, Normalisation, Dedup, Quality

PostgreSQL 18 with PostGIS 3.6 (Neon in prod; the same versions locally). Implemented in
`db/migrations/0001`–`0003` (M1). All timestamps are `timestamptz`, stored in UTC and presented in
`America/Toronto`. Geometry is `geography(Point, 4326)`.

## 1. Entities

```
sources ─┬─< source_runs
         └─< source_records >── events ──< event_occurrences
                                  │  └──< event_merge_log
                                  └──> venues ──> neighbourhoods
parking_facilities   transit_stations   geocode_cache
```

There are **no user tables in the MVP.** Saves and the interest profile live on the device (see
`PRIVACY.md`).

### `sources` — one row per connector
| Column | Type | Notes |
|---|---|---|
| `id` | smallint PK | |
| `key` | text unique | `ticketmaster`, `toronto-open-data-events`, … |
| `name`, `homepage_url` | text | |
| `kind` | enum | `api`, `open_data`, `ics`, `jsonld_page`, `rss` |
| `licence_note` | text | What we're allowed to show, quoted from the terms |
| `attribution` | text | Required credit line, displayed on detail |
| `images_allowed` | bool | Whether we may display source images |
| `reliability` | real 0–1 | Prior used in quality scoring, tuned by hand |
| `enabled` | bool | Kill switch, with no deploy needed |
| `sync_interval` | interval | |

### `source_runs` — monitoring
`id, source_id, started_at, finished_at, status (ok|partial|failed), fetched, created, updated,
unchanged, rejected, error_summary jsonb`. Admin health = latest run per source, plus the alert
rule "no `ok` run in 2× `sync_interval`".

### `source_records` — what each source said, verbatim
| Column | Notes |
|---|---|
| `source_id`, `source_event_id` | Unique pair. If a source has no stable id, use a hash of (url, start, title). |
| `event_id` | FK to the canonical event it was merged into |
| `payload` | jsonb, the raw normalised-input record (kept for reprocessing and audit) |
| `payload_hash` | Skip reprocessing when unchanged |
| `source_url`, `ticket_url` | |
| `first_seen_at`, `last_seen_at` | `last_seen_at` drives the "disappeared from source" detection |

Retention: payloads are kept 30 days after the event ends, then trimmed to the id columns only.

### `events` — the canonical, deduplicated event
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | Public id used in URLs (`/e/{id}/{slug}`) |
| `title` | text | Cleaned: no ALL CAPS, emoji stripped from the start, venue suffixes removed |
| `slug` | text | |
| `summary` | text ≤ 200 | A one-paragraph description. Source text first, AI summary flagged in `provenance`. |
| `description` | text | Sanitised, plain text with paragraphs |
| `category` | enum (8 families) | See `DESIGN_SYSTEM.md` §1 |
| `subcategories` | text[] | Controlled vocabulary, roughly 60 values (`jazz`, `night-market`, `pottery`) |
| `kind` | enum | `single` (one occurrence), `run` (exhibition or show running over a date span), `series` (recurring) |
| `venue_id` | FK | Nullable for city-wide or route events (parades, walks), which use `geom` directly |
| `geom` | geography(Point) | Denormalised from the venue for index speed |
| `neighbourhood_id` | FK | Point-in-polygon at ingestion |
| `price_min`, `price_max` | numeric(8,2) | Null = unknown |
| `currency` | char(3) | Default `CAD` |
| `price_status` | enum | `free`, `paid`, `pwyc`, `unknown` |
| `image` | jsonb | `{url, width, height, dominant, credit, status}` (status: `ok`, `rejected`, `none`) |
| `primary_url`, `ticket_url` | text | `primary_url` is the best source page |
| `status` | enum | `scheduled`, `cancelled`, `postponed`, `sold_out`, `moved_online`, `unlisted` (gone from all sources, §6) |
| `attributes` | jsonb | See §2. Every attribute carries a value and a provenance. |
| `quality` | numeric(4,3) 0–1 | §5. Numeric, not `real`: `0.35::real >= 0.35` is false in Postgres. |
| `uniqueness` | numeric(4,3) 0–1 | One-off or rare = high, weekly recurring = low |
| `summary_provenance` | text | NULL, `source`, or `rule:…`/`ai:…`. An AI summary is never shown as fact. |
| `last_verified_at` | timestamptz | Latest `last_seen_at` across linked source records |
| `first_seen_at`, `updated_at` | | |
| `venue_name`, `neighbourhood_name` | text | Denormalised copies, set by ingestion, because a generated column can't read other tables (M1) |
| `search` | tsvector | Generated from title, `venue_name`, subcategories, `neighbourhood_name` |

### `event_occurrences`
`id, event_id, starts_at, ends_at, all_day bool, effective_ends_at`. `UNIQUE (event_id,
starts_at)`, so re-ingestion upserts. `effective_ends_at` = `ends_at`, or `starts_at + 3 h` when the
end is unknown, maintained by a trigger. Range queries and cleanup use it, never the nullable end. Single events have one row. A *run* has one
row spanning its dates, plus optional `hours` text. A *series* has one row per date within the
next 60 days. Feed queries hit occurrences, not events, so "on today" works for an exhibition
that opened in October.

### `venues`
`id, name, address, geom, neighbourhood_id, kind (gallery, park, bar, theatre…), indoor
(true|false|mixed|null), accessibility jsonb (sourced only), website, aliases text[]`. Venues
dedupe by normalised name + ≤ 75 m. The `aliases` column absorbs "Massey Hall" / "Allied Music
Centre – Massey Hall".

### Reference data
- `neighbourhoods`: City of Toronto's 158 social-planning neighbourhoods (polygons), plus a
  `display_name` overlay for colloquial names (Kensington Market, Queen West, the Annex), which
  are hand-drawn and **documented as our own approximation.**
- `parking_facilities`: `geom, operator, name, kind (garage|surface|on_street), rates jsonb,
  hours jsonb, capacity, source_id, verified_at`. Details are in `MAP_AND_LOCATION.md`.
- `transit_stations`: subway, LRT, GO and major streetcar stops from GTFS static.
- `geocode_cache`: address string → point, so Photon is asked at most once per address.
- *(Removed in M1: `weather_snapshots`. Weather is cached at the web tier for 30 min, see
  `MAP_AND_LOCATION.md` §7, so the database never needs it.)*

## 2. Attributes (with provenance)

```json
{
  "setting":       { "v": "indoor",  "p": "venue" },
  "solo_friendly": { "v": true,      "p": "rule:category" },
  "social":        { "v": "high",    "p": "ai:2026-12" },
  "age":           { "v": "19+",     "p": "source" },
  "accessibility": { "v": ["step_free"], "p": "source" },
  "booking":       { "v": "required","p": "source" }
}
```

The provenance `p` is one of `source`, `venue`, `rule:<name>` or `ai:<model-date>`. The UI shows
only `source` and `venue` attributes as facts. Rule and AI attributes feed ranking but are never
displayed as claims, so an AI guess can't become a confident statement on screen.

## 3. Ingestion pipeline (per connector, per run)

```
fetch → parse → map to SourceEvent → validate → geocode → normalise → match/dedupe
      → upsert canonical → score quality → (later) enrich → mark run
```

Each connector implements:

```csharp
public interface IEventSource
{
    string Key { get; }
    IAsyncEnumerable<SourceEvent> FetchAsync(SourceContext ctx, CancellationToken ct);
}
```

Everything after `FetchAsync` is shared pipeline code. A connector is fetch + parse + map only.
Adding or removing a source means adding a class and a `sources` row, and nothing else changes.
Shared infrastructure gives every connector rate limiting (per source), retries with jitter,
`If-None-Match`/`If-Modified-Since`, a `User-Agent` identifying the app, robots.txt checks for
page-based sources, and structured logs carrying `source_key` and `run_id`.

**Validation rejects:** missing title or start; start more than 18 months out; end before start;
coordinates outside the Toronto boundary + 2 km buffer; known non-public markers ("private
event", "members only", "staff"); online-only events (unless "hybrid" with a venue). Rejections
are counted per reason in `source_runs.error_summary`.

## 4. Deduplication

**Goal:** the same real-world event listed on Ticketmaster and the venue's calendar becomes one
card. Two different shows at the same venue on the same night stay two cards.

1. **Exact:** the same `(source_id, source_event_id)` is an update, not a duplicate.
2. **Blocking (candidate generation):** occurrences whose start times are within 3 h of each
   other **and** that share a venue or are ≤ 150 m apart. A PostGIS `ST_DWithin` + time-range
   index keeps this cheap.
3. **Scoring each candidate pair:**

| Feature | Weight | Measure |
|---|---|---|
| Title similarity | 0.45 | `pg_trgm` similarity on normalised titles (lower-cased, stop-words and "presents/live at/tickets" stripped) |
| Same venue id | 0.20 | 1 / 0 (0.5 if ≤ 50 m but different venue ids) |
| Start-time closeness | 0.20 | 1 if ≤ 15 min, linear to 0 at 3 h |
| Ticket URL equality | 0.10 | 1 if the same normalised ticket URL |
| Description similarity | 0.05 | Token Jaccard on the first 300 chars |

4. **Decision:** ≥ 0.82 → merge. 0.62–0.82 → keep separate, but link as `possible_duplicate` so
   the feed never shows both in the same block. Below that → distinct.
5. **Hard vetoes** (never merge): start times > 90 min apart at the same venue (an early and a
   late show), or both records from the same source with different ids.
6. **Merge precedence:** for each field, take the value from the highest-`reliability` source
   that has it (venue's own calendar > civic > ticketing aggregator). Exception: `ticket_url`
   prefers the ticketing source.
7. **Explainability:** every merge or link writes an `event_merge_log` row with the feature values
   and the score. Unmerging is supported by re-running with a `do_not_merge` pair.

**Tests:** a fixtures file of real anonymised pairs (merge, link and distinct), with precision
tracked as a test assertion. False merges are worse than misses.

## 5. Quality score (0–1)

```
quality = reliability_prior(source)        × 0.25
        + completeness                     × 0.35
        + freshness                        × 0.15
        + content_signal                   × 0.15
        + image_ok                         × 0.10
        − penalties
```

- **Completeness:** has end or duration, geocoded to a venue (not just a city centroid), price
  known, description ≥ 140 chars, category confident.
- **Freshness:** 1.0 if seen in the last sync, decaying to 0 when unseen for 3 sync intervals.
- **Content signal:** a specific title (not "Event", "Tickets", "Untitled"), not all caps, not
  promotional spam (rule list), with a real description rather than boilerplate.
- **Penalties:** `possible_duplicate` −0.1, geocode precision only at street level −0.1, the
  source flagging "limited info" −0.1.

**Thresholds:** < 0.35 means not in feed or map (search only). < 0.6 means not eligible for the
Feature, Surprise or Wildcard slots.

We never fabricate popularity, ratings or attendance. If a source supplies a real popularity
signal (e.g. on-sale status, "selling fast" flags), it becomes an attribute with `p: source`.

## 6. Freshness, expiry, cancellation

| Situation | Handling |
|---|---|
| Occurrence ended | Hidden from feed and map immediately (query filter `ends_at > now()`, or `starts_at > now() - 3h` when the end is unknown). Saved events move to Past. |
| Source says cancelled or postponed | `status` updates. Hidden from the feed, shown in Saved with a status line |
| Event disappears from the source | After 2 consecutive successful runs without it, `status = 'unlisted'` (hidden). If it comes back, it's restored. A failed run never unlists anything. |
| Source not seen for 3 intervals | The whole source's events decay in freshness, and an alert is logged |
| Nightly cleanup | Deletes occurrences that ended > 30 days ago. Events whose last occurrence ended > 180 days ago are archived (kept for dedup history, out of all queries). |

## 7. Indexes that matter

- `event_occurrences (starts_at, ends_at)`, plus GiST on `tstzrange(starts_at, ends_at)` for the
  horizon queries.
- GiST on `events.geom` for bbox and radius.
- GIN on `events.search` and on `pg_trgm` (`title gin_trgm_ops`).
- A partial index `WHERE status = 'scheduled' AND quality >= 0.35` on the feed path.

Measured volume (2026-11-29, `DATA_SOURCE_RESEARCH.md`): City feed ≈ 160 distinct events in the
next 7 days and ≈ 310 in 30 days. TPL ≈ 500 titles in 7 days before filtering out child
programming. Ticketmaster is not yet measured. This is small for Postgres. Candidate sets are
capped at 400 per horizon and ranked on the device.

## 8. Read model (the contract with the web tier)

The web tier never touches tables. It reads versioned views through a login role granted SELECT
on those views only (created in M2; see `TECHNICAL_ARCHITECTURE.md` §6):
`v_feed_candidates` (one row per upcoming occurrence with the compact fields and base scores),
`v_event_detail`, `v_event_status` (for saved-event refresh), and `v_search`. Changing a view's
columns is a migration plus a contract test in both test suites.
