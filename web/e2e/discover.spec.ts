import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { capsule, chip, feedIds, feedOrThin, feedReady, settle } from "./helpers";

/*
 * Discover on real data: the e2e server reads the real-data fixture (time-shifted to now) through
 * the least-privilege login (e2e/global-setup.ts). Nothing here hard-codes an event: tests read
 * titles off the page, because the ranking is seeded per device.
 */

const feature = (page: Page) => page.locator('#discover-feed [data-block="feature"]');
const featureTitle = async (page: Page) => (await feature(page).locator("h3").innerText()).trim();

async function axeBlocking(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(" ")) }));
}

test("each horizon shows real events in varied blocks", async ({ page }) => {
  const seen: Record<string, string[]> = {};
  for (const [path, horizon] of [["/", "today"], ["/?h=week", "week"], ["/?h=month", "month"]] as const) {
    await page.goto(path);
    const ids = await feedOrThin(page);
    expect(new Set(ids).size, `${horizon}: an event appears at most once`).toBe(ids.length);
    // Today's window ends at 05:00 Toronto, so near then it may hold only a few events (or none):
    // the block and card counts are asserted on Week and Month, which always span 6+ days.
    if (horizon !== "today") {
      await expect(feature(page)).toHaveCount(1);
      const kinds = await page.locator("#discover-feed [data-block]").evaluateAll((els) => els.map((e) => e.getAttribute("data-block")));
      expect(kinds.length, horizon).toBeGreaterThanOrEqual(3);
      expect(kinds, horizon).toContain("more");
      expect(ids.length, horizon).toBeGreaterThan(10);
    }
    seen[horizon] = ids;
    // Unknown prices read "Price not listed" and are styled as unknown, never as free.
    for (const text of await page.locator('#discover-feed [data-confidence="unknown"]').allInnerTexts()) {
      expect(text).not.toMatch(/^Free$/);
    }
  }
  expect(seen.month).not.toEqual(seen.today);
});

test("switching horizon swaps the feed without moving the header", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  const header = page.getByTestId("discover-header");
  await settle(page);
  const before = { header: await header.boundingBox(), nav: await capsule(page).boundingBox() };
  const week = await feedIds(page);
  await page.getByRole("tab", { name: "This month", exact: true }).first().click();
  await feedReady(page);
  await expect.poll(() => feedIds(page)).not.toEqual(week);
  expect({ header: await header.boundingBox(), nav: await capsule(page).boundingBox() }).toEqual(before);
});

test("Free filter narrows the feed to stated-free events and survives reload", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  await chip(page, "Free").click();
  await expect(page).toHaveURL(/\?h=week&f=free$/);
  await feedReady(page);
  // Prices only: the neighbourhood cluster's footer carries an estimated walk between its events.
  // textContent, not innerText: the Feature's "Free" eyebrow is uppercased by CSS ("FREE").
  const prices = async () =>
    (await page.locator('#discover-feed [data-confidence]:not([data-testid="cluster-footer"] *)').allTextContents()).map((t) => t.trim());
  await expect.poll(async () => (await prices()).length).toBeGreaterThan(0);
  expect(new Set(await prices())).toEqual(new Set(["Free"]));

  await page.reload();
  await feedReady(page);
  await expect(chip(page, "Free")).toHaveAttribute("aria-pressed", "true");
  expect(new Set(await prices())).toEqual(new Set(["Free"]));
});

test("category and neighbourhood pickers write the URL and survive reload", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);

  await page.getByRole("button", { name: "Category: all" }).click();
  const sheet = page.getByRole("dialog", { name: "Category" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("checkbox", { name: "Stage & screen" }).check();
  await expect(page).toHaveURL(/c=stage-screen/);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: "Category: Stage & screen" })).toBeVisible();

  await page.getByRole("button", { name: "Neighbourhood: anywhere" }).click();
  const hood = page.getByRole("dialog", { name: "Neighbourhood" });
  await expect(hood).toBeVisible();
  // The list holds only neighbourhoods present in this week's (filtered) events, most first.
  const first = hood.getByRole("radio").nth(1);
  const name = (await first.evaluate((el) => el.closest("label")?.querySelector("span")?.textContent)) ?? "";
  expect(name).not.toBe("");
  await first.click();
  await expect(hood).toBeHidden(); // a tap picks and closes
  await expect(page).toHaveURL(/&n=/);

  await page.reload();
  await expect(page.getByRole("button", { name: "Category: Stage & screen" })).toBeVisible();
  await expect(page.getByRole("button", { name: `Neighbourhood: ${name}` })).toBeVisible();
  await feedReady(page);
});

test("a filter with no matches says so and offers a way out", async ({ page }) => {
  await page.goto("/?h=week&n=Nowhere+Near+Here");
  const thin = page.getByTestId("thin-state");
  await expect(thin).toContainText("Nothing with these filters");
  await thin.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).toHaveURL(/\/\?h=week$/);
  await feedReady(page);
});

test("the More list pages 20 at a time without loading on its own", async ({ page }) => {
  await page.goto("/?h=month");
  await feedReady(page);
  const more = page.locator('#discover-feed [data-block="more"]');
  await expect(more.locator("[data-card-id]")).toHaveCount(20);
  const button = more.getByRole("button", { name: /^Show \d+ more$/ });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => more.locator("[data-card-id]").count()).toBeGreaterThan(20);
  // Keyboard focus moves to the first new row.
  await expect(more.locator("[data-card-id]").nth(20).getByRole("link")).toBeFocused();
});

test("search finds an event; Escape clears it and restores the feed and scroll", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  const title = await featureTitle(page);
  const query = title.replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter(Boolean).slice(0, 3).join(" ");
  await page.evaluate(() => window.scrollTo(0, 30));
  await page.getByRole("button", { name: "Search", exact: true }).click();
  // Measured after the click: Playwright may scroll the button into view first.
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  const input = page.getByRole("searchbox", { name: "Search events" });
  await expect(input).toBeFocused();
  expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await input.fill(query);
  const results = page.getByTestId("search-results");
  await expect(results.getByRole("link", { name: title, exact: true }).first()).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(new RegExp(`[?&]q=${encodeURIComponent(query).replace(/%20/g, "\\+")}`));
  await expect(feature(page)).toBeHidden();

  await page.keyboard.press("Escape");
  await expect(results).toHaveCount(0);
  await expect(feature(page)).toBeVisible();
  await expect(page).toHaveURL(/\/\?h=week$/);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeFocused();
});

test("saving from a card shows a filled heart after reload", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  const title = await featureTitle(page);
  const heart = () => page.getByRole("button", { name: `Save ${title}`, exact: true }).first();
  await heart().click();
  await expect(heart()).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await feedReady(page);
  await expect(heart()).toHaveAttribute("aria-pressed", "true");
  // And it is on the Saved screen.
  await capsule(page).getByRole("link", { name: "Saved" }).click();
  await expect(page.getByText(title).first()).toBeVisible();
});

test("Not for me: keyboard path hides the card, Undo brings it back with focus", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  const card = page.locator('#discover-feed [data-block="more"] [data-card-id]').first();
  const id = (await card.getAttribute("data-card-id")) as string;
  const title = (await card.locator("h3").innerText()).trim();
  await card.getByRole("button", { name: `Not for me: ${title}`, exact: true }).focus();
  await page.keyboard.press("Enter");

  const byId = page.locator(`#discover-feed [data-card-id="${id}"]`);
  await expect(byId).toHaveCount(0);
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(page.getByRole("status").filter({ hasText: `Hidden: ${title}` })).toBeVisible();
  await expect(undo).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(byId).toHaveCount(1);
  await expect(byId.getByRole("link")).toBeFocused();
});

test("Not for me: long-press and right-click open the card's action sheet", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  const cards = page.locator('#discover-feed [data-block="more"] [data-card-id]');

  // Touch long-press (pointer events as a finger sends them).
  const first = cards.nth(0);
  const firstId = await first.getAttribute("data-card-id");
  const firstTitle = (await first.locator("h3").innerText()).trim();
  const b = (await first.boundingBox())!;
  const at = { clientX: b.x + 40, clientY: b.y + b.height / 2, pointerId: 7, pointerType: "touch", isPrimary: true, button: 0 };
  await first.dispatchEvent("pointerdown", at);
  const sheet = page.getByRole("dialog", { name: firstTitle });
  await expect(sheet).toBeVisible();
  await first.dispatchEvent("pointerup", at);
  await sheet.getByRole("button", { name: /Not for me/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator(`#discover-feed [data-card-id="${firstId}"]`)).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Hidden" })).toHaveCount(0);

  // Right-click (and the context-menu key) on a card.
  const second = cards.nth(1);
  const secondId = await second.getAttribute("data-card-id");
  const secondTitle = (await second.locator("h3").innerText()).trim();
  await second.getByRole("link").click({ button: "right" });
  const menu = page.getByRole("dialog", { name: secondTitle });
  await expect(menu).toBeVisible();
  await menu.getByRole("button", { name: /Not for me/ }).click();
  await expect(page.locator(`#discover-feed [data-card-id="${secondId}"]`)).toHaveCount(0);
});

test("offline: the last feed stays visible with the offline pill", async ({ page, context }) => {
  await page.goto("/?h=week");
  await page.waitForFunction(() => navigator.serviceWorker?.controller?.state === "activated", undefined, {
    timeout: 30_000,
  });
  await feedReady(page);
  await context.setOffline(true);
  try {
    await page.reload();
    await feedReady(page);
    await expect(page.getByTestId("offline-pill")).toContainText(/^Offline · as of /);
    expect((await feedIds(page)).length).toBeGreaterThan(5);
  } finally {
    await context.setOffline(false);
  }
});

test("axe: Discover with the real feed, search results and a picker open", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  await settle(page);
  expect(await axeBlocking(page), "feed").toEqual([]);

  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search events" }).fill("library");
  await expect(page.getByTestId("search-results").locator("[data-card-id]").first()).toBeVisible({ timeout: 10_000 });
  expect(await axeBlocking(page), "search").toEqual([]);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Category: all" }).click();
  await expect(page.getByRole("dialog", { name: "Category" })).toBeVisible();
  expect(await axeBlocking(page), "category sheet").toEqual([]);
});

test("⋯ opens More: Refresh reshuffles quietly, Privacy opens the privacy sheet", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  const more = page.getByRole("dialog", { name: "More" });
  const opener = page.getByRole("button", { name: "Settings and more" });

  await opener.click();
  await expect(more).toBeVisible();
  const before = await feedIds(page);
  await more.getByRole("button", { name: /^Refresh/ }).click();
  await expect(more).toBeHidden();
  await feedReady(page); // never a full-screen loader: the feed stays or shows its skeleton briefly
  await expect.poll(() => feedIds(page)).not.toEqual(before); // a new diversity seed

  await opener.click();
  await more.getByRole("button", { name: /^Privacy/ }).click();
  await expect(page.getByRole("dialog", { name: "Privacy" })).toBeVisible();
  await expect(more).toBeHidden();
});

test("no sideways page scroll on a phone, at 320, 375 and 390 px, on every horizon and Saved", async ({ browser }) => {
  test.setTimeout(120_000);
  for (const width of [320, 375, 390]) {
    // isMobile: a too-wide page makes mobile Chromium widen the layout viewport, like iOS Safari.
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    for (const path of ["/", "/?h=week", "/?h=month", "/saved"]) {
      await page.goto(path);
      if (path !== "/saved") await expect(page.locator("#discover-feed [data-block]").first()).toBeVisible({ timeout: 15_000 });
      const wide = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
      expect(wide, `${width} px ${path}`).toEqual({ scroll: width, inner: width });
    }
    await ctx.close();
  }
});
