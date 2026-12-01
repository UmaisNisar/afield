import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pg from "pg";

/**
 * Builds a throwaway database for integration tests and e2e: applies db/migrations/*.sql in
 * order, loads the real-data fixture time-shifted by (now − snapshotAt) so "today" stays today,
 * plus the TTC stops and Green P lots of travel.json (M5, not shifted) when that file exists,
 * and creates a LOGIN role whose only privilege is membership of afield_read.
 *
 * Roles are cluster-wide, so each run gets unique database and role names; dispose() drops both.
 * Used from vitest (ESM) and Playwright (CJS), so paths are found from the working directory
 * rather than import.meta / __dirname.
 */

export const ADMIN_URL_ENV = "AFIELD_WEB_TEST_DB_ADMIN_URL";
export const DEFAULT_ADMIN_URL = "postgres://afield:afield_dev@localhost:54320/postgres";

export interface FixtureDatabase {
  name: string;
  /** Superuser URL for this database (test setup only: synthetic rows). */
  adminUrl: string;
  /** The least-privilege login (member of afield_read only). */
  readUrl: string;
  roleName: string;
  /** now − snapshotAt, in ms, as applied to every fixture timestamp. */
  shiftMs: number;
  dispose(): Promise<void>;
}

export function adminUrlFromEnv(): string {
  return process.env[ADMIN_URL_ENV] || DEFAULT_ADMIN_URL;
}

/** Walk up from the working directory to the repo root (the folder holding db/migrations). */
export function repoRoot(start = process.cwd()): string {
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, "db", "migrations"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error("db/migrations not found above the working directory");
    dir = parent;
  }
}

function withDatabase(url: string, database: string, user?: { name: string; password: string }): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5_000, application_name: "afield-web-test" });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Is the admin server reachable? Used to skip integration tests locally when no DB runs. */
export async function canReachAdmin(url = adminUrlFromEnv()): Promise<boolean> {
  try {
    await withClient(url, (c) => c.query("SELECT 1"));
    return true;
  } catch {
    return false;
  }
}

const NO_TX = "-- afield:no-transaction";

async function applyMigrations(client: pg.Client, root: string): Promise<void> {
  const dir = join(root, "db", "migrations");
  const files = readdirSync(dir).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now())`);
  for (const file of files) {
    const sql = readFileSync(join(dir, file), "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const record = () =>
      client.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [
        Number(file.slice(0, 4)), file.slice(5, -4), checksum,
      ]);
    // 0003 grants cluster-wide roles; two suites migrating at once can race (XX000). Retry.
    for (let attempt = 1; ; attempt++) {
      try {
        if (sql.startsWith(NO_TX)) {
          await client.query(sql);
          await record();
        } else {
          await client.query("BEGIN");
          await client.query(sql);
          await record();
          await client.query("COMMIT");
        }
        break;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        if (attempt >= 3 || (err as { code?: string }).code !== "XX000") throw err;
      }
    }
  }
}

interface Fixture {
  snapshotAt: string;
  tables: Record<string, Record<string, unknown>[]>;
}

/** Insert order (foreign keys) and the timestamp columns shifted on load. */
const TABLES: { name: string; time: string[]; identity: boolean; conflict?: string }[] = [
  { name: "sources", time: [], identity: false, conflict: "ON CONFLICT (key) DO NOTHING" },
  { name: "neighbourhoods", time: [], identity: false },
  { name: "venues", time: ["created_at", "updated_at"], identity: true },
  { name: "events", time: ["last_verified_at", "first_seen_at", "updated_at", "archived_at"], identity: false },
  { name: "event_occurrences", time: ["starts_at", "ends_at"], identity: true },
  { name: "source_records", time: ["first_seen_at", "last_seen_at"], identity: true },
  { name: "event_merge_log", time: ["created_at"], identity: true },
  // M5 reference rows from travel.json (scripts/snapshot-travel.mjs). Not time-dependent.
  { name: "transit_stations", time: [], identity: true },
  { name: "parking_facilities", time: [], identity: true },
  // v_event_detail shows transit/parking only once their reference is marked loaded (0006).
  { name: "reference_loads", time: ["checked_at", "loaded_at"], identity: false },
];

const ident = (name: string): string => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unexpected column name in fixture: ${name}`);
  return `"${name}"`;
};

/** realdata.json plus, when present, the transit and parking rows of travel.json. */
export function readFixture(root = repoRoot()): Fixture {
  const dir = join(root, "web", "test", "fixtures");
  const fixture = JSON.parse(readFileSync(join(dir, "realdata.json"), "utf8")) as Fixture;
  const travelPath = join(dir, "travel.json");
  if (existsSync(travelPath)) {
    const travel = JSON.parse(readFileSync(travelPath, "utf8")) as Pick<Fixture, "tables">;
    // Mark each reference whose rows travel.json holds as loaded (at snapshot time, shifted).
    const loaded = (key: string, rows: unknown[] | undefined) =>
      rows && rows.length > 0 ? [{ key, checked_at: fixture.snapshotAt, loaded_at: fixture.snapshotAt, row_count: rows.length }] : [];
    fixture.tables = {
      ...fixture.tables,
      ...travel.tables,
      reference_loads: [
        ...loaded("transit-ttc", travel.tables.transit_stations),
        ...loaded("parking", travel.tables.parking_facilities),
      ],
    };
  }
  return fixture;
}

async function loadFixture(client: pg.Client, fixture: Fixture, shiftMs: number): Promise<void> {
  const shift = `${Math.round(shiftMs)} milliseconds`;
  await client.query("BEGIN");
  for (const table of TABLES) {
    const rows = fixture.tables[table.name] ?? [];
    if (rows.length === 0) continue;
    // source_records carry source_key instead of a server-specific source id.
    const columns = Object.keys(rows[0]!).filter((c) => c !== "source_key");
    const exprs = columns.map((c) => (table.time.includes(c) ? `r.${ident(c)} + $2::interval` : `r.${ident(c)}`));
    if (table.name === "source_records") {
      columns.push("source_id");
      exprs.push("(SELECT s.id FROM sources s WHERE s.key = j ->> 'source_key')");
    }
    await client.query(
      `INSERT INTO ${ident(table.name)} (${columns.map(ident).join(", ")}) ${table.identity ? "OVERRIDING SYSTEM VALUE" : ""}
       SELECT ${exprs.join(", ")}
       FROM jsonb_array_elements($1::jsonb) j, jsonb_populate_record(NULL::${ident(table.name)}, j) r
       ${table.conflict ?? ""}`,
      columns.some((c) => table.time.includes(c)) ? [JSON.stringify(rows), shift] : [JSON.stringify(rows)],
    );
    if (table.identity) {
      await client.query(
        `SELECT setval(pg_get_serial_sequence($1, 'id'), (SELECT max(id) FROM ${ident(table.name)}))`,
        [table.name],
      );
    }
  }
  await client.query("COMMIT");
}

export async function createFixtureDatabase(options: { adminUrl?: string; now?: Date } = {}): Promise<FixtureDatabase> {
  const serverAdmin = options.adminUrl ?? adminUrlFromEnv();
  const root = repoRoot();
  const fixture = readFixture(root);
  // Whole 30-minute steps: real listings start on :00/:30, and an exact shift turned them into
  // "6:19 pm" on screen. "Now" relative to the data moves by at most 15 minutes.
  const STEP_MS = 30 * 60 * 1000;
  const shiftMs = Math.round(((options.now ?? new Date()).getTime() - Date.parse(fixture.snapshotAt)) / STEP_MS) * STEP_MS;
  const suffix = randomBytes(6).toString("hex");
  const name = `afield_web_test_${suffix}`;
  const roleName = `afield_web_t_${suffix}`;
  // Hex only, so it can sit in the CREATE ROLE literal (DDL takes no parameters).
  const password = randomBytes(18).toString("hex");
  const adminUrl = withDatabase(serverAdmin, name);

  let created = false;
  let roleCreated = false;
  const dispose = async () => {
    await withClient(serverAdmin, async (c) => {
      if (created) await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      if (roleCreated) await c.query(`DROP ROLE IF EXISTS ${roleName}`);
    });
  };

  try {
    await withClient(serverAdmin, (c) => c.query(`CREATE DATABASE ${name}`));
    created = true;
    await withClient(adminUrl, async (c) => {
      await applyMigrations(c, root);
      await loadFixture(c, fixture, shiftMs);
    });
    await withClient(serverAdmin, (c) =>
      c.query(`CREATE ROLE ${roleName} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION IN ROLE afield_read`),
    );
    roleCreated = true;
  } catch (err) {
    await dispose().catch(() => undefined);
    throw err;
  }

  return {
    name,
    adminUrl,
    readUrl: withDatabase(serverAdmin, name, { name: roleName, password }),
    roleName,
    shiftMs,
    dispose,
  };
}
