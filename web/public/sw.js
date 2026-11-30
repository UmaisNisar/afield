/* global self, caches, fetch, URL, Response, setTimeout */
/*
 * Afield service worker (hand-written, no build step).
 * - Install: precache the HTML of the top-level screens and /offline, plus every static asset
 *   their HTML references. Client-side tab switches never hit the SW as navigations, so this is
 *   what makes Discover, Map and Saved open offline.
 * - Navigations: network first with a 3 s timeout. On timeout, a cached copy if there is one (the
 *   network response still refreshes the cache in the background); on failure, the cached page,
 *   then /offline.
 * - /_next/static/*: cache first (file names are content-hashed, so they never go stale).
 * - Cache writes never fail a request: they run in waitUntil after the response is handed back.
 * - Cache names carry the build id from the registration URL (/sw.js?v=<build>), and activate
 *   deletes every older Afield cache.
 */
const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const PAGES = `afield-pages-${VERSION}`;
const STATIC = `afield-static-${VERSION}`;
const OFFLINE_URL = "/offline";
const PRECACHE_PAGES = ["/", "/map", "/saved", OFFLINE_URL];
const NAVIGATION_TIMEOUT_MS = 3000;
const MAX_PAGES = 30;
const ASSET_PATTERN = /(?:src|href)="(\/_next\/static\/[^"?#]+)"/g;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const pages = await caches.open(PAGES);
      const assets = new Set();
      for (const path of PRECACHE_PAGES) {
        const response = await fetch(path, { cache: "reload" });
        if (!response.ok) throw new Error(`${path} returned ${response.status}`);
        for (const match of (await response.clone().text()).matchAll(ASSET_PATTERN)) assets.add(match[1]);
        await pages.put(path, response);
      }
      await (await caches.open(STATIC)).addAll([...assets]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([PAGES, STATIC]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith("afield-") && !keep.has(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

async function trimPages(cache) {
  const keys = await cache.keys();
  const precached = new Set(PRECACHE_PAGES);
  const pages = keys.filter((request) => !precached.has(new URL(request.url).pathname + new URL(request.url).search));
  await Promise.all(pages.slice(0, Math.max(0, pages.length - MAX_PAGES)).map((request) => cache.delete(request)));
}

async function cachedPage(request) {
  const cache = await caches.open(PAGES);
  return (await cache.match(request)) || (await cache.match(request, { ignoreSearch: true }));
}

function handleNavigation(event) {
  const { request } = event;
  const network = fetch(request);
  // Registered before any await, so the background refresh outlives a timed-out response.
  event.waitUntil(
    network
      .then(async (response) => {
        if (!response.ok || response.type !== "basic") return;
        const copy = response.clone(); // clone before the page starts reading the body
        const cache = await caches.open(PAGES);
        await cache.put(request, copy);
        await trimPages(cache);
      })
      .catch(() => {}),
  );

  return (async () => {
    const timedOut = Symbol("timeout");
    try {
      const timer = new Promise((resolve) => setTimeout(resolve, NAVIGATION_TIMEOUT_MS, timedOut));
      const first = await Promise.race([network, timer]);
      if (first !== timedOut) return first;
      return (await cachedPage(request)) || (await network); // slow but no copy: keep waiting
    } catch {
      return (
        (await cachedPage(request)) ||
        (await caches.match(OFFLINE_URL)) ||
        new Response("You are offline.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } })
      );
    }
  })();
}

async function handleStatic(event) {
  const { request } = event;
  const cached = await caches.match(request, { cacheName: STATIC });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const copy = response.clone();
    event.waitUntil(
      caches
        .open(STATIC)
        .then((cache) => cache.put(request, copy))
        .catch(() => {}), // e.g. quota: the request already succeeded
    );
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(event));
  } else if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(handleStatic(event));
  }
});
