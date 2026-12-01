# Map, Location and Travel

Evidence: `docs/research/PLATFORM_SERVICES.md` §1–7. UX for the map screen: `UX_DESIGN.md` §3.3.

## 1. Map

- **Renderer:** MapLibre GL JS, lazy-loaded on the Map tab and kept mounted after first open so
  switching tabs is instant.
- **Tiles:** OpenFreeMap vector tiles (keyless, unlimited, commercial OK, no SLA). The style is a
  fork of an MIT OpenFreeMap style recoloured to the City-paper palette: paper land, `#C9DDE0`
  lake, `#DCE5CF` parks, white streets, labels in Instrument Sans. The tile URL is a config value,
  and the fallback is a Protomaps Toronto PMTiles extract on GitHub Pages.
- **Attribution:** "© OpenStreetMap contributors, © OpenMapTiles" stays visible (the MapLibre
  control, restyled small).
- **Markers:** a GeoJSON source with `cluster: true` (`clusterRadius` 48, `clusterMaxZoom` 15), and
  symbol layers for the category, featured and selected states (icons via `map.addImage`). HTML
  markers are used only for the single selected marker, for its animation.
- **Co-located events** (same venue): no spiderfying. Tapping the stack opens the sheet carousel
  with those events.
- **Viewport list:** on `moveend` (debounced 300 ms), filter the candidate set by bounds and rank,
  and the expanded sheet shows the result. Everything is client-side, with no request per pan.

**As built in M4 (2026-11-30):** MapLibre GL JS 6.18.0, mounted from the root layout on the first
visit to Map and then kept mounted (hidden and inert) on other tabs. Camera, selection and sheet
detent live in sessionStorage. Same-venue events are one "stack" marker with a count; the top 3
of the current ranking are drawn as featured. The selected marker is a symbol-layer state, not an
animated HTML marker (deferred). Expanded-list grouping by neighbourhood is deferred. Attribution
rides on the sheet's top edge; at the Expanded detent it would collide with the top controls, so
it moves to the list's last row there. Offline, markers still draw on a blank background with
"Map tiles need a connection"; the list keeps working. Map-only URL params: `e=<id>` (focus one
event, consumed into session state) and `saved=1` (upcoming saves). An event outside the current
view that `e=` brings in is "pinned": shown only while it is the selection in the view it was asked
for, never counted in "N things in view", and dropped for good once the mode, horizon, filters or
search change. If the map's code can't load: offline it says "Map needs a connection" and retries
once back online; online (a page older than the latest deploy) it says "Map couldn't load" and offers
Reload.

## 2. Location

**As built in M4:** `web/src/lib/geo/` (`distance.ts`, `origin-core.ts`, `start-points.ts`). Start
points are Union Station plus one interior point per City neighbourhood (158,
`ST_PointOnSurface`). One fix per tap, never watched, coarsened to 3 decimals, memory only; at
most one fix per page (a later silent fix only when the Permissions API already reports
"granted" and the user had turned location on). See `PRIVACY.md` §1.

| Rule | Detail |
|---|---|
| When we ask | First tap of "Near me", "Walkable", Map's locate button, or Surprise's "Close by". Never at launch. |
| Pre-prompt | A one-line inline explanation before the OS prompt: "To show walk times from where you are. It stays on your phone." |
| Precision | Rounded to 3 decimals (~110 m) before any use outside the device, and in practice it never leaves the device (ranking is local) |
| Denied or unavailable | A manual "Start from" picker (neighbourhood list + "Union Station" default). Every distance is shown from that point and labelled "from Kensington". |
| Outside Toronto | If the user is > 30 km from downtown, distances are hidden by default. Show "Browsing Toronto" and offer "Start from" instead. |

## 3. Walk time

- **Lists, cards, map:** an estimate: `walk_min = round(haversine_m × 1.3 / 80)`, shown as
  "≈ N min walk", in the *estimated* style. 1.3 is a defensible circuity factor (grid cities
  measure < 1.18, a Toronto rail-corridor sample measured 1.36). Above 45 min, show
  "≈ N km" instead.
- **"Walkable" filter:** ≤ 20 min estimated by default, adjustable to 10 / 20 / 30 in the filter
  sheet. (M4 ships the filter as "Near me" with the threshold in the URL, `w=10|30`; the on-screen
  control waits for the M8 filter sheet.)
- **Event detail:** the same estimate plus a **Walking directions** deep link. No routing API in the
  MVP: the free routing options are non-commercial (OSRM demo, GraphHopper) or would send the
  user's location to a third party (openrouteservice). Revisit in Phase 5 with ORS plus disclosure,
  or pgRouting on the City pedestrian network.

## 4. Transit

- **Nearest station:** from TTC merged GTFS static (OGL-Toronto), filtered to subway, LRT and
  streetcar stops, loaded by the ingestion job. Each venue stores its nearest station and the
  walking estimate to it. Detail shows "Spadina streetcar · ≈ 3 min walk from stop" (estimated).
- **Directions:** deep link only. Apple Maps on iOS
  (`https://maps.apple.com/directions?destination={lat},{lng}&mode=transit`), Google Maps elsewhere
  (`https://www.google.com/maps/dir/?api=1&destination={lat},{lng}&travelmode=transit`). We
  never show invented routes or live arrival times.
- **Later:** a TTC GTFS-RT alerts badge ("Line 1 delay") for the nearest station. It's keyless,
  but out of the MVP.
- GO Transit data needs the Metrolinx legend. It isn't used in the MVP.

## 5. Parking

### What the data can actually support

| Fact | Source | Shown as |
|---|---|---|
| Green P lot location, type (garage/surface) | Green P dataset (2019, frozen) cross-checked against Parking Occupancy names (2026 Q3) | **Verified** only when the lot appears in both. Otherwise dropped. |
| Capacity | Parking Occupancy `Total Available Spaces` (quarterly, current) | **Verified** ("210 spaces") |
| Typical peak occupancy | Parking Occupancy `Average Daily Peak Occupancy %` | **Verified as an average**: "usually ~70 % full at peak", never as live |
| Rates | Green P 2019 dataset, which the City notes are overridden by posted rates | **Estimated**: "≈ $2.50 / 30 min (2019 rate, check signage)" |
| Live free spaces | None public | **Never shown** |
| On-street rules | By-law schedules (text, partial geodata) | Not in the MVP. Later only as a warning ("Permit parking area"), never as permission. |

### Behaviour
- Detail shows up to 3 lots within 600 m, sorted by distance, each with the confidence-styled
  lines above.
- When no lot is within 600 m: "No Green P lot within a 7-minute walk", in the *unknown* style.
- A "Parking" map filter shows only events with ≥ 1 verified lot within 400 m. It's labelled
  "Has parking nearby", never "Easy parking".

## 6. Neighbourhoods and clusters

- 158 City neighbourhood polygons in PostGIS (OGL-Toronto). Venues are tagged by `ST_Covers` (geography has no `ST_Contains`)
  at ingestion.
- **Display names:** City names are often unfamiliar ("Kensington-Chinatown",
  "Wellington Place"). A small hand-maintained table maps venues and areas to colloquial names
  (Kensington Market, Queen West, the Annex, Distillery). It's documented as our approximation
  and only used for labels.
- **Cluster detection** (for "Make an afternoon of it"): DBSCAN-style grouping over the horizon's
  candidates with eps = 500 m (≈ 8 min walk) and min 3 events overlapping in a ≥ 2 h window, with
  quality ≥ 0.5. Name a cluster by the majority display neighbourhood. If no cluster qualifies,
  the block simply doesn't render. We never invent activity.

## 7. Weather

ECCC City Page Weather for Toronto (`on-143`) through `api.weather.gc.ca`: current conditions,
24 hourly forecasts with precipitation probability, and warnings. It's cached for 30 min by the
web tier and shown as a quiet context line ("4° · clear"). Ranking use is in
`RECOMMENDATION_ENGINE.md` §4. Attribution line: "Contains information licenced under the Data
Server End-use Licence of Environment and Climate Change Canada." The collection is labelled
experimental, so the parser sits behind an interface, and on failure the weather term is omitted.
