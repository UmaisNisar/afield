import { expect, test, type APIRequestContext } from "@playwright/test";
import type { Candidate, CandidatesResponse } from "../src/lib/contracts";

/*
 * Event detail on the real-data fixture (Playwright globalSetup loads it). Events are picked from
 * /api/candidates, so the tests never hard-code an id from one particular snapshot.
 */

async function pick(request: APIRequestContext, match: (c: Candidate) => boolean): Promise<Candidate> {
  const res = await request.get("/api/candidates?h=month");
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as CandidatesResponse;
  const found = body.candidates.find(match);
  expect(found, "the fixture should hold a matching event").toBeDefined();
  return found as Candidate;
}

const path = (c: Candidate) => `/e/${c.id}/${c.slug}`;

test("detail renders the event and its primary link is https in a new tab", async ({ page, request }) => {
  const event = await pick(request, () => true);
  const response = await page.goto(path(event));
  expect(response?.status()).toBe(200);

  await expect(page.getByRole("heading", { level: 1, name: event.title })).toBeVisible();
  await expect(page.getByRole("heading", { name: "When" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Price" })).toBeVisible();

  const primary = page.getByRole("link", { name: /^(Get tickets|View on .+|View at the source)/ });
  await expect(primary).toBeVisible();
  expect(await primary.getAttribute("href")).toMatch(/^https:\/\//);
  expect(await primary.getAttribute("target")).toBe("_blank");
  expect(await primary.getAttribute("rel")).toContain("noopener");
  expect(await primary.getAttribute("rel")).toContain("noreferrer");

  // Glass controls over the media, and the poster never sits under them (clearTop).
  await expect(page.getByRole("link", { name: "Back" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Share" })).toBeVisible();
  await expect(page.getByRole("button", { name: `Save ${event.title}` })).toHaveAttribute("aria-pressed", "false");
});

test("an unknown price reads as not listed, never as free", async ({ page, request }) => {
  const event = await pick(request, (c) => c.price.status === "unknown");
  await page.goto(path(event));
  const price = page.getByTestId("detail-price");
  await expect(price).toHaveText("Price not listed");
  await expect(price).not.toContainText(/free/i);
});

test("a stale slug redirects to the canonical URL", async ({ page, request }) => {
  const event = await pick(request, () => true);
  await page.goto(`/e/${event.id}/not-the-slug`);
  await expect(page).toHaveURL(new RegExp(`/e/${event.id}/${event.slug}$`));
  await expect(page.getByRole("heading", { level: 1, name: event.title })).toBeVisible();
});

test("a missing event shows the friendly page, and the way back keeps the context", async ({ page }) => {
  const response = await page.goto("/e/00000000-0000-4000-8000-000000000000/gone?h=week");
  expect(response?.status()).toBe(404);
  await expect(page.getByText("This event is no longer listed")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Discover" })).toHaveAttribute("href", "/?h=week");
});
