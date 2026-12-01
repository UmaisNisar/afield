import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { CandidatesResponse, EventDetail } from "../src/lib/contracts";
import { DOWNTOWN, haversineM } from "../src/lib/geo/distance";
import { assertConfidenceStates } from "./confidence";
import { feedOrThin, feedReady, settle } from "./helpers";

/*
 * M5 travel intelligence on the real-data fixture plus test/fixtures/travel.json (real TTC stops
 * and Green P lots). The exit criterion: every travel, parking and price fact on the detail page,
 * the Discover feed and the Map's list and card strip carries the right confidence state
 * (e2e/confidence.ts). Events are picked through the API, never by a hard-coded id.
 */

const KENSINGTON = "Kensington-Chinatown";

// The Map test needs WebGL: the same software renderer and tile block as the "map" project. Launch
// options are per worker, so they apply to this whole file (the other tests draw no WebGL).
test.use({
  launchOptions: {
    args: ["--host-resolver-rules=MAP tiles.openfreemap.org ~NOTFOUND", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  },
});

/** The first event, nearest downtown first (or farthest), whose detail satisfies `match`. */
async function pickDetail(request: APIRequestContext, match: (d: EventDetail) => boolean, farthest = false): Promise<EventDetail> {
  const res = await request.get("/api/candidates?h=month");
  expect(res.ok()).toBe(true);
  const { candidates } = (await res.json()) as CandidatesResponse;
  const order = [...candidates].sort((a, b) => haversineM(a, DOWNTOWN) - haversineM(b, DOWNTOWN));
  if (farthest) order.reverse();
  for (const c of order.slice(0, 80)) {
    const d = (await (await request.get(`/api/e/${c.id}`)).json()) as EventDetail;
    if (match(d)) return d;
  }
  throw new Error("the fixture should hold a matching event");
}

const path = (d: { id: string; slug: string }) => `/e/${d.id}/${d.slug}`;
const getting = (page: Page) => page.getByTestId("getting-there");

async function chooseStart(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Starting point" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("searchbox", { name: "Find a neighbourhood" }).fill("kensington");
  await dialog.getByRole("radio", { name: KENSINGTON }).click();
  await expect(dialog).toBeHidden();
}

/** Destination-only deep link: the event's own point, never an origin. */
function expectDestinationOnly(href: string | null, d: EventDetail, mode: string) {
  const url = new URL(href ?? "");
  expect(url.searchParams.get("destination")).toBe(`${d.lat},${d.lng}`);
  expect(url.searchParams.get(url.hostname === "maps.apple.com" ? "mode" : "travelmode")).toBe(mode);
  for (const key of ["origin", "saddr", "source", "from", "start"]) expect(url.searchParams.has(key)).toBe(false);
}

test("detail with transit and parking: rows, states, deep links, and nothing moves when an origin arrives", async ({ page, request }) => {
  const d = await pickDetail(request, (x) => x.transit?.length === 2 && !!x.parking?.some((l) => l.rate));
  await page.goto(path(d));
  await settle(page);

  const rows = getting(page).getByTestId("transit-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("data-mode", /^(subway|lrt)$/);
  await expect(rows.nth(1)).toHaveAttribute("data-mode", "streetcar");
  await expect(rows.nth(0)).toContainText(` · ${d.transit![0]!.routes[0]}`);
  await expect(rows.nth(1).locator("[data-confidence='verified']")).toHaveText(/ streetcars?$/);
  await expect(rows.nth(0).locator("[data-confidence='estimated']")).toHaveText(/^≈ \d+ min walk from the venue/);

  const lots = getting(page).getByTestId("parking-row");
  await expect(lots).toHaveCount(d.parking!.length);
  await expect(lots.first()).toContainText(`Green P · ${d.parking![0]!.name}`);
  await expect(getting(page)).toContainText(/Usually ~\d+ % full at peak \(\d{4} Q[1-4] average\)/);
  await expect(getting(page)).toContainText(/≈ .+ · \d{4} rate, check signage/);
  await expect(getting(page)).not.toContainText(/half hour/i);
  // Never live availability.
  await expect(getting(page)).not.toContainText(/(spaces? (free|available|left)|available now|live)/i);
  await expect(getting(page).getByTestId("travel-credit")).toContainText("Transit: TTC GTFS · Parking: Toronto Parking Authority");

  await assertConfidenceStates(page.locator("main"), {
    expectRules: ["walk", "transit", "lot name", "capacity", "occupancy", "parking rate", "price|price unknown"],
    firstUseTag: true,
  });

  // Directions: destination only, transit next to walking.
  expectDestinationOnly(await page.getByRole("link", { name: /^Transit directions/ }).getAttribute("href"), d, "transit");
  expectDestinationOnly(await page.getByRole("link", { name: /^Walking directions/ }).getAttribute("href"), d, "walking");

  // A start point: the person's walk takes the "est." tag; the travel rows stay where they were.
  // Document coordinates (the tap scrolls the page, which a viewport box would count as a move).
  const docBox = () =>
    getting(page)
      .getByTestId("travel-transit")
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top + window.scrollY, height: r.height };
      });
  const before = await docBox();
  await page.getByTestId("detail-walk-set").click();
  await chooseStart(page);
  await expect(page.getByTestId("detail-walk")).toContainText(`from ${KENSINGTON}`);
  expect(await docBox()).toEqual(before);
  await assertConfidenceStates(page.locator("main"), { firstUseTag: true });
  await expect(page.getByTestId("detail-walk").getByText("est.", { exact: true })).toHaveCount(1);
});

test("detail with no stop or lot in range says so in the unknown style", async ({ page, request }) => {
  const d = await pickDetail(request, (x) => x.lat !== null && x.transit?.length === 0 && x.parking?.length === 0, true);
  await page.goto(path(d));
  await expect(getting(page).getByTestId("transit-none")).toHaveText("No subway or LRT station within 2 km, no streetcar stop within 600 m");
  await expect(getting(page).getByTestId("parking-none")).toHaveText("No Green P lot listed within 600 m");
  await expect(getting(page).getByTestId("transit-row")).toHaveCount(0);
  await expect(getting(page).getByTestId("parking-row")).toHaveCount(0);
  expectDestinationOnly(await page.getByRole("link", { name: /^Transit directions/ }).getAttribute("href"), d, "transit");
  await assertConfidenceStates(page.locator("main"), { expectRules: ["no transit", "no parking", "price|price unknown"], firstUseTag: true });
});

test("the audit fails on a mis-stated or unqualified fact", async ({ page, request }) => {
  const d = await pickDetail(request, (x) => (x.parking?.length ?? 0) > 0);
  await page.goto(path(d));
  await expect(getting(page)).toBeVisible();
  // Plant only once this section has settled on the client. Until the device state loads, React
  // can still replace the section's DOM, dropping a planted fact before the audit runs: it failed
  // on CI (PR #4, 2026-12-01), and a 6x CPU-throttled probe dropped it 3 times out of 3 without this
  // wait. The walk row renders only after that load ("Set where..." or the walk line), so wait for it.
  await settle(page);
  await page.locator("[data-testid='detail-walk-set'], [data-testid='detail-walk']").first().waitFor();
  await page.evaluate(() => {
    const p = document.createElement("p");
    p.innerHTML = '<span data-confidence="verified">≈ 5 min walk</span>';
    document.querySelector("[data-testid='getting-there']")?.append(p);
  });
  await expect(assertConfidenceStates(page.locator("main"))).rejects.toThrow(/"≈ 5 min walk" in span \(walk\): verified, expected estimated/);
  await page.evaluate(() => {
    document.querySelector("[data-testid='getting-there'] > p:last-child")?.replaceChildren("646 spaces");
  });
  await expect(assertConfidenceStates(page.locator("main"))).rejects.toThrow(/"646 spaces" in p \(capacity\): no state, expected verified/);

  // Each case alone in a fresh paragraph, so one bad fact can't mask another.
  const inject = (html: string) =>
    page.evaluate((h) => {
      const host = document.querySelector("[data-testid='getting-there'] > p:last-child");
      if (host) host.innerHTML = h;
    }, html);
  await inject("Green P · 99 Nowhere St");
  await expect(assertConfidenceStates(page.locator("main"))).rejects.toThrow(/"Green P · 99 Nowhere St" in p \(lot name\): no state/);
  await inject('<span data-confidence="verified">≈ $9.00 / 30 min · 2019 rate, check signage</span>');
  await expect(assertConfidenceStates(page.locator("main"))).rejects.toThrow(/\(parking rate\): verified, expected estimated/);
  await inject('<span data-confidence="verified"><span>Garage</span><span data-confidence="verified">USD 20</span></span>');
  await expect(assertConfidenceStates(page.locator("main"))).rejects.toThrow(/"Garage" in span \(lot kind\): verified on a broad <span>/);
  // A whole section marked verified vouches for nothing inside it.
  await page.evaluate(() => document.querySelector("[data-testid='getting-there']")?.setAttribute("data-confidence", "verified"));
  await inject("Surface lot");
  await expect(assertConfidenceStates(page.locator("main"))).rejects.toThrow(/"Surface lot" in p \(lot kind\): verified on a broad <section>/);
});

test("Discover feed: walk labels and prices carry their states", async ({ page }) => {
  await page.goto("/?h=week");
  await feedReady(page);
  await page.getByRole("button", { name: "Settings and more" }).click();
  await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /^Starting point/ }).click();
  await chooseStart(page);
  await expect(page.locator("#discover-feed [data-testid='walk-estimate']").first()).toBeVisible();
  await assertConfidenceStates(page.locator("#discover-feed"), { minFacts: 10, expectRules: ["walk", "price|price unknown"] });
  // The other horizons hold other cards and reasons (a "Free" reason is a price fact too).
  for (const h of ["month", "today"]) {
    await page.goto(`/?h=${h}`);
    const ids = await feedOrThin(page);
    if (ids.length > 0) await assertConfidenceStates(page.locator("#discover-feed"), { expectRules: ["price|price unknown"] });
  }
});

test.describe("Map", () => {
  test.beforeEach(async ({ context }) => {
    await context.route("https://tiles.openfreemap.org/**", (route) => route.abort("internetdisconnected"));
    await context.route("**/map/style.json", (route) =>
      route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#F5EFE6" } }] } }),
    );
  });

  test("list rows and the card strip carry their states", async ({ page, request }) => {
    // A start point first (kept on the device), so the map's rows show walks.
    await page.goto("/?h=week");
    await feedReady(page);
    await page.getByRole("button", { name: "Settings and more" }).click();
    await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /^Starting point/ }).click();
    await chooseStart(page);

    await page.goto("/map?h=week");
    await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready", { timeout: 30_000 });
    await page.getByRole("button", { name: "List view" }).click();
    const list = page.getByTestId("map-list");
    await expect(list.getByRole("article").first()).toBeVisible({ timeout: 20_000 });
    await assertConfidenceStates(list, { minFacts: 5, expectRules: ["walk", "price|price unknown"] });

    // The card strip, reached the way people do: detail → Show on map, for an event this week
    // that is alone at its point (a stack would open a list instead of one card).
    const { candidates } = (await (await request.get("/api/candidates?h=week")).json()) as CandidatesResponse;
    const key = (c: { lat: number; lng: number }) => `${c.lat.toFixed(5)},${c.lng.toFixed(5)}`;
    const d = candidates.find((c) => candidates.filter((o) => key(o) === key(c)).length === 1);
    if (!d) throw new Error("no lone event in the fixture");
    await page.goto(`${path(d)}?h=week`);
    await page.getByRole("link", { name: "Show on map" }).click();
    await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready", { timeout: 30_000 });
    const strip = page.getByTestId("map-carousel");
    await expect(strip.locator(`[data-event-id="${d.id}"]`)).toBeVisible({ timeout: 20_000 });
    await assertConfidenceStates(strip, { expectRules: ["walk", "price|price unknown"] });
  });
});

test("axe: event detail with transit and parking rows has no serious or critical violations", async ({ page, request }) => {
  const d = await pickDetail(request, (x) => x.transit?.length === 2 && !!x.parking?.length);
  await page.goto(path(d));
  await settle(page);
  await expect(getting(page).getByTestId("transit-row").first()).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
});
