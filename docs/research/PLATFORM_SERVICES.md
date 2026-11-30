# Platform services research: Toronto discovery PWA

Researched 2026-11-29. Stack: Next.js PWA, ASP.NET Core 10 API, PostgreSQL + PostGIS. Target: $0 MVP.

**How to read this.** Every limit, price and terms clause below was read from the cited page on
2026-11-29. Anything marked **UNVERIFIED** could not be confirmed from a primary source; anything marked
**ESTIMATE** is arithmetic or judgement, not a published figure. Keyless endpoints were called once with
`curl` to confirm they work; the response shapes recorded here come from those calls. No keys are used
or stored in this file. Prices are USD unless marked.

---

## 1. Map rendering and tiles

| Option | Free allowance | Public / commercial app | Attribution | Custom warm style | Source |
|---|---|---|---|---|---|
| **MapLibre GL JS + OpenFreeMap** | No key, no registration. "No limits on the number of map views or requests." | Commercial use: "Yes". No SLA; ToS: may "discontinue it at any time without notice". Automated scraping banned except bounded offline downloads (3,000 tiles / 50 MB, 4 parallel, unique User-Agent). | OSM + OpenMapTiles required; OpenFreeMap credit optional. MapLibre shows it automatically. | Styles (Positron, Bright, Liberty, Dark, Fiord) are MIT-licensed GitHub repos. A style is client-side JSON pointing at `tiles.openfreemap.org`, so you can fork and recolour one. ToS does not mention custom styles either way (**UNVERIFIED** explicit permission). | openfreemap.org, openfreemap.org/tos |
| **MapLibre + Protomaps PMTiles, self-hosted** | Your storage costs only. Toronto extract via `pmtiles extract` (`--maxzoom` roughly halves size per level dropped). Planet is ~120 GB. Extract size for Toronto: **UNVERIFIED** (ESTIMATE: tens of MB to z15). | You host it, so no third-party tile terms. Protomaps discourages hotlinking its download builds. | ODbL Produced Work: OSM attribution required. | Full control: you own style and tiles. | docs.protomaps.com/basemaps/downloads, /pmtiles/cloud-storage |
| ↳ host on GitHub Pages | Free; repo up to 1 GB. | — | — | — | Verified by `curl`: a GitHub Pages asset returned `206 Partial Content`, `Accept-Ranges: bytes`, `Access-Control-Allow-Origin: *`. |
| ↳ host on Cloudflare R2 | 10 GB-month storage, 1M Class A, 10M Class B ops/month free; egress free. Each range read is a billed GET. | — | — | — | developers.cloudflare.com/r2/pricing |
| **MapTiler Cloud Free** | 5k map sessions/month, 100k API requests/month. "Service will pause until the next month" when exceeded. | "Testing, PoC, prototyping, personal, or non-commercial use". | MapTiler logo required on Free. | 5 custom styles. | maptiler.com/cloud/pricing (Flex: $30/mo) |
| **Stadia Maps Free** | 200,000 credits/month. | "Commercial use not allowed" on Free. | Required (page not fetched). | Standard basemaps only. | stadiamaps.com/pricing (Starter $20/mo, 1M credits) |
| **Mapbox GL JS** | 50,000 map loads/month, then $5.00 per 1,000 (50k-100k). | GL JS v2+ is "licensed under the Mapbox TOS for use only with the relevant Mapbox product(s)"; licence ends if no Mapbox account in good standing. Card requirement **UNVERIFIED**. | Mapbox logo + OSM. | Yes (Studio). | mapbox.com/pricing, github.com/mapbox/mapbox-gl-js LICENSE.txt |
| **Leaflet** | Library is free. Raster tiles still need a provider. | Depends on tile provider. | Per provider. | Only via raster tiles you style elsewhere; no client-side vector restyle. | — |

Clustering in MapLibre is native: GeoJSON source `cluster: true`, `clusterMaxZoom`, `clusterRadius`
(maplibre.org/maplibre-gl-js/docs/examples/create-and-style-clusters). Custom markers use
`map.addImage` + a symbol layer, or HTML `Marker` (API names known, pages not fetched).

**Recommendation: MapLibre GL JS + OpenFreeMap, with a self-hosted Protomaps Toronto PMTiles as the
planned fallback.**
- Why: the only option that is keyless, unlimited, explicitly commercial-OK and vector (so a warm custom
  palette is just a style JSON edit). Mapbox's 50k loads is generous but ties the renderer licence to a
  Mapbox account; MapTiler and Stadia free tiers exclude commercial use.
- Risk: OpenFreeMap is one donation-funded operator with no SLA and a right to stop without notice.
  Keep the style JSON in the repo and make the tile URL a config value, so switching to a PMTiles file
  on GitHub Pages or R2 is a config change.
- Starts costing money: never for OpenFreeMap as published. PMTiles on R2 costs money only past
  10M range reads/month or 10 GB stored.

---

## 2. Geocoding (venue address to lat/lng, at ingestion)

| Option | Free allowance | Can you store results? | Commercial | Notes | Source |
|---|---|---|---|---|---|
| **City of Toronto Address Points (Municipal) – One Address Repository** | Unlimited (download). **524,976** points, refreshed **daily** (last 2026-11-27). CSV / GeoJSON / SHP / GPKG, EPSG:4326 and 2952. | Yes (open licence). | Yes, OGL–Toronto. | Fields seen: `ADDRESS_FULL` ("32 Nineteenth St"), `ADDRESS_NUMBER`, `LO_NUM`, `HI_NUM`, `LINEAR_NAME_FULL`, `LINEAR_NAME_TYPE`, `LINEAR_NAME_DIR`, `PLACE_NAME`, `MUNICIPALITY_NAME`, `WARD_NAME`, `CENTRELINE_ID`, `geometry` (Point). Toronto only. | CKAN `package_show?id=address-points-municipal-toronto-one-address-repository` (called) |
| **Nominatim (OSMF public)** | Max 1 req/s per application; long-running or recurring scripts held to a lower rate. Bulk geocoding "discouraged"; small one-off jobs single-thread, one machine. | "Results must be cached on your side." | Yes, with ODbL attribution. | Bans client-side autocomplete and systematic queries. Needs an identifying User-Agent. Called once: `[{"lat","lon","display_name","category","type","osm_id",...}]`; returned "Tokyo Kitchen, 20 Charles Street East". | operations.osmfoundation.org/policies/nominatim |
| **Photon (komoot public)** | No number published. "Extensive usage will be throttled." No availability guarantee. | Not stated. | Not stated (**UNVERIFIED**). | Called once: GeoJSON FeatureCollection, `properties.housenumber/street/city/postcode`, `geometry.coordinates [lon,lat]`; returned the address node for 20 Charles St E. | photon.komoot.io |
| **Geoapify Free** | 3,000 credits/day, 5 req/s, no card. | Not stated on pricing page (**UNVERIFIED**). | Yes, "including in production", with attribution. | Paid: $59/mo for 10k/day. | geoapify.com/pricing |
| **LocationIQ Free** | 5,000/day, 2 req/s, 60/min. | Free accounts may cache for **48 hours only**. | Yes, with a prominent link-back. | 48-hour cap rules it out for stored venue coordinates. | locationiq.com/pricing |
| **OpenCage Free trial** | 2,500/day, 1 req/s. | Yes ("store data permanently"). | **Testing only**; production needs a paid plan (from CA$67/mo). | — | opencagedata.com/pricing |

**Recommendation: geocode offline against the City's Address Points file, with Photon as a fallback for
misses, and store the result once per venue.**
- Why: daily-refreshed, authoritative for Toronto, open licence that allows commercial use and storage,
  no rate limit. Venue ingestion is a batch job, which is exactly what Nominatim's policy discourages.
- How: normalise the venue string, match on `ADDRESS_NUMBER` + `LINEAR_NAME_FULL` (+ direction), fall back
  to Photon (one request at a time, cache forever), then Geoapify Free if Photon throttles (attribution
  needed, storage terms to confirm first).
- Keep the 525k points out of Neon's 1 GB free storage if possible: match in the ingestion job from the
  downloaded CSV, or load only `ADDRESS_FULL` + point (ESTIMATE: under 100 MB with an index).
- Starts costing money: never for Address Points. Geoapify past 3,000/day ($59/mo).

---

## 3. Walking routing and walk time

| Option | Free allowance | Production allowed? | Walking profile | Source |
|---|---|---|---|---|
| **OSRM demo (`router.project-osrm.org`)** | Max 1 req/s. No uptime guarantee. | "Restricted to reasonable, **non-commercial** use-cases." | **Not in practice.** Called with `/route/v1/foot/...` for a 603 m straight-line trip: returned 937.5 m in 134.5 s (25 km/h), i.e. car routing. | github.com/Project-OSRM/osrm-backend/wiki/Demo-server (page last edited 2020) |
| **FOSSGIS OSRM (`routing.openstreetmap.de`)** | "One request per second max." "No scraping, no heavy usage." | Not stated; full policy is German-only (**UNVERIFIED**). | Yes. Called `/routed-foot/route/v1/foot/...`: 820.5 m, 656.2 s (1.25 m/s). Shape: `{code, routes[{distance, duration, legs[]}], waypoints[]}`. | routing.openstreetmap.de/about.html |
| **openrouteservice (HeiGIT) Standard** | Directions 2,000/day, 40/min; Matrix 500/day, 40/min (from search-result snippets of the official page; the plans page is JS-only, so **partly UNVERIFIED**). Per request: matrix up to 3,500 cells (50×50); isochrones 5 locations. | Site title "free and will stay free - for everyone"; ToS page not readable (**UNVERIFIED**). | Yes (`foot-walking`). | giscience.github.io/openrouteservice/hosted-api-restrictions |
| **Valhalla** | MIT, self-host. Public demo at `valhalla.openstreetmap.de` under fair use, rate-limited; publishing apps should announce themselves and send `X-Client-Id`. | Demo: no SLA. Self-host: yes. | Pedestrian costing (API page not fetched). | valhalla.github.io/valhalla |
| **GraphHopper Free** | 500 credits/day. | "The Free Plan is for **non-commercial** use only." | Yes. | graphhopper.com/pricing (Basic €69/mo) |
| **Straight line × detour factor** | Free, offline, instant. | Yes. | — | See below. |
| **pgRouting on the City's Pedestrian Network** | Free; `pgrouting` is available on Neon (3.6.2 on PG17, 3.8.0 on PG18). City "Pedestrian Network" dataset (sidewalks + crossings), OGL–Toronto. | Yes. | Yes. | neon.com/docs/extensions/pg-extensions; CKAN `pedestrian-network` |

**Is a straight-line + detour-factor estimate defensible?** Yes, as an *estimate labelled as such*.
- Circuity (network ÷ straight-line distance) is a standard measure. Boeing's study of OSM walking networks
  in 40 US cities found grid cities (Manhattan, Chicago, Detroit) under 1.18 and suburban ones up to 1.40
  (arxiv.org/abs/1708.00836). No source sets a universal threshold.
- One Toronto sample (Union area to CN Tower area): 603 m straight line, 820.5 m on FOSSGIS foot = **1.36**
  (the route avoided the rail corridor). One sample only.
- Suggested: `walk_min = haversine_m × 1.3 / 80 m/min`, shown as "about N min walk". Downtown's grid will
  usually beat 1.3; ravines, rail corridors, the DVP and the waterfront will not.

**Recommendation: detour-factor estimate for every list and card; no live routing call in the MVP.**
If a precise "walk there" route is needed, deep-link to Google/Apple Maps walking directions (section 5).
If precomputed walk times matter later (e.g., venue to nearest subway), compute them in the ingestion job
with ORS Standard or pgRouting, and store them. Avoid OSRM demo (non-commercial, car-only in practice) and
GraphHopper Free (non-commercial).
- Starts costing money: never for the estimate. ORS only if you outgrow 2,000 directions/day.

---

## 4. Parking

All datasets below are on the City of Toronto Open Data portal under OGL–Toronto (CKAN metadata read 2026-11-29).

| Dataset | Owner | Refresh / last | Format | What it really contains |
|---|---|---|---|---|
| **Green P Parking** (`green-p-parking`) | Toronto Parking Authority | **"Will not be Refreshed"**, last 2019-06-30 | JSON (2019, 2015) + XLS readme | 252 car parks. Fields: `address`, `lat`, `lng`, `rate` ("$2.50 / Half Hour"), `rate_half_hour`, `rate_details` (periods with day/night maximums), `capacity`, `max_height`, `carpark_type` (garage/surface), `is_ttc`, `payment_methods`, `bike_racks`. Note in metadata: "posted rates in the lots override the rates in this dataset." |
| **Parking Occupancy** (`parking-occupancy`) | Toronto Parking Authority | Quarterly, last 2026-11-01 (data to 2026 Q3) | CSV / JSON / XML + datastore | 1,087 rows: `Car Park Number` (CP1…), `Car Park Location`, `Total Available Spaces`, `Average Daily Peak Occupancy %`, `Year`, `Quarter`. **No coordinates.** |
| **Off-Street Parking – Surface Lots – Accessible Stalls** | Toronto Parking Authority | Annually, last 2026-11-24 | GeoJSON / CSV / SHP / GPKG | Accessible stall locations at TPA lots (active and inactive). |
| **Traffic and Parking By-Law Schedules** (`traffic-and-parking-by-law-schedules`) | Transportation Services | As available, last 2026-11-29 | JSON (78,617 records) | Chapter 950 schedules: No Parking (17,096), No Stopping (6,197), Parking for Restricted Periods (4,200), No Standing (1,602), etc. Location is **text** ("Between a point 53 metres east of York Street and a point 36 metres east"), with parsed offsets; 30,544 records carry `geoData`. Includes repealed entries (14,484). |
| **On-Street Permit Parking Area Maps** | Transportation Services | Daily, last 2026-11-24 | GeoJSON / CSV / SHP / GPKG | Permit-area polygons (residential permit zones). |
| On-street meter / pay-and-display machine locations or rates | — | — | — | **No dataset found** (searched "parking meter", "pay and display", "on-street parking", "parking rates"). |
| Real-time availability | — | — | — | **None public.** TPA's on-street and lot sensors feed the Green P app; Council asked TPA to publish *quarterly* usage, which is the Parking Occupancy dataset above (City staff report, toronto.ca/legdocs 2025). |

**What can be VERIFIED vs only ESTIMATED**

| Claim the app might make | Status |
|---|---|
| "Green P lot at X" (location, address, garage/surface) | Verified as of 2019; lots may have closed or opened since. Re-check against Parking Occupancy names (current to 2026 Q3). |
| Capacity of a Green P lot | Verified, current (Parking Occupancy `Total Available Spaces`, 2026 Q3). |
| "Usually N% full at peak" | Verified as a quarterly average; not live. |
| Rates and hours | **Estimated only.** Open data is from 2019 and the City says posted rates override it. Show "rates from 2019 data; check signage" or omit. |
| "Spaces free right now" | **Cannot be verified.** No public feed. |
| On-street parking rules near a venue | **Estimated.** By-law text is parseable but not reliably geocoded; permit zones are polygons. Good enough for "permit parking area" warnings, not for "you may park here". |
| On-street meter rates | **Not available** in open data. |

**Recommendation:** show "Green P lots nearby" from the 2019 locations joined to 2026 occupancy by
car-park number/address, with capacity and typical peak %, and label rates as indicative. Do not
promise availability. Skip on-street parking in the MVP. Cost: $0.

---

## 5. Transit

| Feed | Where | Licence | Verified |
|---|---|---|---|
| **TTC GTFS static (all modes, merged)** | CKAN `merged-gtfs-ttc-routes-and-schedules` → `completegtfs.zip` | OGL–Toronto | Quarterly; last 2026-11-04. TTC says updates "approx. every 6 weeks". |
| TTC GTFS (older split feed) | CKAN `ttc-routes-and-schedules` → `opendata_ttc_schedules.zip` | OGL–Toronto | Monthly; last 2026-11-05. |
| **TTC GTFS-Realtime** | `https://gtfsrt.ttc.ca`: `/alerts/{all,subway,bus,streetcar,accessibility,stops}`, `/trips/{update,modified_update,subway,detour}`, `/vehicles/position`, each `?format=text` or `?format=binary` | OGL–Toronto (CKAN `ttc-gtfs-realtime-gtfs-rt`) | Called: `/vehicles/position?format=binary` 200 (85 KB); `/alerts/subway?format=text` returns textproto (`header{gtfs_realtime_version:"2.0"...} entity{alert{active_period, informed_entity{route_id, stop_id}}}`). No key. |
| TTC BusTime GTFS-RT (surface) | `https://bustime.ttc.ca/gtfsrt` (VehiclePosition, TripUpdate, Alert); pairs with "Surface Routes and Schedules for BusTime" GTFS | OGL–Toronto | Index page reached. |
| **GO Transit / UP Express GTFS** | `assets.metrolinx.com/.../GO-GTFS.zip` (updated 2026-11-27), `UP-GTFS.zip` (2026-11-17) | **Metrolinx Access and Use Agreement**: revocable licence, required legend "Data used in this product or service is provided with the permission of Metrolinx." | GO GTFS-RT / API: not on the developer page (**UNVERIFIED**). |

**Deep links (no key, no quota stated):**

| Target | Format | Source |
|---|---|---|
| Google Maps | `https://www.google.com/maps/dir/?api=1&destination=43.6690,-79.3851&travelmode=transit` (also `walking`; optional `origin`, `destination_place_id`; `api=1` required; URL ≤ 2,048 chars). "You don't need a Google API key to use Maps URLs." | developers.google.com/maps/documentation/urls/get-started |
| Apple Maps (iOS 18.4+ unified URLs) | `https://maps.apple.com/directions?destination=43.6690,-79.3851&mode=transit` (`mode`: driving, walking, transit, cycling; optional `source`, `transit-preferences=bus,subway,commuter,ferry`). Omitting `source` uses current location. | developer.apple.com/documentation/mapkit/unified-map-urls (docs JSON) |
| Apple Maps (legacy) | `https://maps.apple.com/?daddr=43.6690,-79.3851&dirflg=r` | **UNVERIFIED** (from memory; not on the fetched page) |
| Transit app | `transit://directions?from=…&to=…` (lat,lng or text) | transitapp.com/apis via search snippet; coordinate syntax **UNVERIFIED** |

**Recommendation: deep-link out for transit directions; use GTFS static only for "nearest subway
station" and TTC GTFS-RT alerts only if you want a "service disruption" badge.** Deep links cost nothing,
need no key, and hand off to apps that already do real-time trip planning. Building in-app trip planning
(OpenTripPlanner etc.) is out of scope for $0. On a PWA, pick Apple Maps on iOS and Google Maps
elsewhere by user agent, with Google Maps as the universal fallback (it opens on iOS too).

---

## 6. Neighbourhood boundaries

| Item | Finding |
|---|---|
| Dataset | CKAN `neighbourhoods` ("Neighbourhoods"), plus "Neighbourhoods - historical 140". |
| Count | **158** polygons (datastore total = 158). |
| Formats | GeoJSON, CSV, SHP, GPKG; EPSG:4326 and 2952. Last refreshed 2026-11-24, "As available". |
| Fields | `AREA_ID`, `AREA_SHORT_CODE` (e.g. 174), `AREA_NAME` ("South Eglinton-Davisville"), `AREA_DESC`, `CLASSIFICATION` (NIA / Emerging / "Not an NIA or Emerging Neighbourhood"), `geometry` (Polygon). |
| Licence | Open Government Licence – Toronto v1.0: commercial use allowed. Attribution: *"Contains information licensed under the Open Government Licence – Toronto."* Link to the licence where possible. No implied City endorsement; City logos not licensed. (open.toronto.ca/open-data-licence) |

**Recommendation:** load the 158 polygons into PostGIS once (`ST_Contains` to tag venues at ingestion).
Put the OGL–Toronto line in the app's attribution/about screen. Cost: $0.

---

## 7. Weather

| Option | Free terms | Commercial? | Verified call |
|---|---|---|---|
| **ECCC MSC GeoMet OGC API** (`api.weather.gc.ca`) | "Anonymous and free of charge." No published rate limit; support best-effort; no SLA. | **Yes.** ECCC Data Servers End-use Licence: "including for commercial purposes". Attribution: "Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada." Alerts must not be altered in content or intent. | `GET /collections/citypageweather-realtime/items?f=json&bbox=-79.6,43.6,-79.2,43.8` → 2 features (`on-143` Toronto, `on-128` Toronto Island). `properties`: `currentConditions` (temperature, humidity, wind, iconCode), `forecastGroup` (text forecasts), `hourlyForecastGroup.hourlyForecasts[24]` (condition, temperature, `lop` = probability of precipitation), `warnings`, `riseSet`. Bilingual `{en, fr}` values. Collection is titled **"[experimental]"**. Also `weather-alerts`, `aqhi-*`, `swob-realtime`. |
| **Open-Meteo** | 10,000 calls/day, 5,000/hour, 600/min, 300,000/month. CC BY 4.0. Limits are by IP, and shared hosts such as Vercel "may hit limits sooner". | **Free tier is non-commercial only.** Non-commercial: "Private or non-profit websites or apps that do not have subscriptions or advertising". Commercial: apps with "subscriptions or display advertisements", "commercial products or promotional activities". A free app with no ads/subscriptions appears to qualify; one with ads or a paid tier does not. Paid plan price: **UNVERIFIED** (not on the page text). | `GET /v1/forecast?latitude=43.65&longitude=-79.38&current=temperature_2m,precipitation,weather_code,wind_speed_10m&hourly=precipitation_probability&timezone=America/Toronto` → `{current:{time, temperature_2m:7.8, precipitation:0.3, weather_code:55, ...}, hourly:{time[], precipitation_probability[]}}`. |

**Recommendation: ECCC City Page Weather for Toronto (one feature covers the whole city), cached
server-side for 15-30 minutes.** It is free, explicitly commercial-OK, official, and Toronto needs only one
point, so Open-Meteo's grid precision adds little. Keep Open-Meteo as a dev/fallback source only while the
app has no ads or subscriptions. Risk: the City Page collection is labelled experimental; keep the parser
behind an interface. Cost: $0.

---

## 8. Hosting and background jobs

### 8a. Frontend and API hosts

| Host | Free allowance | Sleep / limits | Terms that matter | Source |
|---|---|---|---|---|
| **Vercel Hobby** | 100 GB Fast Data Transfer, 1M function invocations, 4 Active CPU-hrs, 360 GB-hrs memory, 1M CDN requests, 5k image transformations / month; 100 deployments/day; functions up to 300 s. | No sleep. Over a limit: usually wait 30 days. | ToS §Hobby: "You shall only use the Services under a Hobby plan for your personal or non-commercial use." "Non-commercial" is **not defined** in the fetched ToS or fair-use page (**UNVERIFIED** definition). Pro: $20/user/month. | vercel.com/docs/plans/hobby, /docs/limits/fair-use-guidelines, /legal/terms |
| **Render Free web service** | 750 instance-hours/workspace/month; 0.1 CPU / 512 MB. | **Spins down after 15 min with no inbound traffic; spin-up "takes about one minute."** Only web services, static sites, Postgres, Key Value have free instances (background workers / cron: not free, by implication). Free Postgres expires after 30 days. Bandwidth: included amount not stated (**UNVERIFIED**). | render.com/docs/free |
| **Fly.io** | Personal org on Free plan: $1 credit without card, $5/month usage with a card; up to 3 Machines. Cheapest Machine `shared-cpu-1x` 256 MB: $2.19/month. | Pay-as-you-go beyond credit. | Other orgs are pay-as-you-go. | docs.fly.io/about/pricing |
| **Azure App Service F1** | 60 CPU-minutes/day, 1 GB RAM, 1 GB storage. | "Use of free plan for production workloads is not supported." No SLA. | — | azure.microsoft.com/en-us/pricing/details/app-service/linux |
| **Koyeb** | No free compute instance on the pricing page; only a free Postgres (0.25 vCPU, 1 GB). Pro $29/mo + compute. | — | — | koyeb.com/pricing |

### 8b. Databases with PostGIS

| DB | Free allowance | Idle behaviour | PostGIS | Source |
|---|---|---|---|---|
| **Neon Free** | **100 CU-hours per project per month**; 1 GB storage per project (20 GB across projects); 5 GB egress per project/month; up to 2 CU; 10 branches. | Scale-to-zero after **5 min** idle, always on, cannot be disabled. When CU-hours run out: "your compute is suspended until the next billing period or until you upgrade." 100 CU-h = 0.25 CU for 400 h. | Yes: `CREATE EXTENSION postgis;` PostGIS 3.5.7 (PG17), 3.6.4 (PG18); `pgrouting`, `h3` also available. Free-plan availability not stated explicitly. | neon.com/pricing, /docs/introduction/plans, /docs/extensions/pg-extensions |
| **Supabase Free** | 500 MB DB, 5 GB egress, 1 GB file storage, 2 active projects, shared CPU / 500 MB RAM. | **Paused after 1 week of inactivity.** No CU-hour meter. | Yes (dashboard or `create extension postgis with schema "extensions"`; never in `public`). | supabase.com/pricing, /docs/guides/database/extensions/postgis |
| Render Postgres Free | — | Expires after 30 days. Not viable. | — | render.com/docs/free |

### 8c. Is Hangfire viable when the host sleeps? **No, not on Render Free + Neon Free.**

1. Hangfire's own docs: while the app is down, "your recurring tasks and delayed jobs will not be
   enqueued, and enqueued jobs will not be processed" (docs.hangfire.io, making-aspnet-app-always-running).
   Render Free stops the process after 15 idle minutes, so a 03:00 ingestion job only runs if a user
   happens to be awake then.
2. Keeping Render awake with an external ping makes it worse: Hangfire.PostgreSql polls the queue every
   **15 s** by default (`QueuePollInterval = TimeSpan.FromSeconds(15)` in `PostgreSqlStorageOptions.cs`),
   well under Neon's 5-minute idle window, so Neon never scales to zero. ESTIMATE: 0.25 CU × ~730 h ≈
   **182 CU-hours/month, above Neon's 100**, so the database would be suspended for the rest of the month
   around day 16. (Same effect from any always-awake process that touches the DB every few minutes.)
3. Hangfire would work on Supabase Free (no CU meter; activity prevents the 7-day pause), but the API host
   still has to be awake.

### 8d. GitHub Actions as the ingestion scheduler

| Item | Finding (docs.github.com) |
|---|---|
| Minimum interval | "Once every 5 minutes." Runs "can be delayed during periods of high loads"; queued jobs may be dropped. |
| Branch | Default branch only, latest commit. |
| Auto-disable | "In a public repository, scheduled workflows are automatically disabled when no repository activity has occurred in 60 days." |
| Cost, public repo | Standard GitHub-hosted runners free. |
| Cost, private repo (GitHub Free) | $12 of included compute/month (ESTIMATE: ~2,000 min on standard Linux at $0.006/min); then blocked unless a payment method is on file. |

**Recommendation for 8:** Next.js on **Vercel Hobby**; **Neon Free** for PostGIS; ingestion as a
**.NET console app run by a GitHub Actions cron** (e.g., nightly) that writes straight to Neon; **no
Hangfire in the MVP**. Run the ASP.NET Core API on **Render Free** only if the API is needed at all at MVP
stage, and accept the ~1-minute cold start, or let Next.js server components / route handlers read
Neon directly for read-only screens and cache with ISR so most page views never touch Render or Neon.
- A nightly 10-minute ingestion run is ~300 runner-minutes/month: free in a public repo, inside the $12
  allowance in a private one. Neon is awake only during ingestion and real traffic.
- Public-repo caveat: the 60-day auto-disable. Any commit resets it; a monthly "keepalive" commit or
  workflow is the usual fix.
- If background work must live inside the .NET app: use Supabase Free (no CU meter) or a paid always-on
  host; do not combine an always-on poller with Neon Free.
- Starts costing money: Vercel when the app becomes commercial (ads, subscriptions, paid partnerships) or
  exceeds Hobby limits (Pro $20/mo); Neon past 100 CU-h or 1 GB (paid plan price **UNVERIFIED**, not read);
  Render when the cold start becomes unacceptable (paid instance price **UNVERIFIED**, not read).

---

## 9. Images

| Option | Limits | Legal / practical | Source |
|---|---|---|---|
| **Next.js `<Image>` on Vercel Hobby** | 5,000 transformations, 300k cache reads, 100k cache writes / month. A transformation is billed on every cache MISS/STALE (unique source + size + format). Over the limit: new images return **402** and show `alt` text; cached ones keep working; no charge. | Remote images must be allowed via `remotePatterns`. With hundreds of venues × several widths, 5k/month is easy to exceed. | vercel.com/docs/image-optimization/limits-and-pricing |
| **`unoptimized` / plain `<img>`** | No Vercel quota used. | Serve source as-is. | nextjs.org/docs/app/api-reference/components/image |
| **Hotlink source images** (venue sites, Instagram CDN, etc.) | No storage, no bandwidth cost. | Practical: links break, hosts block hotlinking or rotate signed URLs. Legal: you still display someone else's copyrighted work. US courts are split on whether embedding infringes (Perfect 10 "server test" vs *Goldman v. Breitbart*, SDNY 2018); Canadian position **UNVERIFIED**. Not legal advice. | wsgr.com, newmedialaw.proskauer.com (2018-2021 commentary) |
| **Proxy / re-host** (download, resize, store) | Your storage + transfer. | Makes a copy: clearly needs a licence or permission. Safer legally only when you have rights (own photos, Wikimedia Commons with attribution, venue-supplied images, Google Places photos under Google's terms). | — |
| **wsrv.nl (images.weserv.nl)** | Free; 2,500 uncached images per 10 min per visitor IP (1-hour block if exceeded); cache 7-31 days server-side, 1 year browser. | Use "in your products is also permitted"; best-effort, no SLA; don't use their name in marketing; some origin domains are refused. It is a proxy, so the copyright question is the same as proxying. | wsrv.nl/faq |
| **Cloudflare Images (transformations)** | 5,000 unique transformations/month free; over that, new ones error (9422), cached still served, no charge; $0.50 per 1,000 after. | Requires Cloudflare setup. | developers.cloudflare.com/images/pricing |
| Cloudflare Workers (DIY proxy) | 100,000 requests/day, 10 ms CPU per invocation. | — | developers.cloudflare.com/workers/platform/pricing |

**Recommendation:** use only images you have rights to (own photos, Commons with attribution, or
venue-provided), pre-resized at ingestion into 2-3 fixed widths, stored as static assets (GitHub Pages or
R2), and rendered with `unoptimized`. That keeps the Vercel 5k quota out of the picture and avoids the
hotlinking question. If you must transform at request time, wsrv.nl is free and commercial-OK. Cost: $0.

---

## 10. AI for classification and explanations

| Provider / model | Free tier | Paid (per 1M tokens, input / output) | Notes | Source |
|---|---|---|---|---|
| Gemini 3.5 Flash-Lite | Yes | $0.30 / $2.50 | Free-tier content "used to improve our products"; paid is not. | aistudio.google.com/docs/pricing |
| Gemini 3.1 Flash-Lite | Yes | $0.25 / $1.50 | same | same |
| Gemini 2.5 Flash-Lite | Yes | $0.10 / $0.40 | same | same |
| Gemini 3.6 / 3.8 Flash | Yes | $0.75 / $3.75 to 2026-12-31, then $1.50 / $7.50 | same | same |
| Gemini 2.5 Flash | Yes (deprecated) | $0.30 / $2.50 | Reroutes on 2026-12-01. | same |
| Gemini free-tier rate limits | Shown per account in AI Studio, not on the docs page (**UNVERIFIED** numbers). | — | — | aistudio.google.com/docs/rate-limits |
| **Claude Haiku 5.5** (prompts ≤ 100k) | No free tier (new accounts get trial credits). | $0.10 / $0.50; Batch $0.05 / $0.25; cache hits $0.01 | Prompts > 100k: $0.50 / $2.50. | platform.claude.com/docs/en/about-claude/pricing |
| Claude Haiku 4.5 | — | $1 / $5; Batch $0.50 / $2.50 | — | same |

Recommendation: classify at ingestion only, never per page view, and store the output. ESTIMATE: 1,000
venues × ~1,500 tokens in / 200 out on Haiku 5.5 Batch ≈ $0.08 per full reclassification. Gemini free tier
is $0 but trains on your inputs (fine for public venue text) and has unpublished limits.

---

## Recommended $0 stack

| Concern | Choice | Key limit to watch |
|---|---|---|
| Map renderer | MapLibre GL JS (native clustering) | — |
| Basemap tiles | OpenFreeMap, custom warm style JSON in repo; fallback Protomaps Toronto PMTiles on GitHub Pages / R2 | OFM has no SLA; keep tile URL configurable |
| Geocoding | City Address Points (offline, daily) → Photon fallback → Geoapify Free | Geoapify 3,000/day; attribution |
| Walk time | Haversine × 1.3 ÷ 80 m/min, labelled "about" | Downtown vs ravine accuracy |
| Walk / transit directions | Deep links: Google Maps URLs, Apple Maps `/directions?mode=` | — |
| Transit data | TTC merged GTFS (nearest station), optional GTFS-RT alerts | GO data needs the Metrolinx legend |
| Parking | Green P 2019 locations + 2026 Parking Occupancy; rates labelled indicative | Data age; no real-time |
| Neighbourhoods | City "Neighbourhoods" (158 polygons) in PostGIS | OGL–Toronto attribution |
| Weather | ECCC City Page Weather, cached 15-30 min | "Experimental" collection |
| Frontend | Next.js on Vercel Hobby, ISR for read-only screens | Non-commercial clause; 5k image transforms |
| API | ASP.NET Core 10 on Render Free (optional at MVP) | 15-min sleep, ~1-min cold start |
| Database | Neon Free, PostGIS (PG17 3.5.7 / PG18 3.6.4) | 100 CU-h, 1 GB, 5 GB egress |
| Ingestion scheduler | GitHub Actions cron running a .NET console job | Public-repo 60-day disable; delays |
| Background jobs | None in-process (no Hangfire) | — |
| Images | Rights-cleared, pre-resized static files, `unoptimized` | — |
| AI | Haiku 5.5 Batch or Gemini Flash-Lite free tier, at ingestion only | Gemini free trains on inputs |
| Attribution screen | OSM + OpenMapTiles, OGL–Toronto, ECCC licence line, Metrolinx legend (if GO used), Geoapify (if used) | Required by several licences above |

## Costs money when…

| Trigger | What happens | First paid step |
|---|---|---|
| App shows ads, sells subscriptions or otherwise becomes commercial | Vercel Hobby and Open-Meteo free terms no longer fit | Vercel Pro $20/user/mo; switch weather to ECCC (free) |
| Neon compute > 100 CU-h/month (e.g. anything polling it every few minutes) | Compute suspended until next month | Neon paid plan (price **UNVERIFIED**) or Supabase Free |
| Neon storage > 1 GB or egress > 5 GB/month | Limit hit | Trim tables (do not store all 525k address points) or paid plan |
| Users won't tolerate ~1-min API cold start | Render Free unsuitable | Paid Render instance (**UNVERIFIED**) or Fly.io (~$2.19/mo smallest Machine) |
| Need in-app scheduled jobs (Hangfire) | Requires an always-on host and a DB without a compute meter | Paid host + Supabase Free/paid |
| > 5,000 new optimised images/month via `next/image` | New images 402 on Hobby | `unoptimized` + pre-resized assets (free) or Vercel Pro |
| Geocoding misses > 3,000/day | Geoapify Free exhausted | Geoapify $59/mo, or spread the backlog over days |
| Need precise routed walk times at scale | ORS Standard (2,000 directions/day) outgrown | Self-host Valhalla/OSRM (host cost) or pgRouting in Neon (CU cost) |
| OpenFreeMap stops or throttles | Map blank | PMTiles on GitHub Pages ($0) or R2 (free to 10M reads) |
| Private repo ingestion > ~2,000 runner-min/month | Actions blocked | Make repo public, or add payment method ($0.006/min Linux) |
| Want "live free spaces" for parking | No public data exists | Not purchasable from open data; would need a TPA agreement or a vendor such as TomTom (not priced here) |

### Gaps and open items
- **UNVERIFIED:** Vercel's definition of "non-commercial"; Open-Meteo paid price; ORS daily quotas (search
  snippets only) and ToS; Geoapify result-storage terms; Photon commercial terms; Neon and Render paid
  prices; Render free bandwidth; Apple legacy `dirflg` syntax; Transit app coordinate syntax; GO GTFS-RT;
  Toronto PMTiles extract size; Canadian law on hotlinking.
- **Decision for the owner:** whether the API needs to exist at MVP (Next.js reading Neon directly avoids
  Render's cold start), and whether the repo is public (free Actions, but 60-day auto-disable) or private
  ($12/month included compute).
- Fetch count: about 62 web fetches/searches plus about 20 single `curl` calls to keyless endpoints and the
  Toronto CKAN API.
