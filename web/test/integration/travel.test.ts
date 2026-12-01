import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePool } from "@/lib/db/pool";
import { getEventDetail } from "@/lib/server/events";
import { adminQuery, db, useReadLogin } from "./helpers";

/*
 * M5 travel facts in v_event_detail (plan D3), read as the afield_read login from the real-data
 * fixture plus test/fixtures/travel.json (real TTC stops and Green P lots near those events).
 * Expected values are recomputed here from the tables, as the fixture's superuser.
 */

const NO_POINT = "00000000-0000-4000-8000-00000000c501";

interface Counts {
  event_id: string;
  rapid: number;
  streetcar: number;
  lots: number;
}

// How many candidates each real event has within the view's radii, straight from the tables.
const COUNTS_SQL = `
SELECT e.id AS event_id,
       (SELECT count(*) FROM transit_stations s WHERE s.mode IN ('subway', 'lrt') AND ST_DWithin(s.geom, e.geom, 2000))::int AS rapid,
       (SELECT count(*) FROM transit_stations s WHERE s.mode = 'streetcar' AND ST_DWithin(s.geom, e.geom, 600))::int AS streetcar,
       (SELECT count(*) FROM parking_facilities f WHERE ST_DWithin(f.geom, e.geom, 600))::int AS lots
FROM events e
WHERE e.geom IS NOT NULL AND e.archived_at IS NULL AND e.id::text NOT LIKE '00000000-%'
ORDER BY e.id`;

describe.skipIf(!db)("travel facts on event detail", () => {
  useReadLogin();
  let counts: Counts[] = [];

  beforeAll(async () => {
    counts = await adminQuery<Counts>(COUNTS_SQL);
    await adminQuery(
      `INSERT INTO events (id, title, slug, category, geom, quality, uniqueness)
       VALUES ($1, 'Synthetic No Point', 'synthetic-no-point', 'learn-make', NULL, 0.5, 0.5)`,
      [NO_POINT],
    );
  });
  afterAll(async () => {
    await adminQuery("DELETE FROM events WHERE id = $1", [NO_POINT]);
  });

  it("the fixture has transit and parking near real events", async () => {
    const [n] = await adminQuery<{ t: number; p: number }>(
      "SELECT (SELECT count(*) FROM transit_stations)::int AS t, (SELECT count(*) FROM parking_facilities)::int AS p",
    );
    expect(n!.t).toBeGreaterThan(0);
    expect(n!.p).toBeGreaterThan(0);
    expect(counts.some((c) => c.rapid > 0 && c.streetcar > 0 && c.lots > 0)).toBe(true);
  });

  it("returns contract-shaped transit: rapid first, then streetcar, each the nearest in range", async () => {
    const c = counts.find((x) => x.rapid > 0 && x.streetcar > 0)!;
    const d = (await getEventDetail(c.event_id))!;
    expect(d.transit!.map((s) => s.mode === "streetcar")).toEqual([false, true]);
    const nearest = await adminQuery<{ name: string; metres: number }>(
      `(SELECT s.name, round(ST_Distance(s.geom, e.geom))::int AS metres FROM transit_stations s, events e
        WHERE e.id = $1 AND s.mode IN ('subway', 'lrt') ORDER BY ST_Distance(s.geom, e.geom), s.id LIMIT 1)
       UNION ALL
       (SELECT s.name, round(ST_Distance(s.geom, e.geom))::int FROM transit_stations s, events e
        WHERE e.id = $1 AND s.mode = 'streetcar' ORDER BY ST_Distance(s.geom, e.geom), s.id LIMIT 1)`,
      [c.event_id],
    );
    expect(d.transit!.map((s) => [s.name, s.metres])).toEqual(nearest.map((n) => [n.name, n.metres]));
    for (const s of d.transit!) {
      expect(["subway", "lrt", "streetcar"]).toContain(s.mode);
      expect(Number.isInteger(s.metres)).toBe(true);
      expect(s.metres).toBeLessThanOrEqual(s.mode === "streetcar" ? 600 : 2000);
      expect(s.routes.length).toBeGreaterThan(0);
      expect(Math.abs(s.lat - 43.7)).toBeLessThan(0.5);
      expect(Math.abs(s.lng + 79.4)).toBeLessThan(0.6);
    }
  });

  it("returns at most 3 Green P lots within 600 m, nearest first, with only the D1 fields", async () => {
    const c = [...counts].sort((a, b) => b.lots - a.lots)[0]!;
    expect(c.lots, "an event with more lots than the limit").toBeGreaterThan(3);
    const d = (await getEventDetail(c.event_id))!;
    expect(d.parking).toHaveLength(3);
    const nearest = await adminQuery<{ name: string; metres: number }>(
      `SELECT f.name, round(ST_Distance(f.geom, e.geom))::int AS metres FROM parking_facilities f, events e
       WHERE e.id = $1 AND ST_DWithin(f.geom, e.geom, 600) ORDER BY ST_Distance(f.geom, e.geom), f.id LIMIT 3`,
      [c.event_id],
    );
    expect(d.parking!.map((l) => [l.name, l.metres])).toEqual(nearest.map((n) => [n.name, n.metres]));
    for (const l of d.parking!) {
      expect(["garage", "surface"]).toContain(l.kind);
      expect(l.metres).toBeLessThanOrEqual(600);
      expect(l.number).toMatch(/^CP\d+$/);
      if (l.peakPct !== null) expect(l.peakPct).toBeGreaterThanOrEqual(0);
      expect(l.period).toMatch(/^\d{4} Q[1-4]$/);
      expect(Object.keys(l).some((k) => /free|avail|live/i.test(k))).toBe(false);
    }
  });

  it("loaded references: [] only where nothing is in range; null for an event without a point", async () => {
    const lonely = counts.find((x) => x.rapid === 0 && x.streetcar === 0 && x.lots === 0);
    expect(lonely, "a real event with no transit or parking in range").toBeDefined();
    const far = (await getEventDetail(lonely!.event_id))!;
    expect([far.transit, far.parking]).toEqual([[], []]);
    const none = (await getEventDetail(NO_POINT))!;
    expect(none.lat).toBeNull();
    expect([none.transit, none.parking]).toEqual([null, null]);
  });

  it("0006 present but a reference not loaded yet: that part is null (not known), the other stays", async () => {
    const c = counts.find((x) => x.rapid > 0 && x.lots > 0)!;
    try {
      await adminQuery("UPDATE reference_loads SET loaded_at = NULL WHERE key = 'parking'");
      const d = (await getEventDetail(c.event_id))!;
      expect(d.parking).toBeNull();
      expect(d.transit!.length).toBeGreaterThan(0);
      await adminQuery("DELETE FROM reference_loads WHERE key = 'transit-ttc'");
      expect((await getEventDetail(c.event_id))!.transit).toBeNull();
    } finally {
      await adminQuery(`INSERT INTO reference_loads (key, loaded_at, row_count)
        SELECT 'transit-ttc', now(), (SELECT count(*) FROM transit_stations) ON CONFLICT (key) DO NOTHING`);
      await adminQuery("UPDATE reference_loads SET loaded_at = now() WHERE key = 'parking'");
    }
    const back = (await getEventDetail(c.event_id))!;
    expect([back.transit!.length > 0, back.parking!.length > 0]).toEqual([true, true]);
  });

  it("still works against a read model without migration 0006 (the columns missing → null, not [])", async () => {
    const c = counts.find((x) => x.lots > 0)!;
    // A schema whose v_event_detail is the 0005 shape, first on the read login's search_path.
    await adminQuery(`CREATE SCHEMA IF NOT EXISTS pre0006;
      CREATE OR REPLACE VIEW pre0006.v_event_detail AS
        SELECT event_id, slug, title, summary, summary_provenance, description, category, subcategories, kind,
               status, venue_name, venue_address, venue_website, lat, lng, neighbourhood_name, price_status,
               price_min, price_max, currency, image, primary_url, ticket_url, fact_attributes, occurrences,
               sources, last_verified_at, quality
        FROM public.v_event_detail;
      GRANT USAGE ON SCHEMA pre0006 TO afield_read;
      GRANT SELECT ON pre0006.v_event_detail TO afield_read;`);
    const readUrl = process.env.AFIELD_WEB_DB_URL!;
    const url = new URL(readUrl);
    url.searchParams.set("options", "-c search_path=pre0006,public");
    try {
      await closePool();
      process.env.AFIELD_WEB_DB_URL = url.toString();
      const d = (await getEventDetail(c.event_id))!;
      expect(d.title.length).toBeGreaterThan(0);
      expect([d.transit, d.parking]).toEqual([null, null]);
    } finally {
      await closePool();
      process.env.AFIELD_WEB_DB_URL = readUrl;
      await adminQuery("DROP SCHEMA pre0006 CASCADE");
    }
    // Back on the real view, the same event has its lots again.
    expect((await getEventDetail(c.event_id))!.parking!.length).toBeGreaterThan(0);
  });

  it("the read login still cannot read the travel tables", async () => {
    const c = new pg.Client({ connectionString: db!.readUrl });
    await c.connect();
    try {
      for (const t of ["transit_stations", "parking_facilities", "reference_loads"]) {
        await expect(c.query(`SELECT 1 FROM ${t} LIMIT 1`)).rejects.toMatchObject({ code: "42501" });
      }
    } finally {
      await c.end();
    }
  });
});
