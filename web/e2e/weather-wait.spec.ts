import { test } from "@playwright/test";
import type { CandidatesResponse } from "../src/lib/contracts";
import { feedReady } from "./helpers";

/*
 * M7 review W1: the first feed never waits for the weather forecast. Month is fetched by the
 * device, so its payload can be given a setting on every event here (the fixture has no AI labels
 * yet; TEST-ONLY data, nothing in the database changes). /api/weather never answers, and the page's
 * clock is paused, so no timer can fire: a feed that waited for the forecast, or for a grace timer,
 * would never render.
 */
test.use({ serviceWorkers: "block" });

test("M7: the first feed ranks without waiting for the weather forecast", async ({ page }) => {
  await page.route("**/api/weather", () => {
    // Never answered while the feed loads.
  });
  await page.route(
    (url) => url.pathname === "/api/candidates" && url.searchParams.get("h") === "month",
    async (route) => {
      const body = (await (await route.fetch()).json()) as CandidatesResponse;
      body.candidates = body.candidates.map((c, i) => ({ ...c, features: { setting: i % 2 ? "indoor" : "outdoor" } }));
      await route.fulfill({ json: body });
    },
  );
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 1_000);
  await page.goto("/?h=month");
  await feedReady(page);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
