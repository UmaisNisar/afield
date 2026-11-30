import { defineConfig } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3210);

/*
 * Default headless Chromium ONLY. Never set `channel` (msedge/chrome) and never run headed:
 * headless Edge caused Windows account lockouts on this machine (.claude knowledge, CLAUDE.md).
 * Runs against a production server (`npm run e2e` builds first) so the service worker is real.
 */
export default defineConfig({
  testDir: "./e2e",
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
  webServer: {
    command: `npm run start -- --port ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
