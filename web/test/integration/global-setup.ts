import type { TestProject } from "vitest/node";
import { canReachAdmin, createFixtureDatabase } from "../db/loader";
import { seedScenarios } from "./scenarios";

export interface IntegrationDb {
  readUrl: string;
  adminUrl: string;
  /** The instant the fixture was shifted to and the scenarios were built around. */
  now: string;
}

declare module "vitest" {
  export interface ProvidedContext {
    db: IntegrationDb | null;
  }
}

/**
 * One fixture database for the whole integration run. With no reachable server the suites skip
 * with a message, unless AFIELD_WEB_TEST_REQUIRE_DB is set (CI), where that is a failure.
 */
export default async function setup(project: TestProject) {
  if (!(await canReachAdmin())) {
    if (process.env.AFIELD_WEB_TEST_REQUIRE_DB) {
      throw new Error("AFIELD_WEB_TEST_REQUIRE_DB is set but the Postgres server (AFIELD_WEB_TEST_DB_ADMIN_URL) is unreachable");
    }
    console.warn(
      "\n[integration] SKIPPED: no Postgres at AFIELD_WEB_TEST_DB_ADMIN_URL (default localhost:54320). " +
        "Start it with `pwsh scripts/local-db.ps1 start` to run the DB tests.\n",
    );
    project.provide("db", null);
    return;
  }
  const now = new Date();
  const db = await createFixtureDatabase({ now });
  try {
    await seedScenarios(db.adminUrl, now);
  } catch (err) {
    await db.dispose();
    throw err;
  }
  project.provide("db", { readUrl: db.readUrl, adminUrl: db.adminUrl, now: now.toISOString() });
  return async () => {
    await db.dispose();
  };
}
