import pg from "pg";
import { afterAll, beforeAll, inject } from "vitest";
import { closePool } from "@/lib/db/pool";
import type { IntegrationDb } from "./global-setup";

/** The provided fixture database, or null when the run skips DB tests. */
export const db: IntegrationDb | null = inject("db");

/** Point the app's pool at the afield_read login for this file, and close it afterwards. */
export function useReadLogin(): void {
  beforeAll(() => {
    if (db) process.env.AFIELD_WEB_DB_URL = db.readUrl;
  });
  afterAll(async () => {
    await closePool();
  });
}

/** Run SQL as the fixture database's superuser (assertions about the data itself). */
export async function adminQuery<R extends pg.QueryResultRow>(sql: string, values: unknown[] = []): Promise<R[]> {
  const client = new pg.Client({ connectionString: db!.adminUrl });
  await client.connect();
  try {
    return (await client.query<R>(sql, values)).rows;
  } finally {
    await client.end();
  }
}
