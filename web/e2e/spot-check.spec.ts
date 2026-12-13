import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";

/*
 * M7 (plan decision 7): the owner's local spot-check page, scripts/spot-check/index.html. It is not
 * part of the app; it is opened from disk. Samples here are generated in the test (synthetic).
 */
const PAGE = pathToFileURL(join(__dirname, "..", "..", "scripts", "spot-check", "index.html")).href;

interface Ev {
  id: string;
  topics?: string[];
  setting?: string | null;
  social?: string | null;
  summary?: string | null;
}
const sample = (events: Ev[]) => ({
  generated_at: "2026-12-02T00:00:00Z",
  note: "SYNTHETIC test sample",
  events: events.map((e) => ({ title: `Event ${e.id}`, category: "learn-make", source: "tpl-events", source_tags: [], description_excerpt: null, provenance: "ai:test@2026-12", ...e })),
});

async function load(page: Page, events: Ev[]) {
  await page.setInputFiles("#file", { name: "sample.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(sample(events))) });
  await expect(page.locator("#status")).toContainText(`${events.length} events`);
}

/** Marks every label of every event with the given keys, in order (one key per label). */
async function markAll(page: Page, keys: string[], perEvent: number) {
  for (let i = 0; i < keys.length; i++) {
    await page.keyboard.press(keys[i]!);
    if (i % perEvent === perEvent - 1 && i < keys.length - 1) await page.keyboard.press("n");
  }
}

test("a mark belongs to one label value: a re-enriched label shows as unmarked", async ({ page }) => {
  await page.goto(PAGE);
  await load(page, [{ id: "e1", topics: ["film"], setting: "indoor" }]);
  await markAll(page, ["a", "d"], 2);
  await expect(page.getByRole("radio", { name: "Agree", exact: true }).first()).toBeChecked();
  await expect(page.getByRole("radio", { name: "Disagree", exact: true }).nth(1)).toBeChecked();

  // Same id, new setting value: the setting mark doesn't carry over; the unchanged topics mark does.
  await load(page, [{ id: "e1", topics: ["film"], setting: "outdoor" }]);
  const groups = page.locator("#labels fieldset");
  await expect(groups.nth(0).getByRole("radio", { name: "Agree", exact: true })).toBeChecked();
  await expect(groups.nth(1).getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(page.locator("#progress")).toContainText("1 of 2 labels marked");
});

test("no verdict before 100 checked events or with too much Unsure; summaries sit in their own row", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(PAGE);
  const events: Ev[] = Array.from({ length: 100 }, (_, i) => ({ id: `e${i}`, topics: ["film"], setting: "indoor", social: "social" }));
  await load(page, events);
  await expect(page.locator("#verdict")).toHaveText("0 of 100 events checked; verdict pending.");
  // 5 Agree, then 295 Unsure.
  await markAll(page, [...Array(5).fill("a"), ...Array(295).fill("u")], 3);
  await expect(page.locator("#progress")).toContainText("300 of 300 labels marked");
  await expect(page.locator("#verdict")).toContainText("verdict pending");
  await expect(page.locator("#verdict")).toContainText("Unsure is 98 %");
  await expect(page.locator("#verdict")).not.toContainText("meets");
  await expect(page.getByRole("row", { name: /Classification overall/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Summaries/ })).toBeVisible();
});

test("the verdict appears once 100 events are checked with little Unsure", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(PAGE);
  await load(page, Array.from({ length: 100 }, (_, i) => ({ id: `v${i}`, setting: "indoor", summary: "A summary." })));
  // One classification label per event (setting) plus a summary, which doesn't count toward the verdict.
  await markAll(page, Array.from({ length: 200 }, (_, i) => (i % 2 ? "d" : i < 190 ? "a" : "d")), 2);
  await expect(page.locator("#verdict")).toHaveText("Verdict: 95.0 % agreement on 100 events, meets the 90 % bar.");
});
