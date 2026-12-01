import { expect, test } from "@playwright/test";
import { box, capsule, settle, surprise, type Box } from "./helpers";

/*
 * "Nothing jumps" (CLAUDE.md hard rule 6): the capsule and ✦ have identical geometry on every
 * top-level screen and through horizon and filter changes, and the Discover header never moves.
 */

async function chromeBoxes(page: import("@playwright/test").Page): Promise<{ nav: Box; star: Box }> {
  await settle(page);
  return { nav: await box(capsule(page)), star: await box(surprise(page)) };
}

test("capsule and ✦ have identical boxes on /, /map and /saved", async ({ page }) => {
  await page.goto("/");
  const home = await chromeBoxes(page);
  expect(home.nav.height).toBe(62);

  for (const path of ["/map", "/saved"]) {
    await page.goto(path);
    expect(await chromeBoxes(page), `chrome geometry on ${path}`).toEqual(home);
  }

  // Client-side tab switches too, not only full loads.
  await capsule(page).getByRole("link", { name: "Discover" }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await chromeBoxes(page)).toEqual(home);
});

test("horizon switch and chip toggle move neither the chrome nor the header", async ({ page }) => {
  await page.goto("/");
  const header = page.getByTestId("discover-header");
  const tabs = page.getByRole("tablist", { name: "When" }).first();
  await settle(page);
  const before = { ...(await chromeBoxes(page)), header: await box(header), tabs: await box(tabs) };

  for (const name of ["This week", "This month", "Today"]) {
    await page.getByRole("tab", { name, exact: true }).first().click();
    await expect(page.getByRole("tab", { name, exact: true }).first()).toHaveAttribute("aria-selected", "true");
    expect({ ...(await chromeBoxes(page)), header: await box(header), tabs: await box(tabs) }, name).toEqual(before);
  }

  await page.getByRole("button", { name: "Free", exact: true }).click();
  await expect(page.getByRole("button", { name: "Free", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect({ ...(await chromeBoxes(page)), header: await box(header), tabs: await box(tabs) }).toEqual(before);
});

test("the capsule's label row compacts on scroll without moving its height, bottom or the ✦", async ({ page }) => {
  await page.goto("/");
  const before = await chromeBoxes(page);
  await page.mouse.wheel(0, 400);
  await expect(capsule(page)).toHaveAttribute("data-compact", "true");
  const after = await chromeBoxes(page);
  expect(after.star).toEqual(before.star);
  expect(after.nav.height).toBe(before.nav.height);
  expect(after.nav.y).toBe(before.nav.y);
  expect(after.nav.x).toBe(before.nav.x);
});

const nextFrame = (page: import("@playwright/test").Page) =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

test("compact header appears on slow, small-step scrolling and hides again on the way up", async ({ page }) => {
  await page.goto("/?h=week");
  await settle(page);
  const compact = page.getByTestId("compact-header");
  const height = () => compact.evaluate((el) => el.getBoundingClientRect().height);
  const restingHeight = await height();
  await expect(compact).not.toHaveAttribute("data-visible");

  // 4 px per frame, like a slow drag or a 120 Hz trackpad.
  for (let i = 0; i < 150 && (await compact.getAttribute("data-visible")) === null; i++) {
    await page.mouse.wheel(0, 4);
    await nextFrame(page);
  }
  await expect(compact).toHaveAttribute("data-visible", "true");
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, 4);
    await nextFrame(page);
    expect(await height()).toBe(restingHeight);
  }

  // Its tabs are reachable and work.
  const monthTab = compact.getByRole("tab", { name: "This month", exact: true });
  await monthTab.click();
  await expect(monthTab).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\?h=month$/);
  await expect(monthTab).toBeFocused();

  // Back up in small steps: it hides, and focus moves to the matching main tab.
  for (let i = 0; i < 200 && (await compact.getAttribute("data-visible")) !== null; i++) {
    await page.mouse.wheel(0, -4);
    await nextFrame(page);
  }
  await expect(compact).not.toHaveAttribute("data-visible");
  await expect(page.locator("#tab-month")).toBeFocused();
  expect(await height()).toBe(restingHeight);
});

test("selecting a tab never nudges its neighbours (bold width is reserved)", async ({ page }) => {
  await page.goto("/");
  await settle(page);
  const tabs = page.getByRole("tablist", { name: "When" }).first().getByRole("tab");
  const boxes = () => tabs.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
  const before = await boxes();
  const week = page.getByRole("tab", { name: "This week", exact: true });
  await week.click();
  await expect(week).toHaveAttribute("aria-selected", "true"); // measure after the re-render
  expect(await boxes()).toEqual(before);
});

test.describe("desktop with classic scrollbars", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false, deviceScaleFactor: 1 });

  test("chrome doesn't shift between a scrolling page, a non-scrolling page, and an open sheet", async ({ page }) => {
    await page.goto("/");
    const home = await chromeBoxes(page);
    await page.goto("/map");
    expect(await chromeBoxes(page)).toEqual(home);
    await page.goto("/");
    await surprise(page).click();
    await expect(page.getByRole("dialog", { name: "Surprise me" })).toBeVisible();
    expect(await box(capsule(page))).toEqual(home.nav);
  });
});
