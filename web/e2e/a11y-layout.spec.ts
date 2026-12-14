import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { CandidatesResponse } from "../src/lib/contracts";
import { settle } from "./helpers";

/** Stands for an event page; resolved to a real fixture event (M8 S5). */
const DETAIL = "/e/[id]";
const ROUTES = ["/", "/map", "/saved", "/design", "/offline", "/privacy", DETAIL];

async function path(route: string, request: APIRequestContext): Promise<string> {
  if (route !== DETAIL) return route;
  const res = await request.get("/api/candidates?h=month");
  expect(res.ok()).toBe(true);
  const event = ((await res.json()) as CandidatesResponse).candidates[0];
  expect(event, "the fixture should hold events").toBeDefined();
  return `/e/${event!.id}/${event!.slug}`;
}

for (const route of ROUTES) {
  test(`axe: no serious or critical violations on ${route}`, async ({ page, request }) => {
    await page.goto(await path(route, request));
    await settle(page);
    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")) }));
    expect(blocking).toEqual([]);
  });

  test(`no horizontal scroll at 390×844 on ${route}`, async ({ page, request }) => {
    await page.goto(await path(route, request));
    await settle(page);
    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  });
}

test("no rendered text below 12 px on any route", async ({ page, request }) => {
  for (const route of ROUTES) {
    await page.goto(await path(route, request));
    const tooSmall = await page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()))
        .filter((el) => el.getClientRects().length > 0)
        .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 12)
        .map((el) => `${el.tagName.toLowerCase()}: ${el.textContent?.trim().slice(0, 30)}`),
    );
    expect(tooSmall, route).toEqual([]);
  }
});
