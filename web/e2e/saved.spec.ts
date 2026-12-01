import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Candidate, CandidatesResponse } from "../src/lib/contracts";

async function firstEvent(request: APIRequestContext): Promise<Candidate> {
  const res = await request.get("/api/candidates?h=month");
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as CandidatesResponse;
  const event = body.candidates[0];
  expect(event, "the fixture should hold events").toBeDefined();
  return event as Candidate;
}

async function saveFromDetail(page: Page, event: Candidate) {
  await page.goto(`/e/${event.id}/${event.slug}`);
  const heart = page.getByRole("button", { name: `Save ${event.title}` });
  await expect(heart).toHaveAttribute("aria-pressed", "false"); // saves have loaded
  await heart.click();
  await expect(heart).toHaveAttribute("aria-pressed", "true");
  await storedOnDevice(page, event.id);
}

/** The real condition behind an optimistic heart: the save is written to IndexedDB on the device. */
async function storedOnDevice(page: Page, id: string, present = true) {
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          new Promise<boolean>((resolve) => {
            const open = indexedDB.open("afield");
            open.onerror = () => resolve(false);
            open.onsuccess = () => {
              const db = open.result;
              if (!db.objectStoreNames.contains("saves")) return resolve(false);
              const get = db.transaction("saves").objectStore("saves").get(key);
              get.onsuccess = () => resolve(get.result !== undefined);
              get.onerror = () => resolve(false);
            };
          }),
        id,
      ),
    )
    .toBe(present);
}


async function waitForServiceWorker(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker?.controller?.state === "activated", undefined, {
    timeout: 30_000,
  });
}

test("empty Saved: one line and a way back to Discover", async ({ page }) => {
  await page.goto("/saved?h=week");
  await expect(page.getByText("Nothing saved yet")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Discover" })).toHaveAttribute("href", "/?h=week");
});

test("save from detail, then it's in Saved after a reload", async ({ page, request }) => {
  const event = await firstEvent(request);
  await saveFromDetail(page, event);
  await page.goto("/saved");
  await page.reload();
  await expect(page.getByRole("link", { name: event.title })).toBeVisible();
  // The refresh against the read model finished (the line only says "Checked" after success).
  await expect(page.getByText(/^Checked for changes at /)).toBeVisible();
});

test("remove with undo", async ({ page, request }) => {
  const event = await firstEvent(request);
  await saveFromDetail(page, event);
  await page.goto("/saved");
  const row = page.getByRole("link", { name: event.title });
  await expect(row).toBeVisible();

  await page.getByRole("button", { name: `Save ${event.title}` }).click();
  await expect(row).toHaveCount(0);
  await storedOnDevice(page, event.id, false);
  await expect(page.getByRole("status").getByText(`Removed “${event.title}”`)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row).toBeVisible();
  await storedOnDevice(page, event.id);

  await page.reload();
  await expect(page.getByRole("link", { name: event.title })).toBeVisible();
});

test("Saved works offline from the device, and a saved event opens offline", async ({ page, context, request }) => {
  const event = await firstEvent(request);
  await page.goto("/saved");
  await waitForServiceWorker(page);

  // Save via the API-free path the user takes: the detail page. The store also warms the page.
  await saveFromDetail(page, event);

  await context.setOffline(true);
  try {
    await page.goto("/saved");
    await expect(page.getByRole("link", { name: event.title })).toBeVisible();
    await expect(page.getByText(/^Offline · /)).toBeVisible();

    await page.getByRole("link", { name: event.title }).click();
    await expect(page.getByRole("heading", { level: 1, name: event.title })).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});

test("saving from Discover makes the event open offline without visiting it", async ({ page, context }) => {
  await page.goto("/?h=month");
  await waitForServiceWorker(page);

  const heart = page.getByRole("button", { name: /^Save / }).first();
  await expect(heart).toBeVisible();
  const card = page.locator("article", { has: heart }).first();
  const href = await card.getByRole("link").first().getAttribute("href");
  expect(href).toMatch(/^\/e\//);
  const eventPath = new URL(href as string, "http://x").pathname;
  await heart.click();
  await expect(heart).toHaveAttribute("aria-pressed", "true");

  // Wait on the real condition: the page is in the service worker's pages cache.
  await expect
    .poll(
      () =>
        page.evaluate(async (p) => {
          for (const name of await caches.keys()) {
            if (!name.startsWith("afield-pages-")) continue;
            if (await (await caches.open(name)).match(p, { ignoreVary: true })) return true;
          }
          return false;
        }, eventPath),
      { timeout: 15_000 },
    )
    .toBe(true);

  await context.setOffline(true);
  try {
    await page.goto(eventPath);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "You’re offline" })).toHaveCount(0);
  } finally {
    await context.setOffline(false);
  }
});
