import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Candidate, CandidatesResponse, Category, SignalEvent } from "../src/lib/contracts";
import { settle } from "./helpers";

/*
 * M6: the ✦ sheet, the directions signal and "Why am I seeing this".
 *
 * TEST-ONLY DATA (as in cluster.spec.ts). Which real events qualify for a Surprise slot depends on
 * the hour the suite runs (Close by wants a start within 4 h; after 22:00 only nightlife counts), so
 * the Week payload is served with twelve labelled events added: central, starting in an hour,
 * quality and uniqueness 0.95, six of them nightlife. Every slot rule then has more than one set of
 * picks at any hour, and real events may still win. Nothing in production code or the database
 * changes. The sheet is opened from Saved, which embeds no listing, so Week comes through the route.
 */

// No origin in these tests: the first slot's rule is "central", so it says "Downtown", never "Close by".
const SLOTS = ["Downtown", "Something different", "Worth the trip"];
const FAMILIES: Category[] = ["arts-exhibitions", "outdoors-active", "stage-screen", "food-markets", "community-culture", "family"];

function testEvents(body: CandidatesResponse): Candidate[] {
  const base = body.candidates[0]!;
  const start = Math.ceil((Date.now() + 60 * 60_000) / 1_800_000) * 1_800_000;
  const slot = { start: new Date(start).toISOString(), end: new Date(start + 2 * 3_600_000).toISOString(), allDay: false };
  const categories: Category[] = [...Array<Category>(6).fill("music-nightlife"), ...FAMILIES];
  return categories.map((category, i) => ({
    ...base,
    id: `e2e-surprise-${i + 1}`,
    slug: `e2e-surprise-${i + 1}`,
    title: `E2E surprise event ${i + 1}`,
    category,
    subcategories: [],
    kind: "single",
    slots: [slot],
    slotCount: 1,
    finalEnd: slot.end,
    // Around Union Station, inside the 3 km "central" circle used without an origin.
    lat: 43.6453 + i * 0.0008,
    lng: -79.3806,
    venue: `E2E surprise venue ${i + 1}`,
    neighbourhood: "Yonge-Bay Corridor",
    sources: ["toronto-open-data-events"],
    price: i % 2 === 0 ? { status: "free", min: null, max: null, currency: null } : { status: "paid", min: 20, max: 20, currency: "CAD" },
    quality: 0.95,
    uniqueness: 0.95,
    duplicateGroup: null,
    image: null,
  }));
}

/** Serves Week with the test events; `gate` (if given) holds the response back until it resolves. */
async function serveWeek(page: Page, gate?: Promise<void>): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/candidates" && url.searchParams.get("h") === "week",
    async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as CandidatesResponse;
      await gate;
      await route.fulfill({ response: res, json: { ...body, candidates: [...body.candidates, ...testEvents(body)] } });
    },
  );
}

// The service worker would answer /api/candidates itself, out of page.route's reach.
test.use({ serviceWorkers: "block" });

async function openSurprise(page: Page): Promise<Locator> {
  await page.goto("/saved");
  await settle(page); // the ✦ button only works once hydrated
  await page.getByRole("button", { name: "Surprise me" }).click();
  const sheet = page.getByRole("dialog", { name: "Surprise me" });
  await expect(sheet).toBeVisible();
  await stillAnimating(sheet, 0); // the sheet's own slide-up
  return sheet;
}

/** Waits until nothing in `el` animates (the sheet's slide, the card deal). */
async function stillAnimating(el: Locator, expected: number) {
  await expect
    .poll(() => el.evaluate((node) => node.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length))
    .toBe(expected);
}

/** Layout boxes of the three slots (offsets: unaffected by the sheet's internal scroll). */
const slotBoxes = (list: Locator) =>
  list.locator(":scope > li").evaluateAll((els) =>
    els.map((el) => {
      const li = el as HTMLElement;
      return [li.offsetLeft, li.offsetTop, li.offsetWidth, li.offsetHeight];
    }),
  );

const dealtIds = (sheet: Locator) =>
  sheet.locator("[data-testid=surprise-cards] article[data-event-id]").evaluateAll((els) => els.map((el) => el.getAttribute("data-event-id") ?? ""));

/** Every signal on the device, oldest first (IndexedDB "afield" → "signals"). */
function readSignals(page: Page): Promise<SignalEvent[]> {
  return page.evaluate(
    () =>
      new Promise<SignalEvent[]>((resolve) => {
        const open = indexedDB.open("afield");
        open.onerror = () => resolve([]);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("signals")) return resolve([]);
          const all = db.transaction("signals").objectStore("signals").getAll();
          all.onsuccess = () => resolve(all.result as SignalEvent[]);
          all.onerror = () => resolve([]);
        };
      }),
  );
}

test("✦ deals three labelled slots in fixed boxes; Shuffle never repeats; impressions carry the bucket", async ({ page }) => {
  let release!: () => void;
  await serveWeek(page, new Promise<void>((r) => (release = r)));
  const sheet = await openSurprise(page);

  // Loading: a skeleton in the cards' own boxes, no spinner.
  const skeleton = sheet.getByTestId("surprise-skeleton");
  await expect(skeleton).toBeVisible();
  const skeletonBoxes = await slotBoxes(skeleton.locator("ol"));
  expect(skeletonBoxes).toHaveLength(3);
  await expect(sheet.getByRole("button", { name: "Shuffle" })).toBeDisabled();
  release();

  const cards = sheet.getByTestId("surprise-cards");
  await expect(cards).toBeVisible();
  await expect(skeleton).toHaveCount(0);
  // The deal: transform + opacity, at most 300 ms in all.
  const timing = await cards.locator(":scope > li").evaluateAll((els) =>
    els.map((el) => {
      const s = getComputedStyle(el);
      return { name: s.animationName, total: (parseFloat(s.animationDuration) + parseFloat(s.animationDelay)) * 1000 };
    }),
  );
  for (const t of timing) {
    expect(t.name).toMatch(/deal/);
    expect(t.total).toBeLessThanOrEqual(300);
  }
  await stillAnimating(sheet, 0);

  // Three slots, labelled, in visual = reading order, in the skeleton's boxes.
  await expect(cards.getByRole("heading", { level: 3 })).toHaveText(SLOTS);
  const boxes = await slotBoxes(cards);
  expect(boxes).toEqual(skeletonBoxes);
  const first = await dealtIds(sheet);
  expect(first.length).toBeGreaterThan(0);
  // On a 390 × 844 iPhone the three cards, the status line and Shuffle fit without scrolling.
  expect(await sheet.locator(":scope > div").last().evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);

  // Every interactive element in a card is at least 44 × 44.
  for (const el of await cards.locator("button").all()) {
    const b = await el.boundingBox();
    expect(b!.width).toBeGreaterThanOrEqual(44);
    expect(b!.height).toBeGreaterThanOrEqual(44);
  }
  const results = await new AxeBuilder({ page }).include('dialog[open]').analyze();
  expect(results.violations).toEqual([]);

  // Impressions for the dealt cards (≥ 50 % visible for ≥ 1 s), each with the bucket shown.
  await expect
    .poll(async () => (await readSignals(page)).filter((s) => s.type === "impression" && first.includes(s.eventId ?? "")).length, { timeout: 10_000 })
    .toBe(first.length);
  for (const s of (await readSignals(page)).filter((x) => x.type === "impression" && first.includes(x.eventId ?? ""))) {
    expect(["familiar", "adjacent", "wildcard", "quality"]).toContain(s.bucket);
    expect(Array.isArray(s.subcategories)).toBe(true);
  }

  // Shuffle: a new set, nothing repeated, and not a pixel moved.
  const seen = new Set(first);
  for (let round = 0; round < 2; round++) {
    const before = await cards.getAttribute("data-deal-id");
    await sheet.getByRole("button", { name: "Shuffle" }).click();
    await expect(sheet.getByTestId("surprise-cards")).not.toHaveAttribute("data-deal-id", before ?? "");
    await stillAnimating(sheet, 0);
    const next = await dealtIds(sheet);
    expect(next.length).toBeGreaterThan(0);
    for (const id of next) expect(seen.has(id), `${id} was already shown`).toBe(false);
    for (const id of next) seen.add(id);
    expect(await slotBoxes(sheet.getByTestId("surprise-cards"))).toEqual(boxes);
  }

  // A card opens its event and closes the sheet.
  const link = sheet.locator("[data-testid=surprise-cards] article[data-event-id] a").first();
  const href = await link.getAttribute("href");
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  await expect(page.getByRole("dialog", { name: "Surprise me" })).toBeHidden();
});

test("✦ under Reduce Motion: the cards fade in, with no movement", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await serveWeek(page);
  const sheet = await openSurprise(page);
  const cards = sheet.getByTestId("surprise-cards");
  await expect(cards).toBeVisible();
  const styles = await cards.locator(":scope > li").evaluateAll((els) =>
    els.map((el) => {
      const s = getComputedStyle(el);
      return { name: s.animationName, delay: s.animationDelay };
    }),
  );
  expect(styles).toHaveLength(3);
  for (const s of styles) {
    expect(s.name).toMatch(/fade/);
    expect(s.name).not.toMatch(/deal/);
    expect(s.delay).toBe("0s");
  }
  // The fade's keyframes animate opacity only.
  const props = await cards.evaluate((el) =>
    el.getAnimations({ subtree: true }).flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k))),
  );
  expect(props.filter((p) => !["offset", "easing", "composite", "computedOffset", "opacity"].includes(p))).toEqual([]);
});

test("with a starting point the first slot is 'Close by'", async ({ page }) => {
  await serveWeek(page);
  await page.goto("/saved");
  await settle(page);
  // Union Station as the chosen starting point, as the location sheet would store it.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("afield");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("settings", "readwrite");
          tx.objectStore("settings").put("union", "location.startFrom");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  const sheet = await openSurprise(page); // reloads /saved, which reads the starting point
  const cards = sheet.getByTestId("surprise-cards");
  await expect(cards.getByRole("heading", { level: 3 })).toHaveText(["Close by", "Something different", "Worth the trip"]);
});

test("directions: one signal per page view, with the event's fields", async ({ page, request }) => {
  const res = await request.get("/api/candidates?h=month");
  const { candidates } = (await res.json()) as CandidatesResponse;
  const event = candidates.find((c) => c.lat !== null && c.lng !== null);
  expect(event, "the fixture should hold a placed event").toBeDefined();
  const e = event!;
  // The maps apps are never reached: the new tab gets an empty page.
  await page.context().route(/^https:\/\/(maps\.apple\.com|www\.google\.com\/maps)/, (route) => route.fulfill({ status: 200, body: "" }));

  await page.goto(`/e/${e.id}/${e.slug}`);
  await settle(page); // onClick is attached only after hydration
  // Walking, transit, walking again: one directions signal, not three.
  for (const name of [/Walking directions/, /Transit directions/, /Walking directions/]) {
    const popup = page.waitForEvent("popup");
    await page.getByTestId("getting-there").getByRole("link", { name }).click();
    await (await popup).close();
  }
  // Signals are written in order: once a save made after the taps is on the device, any further
  // directions signal from them would be too.
  await page.getByRole("button", { name: `Save ${e.title}` }).click();
  await expect.poll(async () => (await readSignals(page)).some((s) => s.type === "save" && s.eventId === e.id)).toBe(true);
  expect((await readSignals(page)).filter((s) => s.type === "directions")).toHaveLength(1);
  const directions = (await readSignals(page)).find((s) => s.type === "directions")!;
  expect(directions).toMatchObject({ eventId: e.id, category: e.category, venue: e.venue, neighbourhood: e.neighbourhood });
  expect(Array.isArray(directions.subcategories)).toBe(true);
  expect(directions).toHaveProperty("priceBand");
  expect(directions).toHaveProperty("timeBucket");
  // The detail page wasn't ranked: no bucket is guessed.
  expect(directions).not.toHaveProperty("bucket");
});

/** Discover's ⋯ → Privacy. */
async function openPrivacy(page: Page): Promise<Locator> {
  await page.goto("/");
  await settle(page);
  await page.getByRole("button", { name: /settings|more|privacy/i }).first().click();
  await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /privacy/i }).click();
  const sheet = page.getByRole("dialog", { name: "Privacy" });
  await expect(sheet).toBeVisible();
  return sheet;
}

test("Why am I seeing this: says 'saving' only once something is saved", async ({ page, request }) => {
  const res = await request.get("/api/candidates?h=month");
  const { candidates } = (await res.json()) as CandidatesResponse;
  const music = candidates.find((c) => c.category === "music-nightlife");
  expect(music, "the fixture should hold a music & nightlife event").toBeDefined();

  // Twelve links followed to music events (evidence 14.4, past the c ≥ 0.5 bar): written straight
  // into the device's log, as the app would have recorded them.
  await page.goto("/");
  await settle(page);
  await page.evaluate(
    (rows) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("afield");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("signals", "readwrite");
          for (const row of rows) tx.objectStore("signals").add(row);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    Array.from({ length: 12 }, (_, i) => ({
      type: "link_out",
      at: Date.now() - (i + 1) * 60_000,
      eventId: `e2e-why-${i}`,
      category: "music-nightlife",
      venue: `E2E venue ${i}`,
      subcategories: ["music"],
      priceBand: "free",
      timeBucket: "weekend-evening",
      neighbourhood: "Kensington-Chinatown",
    })),
  );

  let sheet = await openPrivacy(page);
  const why = sheet.getByTestId("privacy-why");
  await expect(why).toHaveText(
    /^From what you’ve saved, opened or tapped in Afield, your feed leans towards music & nightlife events and free things around Kensington-Chinatown, mostly on weekend evenings\./,
  );
  await expect(why).not.toContainText("saving");

  // A real save from the event page: now the family is backed by a save.
  await page.goto(`/e/${music!.id}/${music!.slug}`);
  await settle(page);
  const heart = page.getByRole("button", { name: `Save ${music!.title}` });
  await heart.click();
  await expect(heart).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await readSignals(page)).some((s) => s.type === "save" && s.eventId === music!.id)).toBe(true);

  sheet = await openPrivacy(page);
  await expect(sheet.getByTestId("privacy-why")).toHaveText(/^You’ve been saving music & nightlife events/);
});
