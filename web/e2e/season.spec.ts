import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { CandidatesResponse } from "../src/lib/contracts";
import { feedIds, feedReady, settle } from "./helpers";

/*
 * "Big this season" (big-events plan D6), the strip in the real app.
 *
 * TEST-ONLY DATA. The real-data fixture predates the City's `featured` attribute, so these tests
 * serve the real Week payload with four of its City events (distinct venues, no duplicate group)
 * marked `facts.featured: true`, as cluster.spec.ts does for its events. Nothing in production
 * code or the database changes. The facts → block path from the database is covered by the
 * integration tests (candidates.test.ts) and the ranking unit tests (slate.test.ts).
 */

const marked = new Set<string>();

async function serveWeekWithFeatured(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/candidates" && url.searchParams.get("h") === "week",
    async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as CandidatesResponse;
      const venues = new Set<string>();
      const candidates = body.candidates.map((c) => {
        if (marked.size >= 4 && !marked.has(c.id)) return c;
        const pick = marked.has(c.id) || (c.sources.includes("toronto-open-data-events") && c.duplicateGroup === null && c.venue !== null && !venues.has(c.venue));
        if (!pick) return c;
        venues.add(c.venue ?? "");
        marked.add(c.id);
        return { ...c, facts: { ...c.facts, featured: true as const } };
      });
      await route.fulfill({ response: res, json: { ...body, candidates } });
    },
  );
}

// The service worker would answer /api/candidates itself, out of page.route's reach.
test.use({ serviceWorkers: "block" });
test.beforeEach(async ({ page }) => {
  marked.clear();
  await serveWeekWithFeatured(page);
});

const block = (page: Page) => page.locator('#discover-feed [data-block="season"]');

/** Week's list usually comes with the HTML; moving the clock past the 5-minute freshness check refetches it through the route. */
async function openWeek(page: Page): Promise<void> {
  await page.clock.install();
  await page.goto("/?h=week");
  await feedReady(page);
  const refetched = page.waitForResponse((r) => r.url().includes("/api/candidates?h=week"));
  await page.clock.fastForward("06:00");
  await refetched;
  await settle(page);
  await expect(block(page)).toHaveCount(1, { timeout: 15_000 });
}

test("Week: Big this season shows the featured events right after the Feature, in the usual carousel", async ({ page }) => {
  await openWeek(page);
  const section = block(page);
  await expect(section.getByRole("heading", { level: 2 })).toHaveText("Big this season");

  const kinds = await page.locator("#discover-feed [data-block]").evaluateAll((els) => els.map((e) => e.getAttribute("data-block")));
  expect(kinds.slice(0, 2)).toEqual(["feature", "season"]);

  // Only featured events, at least two, each once on the screen.
  const ids = await section.locator("[data-card-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-card-id") ?? ""));
  expect(ids.length).toBeGreaterThanOrEqual(2);
  for (const id of ids) expect(marked.has(id), id).toBe(true);
  const all = await feedIds(page);
  for (const id of ids) expect(all.filter((x) => x === id), `${id} once`).toHaveLength(1);

  // The first card leads with the grounded reason.
  await expect(section.locator("li").first()).toContainText("Featured on the City of Toronto's events calendar");

  // Same fixed card box as the other carousels: no new sizes, no sideways scroll.
  const other = page.locator('#discover-feed [data-block="theme"] li, #discover-feed [data-block="library"] li').first();
  await expect(other).toBeVisible();
  const [mine, theirs] = await Promise.all([section.locator("li").first().boundingBox(), other.boundingBox()]);
  expect(mine!.width).toBe(theirs!.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  const axe = await new AxeBuilder({ page }).include('#discover-feed [data-block="season"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
});
