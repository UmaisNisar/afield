import { expect, test } from "@playwright/test";
import { capsule, settle } from "./helpers";

const chip = (page: import("@playwright/test").Page, name: string) => page.getByRole("button", { name, exact: true });

test("horizon and filters round-trip through the URL", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Today", exact: true })).toHaveAttribute("aria-selected", "true");

  await page.getByRole("tab", { name: "This week", exact: true }).click();
  await expect(page).toHaveURL(/\?h=week$/);
  // A category from the More sheet, then Free: canonical order, whatever the click order.
  await page.getByTestId("more-filters").click();
  await page.getByRole("dialog", { name: "Filters" }).getByRole("checkbox", { name: "Family" }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Filters" })).toBeHidden();
  await chip(page, "Free").click();
  await expect(page).toHaveURL(/\?h=week&f=free&c=family$/);

  await page.reload();
  // The capsule links carry the context only once the live capsule replaces the static fallback.
  await settle(page);
  await expect(page.getByRole("tab", { name: "This week", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(chip(page, "Free")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("more-filters")).toHaveAccessibleName("More filters, 2 on");

  // Switching tabs carries the context to Map and back.
  await capsule(page).getByRole("link", { name: "Map" }).click();
  await expect(page).toHaveURL(/\/map\?h=week&f=free&c=family$/);
  await capsule(page).getByRole("link", { name: "Discover" }).click();
  await expect(page).toHaveURL(/\/\?h=week&f=free&c=family$/);
  await expect(page.getByRole("tab", { name: "This week", exact: true })).toHaveAttribute("aria-selected", "true");

  // Toggling off removes the filter.
  await chip(page, "Free").click();
  await expect(page).toHaveURL(/\?h=week&c=family$/);
});

test("unknown values are rejected; old URLs with the removed near filter still load", async ({ page }) => {
  await page.goto("/?h=year&f=free,%3Cscript%3E,near&c=jazz&n=%3Cb%3E");
  await expect(page.getByRole("tab", { name: "Today", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(chip(page, "Free")).toHaveAttribute("aria-pressed", "true");
  // Only the price counts: the bad category and neighbourhood were dropped.
  await expect(page.getByTestId("more-filters")).toHaveAccessibleName("More filters, 1 on");
  await page.getByTestId("more-filters").click();
  const sheet = page.getByRole("dialog", { name: "Filters" });
  await expect(sheet.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: /^Neighbourhood Anywhere in Toronto/ })).toBeVisible();
  // The first URL change writes the canonical form: near, the bad category and neighbourhood are gone.
  await sheet.getByRole("group", { name: "Price" }).getByRole("button", { name: "Under $25" }).click();
  await expect(page).toHaveURL(/\/\?f=under25$/);
});

test("the horizon tablist supports arrow-key roving focus", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Today", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "This week", exact: true })).toBeFocused();
  await expect(page.getByRole("tab", { name: "This week", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(page.getByRole("tab", { name: "This month", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowRight"); // wraps
  await expect(page.getByRole("tab", { name: "Today", exact: true })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Today", exact: true })).toHaveAttribute("tabindex", "0");
  await expect(page.getByRole("tab", { name: "This month", exact: true })).toHaveAttribute("tabindex", "-1");
  await expect(page).toHaveURL(/\/$/);
});

test("✦ opens a fixed-height sheet that Escape closes, returning focus", async ({ page }) => {
  await page.goto("/");
  const star = page.getByRole("button", { name: "Surprise me" });
  await star.click();
  const sheet = page.getByRole("dialog", { name: "Surprise me" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Shuffle|Start again/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(star).toBeFocused();
});
