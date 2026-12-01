// Dumps the TTC stops and Green P lots within 2 km of the events in test/fixtures/realdata.json
// from the LOCAL database into web/test/fixtures/travel.json (M5). web/test/db/loader.ts loads it
// after realdata.json, so integration tests and e2e see real transit and parking around real events.
//
//   node scripts/snapshot-travel.mjs            (from web/)
//
// Source DB: AFIELD_SNAPSHOT_DB_URL, default the local dev server. Refuses any non-local host: it
// must never point at Neon. Reads only; the reference loads themselves are the ingest job's work.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const url = process.env.AFIELD_SNAPSHOT_DB_URL ?? "postgres://afield:afield_dev@localhost:54320/afield";
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
  console.error("FAIL: snapshot source must be a local database");
  process.exit(1);
}
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures");
const events = JSON.parse(readFileSync(join(fixtures, "realdata.json"), "utf8")).tables.events;
const points = [...new Set(events.map((e) => e.geom).filter((g) => typeof g === "string" && g.startsWith("SRID=4326;POINT(")))];
if (points.length === 0) {
  console.error("FAIL: realdata.json holds no event points");
  process.exit(1);
}

// 2 km covers the view's widest search (subway/LRT within 2,000 m; streetcar and parking 600 m).
// source_id is server-specific and dropped; ids are kept so the fixture is stable.
const NEAR = `EXISTS (SELECT 1 FROM unnest($1::text[]) p WHERE ST_DWithin(t.geom, p::geography, 2000))`;
const client = new pg.Client({ connectionString: url, application_name: "afield-snapshot-travel" });
await client.connect();
try {
  await client.query("SET TimeZone = 'UTC'");
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const rows = async (sql) => (await client.query(sql, [points])).rows.map((r) => r.j);
  const tables = {
    transit_stations: await rows(`
      SELECT to_jsonb(t) - 'geom' || jsonb_build_object('geom', ST_AsEWKT(t.geom::geometry, 7)) AS j
      FROM transit_stations t WHERE ${NEAR} ORDER BY t.id`),
    parking_facilities: await rows(`
      SELECT to_jsonb(t) - 'geom' - 'source_id' || jsonb_build_object('geom', ST_AsEWKT(t.geom::geometry, 7)) AS j
      FROM parking_facilities t WHERE ${NEAR} ORDER BY t.id`),
  };
  await client.query("COMMIT");
  if (tables.transit_stations.length === 0 || tables.parking_facilities.length === 0) {
    console.error("FAIL: transit_stations or parking_facilities is empty near the fixture events; load the references first");
    process.exit(1);
  }

  const body = Object.entries(tables)
    .map(([name, list]) => `    ${JSON.stringify(name)}: [\n${list.map((r) => "      " + JSON.stringify(r)).join(",\n")}\n    ]`)
    .join(",\n");
  writeFileSync(join(fixtures, "travel.json"), `{\n  "tables": {\n${body}\n  }\n}\n`);
  const summary = Object.entries(tables).map(([n, l]) => `${n}=${l.length}`).join(" ");
  console.log(`PASS: wrote test/fixtures/travel.json (${summary}) around ${points.length} event points`);
} finally {
  await client.end();
}
