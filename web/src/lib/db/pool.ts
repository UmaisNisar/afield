import "server-only";
import { Pool, type QueryResultRow } from "pg";

/**
 * The web tier's only database access: a small lazily created pool for AFIELD_WEB_DB_URL, a login
 * that is a member of afield_read (SELECT on the four read-model views, nothing else).
 *
 * Nothing here runs at import time, so `next build` works without the variable. Errors and logs
 * never carry the URL, the password or the server's message: only a code.
 */

const ENV_VAR = "AFIELD_WEB_DB_URL";

/** The database can't be reached (or isn't configured). Routes answer 503. */
export class DbUnavailableError extends Error {
  constructor(readonly code: string) {
    super(`database unavailable (${code})`);
    this.name = "DbUnavailableError";
  }
}

let pool: Pool | null = null;

function getPool(): Pool {
  if (pool) return pool;
  const connectionString = process.env[ENV_VAR];
  if (!connectionString) throw new DbUnavailableError("not_configured");
  pool = new Pool({
    connectionString,
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    // Server-side limit. Neon's pooler (PgBouncer, transaction mode) drops this startup parameter
    // and doesn't apply per-role settings either (verified 2026-11-30: SHOW statement_timeout = 0
    // through the pooler, 5s direct). So query_timeout below is the limit that always holds.
    statement_timeout: 5_000,
    // Client-side limit: rejects the query after 6 s even when the server never times it out.
    query_timeout: 6_000,
    application_name: "afield-web",
    allowExitOnIdle: true,
  });
  // An idle client losing its connection must not crash the process.
  pool.on("error", (err) => console.error(`[db] idle client error code=${errorCode(err)}`));
  return pool;
}

/** A short, safe identifier for an error: the SQLSTATE or Node error code, else the error name. */
export function errorCode(err: unknown): string {
  if (err && typeof err === "object") {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code)) return code;
    const name = (err as { name?: unknown }).name;
    if (typeof name === "string" && /^[A-Za-z]{1,40}$/.test(name)) return name;
  }
  return "unknown";
}

const UNAVAILABLE_NODE_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "EHOSTUNREACH", "EPIPE"]);

/** Connection-level failures (and an overloaded server) are "unavailable"; everything else is a bug. */
export function isUnavailable(err: unknown): boolean {
  const code = errorCode(err);
  if (UNAVAILABLE_NODE_CODES.has(code)) return true;
  // 08 connection exception, 57P0x shutdown / cannot connect now, 53300 too many connections,
  // 57014 statement timeout, 28xxx authentication, 3D000 database does not exist.
  if (/^(08|28)[0-9A-Z]{3}$/.test(code) || /^57P0[1-3]$/.test(code) || ["53300", "57014", "3D000"].includes(code)) return true;
  // pg's own client-side failures carry no code ("Query read timeout" is query_timeout firing).
  const message = err instanceof Error ? err.message : "";
  return /timeout exceeded when trying to connect|Connection terminated|connection timeout|Query read timeout/i.test(message);
}

/** Run one parameterised query. Never build `text` from input: pass values as $1, $2, ... */
export async function query<R extends QueryResultRow>(text: string, values: readonly unknown[] = []): Promise<R[]> {
  try {
    const result = await getPool().query<R>(text, values as unknown[]);
    return result.rows;
  } catch (err) {
    if (err instanceof DbUnavailableError) throw err;
    if (isUnavailable(err)) throw new DbUnavailableError(errorCode(err));
    throw err;
  }
}

/** Close the pool (tests and scripts). The next query opens a new one from the current env. */
export async function closePool(): Promise<void> {
  const p = pool;
  pool = null;
  if (p) await p.end();
}
