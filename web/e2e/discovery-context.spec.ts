import { expect, test } from "@playwright/test";
import { capsule } from "./helpers";

test("horizon and filters round-trip through the URL", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Today", exact: true })).toHaveAttribute("aria-selected", "true");

  await page.getByRole("tab", { name: "This week", exact: true }).click();
  await expect(page).toHaveURL(/\?h=week$/);
  await page.getByRole("button", { name: "Near me" }).click();
  await page.getByRole("button", { name: "Free" }).click();
  await expect(page).toHaveURL(/\?h=week&f=free,near$/); // canonical order, whatever the click order

  await page.reload();
  await expect(page.getByRole("tab", { name: "This week", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Free" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Near me" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Under $25" })).toHaveAttribute("aria-pressed", "false");

  // Switching tabs carries the context to Map and back.
  await capsule(page).getByRole("link", { name: "Map" }).click();
  await expect(page).toHaveURL(/\/map\?h=week&f=free,near$/);
  await capsule(page).getByRole("link", { name: "Discover" }).click();
  await expect(page).toHaveURL(/\/\?h=week&f=free,near$/);
  await expect(page.getByRole("tab", { name: "This week", exact: true })).toHaveAttribute("aria-selected", "true");

  // Toggling off removes the filter.
  await page.getByRole("button", { name: "Free" }).click();
  await expect(page).toHaveURL(/\?h=week&f=near$/);
});

test("unknown horizon and filter values are rejected", async ({ page }) => {
  await page.goto("/?h=year&f=free,%3Cscript%3E,near");
  await expect(page.getByRole("tab", { name: "Today", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Free" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Near me" })).toHaveAttribute("aria-pressed", "true");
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
  await expect(sheet).toContainText("Surprise me arrives once events do.");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(star).toBeFocused();
});
