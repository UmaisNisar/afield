# Event Data Model, Normalisation, Dedup, Quality

PostgreSQL 18 with PostGIS 3.6 (Neon in prod; the same versions locally). Implemented in
`db/migrations/0001`–`0003` (M1) and `0004_ingestion_and_read_model.sql` (M2: pipeline state
columns, `dedup_overrides`, source seeds, read-model views). All timestamps are `timestamptz`,
stored in UTC and presented in `America/Toronto`. Geometry is `geography(Point, 4326)`.

## 1. Entities

```
sources ─┬─< source_runs
         └─< source_records >── events ──< event_occurrences
                                  │  └──< event_merge_log
                                  └──> venues ──> neighbourhoods
parking_facilities   transit_stations   geocode_cache   dedup_overrides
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
| `reliability` | numeric(4,3) 0–1 | Prior used in quality scoring, tuned by hand |
| `enabled` | bool | Kill switch, with no deploy needed |
| `sync_interval` | interval | |
| `http_state` | jsonb, default `{}` | Conditional-GET validators by URL: `{"<url>": {"etag": …, "last_modified": …}}` |

Seeded by `0004` (insert-if-missing, never overwritten): `toronto-open-data-events` (0.900, 6 h),
`tpl-events` (0.850, 12 h) and `ticketmaster` (0.800, 24 h, images allowed). All three are enabled;
the pipeline registers Ticketmaster only when an API key is configured.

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
| `payload_hash` | Skip reprocessing when unchanged. Hashes the payload plus the rules version (`Payload.RulesVersion`), so a rules bump re-scores every record once |
| `source_url`, `ticket_url` | |
| `first_seen_at`, `last_seen_at` | `last_seen_at` drives the "disappeared from source" detection |
| `missed_runs` | smallint ≥ 0, default 0. Consecutive successful runs that didn't see the record; the pipeline unlists at 2 (§6) |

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
| `uniqueness` | numeric(4,3) 0–1 | One-off or rare = high, weekly recurring = low; a series on ≥ 85 % of the days of a span of ≥ 7 days (a seasonal market) scores as a run |
| `summary_provenance` | text | NULL, `source`, or `rule:…`/`ai:…`. An AI summary is never shown as fact. |
| `last_verified_at` | timestamptz | Latest `last_seen_at` across linked source records |
| `first_seen_at`, `updated_at` | | |
| `venue_name`, `neighbourhood_name` | text | Denormalised copies, set by ingestion, because a generated column can't read other tables (M1) |
| `search` | tsvector | Generated from title, `venue_name`, subcategories, `neighbourhood_name` |
| `archived_at` | timestamptz | NULL = live. Set by the nightly cleanup (§6); archived events are in no read-model view |
| `quality_detail` | jsonb | The score components behind `quality` (§5) |

### `event_occurrences`
`id, event_id, starts_at, ends_at, all_day bool, effective_ends_at`. `UNIQUE (event_id,
starts_at)`, so re-ingestion upserts. `effective_ends_at` = `ends_at`, or, when the end is unknown,
`starts_at + 24 h` for an all-day slot and `starts_at + 3 h` otherwise (0004), maintained by a
trigger. Connectors give all-day slots an exact end (the next Toronto midnight, DST-safe). Range queries and cleanup use it, never the nullable end. Single events have one row. A *run* has one
row spanning its dates, plus optional `hours` text. A *series* has one row per date within the
next 60 days. Feed queries hit occurrences, not events, so "on today" works for an exhibition
that opened in October.

### `venues`
`id, name, address, geom, neighbourhood_id, kind (gallery, park, bar, theatre…), indoor
(true|false|mixed|null), accessibility jsonb (sourced only), website, aliases text[], match_name`.
`match_name` is the normalised name (normalised by the pipeline), with a GIN trigram index. Venues
dedupe by normalised name + ≤ 75 m. The `aliases` column absorbs "Massey Hall" / "Allied Music
Centre – Massey Hall".

### `dedup_overrides`
`id, source_key_a, source_event_id_a, source_key_b, source_event_id_b, decision ('never_merge'),
note, created_at`. A pair of source records that must never be merged (§4 step 7). The pair is
stored ordered, `(key_a, id_a) < (key_b, id_b)`, and is unique. The four pair columns use
`COLLATE "C"`, so the order is byte-wise (code-point) order whatever the database collation is:
the pipeline must order the pair the same way (ordinal on the UTF-8 bytes).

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

**AI attributes (M7, `0007`).** The format is `ai:<model>@<yyyy-mm>`, e.g.
`ai:gemini-2.5-flash-lite@2026-12` (the month the label was made). The enricher
(`ingest/Afield.Ingest/Enrichment/`, `enrich` command) writes three keys, ranking-only:

| Key | `v` | Notes |
|---|---|---|
| `topics` | `string[]`, 1–3 | From the fixed vocabulary of 31 in `Enrichment/Vocabulary.cs`, grouped by family: music-nightlife (live-music, classical-music, dj-dance-party, music-making), arts-exhibitions (visual-art, museums-history, design-architecture), stage-screen (theatre, comedy, film, dance-performance), food-markets (food-drink, markets-fairs, cooking), outdoors-active (nature-parks, sports-fitness, walks-tours, gardening), learn-make (books-reading, writing, technology, crafts-making, talks-lectures, languages, science), community-culture (festivals-celebrations, social-meetups, games-hobbies), family (kids-activities, storytime, teens). A topic may sit outside the event's own family. Nothing sensitive (`PRIVACY.md` §2). |
| `setting` | `indoor` \| `outdoor` \| `mixed` | Absent when the model said unknown, or when the venue states it (`venues.indoor`). |
| `social` | `solo-friendly` \| `social` | Absent when unknown. |

Precedence: a key that already holds a `source`, `venue` or `rule:` value (or a value whose
provenance can't be read) is never overwritten; AI writes only absent or `ai:` keys. An ingest
rebuild rewrites `attributes` from the sources and so drops AI keys; the next `enrich` run puts
them back from its cache without a request. With `AI_SUMMARIES_ENABLED`, events with no
description and no source/rule summary may get `summary` with `summary_provenance = 'ai:…'`, only
if a conservative validator accepts it (every word from the title, venue, category or tags, or a
neutral connecting word; no digits, prices, requirements, names, URLs; ≤ 140 characters).

## 3. Ingestion pipeline (per connector, per run)

```
fetch → parse → map to SourceEvent → validate → geocode → normalise → match/dedupe
      → upsert canonical → score quality → mark run
then, once per job, across all sources (M7, its own `enrich` command and workflow step):
      → enrich (AI labels for new or changed events, §2) → log enrichment_runs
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
   and the score. Unmerging is supported by re-running with a `never_merge` row in `dedup_overrides`.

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
- A partial index `WHERE status = 'scheduled' AND quality >= 0.35 AND archived_at IS NULL` on the
  feed path.
- `event_merge_log (candidate_event_id)` for `duplicate_group` lookups from either side (with
  5k links and 29k feed rows locally, the feed view went from 4.0 s to 59 ms).
- `source_records (source_id, last_seen_at)` for disappearance detection.
- GIN trigram on `venues.match_name` for venue matching.

Measured volume (2026-11-29, `DATA_SOURCE_RESEARCH.md`): City feed ≈ 160 distinct events in the
next 7 days and ≈ 310 in 30 days. TPL ≈ 500 titles in 7 days before filtering out child
programming. Ticketmaster is not yet measured. This is small for Postgres. Candidate sets are
capped at 400 per horizon and ranked on the device.

## 8. Read model (the contract with the web tier)

The web tier never touches tables. It reads four views (created in `0004`, extended additively in
`0005` for M3) through a login role
that is a member of `afield_read`, which has SELECT on these views and on no table. The views run
with their owner's rights (`security_invoker = false`). **The column lists below are frozen:**
changing one is a new migration plus the contract tests in both suites
(`ingest/Afield.Tests/ReadModelTests.cs` and M3's web test, which mirrors it).

Rules shared by all four: archived events (`archived_at IS NOT NULL`) never appear; enum columns
are `text`; times are `timestamptz` (UTC) and are converted to Toronto time only in the web tier;
times inside JSON are UTC ISO-8601 strings (`2026-12-01T23:00:00Z`); `image` is `events.image`
only when `image->>'status' = 'ok'`, otherwise NULL; `lat`/`lng` are double precision from `geom`.

**`v_feed_candidates`**: one row per occurrence of a `scheduled` event with `quality >= 0.35`, where
`effective_ends_at > now()` and `starts_at < now() + 35 days` (so a run that opened last month is
"on today").
`occurrence_id bigint, event_id uuid, slug, title, summary, summary_provenance, category,
subcategories text[], kind, starts_at, ends_at, effective_ends_at, all_day boolean, hours, lat,
lng, venue_name, neighbourhood_name, price_status, price_min numeric, price_max numeric, currency
char(3), image jsonb, quality numeric, uniqueness numeric, attributes jsonb (all of them; the web
server keeps only `source`/`venue` provenance before anything reaches a device), duplicate_group uuid,
source_keys text[], last_verified_at, final_ends_at` (the last three added in `0005`).
- `source_keys`: sorted distinct keys of the event's source records (source diversity in ranking).
- `final_ends_at`: the latest `effective_ends_at` over **all** the event's occurrences, not just the
  35 days the view shows, so "Ends Sunday" / "Last chance" are grounded (a monthly series must not
  look like it ends at day 35).
`duplicate_group` is set when the event is in a `possible_duplicate` link (either side): the least
event id among it and its direct partners. It is pairwise, not transitive, so the web should keep
two rows with the same group out of one block. NULL when unlinked.

**`v_event_detail`**: one row per live event, any status (a cancelled saved event still resolves).
`event_id, slug, title, summary, summary_provenance, description, category, subcategories, kind,
status, venue_name, venue_address, venue_website, lat, lng, neighbourhood_name, price_status,
price_min, price_max, currency, image, primary_url, ticket_url, fact_attributes jsonb, occurrences
jsonb, sources jsonb, last_verified_at, quality, transit jsonb, parking jsonb` (the last two
added in `0006`).
- `fact_attributes`: only attributes whose `p` is `source` or `venue` (hard rule 5).
- `occurrences`: `[{starts_at, ends_at, all_day, hours}]`, occurrences that haven't ended, by
  start, at most 60. `[]` when nothing is upcoming.
- `sources`: `[{key, name, attribution, url}]` (`key` added in `0005`), one per linked source record (`url` is the record's
  `source_url`), most reliable source first.
- `transit` (added in `0006`, M5): `[{name, mode, routes, metres, lat, lng}]`, at most 2: the
  nearest `subway`/`lrt` station within 2,000 m, then the nearest `streetcar` stop within 600 m.
  `[]` when the event has no point or nothing qualifies.
- `parking` (added in `0006`): `[{name, number, kind, capacity, peak_pct, period, rate, rate_as_of,
  metres, lat, lng}]`, at most 3 Green P lots within 600 m, nearest first. `metres` (both arrays)
  is the integer straight-line distance from the event's point; the device turns it into the
  walk estimate. Computed at query time from the GiST indexes on `transit_stations` and
  `parking_facilities`.

**`0006` (M5) also:** `parking_facilities` gains `external_id` ("CP1", unique per operator),
`peak_occupancy_pct` and `occupancy_period` ("2026 Q3"), and its `rates` jsonb holds the 2019 rate
text `{"text", "as_of": "2019"}`; `transit_stations` gains `routes text[]`; a new
`reference_loads` table keeps each reference file's validators and last check. Rollback steps are
at the end of the migration file.

**`0007` (M7) adds no view columns.** `v_feed_candidates.attributes` already carries the AI keys
(§2) for ranking (the column now has a comment saying so), and `v_event_detail.fact_attributes`
already drops them. AI summaries arrive in the existing `summary`/`summary_provenance` columns; the
web must label a summary whose provenance starts with `ai:` and never treat it as source text.
New tables, readable by `afield_write` only (`afield_read` gets nothing):
- `enrichment_runs`: one row per `enrich` / `enrich adjacency` run: `kind, started_at,
  finished_at, status (ok | capped | rate_limited | failed), model, prompt_version, requests,
  tokens_in, tokens_out, events_sent, events_classified, events_rejected, summaries_accepted,
  summaries_rejected, price_in_per_mtok, price_out_per_mtok, cost_usd (at list price), free_tier,
  error`.
- `event_enrichments`: the result cache: `event_id, input_hash` (SHA-256 of exactly what the prompt
  sends: title, source text, category, source tags, venue name, plus model and prompt version),
  `model, prompt_version, run_id, status (ok | rejected), reason, result jsonb, created_at`. At most
  one `ok` row per (event, hash), so a re-run with nothing changed sends nothing.
Rollback steps are at the end of the migration file.

**`v_event_status`**: every live event, including cancelled and unlisted, for refreshing saves.
`event_id, title, status, next_starts_at, next_ends_at, last_verified_at`. `next_*` is the earliest
occurrence that hasn't ended (its start can be in the past for a run in progress); `next_ends_at`
is the source's end (NULL = unknown). Both NULL means nothing upcoming: move the save to Past.

**`v_search`**: `scheduled` live events with an occurrence that hasn't ended, with no quality
threshold (low-quality rows are findable only here).
`event_id, slug, title, category, venue_name, neighbourhood_name, search tsvector, next_starts_at,
quality, next_ends_at, next_all_day, kind, price_status, price_min, price_max, currency, lat, lng,
source_keys` (everything after `quality` added in `0005`). Since `0005` the search vector also
covers `description` (weight D, after title A, venue and subcategories B, neighbourhood C). Filter with `search @@ websearch_to_tsquery('english', $1)` so the GIN index on
`events.search` is used.

**Rolling back `0005`** (manual; the comment inside the migration is incomplete, and an applied
migration can't be edited because the runner checks checksums): `DROP VIEW v_search;
DROP VIEW v_feed_candidates;` then re-run 0004's `CREATE VIEW` statements for `v_feed_candidates`,
`v_event_detail` (as `CREATE OR REPLACE`) and `v_search`; drop and re-add `events.search` without the
description term and recreate `events_search_idx`; re-apply 0004 §6's `REVOKE ALL … FROM
afield_write` and `GRANT SELECT … TO afield_read`; `DELETE FROM schema_migrations WHERE version = 5`.
The web tier of M3 needs `0005`, so roll back only together with the web.

