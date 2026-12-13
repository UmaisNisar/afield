import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Candidate, CandidatesResponse } from "../src/lib/contracts";
import { coarsen, walkMinutes, type LatLng } from "../src/lib/geo/distance";
import { box, capsule, chip, clearSignals, feedIds, feedOrThin, feedReady, settle } from "./helpers";

/*
 * Location (MAP_AND_LOCATION §2–3, PRIVACY): asked only on a tap, coarsened, memory only, never
 * sent; walk estimates labelled "≈"; "Near me" and "Free & nearby" need an origin. Positions are
 * set with Playwright's permission + geolocation emulation (default headless Chromium only).
 */

const CITY_HALL: LatLng = { lat: 43.6534, lng: -79.3841 };
const KENSINGTON = { name: "Kensington-Chinatown", point: { lat: 43.6535, lng: -79.3971 } };
const UNION: LatLng = { lat: 43.6453, lng: -79.3806 };
const HAMILTON: LatLng = { lat: 43.2557, lng: -79.8711 };

const sheet = (page: Page) => page.getByRole("dialog", { name: "Starting point" });
const walkLabels = (page: Page) => page.locator("#discover-feed [data-testid='walk-estimate']");

async function weekCandidates(request: APIRequestContext): Promise<Candidate[]> {
  const res = await request.get("/api/candidates?h=week");
  expect(res.ok()).toBe(true);
  return ((await res.json()) as CandidatesResponse).candidates;
}

/** Every request the page makes, with its body, to prove no coordinate leaves the device. */
function recordRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => seen.push(`${r.url()} ${r.postData() ?? ""}`));
  return seen;
}

function expectNoCoordinates(requests: readonly string[], point: LatLng) {
  const c = coarsen(point);
  const needles = [String(point.lat), String(point.lng), c.lat.toFixed(3), c.lng.toFixed(3)];
  expect(requests.length).toBeGreaterThan(0);
  for (const r of requests) for (const n of needles) expect(r, `a request carried ${n}`).not.toContain(n);
}

async function openStartingPoint(page: Page) {
  await page.getByRole("button", { name: "Settings and more" }).click();
  await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /^Starting point/ }).click();
  await expect(sheet(page)).toBeVisible();
}

/** Counts geolocation calls, so a test can prove nothing asked for a position before a tap. */
async function countGeolocation(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __geoCalls: number };
    w.__geoCalls = 0;
    const geo = navigator.geolocation;
    const original = geo.getCurrentPosition.bind(geo);
    geo.getCurrentPosition = (...args: Parameters<Geolocation["getCurrentPosition"]>) => {
      w.__geoCalls += 1;
      original(...args);
    };
  });
  return () => page.evaluate(() => (window as unknown as { __geoCalls: number }).__geoCalls);
}

/**
 * Card meta rows (time · place, price · walk) are one line each, so a walk arriving never adds a
 * line. Returns the rows (of the first 40) that wrapped.
 */
function wrappedMetaRows(page: Page): Promise<string[]> {
  return page.locator("#discover-feed [data-meta-row]").evaluateAll((els) =>
    els
      .slice(0, 40)
      .filter((el) => el.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(el).lineHeight))
      .map((el) => el.textContent ?? ""),
  );
}

/** Every walk in the feed is an estimate label ("≈", estimated style): never plain reason text. */
async function expectWalksOnlyAsEstimates(page: Page) {
  const all = await page.locator("#discover-feed").innerText();
  const inFeed = (all.match(/min walk|around the corner/gi) ?? []).length;
  const labelled = (await walkLabels(page).allInnerTexts()).filter((t) => /min walk/.test(t)).length;
  // The neighbourhood cluster's footer is a walk between its events, not from the origin
  // (cluster.spec.ts checks it renders as an estimate).
  const between = await page.locator('#discover-feed [data-testid="cluster-footer"]').count();
  expect(inFeed - between).toBe(labelled);
}

const minutesOf = (text: string) => Number(/≈\s*(\d+) min walk/.exec(text)?.[1] ?? Number.NaN);

test("Near me without a starting point opens the sheet and doesn't filter", async ({ page }) => {
  const geoCalls = await countGeolocation(page);
  await page.goto("/?h=week");
  await feedReady(page);
  const before = await feedIds(page);

  await chip(page, "Near me").click();
  const dialog = sheet(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("To show walk times from where you are. It stays on your phone.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Use my location" })).toBeVisible();
  await expect(dialog.getByRole("radio").first()).toHaveAccessibleName("Union Station");
  // The pre-prompt is ours: the browser hasn't been asked for a position.
  expect(await geoCalls()).toBe(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(new URL(page.url()).searchParams.get("f")).toBeNull();
  await expect(chip(page, "Near me")).toHaveAttribute("aria-pressed", "false");
  expect(await feedIds(page)).toEqual(before);
  await expect(walkLabels(page)).toHaveCount(0);

  // Keyboard: Space chooses a start point and keeps the sheet open; closing it then applies Near me.
  await chip(page, "Near me").click();
  const union = dialog.getByRole("radio", { name: "Union Station" });
  await union.focus();
  await page.keyboard.press("Space");
  await expect(union).toBeChecked();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(chip(page, "Near me")).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/[?&]f=walk(&|$)/);
});

test("an inert f=walk (no origin) neither filters nor reads as a filter", async ({ page }) => {
  await page.goto("/?h=week&f=walk");
  await feedReady(page);
  await expect(chip(page, "Near me")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("thin-state")).toHaveCount(0);
  const inert = await feedIds(page);
  // On a slow run the first load records impressions (cards visible ≥ 1 s); they lower novelty and
  // legitimately change the second feed. Leave the feed (Saved is empty: no cards, no impressions),
  // then clear the log so both loads rank from the same, empty signal state.
  await page.goto("/saved");
  await clearSignals(page);
  await page.goto("/?h=week");
  await feedReady(page);
  expect(await feedIds(page)).toEqual(inert);
});

test("Start from a neighbourhood: distances appear on cards and nothing in the chrome moves", async ({ page }) => {
  const requests = recordRequests(page);
  await page.goto("/?h=week");
  await feedReady(page);
  await settle(page);
  const header = page.getByTestId("discover-header");
  const featureBlock = page.locator('#discover-feed [data-block="feature"]');
  // The Feature's meta (two one-line rows over the image) is what a walk could grow.
  const featureMeta = featureBlock.locator("[data-meta-row]").first().locator("..");
  const before = { header: await box(header), nav: await box(capsule(page)), featureMeta: (await box(featureMeta)).height };
  await expect(walkLabels(page)).toHaveCount(0);
  expect(await wrappedMetaRows(page)).toEqual([]);

  await openStartingPoint(page);
  const dialog = sheet(page);
  await dialog.getByRole("searchbox", { name: "Find a neighbourhood" }).fill("kensington");
  await expect(dialog.getByRole("radio")).toHaveCount(1);
  await dialog.getByRole("radio", { name: KENSINGTON.name }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByTestId("origin-label")).toHaveText(`from ${KENSINGTON.name}`);
  await expect(walkLabels(page).first()).toBeVisible();
  for (const text of (await walkLabels(page).allInnerTexts()).slice(0, 20)) {
    expect(text).toMatch(/^≈ (\d+ min walk|[\d.]+ km)$/);
  }
  // Estimates use the estimated style; the confidence lives in the text ("≈").
  await expect(walkLabels(page).first().locator("[data-confidence='estimated']")).toHaveCount(1);
  // Cards that carry a reason show the walk as a label too (the Feature always has coordinates).
  await expect(featureBlock.locator("[data-testid='walk-estimate']")).toHaveCount(1);
  await expectWalksOnlyAsEstimates(page);
  expect(await wrappedMetaRows(page)).toEqual([]);
  expect({ header: await box(header), nav: await box(capsule(page)), featureMeta: (await box(featureMeta)).height }).toEqual(before);
  expectNoCoordinates(requests, KENSINGTON.point);

  // The choice is kept on the device: it's there after a reload, without asking again.
  await page.reload();
  await feedReady(page);
  await expect(page.getByTestId("origin-label")).toHaveText(`from ${KENSINGTON.name}`);
  await expect(walkLabels(page).first()).toBeVisible();
});

test("GPS: Near me filters to a walk, Free & nearby follows the data, and no coordinate is sent", async ({ page, context, request }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: CITY_HALL.lat, longitude: CITY_HALL.lng });
  const requests = recordRequests(page);
  const geoCalls = await countGeolocation(page);
  await page.goto("/?h=week");
  await feedReady(page);

  // A double tap takes one reading and applies Near me once (a second onReady would toggle it off).
  await chip(page, "Near me").click();
  await sheet(page).getByRole("button", { name: "Use my location" }).dblclick();
  await expect(sheet(page)).toBeHidden();
  await expect(chip(page, "Near me")).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/[?&]f=walk(&|$)/);
  expect(await geoCalls()).toBe(1);
  await feedOrThin(page);
  await expectWalksOnlyAsEstimates(page);

  // Every walk shown is within the 20-minute default, measured from the coarsened fix.
  const origin = coarsen(CITY_HALL);
  for (const text of await walkLabels(page).allInnerTexts()) expect(minutesOf(text)).toBeLessThanOrEqual(20);

  // Free & nearby: shown when the week holds enough stated-free events within 20 minutes.
  const candidates = await weekCandidates(request);
  const freeNear = candidates.filter((c) => c.price.status === "free" && walkMinutes(origin, c) <= 20);
  const block = page.locator('#discover-feed [data-block="free-nearby"]');
  if (freeNear.length >= 8) await expect(block).toHaveCount(1);
  if (freeNear.length < 3) await expect(block).toHaveCount(0);
  if ((await block.count()) > 0) {
    await expect(block.getByRole("heading", { name: "Free & nearby" })).toBeVisible();
    const rows = block.locator("[data-card-id]");
    expect(await rows.count()).toBeGreaterThanOrEqual(3);
    const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-card-id")));
    const walks: number[] = [];
    for (const id of ids) {
      const c = candidates.find((x) => x.id === id);
      expect(c, "a Free & nearby row is a week candidate").toBeDefined();
      expect(c!.price.status).toBe("free");
      walks.push(walkMinutes(origin, c!));
    }
    for (const w of walks) expect(w).toBeLessThanOrEqual(20);
    expect(walks).toEqual([...walks].sort((a, b) => a - b));
  }

  expectNoCoordinates(requests, CITY_HALL);
});

test("detail: the walk estimate, a destination-only directions link and Show on map", async ({ page, request }) => {
  const event = (await weekCandidates(request))[0]!;
  await page.goto(`/e/${event.id}/${event.slug}?h=week`);
  const section = page.getByTestId("getting-there");
  await expect(section.getByRole("heading", { name: "Getting there" })).toBeVisible();
  const set = section.getByRole("button", { name: "Set where you’re starting from" });
  await expect(set).toBeVisible();
  const heightBefore = (await box(section)).height;

  const directions = section.getByRole("link", { name: /Walking directions/ });
  const href = (await directions.getAttribute("href")) ?? "";
  // Headless Chromium is not an Apple device: Google Maps, the destination only, walking.
  expect(href).toBe(`https://www.google.com/maps/dir/?api=1&destination=${event.lat},${event.lng}&travelmode=walking`);
  expect(new URL(href).searchParams.has("origin")).toBe(false);
  expect(await directions.getAttribute("target")).toBe("_blank");
  const map = section.getByRole("link", { name: "Show on map" });
  expect(await map.getAttribute("href")).toBe(`/map?h=week&e=${event.id}`);

  await set.click();
  await sheet(page).getByRole("radio", { name: "Union Station" }).click();
  await expect(sheet(page)).toBeHidden();
  const walk = page.getByTestId("detail-walk");
  const minutes = walkMinutes(UNION, event);
  const expected = minutes <= 45 ? `≈ ${minutes} min walk` : null;
  if (expected) await expect(walk).toContainText(expected);
  else await expect(walk).toContainText(/≈ [\d.]+ km/);
  await expect(walk.locator("[data-confidence='estimated']")).toContainText("est.");
  await expect(walk).toContainText("from Union Station");
  expect((await box(section)).height).toBe(heightBefore);
  // Still destination only after an origin exists.
  expect(await directions.getAttribute("href")).toBe(href);
});

test("Privacy → Turn off location removes the distances", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: KENSINGTON.point.lat, longitude: KENSINGTON.point.lng });
  await page.goto("/?h=week");
  await feedReady(page);
  await openStartingPoint(page);
  await sheet(page).getByRole("button", { name: "Use my location" }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(walkLabels(page).first()).toBeVisible();

  await page.getByRole("button", { name: "Settings and more" }).click();
  await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /^Privacy/ }).click();
  const privacy = page.getByRole("dialog", { name: "Privacy" });
  const status = privacy.getByTestId("privacy-location-status");
  await expect(status).toContainText("On: walk times are measured from where you are now");
  await expect(privacy.getByText(/Stored on this phone: only whether location is on, and the starting point/)).toBeVisible();
  await privacy.getByRole("button", { name: "Turn off location" }).click();
  await expect(status).toContainText("Off.");
  await expect(privacy.getByRole("button", { name: "Turn off location" })).toBeDisabled();
  await page.keyboard.press("Escape");

  await expect(walkLabels(page)).toHaveCount(0);
  await expect(chip(page, "Near me")).toHaveAttribute("aria-pressed", "false");
});

test("outside Toronto: Browsing Toronto, no distances, Start from offered", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: HAMILTON.lat, longitude: HAMILTON.lng });
  await page.goto("/?h=week");
  await feedReady(page);
  await openStartingPoint(page);
  const dialog = sheet(page);
  const statusBox = dialog.getByTestId("location-status");
  const height = (await box(statusBox)).height;
  await dialog.getByRole("button", { name: "Use my location" }).click();
  await expect(statusBox).toContainText("Browsing Toronto.");
  await expect(dialog.getByRole("heading", { name: "Or start from" })).toBeVisible();
  expect((await box(statusBox)).height).toBe(height); // the status box never resizes
  await page.keyboard.press("Escape");

  await expect(page.getByTestId("origin-label")).toHaveText("Browsing Toronto");
  await expect(walkLabels(page)).toHaveCount(0);
});
