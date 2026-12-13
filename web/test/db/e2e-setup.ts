import { seedE2eScenarios } from "./e2e-scenarios";
import { createFixtureDatabase } from "./loader";

/**
 * For Playwright's globalSetup: a fresh database with the real-data fixture (time-shifted to
 * now), the test-only rows of e2e-scenarios.ts and a least-privilege login. Point the app at
 * `url` (AFIELD_WEB_DB_URL) and call dispose() in teardown. Needs AFIELD_WEB_TEST_DB_ADMIN_URL or the local server on 54320.
 */
export async function setupE2eDatabase(): Promise<{ url: string; dispose(): Promise<void> }> {
  const db = await createFixtureDatabase();
  try {
    await seedE2eScenarios(db.adminUrl); // M7: one labelled test-only event (see e2e-scenarios.ts)
  } catch (err) {
    await db.dispose();
    throw err;
  }
  return { url: db.readUrl, dispose: db.dispose };
}
