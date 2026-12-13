import { expect, type Locator, type Page } from "@playwright/test";

export type Box = { x: number; y: number; width: number; height: number };

/**
 * Waits for hydration of the chrome (the live capsule replaces its static fallback) and for web
 * fonts, so a box is never measured on a node about to be swapped or with fallback-font metrics.
 */
export async function settle(page: Page): Promise<void> {
  await page.locator('html[data-chrome="ready"]').waitFor({ state: "attached" });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

export async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  expect(b, "element should be visible and laid out").not.toBeNull();
  return b as Box;
}

export const capsule = (page: Page) => page.getByRole("navigation", { name: "Primary" });
export const surprise = (page: Page) => page.getByRole("button", { name: "Surprise me" });

/** Waits until the ranked feed has rendered (device state loaded, skeleton gone). */
export async function feedReady(page: Page): Promise<void> {
  await expect(page.locator("#discover-feed [data-block]").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("feed-skeleton")).toHaveCount(0);
}

/**
 * Waits until the feed has rendered either blocks or the honest thin state, then returns the card
 * ids ([] when empty). For Today, which near its 05:00 end may legitimately hold nothing.
 */
export async function feedOrThin(page: Page): Promise<string[]> {
  const blocks = page.locator("#discover-feed [data-block]");
  await expect(blocks.or(page.getByTestId("thin-state")).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("feed-skeleton")).toHaveCount(0);
  return feedIds(page);
}

/** Ids of every event card currently in the feed body, in order. */
export function feedIds(page: Page): Promise<string[]> {
  return page
    .locator("#discover-feed [data-card-id]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-card-id") ?? ""));
}

export const chip = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** Empty the on-device signal log (IndexedDB `afield` → `signals`). Call on a page that records none. */
export function clearSignals(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("afield");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("signals")) return resolve();
          const tx = db.transaction("signals", "readwrite");
          tx.objectStore("signals").clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}
