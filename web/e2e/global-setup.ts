import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { FullConfig } from "@playwright/test";
import { setupE2eDatabase } from "../test/db/e2e-setup";

/*
 * Playwright starts `webServer` BEFORE globalSetup runs, so a database made here could not reach
 * the server's environment. Instead this setup makes the fixture database (real data, shifted to
 * now), then starts `next start` itself with AFIELD_WEB_DB_URL pointing at it. The build does not
 * need the database: `npm run e2e` builds first, without it.
 * The returned function is Playwright's teardown: stop the server, drop the database.
 */

const require = createRequire(__filename);
const STARTUP_TIMEOUT_MS = 60_000;

async function waitForHealth(url: string, server: ChildProcess): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next start exited with code ${server.exitCode}`);
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`next start did not answer ${url} within ${STARTUP_TIMEOUT_MS / 1000} s`);
}

export default async function globalSetup(config: FullConfig): Promise<() => Promise<void>> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error("playwright.config.ts must set use.baseURL");
  const port = new URL(baseURL).port;

  const db = await setupE2eDatabase();
  let server: ChildProcess | null = null;
  try {
    server = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "--port", port], {
      cwd: config.configFile ? dirname(config.configFile) : process.cwd(),
      env: { ...process.env, AFIELD_WEB_DB_URL: db.url, AFIELD_WEATHER_DISABLED: "1", NODE_ENV: "production" },
      stdio: ["ignore", "inherit", "inherit"],
    });
    await waitForHealth(`${baseURL}/api/health`, server);
  } catch (error) {
    server?.kill();
    await db.dispose();
    throw error;
  }

  return async () => {
    if (server && server.exitCode === null) {
      const exited = new Promise((resolve) => server?.once("exit", resolve));
      server.kill();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
    await db.dispose();
  };
}
