import pg from "pg";
import { describe, expect, it } from "vitest";
import { setupE2eDatabase } from "../db/e2e-setup";
import { adminUrlFromEnv } from "../db/loader";
import { db } from "./helpers";

// The UI stream's Playwright globalSetup imports exactly this function; keep its contract tested.
describe.skipIf(!db)("setupE2eDatabase", () => {
  it("gives a read-only URL over the time-shifted fixture and drops database and role on dispose", async () => {
    const { url, dispose } = await setupE2eDatabase();
    const name = new URL(url).pathname.slice(1);
    const role = decodeURIComponent(new URL(url).username);
    try {
      const c = new pg.Client({ connectionString: url });
      await c.connect();
      try {
        const { rows } = await c.query<{ n: string }>(
          "SELECT count(DISTINCT event_id) AS n FROM v_feed_candidates WHERE starts_at < now() + interval '1 day'");
        expect(Number(rows[0]?.n)).toBeGreaterThan(0);
        await expect(c.query("SELECT 1 FROM events")).rejects.toMatchObject({ code: "42501" });
      } finally {
        await c.end();
      }
    } finally {
      await dispose();
    }
    const admin = new pg.Client({ connectionString: adminUrlFromEnv() });
    await admin.connect();
    try {
      const { rows } = await admin.query(
        "SELECT (SELECT count(*) FROM pg_database WHERE datname = $1) AS dbs, (SELECT count(*) FROM pg_roles WHERE rolname = $2) AS roles",
        [name, role]);
      expect(rows[0]).toEqual({ dbs: "0", roles: "0" });
    } finally {
      await admin.end();
    }
  });
});
