-- 0006: M5 travel intelligence. Additive: existing columns keep their names, types and order.
--
-- 1. parking_facilities gains what the Green P × Parking Occupancy join provides (plan D1): the
--    car-park number ("CP1"), the average daily peak occupancy % and the quarter it describes.
--    The 2019 rate text goes in the existing `rates` jsonb: {"text": "$2.50 / Half Hour", "as_of": "2019"}.
-- 2. transit_stations gains the route names that serve each stop (plan D2).
-- 3. reference_loads remembers each reference file's validators, so the loaders re-download only
--    when the file changed and check at most once a day.
-- 4. v_event_detail gains `transit` and `parking` (plan D3): straight-line metres from the event's
--    point, computed at query time with the GiST indexes from 0002.

-- 1. Parking --------------------------------------------------------------------------------------
ALTER TABLE parking_facilities
    ADD COLUMN external_id        text,
    ADD COLUMN peak_occupancy_pct smallint CHECK (peak_occupancy_pct BETWEEN 0 AND 100),
    ADD COLUMN occupancy_period   text;
-- One row per operator's car-park number; the loader upserts on it.
CREATE UNIQUE INDEX parking_facilities_operator_external_id_key
    ON parking_facilities (operator, external_id);

-- 2. Transit --------------------------------------------------------------------------------------
ALTER TABLE transit_stations
    ADD COLUMN routes text[] NOT NULL DEFAULT '{}';

-- 3. Reference file state -------------------------------------------------------------------------
-- afield_write gets DML through 0003's default privileges; afield_read gets nothing.
CREATE TABLE reference_loads (
    key           text PRIMARY KEY,      -- e.g. 'parking', 'transit-ttc'
    etag          text,
    last_modified text,
    version       text,                  -- e.g. the GTFS feed_version or the occupancy quarter
    checked_at    timestamptz,
    loaded_at     timestamptz,
    row_count     integer CHECK (row_count >= 0)
);

-- 4. Event detail ---------------------------------------------------------------------------------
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
       e.quality,
       tr.transit,
       pk.parking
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
-- Nearest subway/LRT station within 2 km, then the nearest streetcar stop within 600 m.
-- NULL (not []) until the TTC reference has loaded: "not known yet" must never read as "nothing nearby".
CROSS JOIN LATERAL (
    SELECT CASE WHEN EXISTS (SELECT 1 FROM reference_loads l WHERE l.key = 'transit-ttc' AND l.loaded_at IS NOT NULL)
                THEN coalesce(jsonb_agg(t.obj ORDER BY t.ord), '[]') END AS transit
    FROM (
        (SELECT 1 AS ord,
                jsonb_build_object('name', s.name, 'mode', s.mode::text, 'routes', to_jsonb(s.routes),
                                   'metres', round(ST_Distance(s.geom, e.geom))::int,
                                   'lat', ST_Y(s.geom::geometry), 'lng', ST_X(s.geom::geometry)) AS obj
         FROM transit_stations s
         WHERE e.geom IS NOT NULL AND s.mode IN ('subway', 'lrt') AND ST_DWithin(s.geom, e.geom, 2000)
         ORDER BY s.geom <-> e.geom, s.id
         LIMIT 1)
        UNION ALL
        (SELECT 2 AS ord,
                jsonb_build_object('name', s.name, 'mode', s.mode::text, 'routes', to_jsonb(s.routes),
                                   'metres', round(ST_Distance(s.geom, e.geom))::int,
                                   'lat', ST_Y(s.geom::geometry), 'lng', ST_X(s.geom::geometry))
         FROM transit_stations s
         WHERE e.geom IS NOT NULL AND s.mode = 'streetcar' AND ST_DWithin(s.geom, e.geom, 600)
         ORDER BY s.geom <-> e.geom, s.id
         LIMIT 1)
    ) t
) tr
-- Up to three Green P lots within 600 m, nearest first. Only joined lots exist (plan D1).
-- NULL until the parking reference has loaded, as for transit.
CROSS JOIN LATERAL (
    SELECT CASE WHEN EXISTS (SELECT 1 FROM reference_loads l WHERE l.key = 'parking' AND l.loaded_at IS NOT NULL)
                THEN coalesce(jsonb_agg(p.obj ORDER BY p.metres, p.id), '[]') END AS parking
    FROM (
        SELECT f.id,
               round(ST_Distance(f.geom, e.geom))::int AS metres,
               jsonb_build_object('name', f.name, 'number', f.external_id, 'kind', f.kind::text,
                                  'capacity', f.capacity, 'peak_pct', f.peak_occupancy_pct,
                                  'period', f.occupancy_period,
                                  'rate', f.rates ->> 'text', 'rate_as_of', f.rates ->> 'as_of',
                                  'metres', round(ST_Distance(f.geom, e.geom))::int,
                                  'lat', ST_Y(f.geom::geometry), 'lng', ST_X(f.geom::geometry)) AS obj
        FROM parking_facilities f
        WHERE e.geom IS NOT NULL AND ST_DWithin(f.geom, e.geom, 600)
        ORDER BY f.geom <-> e.geom, f.id
        LIMIT 3
    ) p
) pk
WHERE e.archived_at IS NULL;

-- CREATE OR REPLACE keeps v_event_detail's grants (afield_read SELECT, nothing for afield_write).

-- Rollback (manual, in this order; CREATE OR REPLACE can't drop the two new view columns):
--   DROP VIEW v_event_detail;
--   CREATE VIEW v_event_detail WITH (security_invoker = false) AS <the 0005 body>;
--   REVOKE ALL ON v_event_detail FROM afield_write;   -- default privileges re-grant DML on new views
--   GRANT SELECT ON v_event_detail TO afield_read;
--   DROP TABLE reference_loads;
--   ALTER TABLE transit_stations DROP COLUMN routes;
--   DROP INDEX parking_facilities_operator_external_id_key;
--   ALTER TABLE parking_facilities DROP COLUMN external_id, DROP COLUMN peak_occupancy_pct,
--     DROP COLUMN occupancy_period;
--   DELETE FROM schema_migrations WHERE version = 6;
-- The M5 web tier reads transit/parking defensively (missing → not shown), so it survives a rollback.
