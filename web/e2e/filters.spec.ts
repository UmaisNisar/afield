import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Candidate, CandidatesResponse } from "../src/lib/contracts";
import { walkMinutes } from "../src/lib/geo/distance";
import { box, capsule, chip, feedIds, feedOrThin, feedReady, settle, surprise } from "./helpers";

/*
 * The filter sheet behind "More" (UX_DESIGN §1 rules 3–4, M8 S2): at most 4 quick chips, the rest
 * in a fixed-height sheet. The URL stays the source of truth; the feed body cross-fades and the
 * header, tabs, capsule and ✦ never move.
 */

const KENSINGTON = { name: "Kensington-Chinatown", point: { lat: 43.6535, lng: -79.3971 } };

const filterSheet = (page: Page) => page.getByRole("dialog", { name: "Filters" });
const moreChip = (page: Page) => page.getByTestId("more-filters");

async function weekById(request: APIRequestContext): Promise<Map<string, Candidate>> {
  const res = await request.get("/api/candidates?h=week");
  expect(res.ok()).toBe(true);
  return new Map(((await res.json()) as CandidatesResponse).candidates.map((c) => [c.id, c]));
}

/** Header, horizon tabs, capsule and ✦: the boxes that must never move. */
async function chrome(page: Page) {
  await settle(page);
  return {
    header: await box(page.getByTestId("discover-header")),
    tabs: await box(page.getByRole("tablist", { name: "When" }).first()),
    nav: await box(capsule(page)),
    star: await box(surprise(page)),
    more: await box(moreChip(page)),
  };
}

/** Tags the feed body so a later check can tell it was replaced (the cross-fade remounts it). */
const tagBody = (page: Page) =>
  page.locator("#discover-feed > div:not([hidden])").evaluate((el) => el.setAttribute("data-probe", "old"));
const bodyReplaced = (page: Page) => expect(page.locator("#discover-feed [data-probe]")).toHaveCount(0);

test("the quick row is at most 4 chips, and More opens a fixed-height Filters sheet", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  // At most 4 (UX rule 4): Free, Near me and More; the rest live in the sheet.
  const chips = page.locator("main").getByRole("group", { name: "Filters" }).getByRole("button");
  await expect(chips).toHaveCount(3);
  await expect(moreChip(page)).toHaveAccessibleName("More filters");

  await moreChip(page).click();
  const sheet = filterSheet(page);
  await expect(sheet).toBeVisible();
  const height = (await box(sheet)).height;
  // Choosing things never changes the sheet's height.
  await sheet.getByRole("group", { name: "Price" }).getByRole("button", { name: "Under $25" }).click();
  await sheet.getByRole("checkbox", { name: "Stage & screen" }).check();
  expect((await box(sheet)).height).toBeCloseTo(height, 1);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(moreChip(page)).toBeFocused();
});

test("a walk threshold and a category update the URL and the feed, and nothing in the chrome moves", async ({ page, request }) => {
  const byId = await weekById(request);
  await page.goto("/?h=week");
  await feedReady(page);
  const before = await chrome(page);
  const all = await feedIds(page);

  // A category: the URL gains c=, the body is replaced (cross-fade), every card is in the family.
  await tagBody(page);
  await moreChip(page).click();
  const sheet = filterSheet(page);
  await sheet.getByRole("checkbox", { name: "Learn & make" }).check();
  await expect(page).toHaveURL(/\?h=week&c=learn-make$/);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await bodyReplaced(page);
  const learn = await feedOrThin(page);
  expect(learn.length).toBeGreaterThan(0);
  expect(learn).not.toEqual(all);
  for (const id of learn) expect(byId.get(id)?.category, id).toBe("learn-make");
  await expect(moreChip(page)).toHaveAccessibleName("More filters, 1 on");
  expect(await chrome(page)).toEqual(before);

  // A walk threshold without a starting point asks first, exactly like Near me.
  await tagBody(page);
  await moreChip(page).click();
  const walk = sheet.getByRole("group", { name: "Walking distance" });
  await expect(walk.getByRole("button", { name: "Off" })).toHaveAttribute("aria-pressed", "true");
  await walk.getByRole("button", { name: "10 min" }).click();
  const location = page.getByRole("dialog", { name: "Starting point" });
  await expect(location).toBeVisible();
  expect(new URL(page.url()).searchParams.get("f")).toBeNull(); // nothing filters before an answer
  await location.getByRole("searchbox", { name: "Find a neighbourhood" }).fill("kensington");
  await location.getByRole("radio", { name: KENSINGTON.name }).click();
  await expect(location).toBeHidden();
  await expect(page).toHaveURL(/\?h=week&f=walk&c=learn-make&w=10$/);
  await expect(chip(page, "Near me")).toHaveAttribute("aria-pressed", "true");
  await expect(moreChip(page)).toHaveAccessibleName("More filters, 2 on");
  await bodyReplaced(page);
  const near = await feedOrThin(page);
  // Fewer than 5 left: the honest thin state, worded for filters (none in the fixture at 10 min).
  if (near.length < 5) await expect(page.getByTestId("thin-state")).toContainText("with these filters");
  for (const id of near) {
    const c = byId.get(id);
    expect(c?.category, id).toBe("learn-make");
    expect(walkMinutes(KENSINGTON.point, { lat: c?.lat as number, lng: c?.lng as number }), id).toBeLessThanOrEqual(10);
  }
  expect(await chrome(page)).toEqual(before);

  // With an origin, the sheet changes the threshold directly and shows where walks start.
  await moreChip(page).click();
  await expect(walk.getByRole("button", { name: "10 min" })).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByText(`From ${KENSINGTON.name}`)).toBeVisible();
  await walk.getByRole("button", { name: "30 min" }).click();
  await expect(page).toHaveURL(/\?h=week&f=walk&c=learn-make&w=30$/);
  await expect(page.getByRole("dialog", { name: "Starting point" })).toBeHidden();
  const wider = await feedOrThin(page);
  expect(wider.length, "Learn & make events within 30 min of Kensington").toBeGreaterThan(near.length);
  for (const id of wider) {
    const c = byId.get(id);
    expect(walkMinutes(KENSINGTON.point, { lat: c?.lat as number, lng: c?.lng as number }), id).toBeLessThanOrEqual(30);
  }

  // Clear empties every sheet filter and keeps the horizon; the sheet stays open.
  await sheet.getByRole("button", { name: "Clear" }).click();
  await expect(page).toHaveURL(/\?h=week$/);
  await expect(walk.getByRole("button", { name: "Off" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(moreChip(page)).toHaveAccessibleName("More filters");
  expect(await chrome(page)).toEqual(before);
});

test("price is one choice: Free (chip or sheet) and Under $25 replace each other", async ({ page }) => {
  await page.goto("/?h=week&f=free,under25"); // an old URL with both reads as Free
  await feedReady(page);
  await expect(chip(page, "Free")).toHaveAttribute("aria-pressed", "true");
  await moreChip(page).click();
  const price = filterSheet(page).getByRole("group", { name: "Price" });
  await expect(price.getByRole("button", { name: "Free" })).toHaveAttribute("aria-pressed", "true");
  await price.getByRole("button", { name: "Under $25" }).click();
  await expect(page).toHaveURL(/\?h=week&f=under25$/);
  await expect(price.getByRole("button", { name: "Free" })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");
  await expect(filterSheet(page)).toBeHidden();
  await chip(page, "Free").click();
  await expect(page).toHaveURL(/\?h=week&f=free$/);
  await chip(page, "Free").click();
  await expect(page).toHaveURL(/\?h=week$/);
});

test("the neighbourhood picker opens from the sheet, writes the URL and survives reload", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  await moreChip(page).click();
  await filterSheet(page).getByRole("button", { name: /^Neighbourhood Anywhere in Toronto/ }).click();
  const hood = page.getByRole("dialog", { name: "Neighbourhood" });
  await expect(hood).toBeVisible();
  await expect(filterSheet(page)).toBeHidden();
  const first = hood.getByRole("radio").nth(1);
  const name = (await first.evaluate((el) => el.closest("label")?.querySelector("span")?.textContent)) ?? "";
  expect(name).not.toBe("");
  await first.click();
  await expect(hood).toBeHidden(); // a tap picks and closes
  await expect(page).toHaveURL(/&n=/);
  await expect(moreChip(page)).toHaveAccessibleName("More filters, 1 on");

  await page.reload();
  await feedReady(page);
  await moreChip(page).click();
  await expect(filterSheet(page).getByRole("button", { name: `Neighbourhood ${name}` })).toBeVisible();
});

test("axe: the open Filters sheet has no serious or critical violations", async ({ page }) => {
  await page.goto("/?h=week&c=family");
  await feedReady(page);
  await moreChip(page).click();
  await expect(filterSheet(page)).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(" ")) }));
  expect(blocking).toEqual([]);
});

test("Map uses the same sheet behind its More chip", async ({ page }) => {
  await page.goto("/map?h=week");
  const controls = page.getByTestId("map-controls");
  // At most 4 (UX rule 4): When, Free, Near me and More (plus Saved only in the saved view).
  const chips = controls.getByRole("group", { name: "Filters" }).getByRole("button");
  await expect(chips).toHaveCount(4);
  await controls.getByTestId("more-filters").click();
  const sheet = filterSheet(page);
  await expect(sheet).toBeVisible();
  await sheet.getByRole("checkbox", { name: "Family" }).check();
  await expect(page).toHaveURL(/\/map\?h=week&c=family$/);
  await page.keyboard.press("Escape");
  await expect(controls.getByTestId("more-filters")).toHaveAccessibleName("More filters, 1 on");
});
