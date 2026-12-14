/* global self, caches, fetch, URL, Response, Headers, setTimeout */
/*
 * Afield service worker (hand-written, no build step).
 * - Install: precache the HTML of the top-level screens, /privacy and /offline, plus every static asset
 *   their HTML references. Client-side tab switches never hit the SW as navigations, so this is
 *   what makes Discover, Map and Saved open offline.
 * - Install also precaches the lazy chunks those scripts load directly (M8 S6: the sheets, and the
 *   Map screen's own code), found as "static/chunks/…" strings in them, so a sheet opens offline
 *   on its first open. One level only: chunks that lazy code loads in turn (MapLibre, ~290 KB gz,
 *   imported by the Map screen) still cache on first use, so a visitor who never opens Map never
 *   downloads it. A lazy chunk that fails to precache doesn't fail the install.
 * - Navigations: network first with a 3 s timeout. On timeout, a cached copy if there is one (the
 *   network response still refreshes the cache in the background); on failure, the cached page,
 *   then /offline.
 * - /_next/static/*: cache first (file names are content-hashed, so they never go stale).
 * - GET /api/candidates and GET /api/e/*: network first; on a network failure, the cached copy,
 *   marked with an `x-afield-from-cache: 1` header so the app can say "as of …". Kept in a
 *   runtime cache bounded to 60 entries (oldest written first out).
 * - Event pages (/e/*): navigations are cached like any page (above). A plain GET for an /e/*
 *   page that asks for HTML (the app warms a page when an event is saved) is stored in the
 *   pages cache too, so saved events open offline without having been visited.
 * - Map (M4): our own /map/style.json and the MapLibre worker under /map/vendor/ are cached
 *   like static assets (per build), so a map opened online once still draws its markers offline.
 *   Tiles, glyphs and anything else from tiles.openfreemap.org are NEVER cached (OpenFreeMap's
 *   terms forbid bulk collection): they are cross-origin, and this worker never handles those.
 * - Never cached: anything but GET, /api/search, other API routes, RSC payloads, any
 *   cross-origin request, and any response that isn't a same-origin 200.
 * - Cache writes never fail a request: they run in waitUntil after the response is handed back.
 * - Cache names carry the build id from the registration URL (/sw.js?v=<build>), and activate
 *   deletes every older Afield cache.
 */
const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const PAGES = `afield-pages-${VERSION}`;
const STATIC = `afield-static-${VERSION}`;
const RUNTIME = `afield-runtime-${VERSION}`;
const OFFLINE_URL = "/offline";
const PRECACHE_PAGES = ["/", "/map", "/saved", "/privacy", OFFLINE_URL];
const NAVIGATION_TIMEOUT_MS = 3000;
const MAX_PAGES = 30;
const MAX_RUNTIME = 60;
const FROM_CACHE_HEADER = "x-afield-from-cache";
const ASSET_PATTERN = /(?:src|href)="(\/_next\/static\/[^"?#]+)"/g;
// Turbopack's chunk loaders name their chunks relative to /_next/: ["static/chunks/abc.js", …].
const LAZY_CHUNK_PATTERN = /"(static\/chunks\/[\w.-]+\.(?:js|css))"/g;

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
      const statics = await caches.open(STATIC);
      await statics.addAll([...assets]);
      const lazy = new Set();
      for (const path of assets) {
        if (!path.endsWith(".js")) continue;
        const script = await statics.match(path);
        for (const match of ((await script?.text()) ?? "").matchAll(LAZY_CHUNK_PATTERN)) {
          const url = `/_next/${match[1]}`;
          if (!assets.has(url)) lazy.add(url);
        }
      }
      await Promise.all([...lazy].map((url) => statics.add(url).catch(() => {})));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([PAGES, STATIC, RUNTIME]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith("afield-") && !keep.has(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

/** Drops the oldest entries (Cache keys are in write order) beyond `max`, never `keep` paths. */
async function trim(cache, max, keep) {
  const keys = (await cache.keys()).filter((request) => {
    const url = new URL(request.url);
    return !keep.has(url.pathname + url.search);
  });
  await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((request) => cache.delete(request)));
}

function trimPages(cache) {
  return trim(cache, MAX_PAGES, new Set(PRECACHE_PAGES));
}

async function cachedPage(request) {
  const cache = await caches.open(PAGES);
  // ignoreVary: an event page warmed by a plain fetch must match the later navigation.
  return (
    (await cache.match(request, { ignoreVary: true })) ||
    (await cache.match(request, { ignoreSearch: true, ignoreVary: true }))
  );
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

function cacheable(response) {
  return response.status === 200 && response.type === "basic";
}

function markFromCache(response) {
  const headers = new Headers(response.headers);
  headers.set(FROM_CACHE_HEADER, "1");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** /api/candidates, /api/e/*: network first, cached copy (marked) when the network fails. */
async function handleRuntime(event) {
  const { request } = event;
  try {
    const response = await fetch(request);
    if (cacheable(response)) {
      const copy = response.clone();
      event.waitUntil(
        caches
          .open(RUNTIME)
          .then(async (cache) => {
            await cache.put(request, copy);
            await trim(cache, MAX_RUNTIME, new Set());
          })
          .catch(() => {}),
      );
    }
    return response;
  } catch (error) {
    const cached = await caches.match(request, { cacheName: RUNTIME });
    if (!cached) throw error;
    return markFromCache(cached);
  }
}

/** A non-navigation GET for an /e/* page as HTML: network first into the pages cache. */
async function handleEventPage(event, url) {
  const { request } = event;
  try {
    const response = await fetch(request);
    if (cacheable(response) && (response.headers.get("Content-Type") || "").includes("text/html")) {
      const copy = response.clone();
      event.waitUntil(
        caches
          .open(PAGES)
          .then(async (cache) => {
            await cache.put(url.pathname, copy);
            await trimPages(cache);
          })
          .catch(() => {}),
      );
    }
    return response;
  } catch (error) {
    const cached = await caches.match(url.pathname, { cacheName: PAGES, ignoreVary: true });
    if (!cached) throw error;
    return cached;
  }
}

/** Our map style and MapLibre worker (same origin). Tiles from OpenFreeMap never get here. */
function isMapAsset(url) {
  return url.pathname === "/map/style.json" || url.pathname.startsWith("/map/vendor/");
}

function isEventPageFetch(request, url) {
  return (
    url.pathname.startsWith("/e/") &&
    !url.searchParams.has("_rsc") &&
    !request.headers.has("RSC") &&
    (request.headers.get("Accept") || "").includes("text/html")
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(event));
  } else if (url.pathname.startsWith("/_next/static/") || isMapAsset(url)) {
    event.respondWith(handleStatic(event));
  } else if (url.pathname === "/api/candidates" || url.pathname.startsWith("/api/e/")) {
    event.respondWith(handleRuntime(event));
  } else if (isEventPageFetch(request, url)) {
    event.respondWith(handleEventPage(event, url));
  }
  // Everything else (/api/search, POST /api/events/by-ids, …) goes straight to the network.
});
