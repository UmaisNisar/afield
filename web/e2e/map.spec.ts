import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { box, capsule, settle, surprise } from "./helpers";

/*
 * Map (M4). Runs in the "map" project (SwiftShader WebGL, see playwright.config.ts) against the
 * fixture database. OpenFreeMap is never contacted: its glyphs get an empty answer, everything
 * else from it is aborted, and the app's style is swapped for a paper-only one with no tiles.
 */

const TEST_STYLE = {
  version: 8,
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#F5EFE6" } }],
};

async function offlineTiles(context: BrowserContext, style: "test" | "real" = "test") {
  await context.route("https://tiles.openfreemap.org/**", (route) =>
    route.request().url().includes("/fonts/")
      ? route.fulfill({ status: 200, contentType: "application/x-protobuf", body: Buffer.alloc(0) })
      : route.abort("internetdisconnected"),
  );
  if (style === "test") {
    await context.route("**/map/style.json", (route) => route.fulfill({ json: TEST_STYLE }));
  }
}

interface Place {
  slug: string;
  id: string;
  title: string;
  lat: number;
  lng: number;
}

/** An event in this week's fixture data, alone at its coordinates (not a stack). */
async function lonePlace(page: Page): Promise<Place> {
  return page.evaluate(async () => {
    const res = await fetch("/api/candidates?h=week");
    const body = (await res.json()) as { candidates: Array<{ id: string; slug: string; title: string; lat: number; lng: number }> };
    const key = (c: { lat: number; lng: number }) => `${c.lat.toFixed(5)},${c.lng.toFixed(5)}`;
    const counts = new Map<string, number>();
    for (const c of body.candidates) counts.set(key(c), (counts.get(key(c)) ?? 0) + 1);
    const lone = body.candidates.find((c) => counts.get(key(c)) === 1);
    if (!lone) throw new Error("no lone event in the fixture");
    return { id: lone.id, slug: lone.slug, title: lone.title, lat: lone.lat, lng: lone.lng };
  });
}

/** Opens the map with its camera centred on `place` at a zoom past clustering (via session state). */
async function openMapAt(page: Page, place: Place, path = "/map?h=week") {
  await page.evaluate(
    ({ lat, lng }) =>
      sessionStorage.setItem("afield.map.v1", JSON.stringify({ camera: { lat, lng, zoom: 17 }, selectedId: null, carousel: [], detent: "peek" })),
    place,
  );
  await page.goto(path);
  await mapReady(page);
}

async function mapReady(page: Page) {
  await settle(page);
  await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready", { timeout: 30_000 });
  await expect(sheet(page).getByRole("heading", { level: 2 })).toHaveText(/^\d+ things? this week$/, { timeout: 20_000 });
}

const sheet = (page: Page) => page.getByTestId("map-sheet");

/** Taps the map's centre (where the camera is) until the marker there is hit-testable. */
async function tapCentre(page: Page) {
  const vp = page.viewportSize() as { width: number; height: number };
  await expect(async () => {
    await page.mouse.click(vp.width / 2, vp.height / 2);
    await expect(sheet(page)).toHaveAttribute("data-detent", "card", { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}

test.beforeEach(async ({ context, page }) => {
  await offlineTiles(context);
  await page.goto("/saved"); // an origin to set session state on, without opening the map yet
});

test("renders markers from the fixture data; a marker tap opens its card", async ({ page }) => {
  const place = await lonePlace(page);
  await openMapAt(page, place);
  await expect(page.getByTestId("map-note")).toHaveCount(0);
  // One Map heading for assistive tech: the static shell under the live screen is hidden.
  await expect(page.getByRole("heading", { level: 1, name: "Map" })).toHaveCount(1);

  await tapCentre(page);
  const card = page.getByTestId("map-carousel").locator(`[data-event-id="${place.id}"]`);
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-selected", "true");
  await expect(card.getByRole("link", { name: place.title })).toBeVisible();

  // Tapping empty map clears the selection and goes back to Peek.
  await page.mouse.click(40, 300);
  await expect(sheet(page)).toHaveAttribute("data-detent", "peek");
});

// M8 S5: axe with the card sheet open (here, not in a11y-sheets.spec.ts: it needs this project's WebGL).
test("axe: the map with an event's card open has no serious or critical violations", async ({ page }) => {
  const place = await lonePlace(page);
  await openMapAt(page, place);
  await tapCentre(page);
  await expect(page.getByTestId("map-carousel").locator(`[data-event-id="${place.id}"]`)).toBeVisible();
  // Contrast is measured on settled pixels: wait for the detent change to finish.
  await expect
    .poll(() => sheet(page).evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length))
    .toBe(0);
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(" ")) }));
  expect(blocking).toEqual([]);
});

test("tab switch keeps ?h= and filters and never re-creates the map", async ({ page }) => {
  await page.goto("/map?h=week&f=free");
  await mapReady(page).catch(async () => {
    // Free can leave few events, but the engine must still be ready.
    await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready");
  });
  await expect(page.getByRole("button", { name: "Free", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("map-canvas").evaluate((el) => {
    (el.querySelector("canvas") as HTMLCanvasElement & { __probe?: number }).__probe = 42;
  });

  await capsule(page).getByRole("link", { name: "Discover" }).click();
  await expect(page).toHaveURL(/\/\?h=week&f=free$/);
  await expect(page.getByRole("tab", { name: "This week", exact: true }).first()).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("map-host")).not.toHaveAttribute("data-active");

  await capsule(page).getByRole("link", { name: "Map" }).click();
  await expect(page).toHaveURL(/\/map\?h=week&f=free$/);
  await expect(page.getByTestId("map-host")).toHaveAttribute("data-active", "true");
  const probe = await page
    .getByTestId("map-canvas")
    .evaluate((el) => (el.querySelector("canvas") as HTMLCanvasElement & { __probe?: number }).__probe);
  expect(probe, "the same canvas element: the map was not rebuilt").toBe(42);
  await expect(page.getByRole("button", { name: "Free", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("marker → Card → detail → back restores selection and detent", async ({ page }) => {
  const place = await lonePlace(page);
  await openMapAt(page, place);
  await tapCentre(page);

  const card = page.getByTestId("map-carousel").locator(`[data-event-id="${place.id}"]`);
  await card.getByRole("link", { name: place.title }).click();
  await expect(page).toHaveURL(new RegExp(`/e/${place.id}/`));
  await expect(page.getByRole("heading", { level: 1, name: place.title })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/map\?h=week$/);
  await expect(sheet(page)).toHaveAttribute("data-detent", "card");
  await expect(card).toHaveAttribute("data-selected", "true");

  // A reload restores it from session state too.
  await page.reload();
  await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready", { timeout: 30_000 });
  await expect(sheet(page)).toHaveAttribute("data-detent", "card");
  await expect(card).toHaveAttribute("data-selected", "true");
});

test("List view opens the viewport list; rows are reachable with announced names", async ({ page }) => {
  await page.goto("/map?h=week");
  await mapReady(page);
  const listView = page.getByRole("button", { name: "List view" });
  await listView.click();
  await expect(sheet(page)).toHaveAttribute("data-detent", "expanded");
  await expect(listView).toHaveAttribute("aria-expanded", "true");
  await expect(sheet(page).getByRole("heading", { level: 2 })).toBeFocused();

  const list = page.getByTestId("map-list");
  const rows = list.getByRole("article");
  await expect(rows.first()).toBeVisible();
  // "title, time, [distance,] neighbourhood": at least a title, a time and a place.
  const name = await rows.first().getByRole("link").getAttribute("aria-label");
  expect(name?.split(", ").length).toBeGreaterThanOrEqual(3);

  // Keyboard: from the List control, Tab reaches the first row's link.
  await listView.focus();
  await page.keyboard.press("Tab");
  await expect(rows.first().getByRole("link")).toBeFocused();

  // Collapsing takes the rows out of the page again (nothing focusable off-screen).
  await page.getByRole("button", { name: "Show the map" }).click();
  await expect(sheet(page)).toHaveAttribute("data-detent", "peek");
  await expect(list.getByRole("article")).toHaveCount(0);
});

test("capsule and map controls don't move when the sheet changes detent; locate rides just above the sheet", async ({ page }) => {
  const place = await lonePlace(page);
  await openMapAt(page, place);
  const controls = page.getByTestId("map-controls");
  const measure = async () => ({
    nav: await box(capsule(page)),
    star: await box(surprise(page)),
    controls: await box(controls),
    search: await box(page.getByRole("button", { name: "Search Toronto…" })),
  });
  // Locate sits bottom right, just above the map credit on the sheet's top edge: it follows the
  // sheet (by design) and never overlaps the sheet, the credit or the capsule.
  const locate = page.getByRole("button", { name: "Show my location" });
  const locateGap = () =>
    page.evaluate(() => {
      const l = document.querySelector<HTMLElement>('[data-testid="map-screen"] button[aria-label="Show my location"]')!.getBoundingClientRect();
      const s = document.querySelector<HTMLElement>('[data-testid="map-sheet"]')!.getBoundingClientRect();
      const n = document.querySelector<HTMLElement>('nav[aria-label="Primary"]')!.getBoundingClientRect();
      const a = document.querySelector<HTMLElement>(".maplibregl-ctrl-attrib")?.getBoundingClientRect();
      return { gap: Math.round(s.top - l.bottom), alignedWithCredit: !a || Math.abs(a.right - l.right) <= 2, clearOfNav: l.bottom < n.top };
    });
  const expectLocateAboveSheet = (label: string) =>
    expect
      .poll(async () => {
        const g = await locateGap();
        return g.gap >= 24 && g.gap <= 48 && g.alignedWithCredit && g.clearOfNav;
      }, { message: label, timeout: 5_000 })
      .toBe(true);
  await expectLocateAboveSheet("at Peek");
  // The sheet itself never resizes at any detent: only its transform moves.
  // Rounded to 0.1 px: a transformed box can read 742.71875 at one detent and 742.71869 at the next.
  const sheetHeight = () => sheet(page).evaluate((el) => Math.round(el.getBoundingClientRect().height * 10) / 10);
  const peek = await measure();
  const heights = new Set([await sheetHeight()]);

  await tapCentre(page);
  await expect(sheet(page)).toHaveAttribute("data-detent", "card");
  expect(await measure(), "at Card").toEqual(peek);
  await expectLocateAboveSheet("at Card");
  heights.add(await sheetHeight());

  await page.getByRole("button", { name: "Show more" }).click();
  await expect(sheet(page)).toHaveAttribute("data-detent", "expanded");
  expect(await measure(), "at Expanded").toEqual(peek);
  await expect(locate, "hidden at Expanded: the list covers the map").toBeHidden();
  heights.add(await sheetHeight());
  expect([...heights], "one sheet height at Peek, Card and Expanded").toHaveLength(1);
});

test("without tiles the map says so quietly and the list still works", async ({ context, page }) => {
  await context.unroute("**/map/style.json"); // the real style: its tile source is unreachable
  await page.goto("/map?h=week");
  await settle(page);
  await expect(page.getByTestId("map-note")).toHaveText("Map tiles need a connection", { timeout: 30_000 });
  await page.getByRole("button", { name: "List view" }).click();
  await expect(page.getByTestId("map-list").getByRole("article").first()).toBeVisible();
});

test("Saved → Show on map shows upcoming saves, with a chip to leave", async ({ page }) => {
  const place = await lonePlace(page);
  await openMapAt(page, place);
  await tapCentre(page);
  const card = page.getByTestId("map-carousel").locator(`[data-event-id="${place.id}"]`);
  await card.getByRole("button", { name: `Save ${place.title}` }).click();
  await expect(card.getByRole("button", { name: `Save ${place.title}` })).toHaveAttribute("aria-pressed", "true");

  await capsule(page).getByRole("link", { name: "Saved" }).click();
  await page.getByRole("link", { name: "Show on map" }).click();
  await expect(page).toHaveURL(/\/map\?h=week&saved=1$/);
  await expect(sheet(page).getByRole("heading", { level: 2 })).toHaveText(/^1 saved event in view$/, { timeout: 20_000 });

  await page.getByRole("button", { name: "Showing saved events. Show all events" }).click();
  await expect(page).toHaveURL(/\/map\?h=week$/);
  await expect(sheet(page).getByRole("heading", { level: 2 })).toHaveText(/things? this week$/);
});

test("?e= is consumed, and a second Show on map for the same event focuses it again", async ({ page }) => {
  const place = await lonePlace(page);
  await page.goto(`/e/${place.id}/${place.slug}?h=week`);
  const card = page.getByTestId("map-carousel").locator(`[data-event-id="${place.id}"]`);

  for (const round of [1, 2]) {
    await page.getByRole("link", { name: "Show on map" }).click();
    await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready", { timeout: 30_000 });
    await expect(sheet(page), `round ${round}`).toHaveAttribute("data-detent", "card", { timeout: 20_000 });
    await expect(card).toHaveAttribute("data-selected", "true");
    await expect(page, `round ${round}: e= consumed`).toHaveURL(/\/map\?h=week$/);
    // Deselect, then back to the detail page (client-side: the map stays mounted).
    await page.mouse.click(40, 300);
    await expect(sheet(page)).toHaveAttribute("data-detent", "peek");
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/e/${place.id}/`));
  }
});

test("map search plots results, and a search made on Discover shows on return", async ({ page }) => {
  const place = await lonePlace(page);
  const word = place.title.split(/[^\p{L}\p{N}]+/u).find((w) => w.length >= 4) ?? place.title.slice(0, 4);
  await page.goto("/map?h=week");
  await mapReady(page);

  await page.getByRole("button", { name: "Search Toronto…" }).click();
  const field = page.getByLabel("Search events on the map");
  await field.fill(word);
  await expect(page).toHaveURL(/[?&]q=/);
  await expect(sheet(page).getByRole("heading", { level: 2 })).toHaveText(/^[1-9]\d* results? for “/, { timeout: 20_000 });
  await page.getByRole("button", { name: "Close search" }).click();
  await expect(page).not.toHaveURL(/[?&]q=/);

  // Search on Discover, then the Map tab: the (still mounted) map shows that search.
  await capsule(page).getByRole("link", { name: "Discover" }).click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByLabel("Search events", { exact: true }).fill("library");
  await expect(page).toHaveURL(/[?&]q=library/);
  await capsule(page).getByRole("link", { name: "Map" }).click();
  await expect(page).toHaveURL(/\/map\?.*q=library/);
  await expect(field).toHaveValue("library");
  await expect(sheet(page).getByRole("heading", { level: 2 })).toHaveText(/results? for “library”/, { timeout: 20_000 });
});

test.describe("without the map's code", () => {
  test.use({ serviceWorkers: "block" });

  /** Scripts the app already loaded stay reachable; anything new (the lazy map code) fails. */
  async function blockNewChunks(page: Page, context: BrowserContext, how: "offline" | "gone") {
    await page.goto("/");
    await settle(page);
    const loaded = new Set(
      await page.evaluate(() => performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.endsWith(".js"))),
    );
    const block = (route: import("@playwright/test").Route) =>
      loaded.has(route.request().url())
        ? route.continue()
        : how === "offline"
          ? route.abort("internetdisconnected")
          : route.fulfill({ status: 404, body: "" }); // a deploy replaced the build
    await context.route("**/_next/static/chunks/*.js", block);
    return () => context.unroute("**/_next/static/chunks/*.js", block);
  }

  test("offline: Map says it needs a connection, keeps the app, and loads once back online", async ({ page, context }) => {
    const unblock = await blockNewChunks(page, context, "offline");
    // The browser's own offline flag (a real offline switch would also stop Next's client navigation).
    await page.evaluate(() => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false }));
    await capsule(page).getByRole("link", { name: "Map" }).click();
    await expect(page.getByTestId("map-offline")).toContainText("Map needs a connection");
    await expect(capsule(page)).toBeVisible();
    await expect(surprise(page)).toBeVisible();

    await unblock();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
      window.dispatchEvent(new Event("online"));
    });
    await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready", { timeout: 30_000 });
    await expect(page.getByTestId("map-offline")).toHaveCount(0);
  });

  test("online but the code is gone (an older page after a deploy): it says so and Reload loads the map", async ({ page, context }) => {
    const unblock = await blockNewChunks(page, context, "gone");
    await capsule(page).getByRole("link", { name: "Map" }).click();
    const note = page.getByTestId("map-offline");
    await expect(note).toContainText("Map couldn’t load");
    await expect(note).not.toContainText("connection"); // online: no false "needs a connection"
    await expect(capsule(page)).toBeVisible();

    await unblock(); // the reload gets the current build
    await note.getByRole("button", { name: "Reload" }).click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready", { timeout: 30_000 });
    await expect(page.getByTestId("map-offline")).toHaveCount(0);
  });
});
test("a filter turned off on Discover is off when you come back to Map", async ({ page }) => {
  await page.goto("/map?h=week");
  await mapReady(page);
  const free = page.getByTestId("map-controls").getByRole("button", { name: "Free", exact: true });
  await free.click();
  await expect(page).toHaveURL(/\/map\?h=week&f=free$/);
  await expect(free).toHaveAttribute("aria-pressed", "true");

  await capsule(page).getByRole("link", { name: "Discover" }).click();
  const discoverFree = page.locator("main").getByRole("button", { name: "Free", exact: true }).first();
  await expect(discoverFree).toHaveAttribute("aria-pressed", "true");
  await discoverFree.click();
  await expect(page).toHaveURL(/\/\?h=week$/);

  await capsule(page).getByRole("link", { name: "Map" }).click();
  await expect(page).toHaveURL(/\/map\?h=week$/);
  await expect(free).toHaveAttribute("aria-pressed", "false");
  await expect(page).toHaveURL(/\/map\?h=week$/); // and nothing writes the old filter back
});

test("the saved map view never holds the GPS fix, and turning location off clears it", async ({ page, context }) => {
  const SCARBOROUGH = { lat: 43.7764, lng: -79.2318 }; // inside Toronto, far from the start camera
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: SCARBOROUGH.lat, longitude: SCARBOROUGH.lng });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const place = await lonePlace(page);
  await page.evaluate(
    ({ lat, lng }) =>
      sessionStorage.setItem("afield.map.v1", JSON.stringify({ camera: { lat, lng, zoom: 12 }, selectedId: null, carousel: [], detent: "peek" })),
    place,
  );
  await page.goto("/map?h=week");
  await mapReady(page);
  const stored = () =>
    page.evaluate(() => (JSON.parse(sessionStorage.getItem("afield.map.v1") ?? "{}") as { camera?: { lat: number; lng: number } | null }).camera ?? null);
  const near = (c: { lat: number; lng: number } | null) => !!c && Math.abs(c.lat - SCARBOROUGH.lat) < 0.03 && Math.abs(c.lng - SCARBOROUGH.lng) < 0.03;
  const heading = sheet(page).getByRole("heading", { level: 2 });
  const before = await heading.textContent();

  // Locate: the camera jumps to the fix. The viewport list updates after that move ends, so once
  // the count changes the move has been handled, and the stored camera must not be the fix.
  await page.getByRole("button", { name: "Show my location" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Use my location" }).click();
  await expect(heading).not.toHaveText(before ?? "", { timeout: 20_000 });
  expect(near(await stored())).toBe(false);

  // The person pans: from now on the view is theirs and is kept.
  const vp = page.viewportSize() as { width: number; height: number };
  await page.mouse.move(vp.width / 2, vp.height / 3);
  await page.mouse.down();
  await page.mouse.move(vp.width / 2 + 30, vp.height / 3 + 20, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => near(await stored()), { timeout: 10_000 }).toBe(true);

  // Turning location off (Discover → ⋯ → Privacy, client-side so the map stays mounted) clears it.
  await capsule(page).getByRole("link", { name: "Discover" }).click();
  await page.getByRole("button", { name: "Settings and more" }).click();
  await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /privacy/i }).click();
  await page.getByRole("dialog", { name: "Privacy" }).getByRole("button", { name: "Turn off location" }).click();
  await expect.poll(stored, { timeout: 10_000 }).toBeNull();
});

/** The carousel card that is selected, and whether it sits inside the carousel's visible width. */
async function selectedInView(page: Page) {
  return page.getByTestId("map-carousel").evaluate((list) => {
    const card = list.querySelector<HTMLElement>('[data-selected="true"]');
    if (!card) return { id: null, index: -1, inView: false };
    const items = [...list.querySelectorAll<HTMLElement>("[data-carousel-id]")];
    const li = card.closest<HTMLElement>("[data-carousel-id]")!;
    const l = list.getBoundingClientRect();
    const c = li.getBoundingClientRect();
    return { id: li.dataset.carouselId ?? null, index: items.indexOf(li), inView: c.left >= l.left - 2 && c.right <= l.right + 2 };
  });
}

test("a card picked further along the strip is still the selected, visible card after detail → back and after a reload", async ({ page }) => {
  const place = await lonePlace(page);
  await page.evaluate(
    ({ lat, lng }) =>
      sessionStorage.setItem("afield.map.v1", JSON.stringify({ camera: { lat, lng, zoom: 13 }, selectedId: null, carousel: [], detent: "peek" })),
    place,
  );
  await page.goto("/map?h=week");
  await mapReady(page);
  await tapCentre(page);

  // Swipe the strip to its last card: the swipe selects it.
  const strip = page.getByTestId("map-carousel");
  const count = await strip.locator("[data-carousel-id]").count();
  expect(count, "enough events in view for a strip of several cards").toBeGreaterThanOrEqual(3);
  await strip.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
  await expect.poll(async () => (await selectedInView(page)).index, { timeout: 10_000 }).toBe(count - 1);
  const picked = await selectedInView(page);
  expect(picked.inView).toBe(true);

  const card = strip.locator(`[data-event-id="${picked.id}"]`);
  await card.getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`/e/${picked.id}/`));

  await page.goBack();
  await expect(page).toHaveURL(/\/map\?h=week$/);
  await expect(sheet(page)).toHaveAttribute("data-detent", "card");
  await expect.poll(() => selectedInView(page), { timeout: 10_000 }).toEqual(picked);

  await page.reload();
  await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready", { timeout: 30_000 });
  await expect(sheet(page)).toHaveAttribute("data-detent", "card", { timeout: 20_000 });
  await expect.poll(() => selectedInView(page), { timeout: 10_000 }).toEqual(picked);
});

test("an event pinned by Show on map is shown only while selected in its own view, never counted, and doesn't come back", async ({ page }) => {
  // An event this month that isn't on today's map: Show on map from a Today context pins it.
  const pin = await page.evaluate(async () => {
    const get = async (h: string) =>
      ((await (await fetch(`/api/candidates?h=${h}`)).json()) as { candidates: Array<{ id: string; slug: string; title: string; lat: number; lng: number }> }).candidates;
    const today = new Set((await get("today")).map((c) => c.id));
    const month = await get("month");
    const key = (c: { lat: number; lng: number }) => `${c.lat.toFixed(5)},${c.lng.toFixed(5)}`;
    const counts = new Map<string, number>();
    for (const c of month) counts.set(key(c), (counts.get(key(c)) ?? 0) + 1);
    const hit = month.find((c) => !today.has(c.id) && counts.get(key(c)) === 1);
    if (!hit) throw new Error("no month-only lone event in the fixture");
    return hit;
  });
  const pinnedCard = page.getByTestId("map-carousel").locator(`[data-event-id="${pin.id}"]`);
  const pinnedRow = page.getByTestId("map-list").locator(`[data-event-id="${pin.id}"]`);
  const freeChip = page.getByRole("button", { name: "Free", exact: true });

  await page.goto(`/e/${pin.id}/${pin.slug}`);
  await page.getByRole("link", { name: "Show on map" }).click();
  await expect(page.getByTestId("map-canvas")).toHaveAttribute("data-engine", "ready", { timeout: 30_000 });
  await expect(sheet(page)).toHaveAttribute("data-detent", "card", { timeout: 20_000 });
  await expect(pinnedCard).toHaveAttribute("data-selected", "true");
  await expect(page).toHaveURL(/\/map$/); // e= consumed; Today is the default horizon
  // Still pinned after the URL is cleaned up.
  await expect(sheet(page)).toHaveAttribute("data-detent", "card");
  await expect(pinnedCard).toHaveAttribute("data-selected", "true");

  // Shown, not counted: once the list's view has settled on it, the list of today's events in
  // view doesn't include it.
  await expect
    .poll(
      async () => {
        const raw = await page.getByTestId("map-canvas").getAttribute("data-bounds");
        const [w = NaN, s = NaN, e = NaN, n = NaN] = (raw ?? "").split(",").map(Number);
        return pin.lng >= w && pin.lng <= e && pin.lat >= s && pin.lat <= n;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  // (At Card the handle is the way up; screen readers get it as "Show more".)
  await sheet(page).getByRole("button", { name: "Show more" }).click();
  await expect(sheet(page)).toHaveAttribute("data-detent", "expanded");
  const countHeading = sheet(page).getByRole("heading", { level: 2 });
  await expect(countHeading).toHaveText(/^\d+ things? today$/, { timeout: 20_000 });
  const counted = Number.parseInt((await countHeading.textContent()) ?? "", 10);
  const rows = page.getByTestId("map-list").getByRole("article");
  if (counted === 0) await expect(page.getByTestId("map-list")).toContainText("Nothing in this part of the map");
  else await expect(rows.first()).toBeVisible();
  await expect(pinnedRow).toHaveCount(0);
  // The count is the rows of today's events in view (one page at most); the pin adds nothing.
  expect(await rows.count()).toBeLessThanOrEqual(counted);

  // A filter change: the pin leaves the map, the strip and the selection.
  await freeChip.click();
  await expect(page).toHaveURL(/[?&]f=free/);
  await expect(pinnedCard).toHaveCount(0);
  await expect(pinnedRow).toHaveCount(0);
  // Back to the view it was pinned in: it doesn't come back by itself.
  await freeChip.click();
  await expect(page).not.toHaveURL(/f=free/);
  await expect(freeChip).toHaveAttribute("aria-pressed", "false");
  await expect(sheet(page)).not.toHaveAttribute("data-detent", "card");
  await expect(pinnedCard).toHaveCount(0);
  await expect(pinnedRow).toHaveCount(0);
});
