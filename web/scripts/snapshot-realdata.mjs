// Dumps a deterministic, stratified subset of the LOCAL database into web/test/fixtures/realdata.json
// for the integration tests and e2e (loaded time-shifted by web/test/db/loader.ts).
//
//   node scripts/snapshot-realdata.mjs            (from web/)
//
// Source DB: AFIELD_SNAPSHOT_DB_URL, default the local dev server. Refuses any non-local host:
// this reads real rows and must never point at Neon. Payloads are dropped; neighbourhood
// polygons are simplified (no view reads them, they only satisfy foreign keys).
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const url = process.env.AFIELD_SNAPSHOT_DB_URL ?? "postgres://afield:afield_dev@localhost:54320/afield";
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
  console.error("FAIL: snapshot source must be a local database");
  process.exit(1);
}
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "realdata.json");

// Strata: City up to 25 per category, TPL up to 100 learn-make and 40 per other category, plus
// every run, pwyc and non-scheduled event, and a few all-day, long-series and beyond-35-day
// events. "First n by id" is a deterministic pseudo-random sample (ids are random UUIDs).
const SELECT_IDS = `
WITH ev AS (
  SELECT e.id, e.category::text AS category, e.kind::text AS kind, e.price_status::text AS price_status,
         e.status::text AS status, src.key AS source_key,
         EXISTS (SELECT 1 FROM event_occurrences o WHERE o.event_id = e.id AND o.all_day) AS has_all_day,
         (SELECT count(*) FROM event_occurrences o WHERE o.event_id = e.id) AS n_occ,
         (SELECT max(o.effective_ends_at) FROM event_occurrences o WHERE o.event_id = e.id) AS final_end
  FROM events e
  JOIN LATERAL (SELECT s.key FROM source_records r JOIN sources s ON s.id = r.source_id
                WHERE r.event_id = e.id ORDER BY s.key LIMIT 1) src ON true
  WHERE e.archived_at IS NULL
), ranked AS (
  SELECT *, row_number() OVER (PARTITION BY source_key, category ORDER BY id) AS rn FROM ev
)
SELECT id FROM ranked
WHERE (source_key = 'toronto-open-data-events' AND rn <= 25)
   OR (source_key = 'tpl-events' AND category = 'learn-make' AND rn <= 100)
   OR (source_key = 'tpl-events' AND category <> 'learn-make' AND rn <= 40)
   OR (source_key NOT IN ('toronto-open-data-events', 'tpl-events') AND rn <= 25)
   OR kind = 'run' OR price_status = 'pwyc' OR status <> 'scheduled'
UNION SELECT id FROM (SELECT id FROM ev WHERE has_all_day ORDER BY id LIMIT 10) a
UNION SELECT id FROM (SELECT id FROM ev WHERE kind = 'series' AND n_occ > 4 ORDER BY id LIMIT 15) b
UNION SELECT id FROM (SELECT id FROM ev WHERE final_end > now() + interval '35 days' ORDER BY id LIMIT 10) c
ORDER BY id`;

const client = new pg.Client({ connectionString: url, application_name: "afield-snapshot" });
await client.connect();
try {
  await client.query("SET TimeZone = 'UTC'");
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const ids = (await client.query(SELECT_IDS)).rows.map((r) => r.id);
  const rows = async (sql) => (await client.query(sql, [ids])).rows.map((r) => r.j);

  const snapshotAt = (await client.query("SELECT to_jsonb(now()) AS t")).rows[0].t;
  const tables = {
    sources: await rows(`SELECT to_jsonb(s) - 'id' - 'http_state' AS j FROM sources s WHERE $1::uuid[] IS NOT NULL ORDER BY key`),
    neighbourhoods: await rows(`
      SELECT to_jsonb(n) - 'geom' || jsonb_build_object('geom',
               ST_AsEWKT(ST_Multi(ST_SimplifyPreserveTopology(n.geom::geometry, 0.0005)), 6)) AS j
      FROM neighbourhoods n
      WHERE n.id IN (SELECT neighbourhood_id FROM events WHERE id = ANY($1)
                     UNION SELECT v.neighbourhood_id FROM venues v JOIN events e ON e.venue_id = v.id WHERE e.id = ANY($1))
      ORDER BY n.id`),
    venues: await rows(`
      SELECT to_jsonb(v) - 'geom' || jsonb_build_object('geom', ST_AsEWKT(v.geom::geometry, 7)) AS j
      FROM venues v WHERE v.id IN (SELECT venue_id FROM events WHERE id = ANY($1)) ORDER BY v.id`),
    events: await rows(`
      SELECT to_jsonb(e) - 'search' - 'geom' || jsonb_build_object('geom', ST_AsEWKT(e.geom::geometry, 7)) AS j
      FROM events e WHERE e.id = ANY($1) ORDER BY e.id`),
    event_occurrences: await rows(`
      SELECT to_jsonb(o) - 'effective_ends_at' AS j
      FROM event_occurrences o WHERE o.event_id = ANY($1) ORDER BY o.id`),
    source_records: await rows(`
      SELECT to_jsonb(r) - 'source_id' - 'payload' || jsonb_build_object('source_key', s.key) AS j
      FROM source_records r JOIN sources s ON s.id = r.source_id
      WHERE r.event_id = ANY($1) ORDER BY r.id`),
    event_merge_log: await rows(`
      SELECT to_jsonb(m) - 'source_record_id' AS j FROM event_merge_log m
      WHERE m.event_id = ANY($1) AND (m.candidate_event_id IS NULL OR m.candidate_event_id = ANY($1))
      ORDER BY m.id`),
  };
  await client.query("COMMIT");

  // One row per line keeps diffs of a re-snapshot readable.
  const body = Object.entries(tables)
    .map(([name, list]) => `    ${JSON.stringify(name)}: [${list.length ? "\n" + list.map((r) => "      " + JSON.stringify(r)).join(",\n") + "\n    " : ""}]`)
    .join(",\n");
  writeFileSync(out, `{\n  "snapshotAt": ${JSON.stringify(snapshotAt)},\n  "tables": {\n${body}\n  }\n}\n`);

  const summary = Object.entries(tables).map(([n, l]) => `${n}=${l.length}`).join(" ");
  console.log(`PASS: wrote test/fixtures/realdata.json (${summary}) snapshotAt=${snapshotAt}`);
} finally {
  await client.end();
}
