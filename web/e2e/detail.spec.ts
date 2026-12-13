import { expect, test, type APIRequestContext } from "@playwright/test";
import type { Candidate, CandidatesResponse, EventDetail } from "../src/lib/contracts";
import { E2E_AI_EVENT } from "../test/db/e2e-scenarios";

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

test("M7: an AI summary is labelled as written by AI, set apart from source text, and AI labels stay off the page", async ({ page, request }) => {
  // TEST-ONLY event (test/db/e2e-scenarios.ts): ai: summary, topics, setting and social; 45 days out.
  const e = E2E_AI_EVENT;
  const api = (await (await request.get(`/api/e/${e.id}`)).json()) as EventDetail;
  expect(api.summaryProvenance).toBe(e.provenance);
  expect(api.facts).toEqual({});
  for (const h of ["today", "week", "month"]) {
    const body = (await (await request.get(`/api/candidates?h=${h}`)).json()) as CandidatesResponse;
    expect(body.candidates.some((c) => c.id === e.id)).toBe(false);
  }

  await page.goto(`/e/${e.id}/${e.slug}`);
  const about = page.locator("section", { has: page.getByRole("heading", { name: "About" }) });
  const block = about.getByTestId("ai-summary");
  await expect(block).toBeVisible();
  await expect(block.locator("p").first()).toHaveText("Summary written by AI from the listing");
  await expect(block.locator("p").nth(1)).toHaveText(e.summary);
  await expect(block).toHaveAttribute("data-provenance", "ai");
  await expect(block.locator("p").nth(1)).toHaveCSS("font-style", "italic");
  // The AI setting, social mode and topics are ranking-only: never words on the page.
  await expect(page.locator("main")).not.toContainText(/indoor|outdoor|solo-friendly|games-hobbies/i);
});

test("M7: a source description has no AI label", async ({ page, request }) => {
  const event = await pick(request, (c) => c.sources.includes("toronto-open-data-events"));
  const d = (await (await request.get(`/api/e/${event.id}`)).json()) as EventDetail;
  expect(d.description).toBeTruthy();
  await page.goto(path(event));
  await expect(page.getByRole("heading", { name: "About" })).toBeVisible();
  await expect(page.getByTestId("ai-summary")).toHaveCount(0);
  await expect(page.getByText("Summary written by AI")).toHaveCount(0);
});
