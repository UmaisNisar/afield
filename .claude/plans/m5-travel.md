# M5: Travel intelligence (plan, 2026-11-30)

Scope from `docs/ROADMAP.md` (M5, "Travel intelligence (P5)"): Green P (2019 locations × 2026
occupancy), nearest transit station (GTFS), directions deep links, neighbourhood cluster detection +
card. **Exit criterion:** every claim on screen carries the right confidence state, and a test
asserts it. Detail spec: `MAP_AND_LOCATION.md` §4–6, `UX_DESIGN.md` §3.1 (cluster block) and §3.2
item 5 ("Getting there"), `DESIGN_SYSTEM.md` §6 (cluster card) and §8 (confidence states),
`research/PLATFORM_SERVICES.md` §4–5.

Built on branch `m5/travel` on top of the uncommitted M3+M4 tree. Snapshots: `.git/m3-snapshot/`
(M3 only, untouched) and `.git/m4-snapshot/` (M3+M4, taken before any M5 change). M5 = working
tree minus m4-snapshot.

## Data facts (measured 2026-11-30 against the live CKAN datasets, OGL–Toronto)

- **Green P 2019** (`green-p-parking`, "Will not be Refreshed"): 252 lots, `id` "1".., `lat`/`lng`
  strings, `carpark_type` garage 32 / surface 220, `rate` ("$2.50 / Half Hour"), `capacity`,
  `is_under_construction` (4).
- **Parking Occupancy** (`parking-occupancy`, quarterly CSV, 2025 Q1 – 2026 Q3, 1,087 rows):
  `Car Park Number` "CP1", `Car Park Location`, `Total Available Spaces`, `Average Daily Peak
  Occupancy %` ("23%"), `Year`, `Quarter`. No coordinates. Latest quarter 154 rows, **146 join** to a
  2019 lot by number ("1" ↔ "CP1"); 8 have no coordinates and are dropped.
- **TTC merged GTFS** (`merged-gtfs-ttc-routes-and-schedules`, `completegtfs.zip`, 67.5 MB, ETag +
  Last-Modified, feed S1000544 valid 2026-11-01..12-19): routes type 1 (Lines 1, 2, 4), type 0 (18:
  Lines 5 Eglinton and 6 Finch West, and streetcars 3xx/5xx), type 3 buses (209). stops.txt:
  114 parent stations (`location_type` 1), 9,462 stops. `stop_times.txt` is 285 MB (stream it).

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Parking:** load only lots present in **both** datasets, joined on car-park number. From 2019: coordinates, garage/surface, the rate text. From the latest occupancy quarter: current location text (the name), capacity, average daily peak %, the period ("2026 Q3"). Refresh when the occupancy file changes (conditional GET, checked at most daily). | MAP_AND_LOCATION §5 ("verified only when the lot appears in both. Otherwise dropped"). |
| D2 | **Transit:** from TTC GTFS, parent stations served by a route_type 1 route → `subway`; stops or parent stations served by routes 5 or 6 → `lrt`; other route_type 0 stops → `streetcar`; buses excluded. Each row keeps its route names (`routes text[]`). Refresh when the zip's ETag changes (checked at most daily). GO is out (Metrolinx licence and legend). | MAP_AND_LOCATION §4; one feed, OGL–Toronto, keyless. |
| D3 | **Read model:** `v_event_detail` gains `transit` (≤ 2: the nearest subway/LRT station within 2,000 m and the nearest streetcar stop within 600 m) and `parking` (≤ 3 lots within 600 m, nearest first). Straight-line metres from the event's point; the device turns metres into the walk estimate with the M4 formula. Computed at query time (GiST KNN / `ST_DWithin`), nothing precomputed per venue. The candidates payload does not change. | Detail-only data keeps the feed payload flat; the reference tables are tiny. |
| D4 | **Confidence states on detail** (DESIGN_SYSTEM §8): station or lot name, line names, capacity → *verified*; "usually ~N % full at peak (2026 Q3 average)" → *verified as an average*, never live; every walk ("≈ N min walk"), the 2019 rate ("≈ $2.50 / 30 min · 2019 rate, check signage") → *estimated*; "No Green P lot listed within 600 m", "No subway, LRT or streetcar stop within 2 km" → *unknown*. Live free spaces are never shown. | Hard rule 1. |
| D5 | **Directions:** add "Transit directions" (Apple Maps `mode=transit` on Apple devices, Google `travelmode=transit` elsewhere, destination only) next to the M4 walking link. | ROADMAP M5; PLATFORM_SERVICES §5. |
| D6 | **Neighbourhood cluster** (MAP_AND_LOCATION §6, UX §3.1): on the device, over the horizon's eligible candidates after filters and dismissals: quality ≥ 0.5, DBSCAN-style eps 500 m, ≥ 3 events whose slots overlap in a common ≥ 2 h window (Today: inside today's window; Week: within one going-out day). Best cluster = highest summed score; ties by id. Named by the majority City neighbourhood. Block "Make an afternoon of it" on Today and Week only; it renders only when a cluster qualifies, and its events count toward one-event-per-screen. Card: neighbourhood (serif), an SVG mini map of 3–5 numbered dots placed by their real relative positions (no tiles), rows for the events, and "N things · all within ≈ M min walk of each other" (estimated). | Never invent activity: no cluster, no block. |
| D7 | **Neon is not touched.** Production needs migration 0006 and the two reference loads before it can show travel facts, and Neon is a non-local database (owner's rule). Production stays on the audited M4 build; M5 is verified locally against real data loaded into the local DB and against the e2e fixture DB. The report hands over the exact steps. | CLAUDE.md working agreement. |
| D8 | **Out of M5:** the "Has parking nearby" map filter and a parking summary on map preview cards (both need a candidates-payload field and a 6th chip), TTC GTFS-RT alerts, GO Transit, on-street parking rules, colloquial neighbourhood names, detail "Nearby" rows, Surprise me (M6). | ROADMAP lists none of them for M5; documented as interpretation. |

## Contract: `v_event_detail` new columns (appended at the end, `CREATE OR REPLACE`)

```
transit  jsonb  -- [] when the event has no point or nothing qualifies; at most 2, rapid first
  [{ "name": "Bathurst", "mode": "subway"|"lrt"|"streetcar",
     "routes": ["Line 2 Bloor-Danforth"], "metres": 412, "lat": 43.66, "lng": -79.41 }]
parking  jsonb  -- [] when nothing within 600 m; at most 3, nearest first
  [{ "name": "20 Charles St E", "number": "CP1", "kind": "garage"|"surface",
     "capacity": 646, "peak_pct": 16, "period": "2026 Q3",
     "rate": "$2.50 / Half Hour" | null, "rate_as_of": "2019", "metres": 140,
     "lat": 43.669, "lng": -79.385 }]
```
`metres` is an integer straight-line distance from the event's point. Web side: `EventDetail.transit`
and `EventDetail.parking` (camelCase), validated in `lib/server/mappers.ts` (unknown modes/kinds
dropped, numbers range-checked). Shared helper: `walkEstimateFromMetres` in `web/src/lib/geo/distance.ts`.

## Ownership (no two agents edit the same file)

| Agent | Owns |
|---|---|
| BE (`backend-developer`) | `db/migrations/0006_travel.sql` (coordinator reviews), `ingest/**` (reference loaders, CLI, recorded-fixture tests, `ReadModelTests.cs`), `.github/workflows/ingest.yml`, `docs/runbooks/NEON_SETUP.md` (owner steps only) |
| FE-detail (`frontend-developer`) | `web/src/lib/contracts.ts` (EventDetail additions), `web/src/lib/server/{events,mappers}.ts` + tests, `web/src/components/detail/**`, `web/src/components/ConfidenceText*`, `web/src/components/feed/EventCards.tsx` (confidence attributes only), `web/test/**` (travel fixture + loader + integration tests), `web/scripts/snapshot-travel.mjs`, `web/e2e/travel.spec.ts`, `web/e2e/detail.spec.ts` |
| FE-cluster (`frontend-developer`) | `web/src/lib/ranking/**`, `web/src/components/feed/FeedBlocks.tsx`, new `web/src/components/feed/Cluster*`, `web/src/components/discover/**`, `web/e2e/cluster.spec.ts`, `web/e2e/discover.spec.ts` |
| Shared | `web/src/components/Icon.tsx`: append-only, Edit tool only |
| Coordinator | this plan, `web/src/lib/geo/distance.ts`, `docs/` (except the runbook steps), `CLAUDE.md`, knowledge, reviews, integration, final verification |

## Outcome (2026-11-30)

- **Built:** migration 0006 (with the NULL-until-loaded rule added after review), the parking and
  transit reference loaders, detail "Getting there" transit and parking rows with confidence
  states, Transit directions, the neighbourhood cluster block and card, and the e2e confidence audit
  (`web/e2e/confidence.ts`) that the exit criterion asks for.
- **Two independent reviews** (backend/SQL and web): 0 critical, 2 high, 6 medium, 6 low. All high and
  medium fixed with tests; lows fixed except the saved-status refresh cost (~9 ms / 50 ids, needs
  a migration) and the robots question (owner decision, `DATA_SOURCE_RESEARCH.md` §7).
- **Found during validation:** the wildcard block made pages scroll sideways on phones (an M4
  regression); fixed with a regression test, and the same fix deployed to production on M4.
- **Owner change during M5:** the Map's locate button moved to the bottom right (an M4 change,
  deployed; `.git/m4-snapshot/` updated, earlier copies kept inside it).
- **Not done (D7):** nothing on Neon. Production remains M4.
