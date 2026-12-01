-- 0005: read-model additions for M3 (Core discovery). Additive for the web tier: existing view
-- columns keep their names, types and order; new columns are appended.
--
-- 1. events.search also covers the description (weight D), so search finds words that only
--    appear in the body. A generated column's expression can't be altered in place, so it is
--    dropped and re-added; v_search depends on it and is recreated below.
-- 2. v_feed_candidates gains source_keys (source diversity in ranking), last_verified_at
--    (freshness and stale-data states) and final_ends_at: the end of the event's last occurrence
--    across ALL its occurrences, not just the 35 days the view shows, so "Ends Sunday" /
--    "Last chance" are grounded (a monthly series must not look like it ends at day 35).
-- 3. v_event_detail's sources objects gain "key" (source-specific copy and attribution).
-- 4. v_search gains what a search result row shows (price, end, coordinates, source keys).

-- 1. Search vector -------------------------------------------------------------------------------
DROP VIEW v_search;
DROP INDEX events_search_idx;
ALTER TABLE events DROP COLUMN search;
ALTER TABLE events ADD COLUMN search tsvector GENERATED ALWAYS AS (
       setweight(to_tsvector('english', title), 'A')
    || setweight(to_tsvector('english', coalesce(venue_name, '')), 'B')
    || setweight(to_tsvector('english', afield_join_text(subcategories)), 'B')
    || setweight(to_tsvector('english', coalesce(neighbourhood_name, '')), 'C')
    || setweight(to_tsvector('english', coalesce(description, '')), 'D')
) STORED;
CREATE INDEX events_search_idx ON events USING gin (search);

-- 2. Feed candidates -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_feed_candidates WITH (security_invoker = false) AS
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
       dup.duplicate_group,
       src.source_keys,
       e.last_verified_at,
       fin.final_ends_at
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
CROSS JOIN LATERAL (
    SELECT coalesce(array_agg(DISTINCT s.key ORDER BY s.key), '{}') AS source_keys
    FROM source_records r
    JOIN sources s ON s.id = r.source_id
    WHERE r.event_id = e.id
) src
CROSS JOIN LATERAL (
    SELECT max(o2.effective_ends_at) AS final_ends_at
    FROM event_occurrences o2
    WHERE o2.event_id = e.id
) fin
WHERE e.status = 'scheduled'
  AND e.quality >= 0.35
  AND e.archived_at IS NULL
  AND o.effective_ends_at > now()
  AND o.starts_at < now() + interval '35 days';

-- 3. Event detail: same columns, "key" added inside each sources object ------------------------
CREATE OR REPLACE VIEW v_event_detail WITH (security_invoker = false) AS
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
               'key', s.key, 'name', s.name, 'attribution', s.attribution, 'url', r.source_url)
               ORDER BY s.reliability DESC, s.key, r.id), '[]') AS sources
    FROM source_records r
    JOIN sources s ON s.id = r.source_id
    WHERE r.event_id = e.id
) src
WHERE e.archived_at IS NULL;

-- 4. Search ----------------------------------------------------------------------------------------
-- Scheduled, live events with an occurrence that hasn't ended. No quality threshold (§5).
CREATE VIEW v_search WITH (security_invoker = false) AS
SELECT e.id                AS event_id,
       e.slug,
       e.title,
       e.category::text    AS category,
       e.venue_name,
       e.neighbourhood_name,
       e.search,
       n.starts_at         AS next_starts_at,
       e.quality,
       n.ends_at           AS next_ends_at,
       n.all_day           AS next_all_day,
       e.kind::text        AS kind,
       e.price_status::text AS price_status,
       e.price_min,
       e.price_max,
       e.currency,
       ST_Y(e.geom::geometry) AS lat,
       ST_X(e.geom::geometry) AS lng,
       src.source_keys
FROM events e
JOIN LATERAL (
    SELECT o.starts_at, o.ends_at, o.all_day
    FROM event_occurrences o
    WHERE o.event_id = e.id AND o.effective_ends_at > now()
    ORDER BY o.starts_at
    LIMIT 1
) n ON true
CROSS JOIN LATERAL (
    SELECT coalesce(array_agg(DISTINCT s.key ORDER BY s.key), '{}') AS source_keys
    FROM source_records r
    JOIN sources s ON s.id = r.source_id
    WHERE r.event_id = e.id
) src
WHERE e.status = 'scheduled'
  AND e.archived_at IS NULL;

-- 5. Privileges ------------------------------------------------------------------------------------
-- CREATE OR REPLACE keeps grants; the recreated v_search needs them again, and 0003's default
-- privileges just gave afield_write DML on it (views count as tables there).
REVOKE ALL ON v_search FROM afield_write;
GRANT SELECT ON v_feed_candidates, v_event_detail, v_event_status, v_search TO afield_read;

-- Manual rollback (not run by the runner):
--   Recreate v_search, v_feed_candidates and v_event_detail from 0004, after
--   DROP VIEW v_search; and re-adding events.search without the description term.
