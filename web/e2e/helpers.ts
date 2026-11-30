import { expect, type Locator, type Page } from "@playwright/test";

export type Box = { x: number; y: number; width: number; height: number };

/** Waits for web fonts, so a box isn't measured with fallback-font metrics. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

export async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  expect(b, "element should be visible and laid out").not.toBeNull();
  return b as Box;
}

export const capsule = (page: Page) => page.getByRole("navigation", { name: "Primary" });
export const surprise = (page: Page) => page.getByRole("button", { name: "Surprise me" });
