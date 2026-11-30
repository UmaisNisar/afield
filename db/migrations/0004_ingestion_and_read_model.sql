-- M2 ingestion: pipeline state columns, dedup overrides, source seeds, and the read-model views
-- (EVENT_DATA_MODEL.md §1, §6, §8). The views are the web tier's contract: changing a column is
-- a new migration plus the contract tests in both suites (ReadModelTests here, M3's in web/).
--
-- Every ADD COLUMN below is nullable or has a constant default, so none rewrites its table.
-- Locks: each ALTER takes ACCESS EXCLUSIVE briefly; the missed_runs CHECK scans source_records,
-- and the two index builds block writes to venues / event_merge_log / source_records / events
-- while they run. All of it is held until this file's transaction commits.

-- 1. Pipeline state ----------------------------------------------------------------------------

-- Conditional-GET validators by URL: {"<url>": {"etag": "...", "last_modified": "..."}}.
ALTER TABLE sources ADD COLUMN http_state jsonb NOT NULL DEFAULT '{}';

-- Consecutive successful runs of the source that did not see this record. The pipeline unlists
-- the event at 2 (§6); a failed run never increments it.
ALTER TABLE source_records
    ADD COLUMN missed_runs smallint NOT NULL DEFAULT 0 CHECK (missed_runs >= 0);

-- archived_at: NULL = live. Set by the nightly cleanup (§6); archived events stay for dedup
-- history and are excluded from every read-model view.
-- quality_detail: the score components behind events.quality (§5), for explainability.
ALTER TABLE events
    ADD COLUMN archived_at    timestamptz,
    ADD COLUMN quality_detail jsonb;

-- effective_ends_at: an all-day slot with no stated end lasts the day, not 3 h, or a Saturday
-- market would leave the feed at 03:00 that Saturday. Connectors normally give all-day slots an
-- exact end (next Toronto midnight, DST-safe); this is the safety net. Re-fire on existing rows.
CREATE OR REPLACE FUNCTION event_occurrences_set_effective_end() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    NEW.effective_ends_at := coalesce(NEW.ends_at,
        NEW.starts_at + CASE WHEN NEW.all_day THEN interval '24 hours' ELSE interval '3 hours' END);
    RETURN NEW;
END $$;
UPDATE event_occurrences SET ends_at = ends_at WHERE all_day AND ends_at IS NULL;

-- Normalised venue name for matching (normalisation lives in the pipeline, not in SQL).
ALTER TABLE venues ADD COLUMN match_name text;
-- Venue dedupe: similarity(match_name, $1) / match_name % $1 candidate lookup (§1 venues).
CREATE INDEX venues_match_name_trgm_idx ON venues USING gin (match_name gin_trgm_ops);

-- 2. Dedup overrides ---------------------------------------------------------------------------
-- A pair of source records that must never be merged (§4 step 7). The pair is stored ordered,
-- so (a, b) and (b, a) can't both exist. COLLATE "C" makes the order byte-wise (code point)
-- whatever the database's default collation is, so the pipeline can order the pair itself.
CREATE TABLE dedup_overrides (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_key_a      text COLLATE "C" NOT NULL,
    source_event_id_a text COLLATE "C" NOT NULL,
    source_key_b      text COLLATE "C" NOT NULL,
    source_event_id_b text COLLATE "C" NOT NULL,
    decision          text NOT NULL CHECK (decision = 'never_merge'),
    note              text,
    created_at        timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT dedup_overrides_pair_ordered
        CHECK ((source_key_a, source_event_id_a) < (source_key_b, source_event_id_b)),
    CONSTRAINT dedup_overrides_pair_key
        UNIQUE (source_key_a, source_event_id_a, source_key_b, source_event_id_b)
);
-- afield_write gets DML on it through 0003's default privileges; afield_read gets nothing.

-- 3. Indexes for the pipeline and the views ----------------------------------------------------

-- Feed path now also excludes archived events.
DROP INDEX events_feed_idx;
CREATE INDEX events_feed_idx ON events (id)
    WHERE status = 'scheduled' AND quality >= 0.35 AND archived_at IS NULL;

-- Disappearance detection: records of one source not seen since the run started (§6).
CREATE INDEX source_records_source_last_seen_idx ON source_records (source_id, last_seen_at);

-- duplicate_group in the views looks links up from either side; also serves the
-- ON DELETE SET NULL on candidate_event_id when an event is deleted.
CREATE INDEX event_merge_log_candidate_idx ON event_merge_log (candidate_event_id);

-- 4. Source seeds (DATA_SOURCE_RESEARCH.md §3) -------------------------------------------------
-- DO NOTHING: an existing row (and its kill switch) is never overwritten by a re-run.
-- Ticketmaster is enabled here; the pipeline registers it only when an API key is configured.
INSERT INTO sources (key, name, homepage_url, kind, licence_note, attribution, images_allowed,
                     reliability, enabled, sync_interval)
VALUES
    ('toronto-open-data-events', 'City of Toronto Festivals & Events',
     'https://open.toronto.ca/dataset/festivals-events/', 'open_data',
     'Open Government Licence – Toronto: "worldwide, royalty-free, perpetual, non-exclusive licence '
     '… including for commercial purposes". Excludes "Third party rights the Information Provider is '
     'not authorized to licence".',
     'Contains information licensed under the Open Government Licence – Toronto.',
     false, 0.900, true, interval '6 hours'),
    ('tpl-events', 'Toronto Public Library programs',
     'https://open.toronto.ca/dataset/library-branch-programs-and-events-feed/', 'open_data',
     'Open Government Licence – Toronto (the dataset''s licence field on open.toronto.ca). '
     'TPL''s own policy page was not verified.',
     'Contains information licensed under the Open Government Licence – Toronto.',
     false, 0.850, true, interval '12 hours'),
    ('ticketmaster', 'Ticketmaster',
     'https://www.ticketmaster.ca', 'api',
     'Discovery API terms: may not "Cache or store any Event Content other than for reasonable '
     'periods"; must "Remove … within 24 hours any Event Content … the owner asks you to remove". '
     'Synced daily; events missing from the feed are dropped.',
     'Event data from Ticketmaster',
     true, 0.800, true, interval '24 hours')
ON CONFLICT (key) DO NOTHING;

-- 5. Read-model views (§8) ---------------------------------------------------------------------
-- Plain views running with the owner's rights (security_invoker = false), so afield_read needs
-- SELECT on the views only, never on tables. Every view excludes archived events. Times stay
-- timestamptz; JSON times are UTC ISO-8601 ("...Z") so the output doesn't depend on the session
-- TimeZone. Toronto-time conversion happens in the web tier only.

-- One row per occurrence that hasn't ended and starts within 35 days, of a scheduled event of
-- feed quality. duplicate_group: for an event linked as possible_duplicate (either side), the
-- least event id among it and its direct partners (pairwise, not transitive); NULL otherwise.
CREATE VIEW v_feed_candidates WITH (security_invoker = false) AS
SELECT o.id                     AS occurrence_id,
       e.id                     AS event_id,
       e.slug,
       e.title,
       e.summary,
       e.summary_provenance,
       e.category::text         AS category,
       e.subcategories,
       e.kind::text             AS kind,
       o.starts_at,
       o.ends_at,
       o.effective_ends_at,
       o.all_day,
       o.hours,
       ST_Y(e.geom::geometry)   AS lat,
       ST_X(e.geom::geometry)   AS lng,
       e.venue_name,
       e.neighbourhood_name,
       e.price_status::text     AS price_status,
       e.price_min,
       e.price_max,
       e.currency,
       CASE WHEN e.image ->> 'status' = 'ok' THEN e.image END AS image,
       e.quality,
       e.uniqueness,
       e.attributes,
       dup.duplicate_group
FROM event_occurrences o
JOIN events e ON e.id = o.event_id
LEFT JOIN LATERAL (
    SELECT least(e.id, p.partner) AS duplicate_group
    FROM (SELECT m.candidate_event_id AS partner
          FROM event_merge_log m
          WHERE m.event_id = e.id AND m.decision = 'possible_duplicate'
            AND m.candidate_event_id IS NOT NULL
          UNION ALL
          SELECT m.event_id
          FROM event_merge_log m
          WHERE m.candidate_event_id = e.id AND m.decision = 'possible_duplicate') p
    ORDER BY 1
    LIMIT 1
) dup ON true
WHERE e.status = 'scheduled'
  AND e.quality >= 0.35
  AND e.archived_at IS NULL
  AND o.effective_ends_at > now()
  AND o.starts_at < now() + interval '35 days';

-- One row per live event, any status, so a saved cancelled event still resolves.
-- fact_attributes: only p = source | venue (CLAUDE.md hard rule 5: rule/ai never displayed).
CREATE VIEW v_event_detail WITH (security_invoker = false) AS
SELECT e.id                     AS event_id,
       e.slug,
       e.title,
       e.summary,
       e.summary_provenance,
       e.description,
       e.category::text         AS category,
       e.subcategories,
       e.kind::text             AS kind,
       e.status::text           AS status,
       e.venue_name,
       v.address                AS venue_address,
       v.website                AS venue_website,
       ST_Y(e.geom::geometry)   AS lat,
       ST_X(e.geom::geometry)   AS lng,
       e.neighbourhood_name,
       e.price_status::text     AS price_status,
       e.price_min,
       e.price_max,
       e.currency,
       CASE WHEN e.image ->> 'status' = 'ok' THEN e.image END AS image,
       e.primary_url,
       e.ticket_url,
       fa.fact_attributes,
       occ.occurrences,
       src.sources,
       e.last_verified_at,
       e.quality
FROM events e
LEFT JOIN venues v ON v.id = e.venue_id
CROSS JOIN LATERAL (
    -- A non-object attributes value yields {} instead of failing the whole query.
    SELECT coalesce(jsonb_object_agg(a.key, a.value), '{}') AS fact_attributes
    FROM jsonb_each(CASE WHEN jsonb_typeof(e.attributes) = 'object' THEN e.attributes
                         ELSE '{}' END) a
    WHERE a.value ->> 'p' IN ('source', 'venue')
) fa
CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'starts_at', to_char(n.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'ends_at',   to_char(n.ends_at   AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'all_day',   n.all_day,
               'hours',     n.hours) ORDER BY n.starts_at), '[]') AS occurrences
    FROM (SELECT o.starts_at, o.ends_at, o.all_day, o.hours
          FROM event_occurrences o
          WHERE o.event_id = e.id AND o.effective_ends_at > now()
          ORDER BY o.starts_at
          LIMIT 60) n
) occ
CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'name', s.name, 'attribution', s.attribution, 'url', r.source_url)
               ORDER BY s.reliability DESC, s.key, r.id), '[]') AS sources
    FROM source_records r
    JOIN sources s ON s.id = r.source_id
    WHERE r.event_id = e.id
) src
WHERE e.archived_at IS NULL;

-- Saved-event refresh: every live event, including cancelled and unlisted. next_* is the
-- earliest occurrence that hasn't ended (its start may be in the past for a run in progress);
-- both are NULL when nothing is upcoming. next_ends_at is the source's end (NULL = unknown).
CREATE VIEW v_event_status WITH (security_invoker = false) AS
SELECT e.id            AS event_id,
       e.title,
       e.status::text  AS status,
       n.starts_at     AS next_starts_at,
       n.ends_at       AS next_ends_at,
       e.last_verified_at
FROM events e
LEFT JOIN LATERAL (
    SELECT o.starts_at, o.ends_at
    FROM event_occurrences o
    WHERE o.event_id = e.id AND o.effective_ends_at > now()
    ORDER BY o.starts_at
    LIMIT 1
) n ON true
WHERE e.archived_at IS NULL;

-- Search: scheduled, live events with an occurrence that hasn't ended. No quality threshold:
-- search is where low-quality rows are still findable (§5).
CREATE VIEW v_search WITH (security_invoker = false) AS
SELECT e.id                AS event_id,
       e.slug,
       e.title,
       e.category::text    AS category,
       e.venue_name,
       e.neighbourhood_name,
       e.search,
       n.starts_at         AS next_starts_at,
       e.quality
FROM events e
JOIN LATERAL (
    SELECT o.starts_at
    FROM event_occurrences o
    WHERE o.event_id = e.id AND o.effective_ends_at > now()
    ORDER BY o.starts_at
    LIMIT 1
) n ON true
WHERE e.status = 'scheduled'
  AND e.archived_at IS NULL;

-- 6. View privileges ---------------------------------------------------------------------------
-- 0003's default privileges gave afield_write DML on these views (views count as tables there);
-- take it back. afield_write still reads them through its afield_read membership.
REVOKE ALL ON v_feed_candidates, v_event_detail, v_event_status, v_search FROM afield_write;
GRANT SELECT ON v_feed_candidates, v_event_detail, v_event_status, v_search TO afield_read;
-- 0003's GRANT ... ON ALL TABLES also covered PostGIS's metadata views; writers never need DML there.
REVOKE INSERT, UPDATE, DELETE ON geometry_columns, geography_columns FROM afield_write;

-- Manual rollback (local dev only; there are no down migrations). Lossy once ingestion has run:
-- it discards http_state, missed_runs, archived_at, quality_detail, match_name and overrides,
-- and the DELETE fails if runs or records already reference the seeded sources.
--   DROP VIEW v_search, v_event_status, v_event_detail, v_feed_candidates;
--   DROP INDEX event_merge_log_candidate_idx, source_records_source_last_seen_idx;
--   DROP INDEX events_feed_idx;
--   CREATE INDEX events_feed_idx ON events (id) WHERE status = 'scheduled' AND quality >= 0.35;
--   DROP TABLE dedup_overrides;
--   ALTER TABLE venues DROP COLUMN match_name;  -- drops venues_match_name_trgm_idx too
--   ALTER TABLE events DROP COLUMN archived_at, DROP COLUMN quality_detail;
--   ALTER TABLE source_records DROP COLUMN missed_runs;
--   ALTER TABLE sources DROP COLUMN http_state;
--   DELETE FROM sources WHERE key IN ('toronto-open-data-events', 'tpl-events', 'ticketmaster');
--   DELETE FROM schema_migrations WHERE version = 4;
