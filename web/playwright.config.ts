import { defineConfig } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3210);

/*
 * Default headless Chromium ONLY. Never set `channel` (msedge/chrome) and never run headed:
 * headless Edge caused Windows account lockouts on this machine (.claude knowledge, CLAUDE.md).
 * Runs against a production server (`npm run e2e` builds first) so the service worker is real.
 *
 * No `webServer`: Playwright starts it before globalSetup, and the server needs the fixture
 * database globalSetup creates. e2e/global-setup.ts starts `next start` itself and its returned
 * teardown stops it and drops the database. Needs the local Postgres (scripts/local-db.ps1) or
 * AFIELD_WEB_TEST_DB_ADMIN_URL.
 */
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    browserName: "chromium",
    headless: true,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    hasTouch: true,
    timezoneId: "America/Toronto",
    locale: "en-CA",
    trace: "retain-on-failure",
  },
});
