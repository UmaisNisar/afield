import { defineConfig, type LaunchOptions } from "@playwright/test";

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
 *
 * Map tiles (M4): OpenFreeMap's terms forbid automated collection, so no test may reach it. Every
 * project resolves tiles.openfreemap.org to nothing (any spec that opens /map loads the style),
 * and e2e/map.spec.ts also intercepts those requests and serves a tiny local style.
 */
const NO_TILE_NETWORK = "--host-resolver-rules=MAP tiles.openfreemap.org ~NOTFOUND";

/*
 * The map project also forces SwiftShader (software WebGL): the headless shell has no GPU, and
 * without it WebGL may be unavailable, so MapLibre would fall back to the list-only state and
 * nothing about markers could be tested. Only that project pays for software rendering.
 */
const MAP_LAUNCH: LaunchOptions = {
  args: [NO_TILE_NETWORK, "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
};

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
  projects: [
    {
      name: "app",
      testIgnore: /map\.spec\.ts$/,
      use: { launchOptions: { args: [NO_TILE_NETWORK] } },
    },
    {
      name: "map",
      testMatch: /map\.spec\.ts$/,
      use: { launchOptions: MAP_LAUNCH },
    },
  ],
});
