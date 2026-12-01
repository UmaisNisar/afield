// Verifies that AFIELD_WEB_DB_URL is a least-privilege web login (TECHNICAL_ARCHITECTURE §6):
// it reads the four read-model views and nothing else. Prints only PASS/FAIL lines, never the URL
// or a server message; exits 1 on any FAIL.
//
//   AFIELD_WEB_DB_URL=... node scripts/check-web-login.mjs      (from web/)
//
// Every write attempt runs inside a transaction that is rolled back, so a misconfigured role can't
// change anything even if a check fails. Connects with the same options as src/lib/db/pool.ts, so
// it also proves the server (e.g. Neon's pooler) accepts them.
import pg from "pg";

const url = process.env.AFIELD_WEB_DB_URL;
if (!url) {
  console.log("FAIL AFIELD_WEB_DB_URL is not set");
  process.exit(1);
}

const VIEWS = ["v_feed_candidates", "v_event_detail", "v_event_status", "v_search"];
const TABLES = ["events", "sources", "source_records", "event_occurrences", "venues"];
const WRITES = [
  ["INSERT INTO sources", "INSERT INTO sources (key, name, kind, licence_note, reliability) VALUES ('check-web-login', 'x', 'api', 'x', 0.5)"],
  ["INSERT INTO events", "INSERT INTO events (title, slug, category) VALUES ('x', 'x', 'family')"],
  ["UPDATE events", "UPDATE events SET title = title WHERE false"],
  ["DELETE FROM source_records", "DELETE FROM source_records WHERE false"],
  ["CREATE TABLE", "CREATE TABLE check_web_login_probe (id int)"],
];

let failures = 0;
const pass = (msg) => console.log(`PASS ${msg}`);
const fail = (msg) => {
  failures++;
  console.log(`FAIL ${msg}`);
};
const check = (ok, passMsg, failMsg) => (ok ? pass(passMsg) : fail(failMsg));
const code = (err) => (err && typeof err.code === "string" ? err.code : "no-code");

const client = new pg.Client({
  connectionString: url,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 5_000,
  application_name: "afield-web",
});

try {
  await client.connect();
  pass("connects with the web pool's options (statement_timeout, application_name)");
} catch (err) {
  fail(`connect (code ${code(err)})`);
  process.exit(1);
}

try {
  const { rows: [me] } = await client.query(`
    SELECT current_user = $1 AS same_user, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls,
           r.rolreplication, pg_has_role(current_user, 'afield_read', 'MEMBER') AS reader,
           pg_has_role(current_user, 'afield_write', 'MEMBER') AS writer,
           current_setting('statement_timeout') AS statement_timeout,
           coalesce('statement_timeout=5s' = ANY (r.rolconfig), false) AS role_timeout
    FROM pg_roles r WHERE r.rolname = current_user`, [decodeURIComponent(new URL(url).username)]);
  check(me.same_user, "current_user is the URL's user", "current_user is not the URL's user");
  const attrs = ["rolsuper", "rolcreaterole", "rolcreatedb", "rolbypassrls", "rolreplication"].filter((a) => me[a]);
  check(attrs.length === 0, "not superuser / createrole / createdb / bypassrls / replication", `role has ${attrs.join(", ")}`);
  check(me.reader, "member of afield_read", "not a member of afield_read");
  check(!me.writer, "not a member of afield_write", "member of afield_write");
  // Neon's pooler drops the startup parameter and per-role settings, so a pooled session reports 0
  // even when the role is configured. Accept the role setting there, and say so: on pooled
  // connections the app's client-side query_timeout (lib/db/pool.ts) is the limit that holds.
  if (me.statement_timeout === "5s") pass("statement_timeout is 5s in this session");
  else if (me.role_timeout) {
    pass("role has statement_timeout=5s (applies on direct connections)");
    console.log(`NOTE this session reports statement_timeout=${me.statement_timeout} (pooler); the app relies on pg query_timeout here`);
  } else fail(`statement_timeout is ${me.statement_timeout} and the role has no statement_timeout setting`);

  for (const view of VIEWS) {
    try {
      await client.query(`SELECT * FROM ${view} LIMIT 1`);
      pass(`SELECT on ${view}`);
    } catch (err) {
      fail(`SELECT on ${view} (code ${code(err)})`);
    }
    // The views aren't auto-updatable (an INSERT fails with 55000 before any privilege check),
    // so check the grants themselves.
    const { rows: [w] } = await client.query(
      "SELECT has_table_privilege(current_user, $1, 'INSERT, UPDATE, DELETE, TRUNCATE') AS can_write", [view]);
    check(!w.can_write, `no write privilege on ${view}`, `write privilege on ${view}`);
  }

  const denied = async (label, sql) => {
    await client.query("SAVEPOINT probe");
    try {
      await client.query(sql);
      fail(`${label} was allowed`);
    } catch (err) {
      check(code(err) === "42501", `${label} denied (42501)`, `${label} failed with ${code(err)}, expected 42501`);
    }
    await client.query("ROLLBACK TO SAVEPOINT probe");
  };

  await client.query("BEGIN");
  for (const table of TABLES) await denied(`SELECT on ${table}`, `SELECT 1 FROM ${table} LIMIT 1`);
  for (const [label, sql] of WRITES) await denied(label, sql);
  await client.query("ROLLBACK");
} catch (err) {
  fail(`unexpected error (code ${code(err)})`);
} finally {
  await client.end().catch(() => undefined);
}

console.log(failures === 0 ? "PASS all checks" : `FAIL ${failures} check(s)`);
process.exit(failures === 0 ? 0 : 1);
