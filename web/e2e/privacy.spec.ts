import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Candidate, CandidatesResponse } from "../src/lib/contracts";

async function firstEvent(request: APIRequestContext): Promise<Candidate> {
  const res = await request.get("/api/candidates?h=month");
  expect(res.ok()).toBe(true);
  const event = ((await res.json()) as CandidatesResponse).candidates[0];
  expect(event, "the fixture should hold events").toBeDefined();
  return event as Candidate;
}

async function saveFromDetail(page: Page, event: Candidate) {
  await page.goto(`/e/${event.id}/${event.slug}`);
  const heart = page.getByRole("button", { name: `Save ${event.title}` });
  await expect(heart).toHaveAttribute("aria-pressed", "false");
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

/** Discover's ⋯ opens the privacy sheet (D1 mounts <PrivacySheet>). */
async function openPrivacy(page: Page) {
  await page.goto("/");
  // ⋯ opens the "More" sheet (Refresh, Privacy); Privacy opens the privacy sheet.
  await page.getByRole("button", { name: /settings|more|privacy/i }).first().click();
  await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /privacy/i }).click();
  const sheet = page.getByRole("dialog", { name: "Privacy" });
  await expect(sheet).toBeVisible();
  return sheet;
}

test("the sheet says what's kept, explains the feed and credits the sources", async ({ page }) => {
  const sheet = await openPrivacy(page);
  await expect(sheet.getByRole("heading", { name: "What Afield keeps" })).toBeVisible();
  await expect(sheet.getByRole("switch", { name: "Personalise my feed" })).toBeChecked();
  // A fresh device has no evidence: the feed is explained as timing and quality.
  await expect(sheet.getByText(/ranked by timing and quality/)).toBeVisible();
  await expect(sheet.getByText(/Open Government Licence – Toronto\./).first()).toBeVisible();
});

test("reset personalisation keeps saves", async ({ page, request }) => {
  const event = await firstEvent(request);
  await saveFromDetail(page, event);
  const sheet = await openPrivacy(page);
  await sheet.getByRole("button", { name: "Reset personalisation" }).click();
  await expect(sheet.getByText("Personalisation reset. Your saves are kept.")).toBeVisible();

  await page.goto("/saved");
  await expect(page.getByRole("link", { name: event.title })).toBeVisible();
});

test("delete everything (after a confirm step) clears saves", async ({ page, request }) => {
  const event = await firstEvent(request);
  await saveFromDetail(page, event);
  const sheet = await openPrivacy(page);
  await sheet.getByRole("button", { name: "Delete everything…" }).click();
  const confirm = sheet.getByRole("group", { name: "Confirm delete everything" });
  const reloaded = page.waitForEvent("load"); // the sheet reloads the app after wiping
  await confirm.getByRole("button", { name: "Delete everything" }).click();
  await reloaded;

  await page.goto("/saved");
  await expect(page.getByText("Nothing saved yet")).toBeVisible();
});
