# M4: Map and location (plan, 2026-11-30)

Goal (ROADMAP M4): MapLibre map with warm style, clusters, marker states, 3-detent sheet, shared
DiscoveryContext, location flow + "Start from", walk estimates, viewport list, VoiceOver list
alternative. Exit: map ↔ feed keeps context; smooth pan on iPhone; the list alternative works.
Plus the M3 items that were waiting for location: "Near me"/walkable filter, proximity in ranking,
"Free & nearby" block, walk estimates on cards and detail, Saved "Show on map".
Built on top of the uncommitted M3 tree (branch `m4/map`; M3 snapshot in `.git/m3-snapshot/`).

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Tiles: OpenFreeMap** public instance (re-verified 2026-11-30: free, keyless, no view limits, commercial OK; no SLA, may discontinue; ToS forbids automated collection beyond small user-started offline downloads). So: no tile prefetch, the service worker never caches tiles, e2e never requests them (intercepted). | $0, keyless. Fallback (Protomaps PMTiles extract) stays documented, not built. |
| D2 | **Style:** our own `web/public/map/style.json`, derived from OpenFreeMap Positron (OpenMapTiles design, CC-BY 4.0 → "© OpenMapTiles"), recoloured to City paper (paper land, `#C9DDE0` water, `#DCE5CF` parks, white streets), POI noise removed. Glyphs and sprite from `tiles.openfreemap.org` (Noto Sans: Instrument Sans needs self-hosted glyph PBFs, deferred). Style URL is a config value (`NEXT_PUBLIC_MAP_STYLE_URL`, default `/map/style.json`). | Matches MAP_AND_LOCATION §1; keeps us one config change from a fallback. |
| D3 | **maplibre-gl 6.18.0**, pinned exact (released 2026-11-11), loaded by dynamic import only when Map first opens. Discover's JS must not grow. CSP gains `connect-src https://tiles.openfreemap.org` and `worker-src blob:` (or the CSP build). | Bundle budget; no change to Discover. |
| D4 | **Persistent mount:** a `MapHost` in the root layout mounts on the first visit to `/map` and then stays mounted, hidden and inert on other routes, so tab switches don't rebuild the map. Camera, selection and detent live in sessionStorage. | UX_DESIGN §2/§4 (instant switch, back restores camera, selection, detent). |
| D5 | **Map data = the same candidates payload** (`useCandidates`, one CDN payload per horizon) + device filters + `rankList`. No request per pan. Map search uses `/api/search` and plots results with coordinates. | Plan M3 D3; offline works. |
| D6 | **Location:** one fix per user tap after an inline pre-prompt, never watched, coarsened to 3 decimals, memory only. Persisted: only "location.enabled" and "location.startFrom" (an id). Silent fix in a later session only if the Permissions API says "granted". > 30 km from Union Station → "Browsing Toronto", distances hidden. Start-from points: Union Station + 158 City neighbourhood interior points (`lib/geo/start-points.ts`, from PostGIS `ST_PointOnSurface`). | MAP_AND_LOCATION §2, PRIVACY. |
| D7 | **Walk estimate** `round(haversine × 1.3 / 80)` min, label "≈ N min walk" in the *estimated* style, "≈ N km" above 45 min. Walkable filter `f=walk`, threshold `w=10|20|30` (default 20). Without an origin the filter asks for location / a start point and is not applied. | MAP_AND_LOCATION §3. |
| D8 | **Ranking:** proximity = `exp(−walk/25)` × 0.8 when there is an origin; else centrality (distance from Union Station) × 0.2, per RECOMMENDATION_ENGINE §4. Origin changes re-rank only on explicit change (no GPS watch → no reshuffle while reading). New block "Free & nearby" (Today, Week; needs an origin; ≥ 3 items). New export `rankList` (flat, score-ordered, filtered, explained) for the map list. | RECOMMENDATION_ENGINE §4, UX §3.1 blocks table. |
| D9 | **Out of M4:** neighbourhood cluster card, Green P, transit (M5); Surprise me (M6); pull-to-refresh, swipe-to-remove (M8 polish); PMTiles fallback; Instrument Sans map labels; the on-screen 10/20/30 walk threshold control (URL `w=` only for now, M8 filter sheet); grouping the Expanded map list by neighbourhood; an animated HTML marker for the selection. | Roadmap order; size. |

## Contracts written by the coordinator before the agents start

- `web/src/lib/geo/distance.ts`: `LatLng`, `haversineM`, `walkMinutes`, `walkEstimate`, `coarsen`, `isOutsideToronto`, `DOWNTOWN`.
- `web/src/lib/geo/start-points.ts`: `START_POINTS`, `UNION_STATION`, `startPointById`.
- `web/src/lib/geo/origin-core.ts` + `origin.ts`: `useOrigin()` → `{ready, status, startFrom, origin, requestLocation, turnLocationOff, setStartFrom}`, `walkFrom(origin, {lat,lng})`.
- `web/src/lib/map/params.ts`: `parseMapParams`, `mapHref(context, {eventId?, saved?})`.
- Ranking additions (agent B implements, agent A consumes):
  `FeedFilters.walk: number | null`; `RankingInput.origin?: LatLng | null`;
  `applyFilters(candidates, filters, origin?)`; `rankList(input: RankingInput): FeedItem[]`.
- Location UI (agent B implements, agent A consumes):
  `<LocationSheet open onClose reason="locate" | "walk" | "nearby" />` in `web/src/components/location/LocationSheet.tsx`.

## Ownership (no two agents edit the same file)

| Agent | Owns |
|---|---|
| A: map (`frontend-developer`) | `app/map/**`, `components/map/**`, `lib/map/**` (except `params.ts`, coordinator), `app/layout.tsx` (MapHost mount only), `next.config.ts` (CSP), `public/map/**`, `public/sw.js`, `package.json`/lock (maplibre-gl), `playwright.config.ts`, `e2e/map.spec.ts`, `app/saved/SavedScreen.tsx` + `saved.module.css` ("Show on map" only) |
| B: location (`frontend-developer`) | `lib/ranking/**`, `lib/discovery-context.ts` (+test), `lib/geo/**` tests (contract fixes allowed, reported), `components/location/**`, `components/feed/**`, `components/cards/**`, `components/discover/**`, `components/detail/**`, `components/privacy/**`, `e2e/{location,discover,detail,privacy}.spec.ts` |
| Shared | `components/Icon.tsx`: append-only, Edit tool only |
| Coordinator | contracts above, `docs/`, `CLAUDE.md`, knowledge, review, integration, final verification, deploy |
