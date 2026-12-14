import { expect, test } from "@playwright/test";
import { settle } from "./helpers";

const PAPER = "rgb(245, 239, 230)";

// Needs the production server (the SW registers only in production builds).
test("offline: precached screens work with their CSS and JS; others fall back to /offline", async ({ page, context }) => {
  await page.goto("/");
  // Wait on the real condition: an active service worker controlling this page.
  await page.waitForFunction(() => navigator.serviceWorker?.controller?.state === "activated", undefined, {
    timeout: 30_000,
  });

  // Every static asset the precached pages reference is in the cache. (Checked directly because
  // the browser's HTTP cache could otherwise mask a precache that missed them.)
  const missing = await page.evaluate(async () => {
    const urls = new Set<string>();
    for (const path of ["/", "/map", "/saved", "/offline"]) {
      const html = await (await fetch(path)).text();
      for (const m of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+)"/g)) urls.add(m[1] as string);
    }
    const names = await caches.keys();
    const stat = names.find((n) => n.startsWith("afield-static-"));
    if (!stat) return ["<no static cache>"];
    const cache = await caches.open(stat);
    const absent: string[] = [];
    for (const u of urls) if (!(await cache.match(u))) absent.push(u);
    return urls.size === 0 ? ["<no assets found>"] : absent;
  });
  expect(missing).toEqual([]);

  await context.setOffline(true);
  try {
    // A precached screen, never reloaded online: its stylesheet applies and its JS runs.
    await page.goto("/?h=week");
    await expect(page.locator("body")).toHaveCSS("background-color", PAPER);
    await page.getByRole("tab", { name: "This month", exact: true }).click();
    await expect(page.getByRole("tab", { name: "This month", exact: true })).toHaveAttribute("aria-selected", "true");

    // A client-side tab switch offline lands on the precached Saved screen.
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Saved" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Saved" })).toBeVisible();

    // Never cached: the offline fallback, styled.
    await page.goto("/design");
    await expect(page.getByRole("heading", { name: "You’re offline" })).toBeVisible();
    await expect(page.locator("body")).toHaveCSS("background-color", PAPER);
  } finally {
    await context.setOffline(false);
  }
});

// M8 S6: the sheets are lazy chunks (components/lazySheet.tsx). The service worker precaches the
// chunks the pages' scripts load directly, so each sheet opens offline on its very first open.
test("offline: every lazy sheet opens on its first open, from the service worker's precache", async ({ page, context }) => {
  // Install the worker from a page that runs no app code: the app itself would load the sheets
  // when idle (through the worker, which caches them too) and hide a precache that missed them.
  await page.goto("/api/health");
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register("/sw.js?v=e2e-lazy", { scope: "/" });
    await navigator.serviceWorker.ready;
    if (registration.active?.state !== "activated") {
      await new Promise((resolve) => registration.active?.addEventListener("statechange", resolve));
    }
  });

  // Same rule as the worker: chunks named in the scripts the precached pages reference.
  const precache = await page.evaluate(async () => {
    const stat = (await caches.keys()).find((n) => n.startsWith("afield-static-"));
    if (!stat) return null;
    const cache = await caches.open(stat);
    const scripts = new Set<string>();
    for (const path of ["/", "/map", "/saved", "/privacy", "/offline"]) {
      const html = await (await fetch(path)).text();
      for (const m of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+\.js)"/g)) scripts.add(m[1] as string);
    }
    const lazy = new Set<string>();
    for (const path of scripts) {
      const body = (await (await cache.match(path))?.text()) ?? "";
      for (const m of body.matchAll(/"(static\/chunks\/[\w.-]+\.(?:js|css))"/g)) lazy.add(`/_next/${m[1]}`);
    }
    const missing: string[] = [];
    for (const url of lazy) if (!scripts.has(url) && !(await cache.match(url))) missing.push(url);
    let largest = 0;
    for (const request of await cache.keys()) largest = Math.max(largest, (await (await cache.match(request))!.text()).length);
    return { lazy: lazy.size, missing, largest };
  });
  expect(precache, "static cache").not.toBeNull();
  expect(precache!.lazy).toBeGreaterThan(0);
  expect(precache!.missing).toEqual([]);
  // MapLibre (~1 MB raw) is loaded by the Map screen's chunk, one level further: never precached.
  expect(precache!.largest).toBeLessThan(600_000);

  // Nothing may come from the HTTP cache: only the service worker's caches serve this offline.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.clearBrowserCache");
  await context.setOffline(true);
  try {
    await page.goto("/?h=week");
    await settle(page);

    await page.getByRole("button", { name: "Settings and more" }).click();
    const more = page.getByRole("dialog", { name: "More" });
    await expect(more).toBeVisible();
    await more.getByRole("button", { name: /^Privacy/ }).click();
    await expect(page.getByRole("dialog", { name: "Privacy" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Privacy" })).toBeHidden();

    await page.getByRole("button", { name: "Settings and more" }).click();
    await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /^Starting point/ }).click();
    await expect(page.getByRole("dialog", { name: "Starting point" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByTestId("more-filters").click();
    await expect(page.getByRole("dialog", { name: "Filters" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Surprise me" }).click();
    await expect(page.getByRole("dialog", { name: "Surprise me" })).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});
