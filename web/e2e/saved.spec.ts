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

/* ------------------------------------------------------------------ swipe to remove (M8 S3) */

async function savedOrder(page: Page): Promise<string[]> {
  return page.locator("[data-saved-id]").evaluateAll((els) => els.map((el) => el.getAttribute("data-saved-id") ?? ""));
}

/** The save/unsave signals the device holds for one event, oldest first (IndexedDB "afield" → "signals"). */
function signalTypes(page: Page, id: string): Promise<string[]> {
  return page.evaluate(
    (eventId) =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open("afield");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction("signals").objectStore("signals").getAll();
          all.onsuccess = () =>
            resolve(
              (all.result as { type: string; eventId: string | null }[])
                .filter((s) => s.eventId === eventId && (s.type === "save" || s.type === "unsave"))
                .map((s) => s.type),
            );
          all.onerror = () => reject(all.error);
        };
      }),
    id,
  );
}

/** A real touch drag (Chromium's touch events → pointer events of type "touch"), right to left. */
async function swipeLeft(page: Page, row: import("@playwright/test").Locator, distance: number) {
  const b = await row.boundingBox();
  expect(b).not.toBeNull();
  const { x, y, width, height } = b as { x: number; y: number; width: number; height: number };
  const client = await page.context().newCDPSession(page);
  const start = { x: x + width * 0.6, y: y + height / 2 }; // on the link, clear of the ♡
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
  for (let i = 1; i <= 12; i++) {
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start.x - (distance * i) / 12, y: start.y }] });
  }
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await client.detach();
}

/**
 * Records, every frame, the top of the row after `id` until `id` leaves the DOM. A collapse moves
 * it up over several frames; a removal without one jumps the whole row height in one frame.
 */
async function startSampling(page: Page, id: string) {
  await page.evaluate((removed) => {
    const w = window as unknown as { __tops: number[]; __sampling: Promise<void> };
    const row = document.querySelector(`[data-saved-id="${CSS.escape(removed)}"]`);
    const rows = [...document.querySelectorAll("[data-saved-id]")];
    const next = rows[rows.indexOf(row as Element) + 1] as HTMLElement;
    w.__tops = [];
    w.__sampling = new Promise<void>((resolve) => {
      const tick = () => {
        w.__tops.push(next.getBoundingClientRect().top);
        if (row?.isConnected) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
  }, id);
  return () =>
    page.evaluate(async () => {
      const w = window as unknown as { __tops: number[]; __sampling: Promise<void> };
      await w.__sampling;
      return w.__tops;
    });
}

async function saveThree(page: Page, request: APIRequestContext): Promise<Candidate[]> {
  const res = await request.get("/api/candidates?h=month");
  const events = ((await res.json()) as CandidatesResponse).candidates.slice(0, 3);
  expect(events).toHaveLength(3);
  for (const e of events) await saveFromDetail(page, e);
  return events;
}

test("swipe left removes a row with a collapse, and Undo puts it back in place", async ({ page, request }) => {
  await saveThree(page, request);
  await page.goto("/saved");
  await expect(page.locator("[data-saved-id]")).toHaveCount(3);
  await expect(page.getByText(/^Checked for changes at /)).toBeVisible(); // the refresh has settled
  const order = await savedOrder(page);
  const id = order[0] as string;
  const row = page.locator(`[data-saved-id="${id}"]`);
  const href = await row.getByRole("link").getAttribute("href");
  const title = (await row.getByRole("link").textContent()) ?? "";
  const rowHeight = (await row.boundingBox())?.height ?? 0;

  // A short swipe snaps back and removes nothing.
  await swipeLeft(page, row, 30);
  await expect(row).not.toHaveAttribute("data-swiping");
  await expect(row).toBeVisible();
  expect(await savedOrder(page)).toEqual(order);

  // A long one removes it: the next row glides up over several frames, never one jump.
  const tops = await startSampling(page, id);
  await swipeLeft(page, row, 200);
  await expect(row).toHaveCount(0);
  const samples = await tops();
  const steps = samples.slice(1).map((t, i) => Math.abs(t - (samples[i] as number)));
  expect(Math.max(...steps), `per-frame moves ${steps.join(",")}`).toBeLessThan(rowHeight * 0.6);
  expect(steps.filter((s) => s > 0.5).length, "frames that moved").toBeGreaterThanOrEqual(3);
  await storedOnDevice(page, id, false);
  await expect(page.getByRole("status").getByText(`Removed “${title}”`)).toBeVisible();
  expect(await signalTypes(page, id)).toEqual(["save", "unsave"]);

  // Undo: the same save at the same index, same link, focus on it; the unsave is retracted.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row).toBeVisible();
  expect(await savedOrder(page)).toEqual(order);
  await expect(row.getByRole("link")).toHaveAttribute("href", href as string);
  await expect(row.getByRole("link")).toBeFocused();
  await storedOnDevice(page, id);
  expect(await signalTypes(page, id)).toEqual(["save"]);
});

test("keyboard: the ♡ removes a row without a gesture, and Undo is reachable", async ({ page, request }) => {
  const event = await firstEvent(request);
  await saveFromDetail(page, event);
  await page.goto("/saved");
  const heart = page.getByRole("button", { name: `Save ${event.title}` });
  await heart.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: event.title })).toHaveCount(0);
  await storedOnDevice(page, event.id, false);
  const undo = page.getByRole("button", { name: "Undo" });
  await undo.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: event.title })).toBeFocused();
  await storedOnDevice(page, event.id);
});

test("Reduce Motion: a swipe still removes (a fade, no slide or collapse)", async ({ page, request }) => {
  const event = await firstEvent(request);
  await saveFromDetail(page, event);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/saved");
  const row = page.locator(`[data-saved-id="${event.id}"]`);
  await expect(row).toBeVisible();
  const transitions = await row.evaluate((el) => getComputedStyle(el).transitionProperty);
  expect(transitions).toBe("opacity");
  await swipeLeft(page, row, 200);
  await expect(row).toHaveCount(0);
  await storedOnDevice(page, event.id, false);
});
