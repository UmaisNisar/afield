import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { Candidate, CandidatesResponse } from "../src/lib/contracts";
import { feedIds, feedReady, settle } from "./helpers";

/*
 * "Make an afternoon of it" (M5 plan D6), the card in the real app.
 *
 * WEEK ONLY. Today isn't covered here: the server builds Today's window from its own clock
 * (lib/server/candidates.ts, new Date()), which e2e can't move, and the fixture's Today (Monday's
 * data) holds no cluster at any hour probed. Today is carried by the unit and property tests
 * (lib/ranking/cluster.test.ts; slate.test.ts "today Sat 12:00" on the real week).
 *
 * TEST-ONLY DATA. Whether the time-shifted real fixture (134 Week events) holds a qualifying
 * cluster depends on when the suite runs (one probe found none: its only candidate leaned on a
 * play with no stated end, which never counts toward the 2 h window; a later run found one at
 * Yonge-Bay). The fixture loader has no hook for extra rows, so these tests serve the real Week
 * payload plus four labelled events ~200 m apart on Centre Island, on together 14:00–17:00 three
 * days before the window ends: a cluster always exists, and a stronger real one may win. Nothing
 * in production code or the database changes. Month is served as is.
 */

async function serveWeekWithCluster(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/candidates" && url.searchParams.get("h") === "week",
    async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as CandidatesResponse;
      const end = Date.parse(body.window.end); // a 05:00 Toronto boundary
      const slot = { start: new Date(end - 3 * 86_400_000 + 9 * 3_600_000).toISOString(), end: new Date(end - 3 * 86_400_000 + 12 * 3_600_000).toISOString(), allDay: false };
      const base = body.candidates[0]!;
      const spots: Array<[number, number]> = [[0, 0], [0.0018, 0], [0.0036, 0], [0.0018, 0.0025]];
      const extra: Candidate[] = spots.map(([dLat, dLng], i) => ({
        ...base,
        id: `e2e-cluster-${i + 1}`,
        slug: `e2e-cluster-${i + 1}`,
        title: `E2E cluster event ${i + 1}`,
        kind: "single",
        slots: [slot],
        slotCount: 1,
        finalEnd: slot.end,
        // Centre Island: no listed venue within 500 m, so no real event joins.
        lat: 43.6205 + dLat,
        lng: -79.3785 + dLng,
        venue: `E2E venue ${i + 1}`,
        neighbourhood: "St Lawrence-East Bayfront-The Islands",
        // Never inherit the copied event's source: if candidates[0] is a library program, four
        // library copies break the at-most-half-library rule and no cluster forms (time-dependent).
        sources: ["toronto-open-data-events"],
        quality: 0.9,
        duplicateGroup: null,
        image: null,
      }));
      await route.fulfill({ response: res, json: { ...body, candidates: [...body.candidates, ...extra] } });
    },
  );
}

// The service worker would answer /api/candidates itself, out of page.route's reach.
test.use({ serviceWorkers: "block" });
test.beforeEach(async ({ page }) => serveWeekWithCluster(page));

const block = (page: Page) => page.locator('#discover-feed [data-block="cluster"]');

/**
 * Opens Week so the test events are in. The page usually embeds Week's list in its HTML, and then
 * the browser never asks /api/candidates?h=week (where the route above adds the events). Moving the
 * page's clock 6 minutes on makes its own freshness check (5 min) refetch Week through the route.
 */
async function openWeek(page: Page): Promise<void> {
  await page.clock.install();
  await page.goto("/?h=week");
  await feedReady(page);
  // Wait for that refetch to land and render: a real cluster may show first and then be replaced.
  const refetched = page.waitForResponse((r) => r.url().includes("/api/candidates?h=week"));
  await page.clock.fastForward("06:00");
  await refetched;
  await settle(page);
  await expect(block(page)).toHaveCount(1, { timeout: 15_000 });
}

async function assertClusterCard(page: Page): Promise<void> {
  const section = block(page);
  await expect(section).toHaveCount(1);
  await expect(section.getByRole("heading", { level: 2 })).toHaveText(/^Make an? (afternoon|evening|day) of it$/);

  const card = section.getByTestId("cluster-card");
  // The card's heading: the neighbourhood (serif) and when.
  await expect(card.locator("h3").first()).toHaveText(
    /^.+ (this (morning|afternoon)|tonight|tomorrow (morning|afternoon|evening)|(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day (morning|afternoon|evening))$/,
  );

  // 3–5 numbered rows, each linking to its detail page.
  const rows = card.locator("ol > li");
  const n = await rows.count();
  expect(n).toBeGreaterThanOrEqual(3);
  expect(n).toBeLessThanOrEqual(5);
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i);
    await expect(row.locator("> [aria-hidden='true']")).toHaveText(String(i + 1));
    await expect(row.getByRole("link").first()).toHaveAttribute("href", /^\/e\/[^/]+\/[^/?]+/);
    await expect(row.getByRole("button", { name: /^Save / })).toHaveCount(1);
  }

  // The map is decoration: hidden from assistive tech, one numbered dot (or shared pill) per event.
  const map = card.getByTestId("cluster-map");
  await expect(map).toHaveAttribute("aria-hidden", "true");
  const labels = (await map.locator("[data-dot]").allTextContents()).flatMap((t) => t.split("·"));
  expect(labels.map(Number).sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
  const mapBox = await map.boundingBox();
  expect(mapBox!.width / mapBox!.height).toBeCloseTo(320 / 128, 1);

  // "N things · all within ≈ M min walk of each other", the walk in the estimated state.
  const footer = card.getByTestId("cluster-footer");
  await expect(footer).toHaveText(new RegExp(`^${n} things · all within ≈ \\d+ min walk of each other$`));
  await expect(footer.locator('[data-confidence="estimated"]')).toHaveText(/^≈ \d+ min walk$/);

  // One event per screen: none of the cluster's events appears anywhere else on it.
  const ids = await card.locator("[data-card-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-card-id")));
  expect(ids).toHaveLength(n);
  const all = await feedIds(page);
  for (const id of ids) expect(all.filter((x) => x === id), `${id} once`).toHaveLength(1);

  const axe = await new AxeBuilder({ page }).include('#discover-feed [data-block="cluster"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
}

test("Week: shows the neighbourhood cluster card (test-only events, see top)", async ({ page }) => {
  await openWeek(page);
  await assertClusterCard(page);
  // Placed after Starting soon / Free & nearby, before the themes.
  const kinds = await page.locator("#discover-feed [data-block]").evaluateAll((els) => els.map((e) => e.getAttribute("data-block")));
  const at = kinds.indexOf("cluster");
  for (const k of ["feature", "starting-soon", "free-nearby"]) if (kinds.includes(k)) expect(kinds.indexOf(k)).toBeLessThan(at);
  kinds.forEach((k, i) => (k === "theme" ? expect(i).toBeGreaterThan(at) : undefined));
});

test("Week: dismissing rows updates the footer, and the card goes once it no longer qualifies", async ({ page }) => {
  await openWeek(page);
  const card = block(page).getByTestId("cluster-card");
  const rows = card.locator("[data-card-id]");
  const footer = card.getByTestId("cluster-footer");
  let n = await rows.count();
  while (n >= 3) {
    const row = rows.first();
    const title = (await row.locator("h3").innerText()).trim();
    await row.getByRole("button", { name: `Not for me: ${title}`, exact: true }).focus();
    await page.keyboard.press("Enter");
    n -= 1;
    if (n >= 3) {
      // Still three events: the count follows (it may also go if two venues or the name are lost).
      if ((await block(page).count()) === 1) await expect(footer).toHaveText(new RegExp(`^${n} things · `));
      else break;
    }
  }
  // Two left is not a cluster: no "2 things" card, no stale footer.
  await expect(block(page)).toHaveCount(0);
  await expect(page.getByTestId("cluster-footer")).toHaveCount(0);
});

test("Month never shows a cluster", async ({ page }) => {
  await page.goto("/?h=month");
  await feedReady(page);
  await expect(block(page)).toHaveCount(0);
  await expect(page.getByTestId("cluster-card")).toHaveCount(0);
});

test("Week: the map's numbers render at 12 px or more on a 320 px phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openWeek(page);
  await settle(page);
  const dots = block(page).getByTestId("cluster-map").locator("[data-dot]");
  expect(await dots.count()).toBeGreaterThan(0);
  const sizes = await dots.evaluateAll((els) =>
    els.map((el) => {
      // The glyphs' own box: a Range around the text node, as rendered.
      const range = document.createRange();
      range.selectNodeContents(el);
      return { font: parseFloat(getComputedStyle(el).fontSize), glyphs: range.getBoundingClientRect().height, dot: el.getBoundingClientRect().height };
    }),
  );
  for (const s of sizes) {
    expect(s.font).toBeGreaterThanOrEqual(12);
    expect(s.glyphs).toBeGreaterThanOrEqual(12);
    expect(s.dot).toBeGreaterThanOrEqual(22);
  }
});

test("Week: the card keeps its box, nothing in it moves after it renders", async ({ page }) => {
  await openWeek(page);
  await settle(page);
  const card = block(page).getByTestId("cluster-card");
  await card.scrollIntoViewIfNeeded();
  const before = await card.boundingBox();
  // Images in the rows' thumbs load lazily; their boxes are reserved, so the card can't grow.
  await expect.poll(() => card.evaluate((el) => [...el.querySelectorAll("img")].every((img) => img.complete))).toBe(true);
  const after = await card.boundingBox();
  expect(after!.height).toBe(before!.height);
  expect(after!.width).toBe(before!.width);
});
