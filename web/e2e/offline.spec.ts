import { expect, test } from "@playwright/test";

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
