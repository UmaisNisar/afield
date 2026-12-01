# M5 release readiness and data-source compliance (2026-12-01)

Scope: the owner's "M5 Release Readiness & Data-Source Compliance Gate" brief. Nothing on Neon,
nothing deployed, nothing committed. M3, M4 and M5 remain uncommitted on `m5/travel`.

## Evidence gathered (live, 2026-11-30/12-01)

- **robots.txt** of `ckan0.cf.opendata.inter.prod-toronto.ca` (fetched):
  ```
  User-agent: *
  Disallow: /dataset/$
  Disallow: /dataset/*$
  Disallow: /dataset/*/resource/*/download/*
  Allow: /dataset/*/resource/*/view/*
  Allow: /api/
  ```
  `/datastore/dump/<id>` matches no rule (allowed by default). `open.toronto.ca/robots.txt` only
  blocks `/wp-admin/`.
- **Licence**: every dataset below is `open-government-licence-toronto` (package_show). The licence
  text (open.toronto.ca/open-data-licence/, fetched) grants a "worldwide, royalty-free, perpetual,
  non-exclusive licence to use the Information, including for commercial purposes" and the freedom to
  "copy, modify, publish, translate, adapt, distribute or otherwise use the Information in any medium,
  mode or format for any lawful purpose", subject to attribution ("Contains information licensed under
  the Open Government Licence – Toronto" where no specific statement is given) and exemptions
  (personal information, third-party rights, names/logos/official marks, non-endorsement). **It says
  nothing about how the Information may be retrieved**: it neither permits nor forbids automated
  access, and it does not mention robots.txt. The portal FAQ describes only the manual "Download" tab.
- **Datastore availability** (package_show `datastore_active` per resource):

| Dataset (package) | Provider | DataStore copy? |
|---|---|---|
| Festivals & Events (`festivals-events`) | City, Economic Development & Culture | **No** (JSON file only, 248,348,694 bytes, "Real-time") |
| Library Branch Programs and Events Feed (`library-branch-programs-and-events-feed`) | Toronto Public Library | **Yes** (`tpl-events-feed`, 6,293 rows, same field names as the JSON) |
| Library Branch General Information (`library-branch-general-information`) | Toronto Public Library | **Yes** (`tpl-branch-general-information`, 112 rows, Lat/Long + geometry) |
| Neighbourhoods (`neighbourhoods`) | City, SDFA | **Yes** (`Neighbourhoods`, 158 rows, AREA_SHORT_CODE/AREA_NAME/geometry) |
| Green P Parking (`green-p-parking`) | Toronto Parking Authority | **No** (2019 JSON, 274,002 bytes, "Will not be Refreshed") |
| Parking Occupancy (`parking-occupancy`) | Toronto Parking Authority | **Yes** (already read via datastore_search since M5) |
| TTC merged GTFS (`merged-gtfs-ttc-routes-and-schedules`) | TTC | **No** (completegtfs.zip, 67,548,976 bytes, quarterly) |

- CKAN API responses carry no ETag/Last-Modified; the `/download/` files do (one HEAD request to the
  TPL JSON download URL was made during this audit to confirm that; no other request to a
  disallowed path).
- Our client identifies itself: `User-Agent: Afield/0.1 (+https://afield-pink.vercel.app)`, rate
  limited per source, retries only on 5xx/timeouts, never on 403/429.

## Production observation (not a compliance item)

The `ingest` workflow (cron `0 */6 * * *`) skipped its first two slots (2026-11-30 18:00Z and
12-01 00:00Z: no run at all). The first scheduled run started 2026-12-01 08:19Z and succeeded
(City: 419 fetched, 30 created, 25 updated; TPL: unchanged). GitHub delays or drops schedules at
the top of the hour under load, so run times are irregular; a dropped run sends no alert, because
health runs inside the job. Optional hardening when M3 is merged: move the cron off the hour (for
example `17 */6 * * *`). For M5 activation, use a manual `force` run rather than waiting for the
schedule (runbook §6 step 2).

## Source-by-source assessment

"Access" is how ingestion reaches the data **after** this gate's changes (see Outcome for what moved).
All metadata lookups (`package_show`) use `/api/3/action/`, which robots.txt allows.

| # | Source | Endpoint and method | Frequency | robots.txt | API alternative | Status |
|---|---|---|---|---|---|---|
| 1 | City Festivals & Events (City EDC) | `package_show` → `GET /dataset/9201…/resource/8900…/download/file.json`, conditional (ETag), streamed | ≤ every 6 h; a 304 when unchanged, ~248 MB when changed (the feed is "Real-time", so most runs download) | **Disallowed path** | None on this host (no DataStore copy) | **Unresolved** → ask the City |
| 2 | TPL programs (TPL) | `datastore_search` on `tpl-events-feed`, paged, sorted by `_id` | ≤ every 12 h (TPL sync interval); skipped when the resource's datastore refresh time is unchanged | Allowed (`/api/`) | This is the API | **Moved** (pending tests) |
| 3 | TPL branches (TPL) | `datastore_search` on `tpl-branch-general-information` | with each TPL programs read | Allowed | This is the API | **Moved** (pending tests) |
| 4 | Neighbourhoods (City SDFA) | `datastore_search` on `Neighbourhoods` | Only when the table is empty (once) | Allowed | This is the API | **Moved** (pending tests) |
| 5 | Parking Occupancy (TPA) | `datastore_search`, change detection from package_show | Checked ≤ daily; read when the resource changes (quarterly) | Allowed | This is the API | Compliant since M5 |
| 6 | Green P 2019 (TPA) | `GET …/download/green-p-parking-2019.json` (274 KB) | Only when Parking Occupancy changed (≈ quarterly) | **Disallowed path** | None (frozen file, "Will not be Refreshed") | **Unresolved** → ask the City; fallback: ship a manually downloaded copy (the licence allows copying and redistribution) |
| 7 | TTC merged GTFS (TTC) | `GET …/download/completegtfs.zip`, conditional (ETag), one attempt | Conditional GET daily (304 most days); 67.5 MB when changed (quarterly) | **Disallowed path** | None on this host | **Unresolved** → ask the City |
| – | Ticketmaster Discovery API | `app.ticketmaster.com/discovery/v2/events.json`, API key | Not active (no key configured) | n/a (API) | n/a | Not in production; its terms remain unverified (§7 gaps) |

What the licence settles: use, reuse, redistribution and commercial use of the data, with attribution
(TTC and Toronto Parking Authority are credited in Privacy → Sources and credits; the City and TPL
since M3). What it does not settle: whether scheduled automated retrieval from `/download/` URLs is
acceptable given the portal's robots.txt. robots.txt is a crawler-directive convention (RFC 9309),
not a licence term, and the City's own FAQ points people at those same download links; but it is the
operator's only published statement about automated access, and it covers `User-agent: *`. Neither
reading is safe to assume, so the question goes to the City.

## Email draft (NOT sent; owner approval required)

To: opendata@toronto.ca
Subject: Automated retrieval of three Open Data datasets (Festivals & Events, Green P, TTC GTFS)

Hello Open Data team,

I'm building Afield, a free mobile web app (https://afield-pink.vercel.app) that helps people in
Toronto find things to do. It shows event times and places, with the nearest TTC station and Green P
lots, and credits the data under the Open Government Licence – Toronto.

A scheduled job (GitHub Actions) retrieves the data. Your portal's robots.txt allows `/api/` and
disallows `/dataset/*/resource/*/download/*`. Wherever a dataset has a DataStore copy, we already use
`/api/3/action/datastore_search`: Library Branch Programs and Events Feed, Library Branch General
Information, Neighbourhoods and Parking Occupancy. Three datasets have no DataStore copy, so we
currently fetch their files from the download URLs:

1. Festivals & Events (`festivals-events`), resource "Festivals and events json feed"
   (`…/resource/8900fdb2-7f6c-4f50-8581-b463311ff05d/download/file.json`, about 248 MB).
   At most every 6 hours, as a conditional GET (If-None-Match).
2. Green P Parking (`green-p-parking`), resource "green-p-parking-2019"
   (`…/resource/8549d588-30b0-482e-b872-b21beefdda22/download/green-p-parking-2019.json`, 274 KB).
   About once a quarter, when Parking Occupancy changes.
3. Merged GTFS – TTC Routes and Schedules (`merged-gtfs-ttc-routes-and-schedules`), resource
   "Complete GTFS" (`…/resource/c920e221-7a1c-488b-8c5b-6d8cd4e85eaf/download/completegtfs.zip`,
   about 68 MB). A conditional GET once a day; the full file downloads only when it changes.

Each request is identified with `User-Agent: Afield/0.1 (+https://afield-pink.vercel.app)`, is
rate-limited, and is never retried after a 403 or 429. Download URLs are looked up through
`package_show` each time, not hard-coded.

Could you confirm:
- Is scheduled automated retrieval of these three files through the download URLs acceptable, given
  the robots.txt rule?
- If not, what method do you recommend? For example: another endpoint, a DataStore copy of Festivals
  & Events, or a different schedule.
- Is the frequency above acceptable, or would you prefer a lower cadence or a rate limit?
- Green P 2019 will not be refreshed. Is keeping a static copy in our app (with attribution) your
  preferred approach for it?

Thank you,
[Name]
[Contact email]

## Outcome (2026-12-01)

- **Moved to `/api/3/action/datastore_search`:** TPL programs, TPL branches, Neighbourhoods (shared
  reader `CkanDatastore` in `ingest/Afield.Sources/Common/Ckan.cs`). Parity on real data: TPL
  built with the old run's clock = the old run exactly (1,260 fetched; all 1,236 stored ids, 0 field
  differences; the 24 extra are the ones that run rejected). Neighbourhoods 158/158, all geometries
  `ST_Equals`. Only API URLs were requested.
- **Guards against a partial read** (the pipeline unlists what a successful run doesn't return): exact
  total (estimated totals refused), no duplicate or non-numeric `_id`, total stable across pages, page
  cap, no empty page early, both refresh stamps unchanged after the read, and the table's first and
  last rows re-read and compared. A failure fails the run, keeps the data and stores no marker.
- **Change detection:** no ETag on the API, so a marker (`id@datastore_cache_last_update|metadata_modified`
  + ISO week) is stored with the HTTP state on ok runs only; TPL skips when it is unchanged and re-reads
  at least weekly.
- **Review** (independent): 0 critical, 0 high, 1 medium (refresh check relied on one stamp → fixed with
  both stamps + first/last-row check), 3 low (two untested guards → tested, one of which exposed a
  wrong exception type, fixed; circular datastore-format test → left, mitigated by the real-data parity
  run; branches not in the marker → covered by the weekly re-read), 2 info.
- **Tests:** `dotnet test ingest` 588 passed, 3 skipped (was 562/3); 0 build warnings. Deliberate
  breaks: refresh check + duplicate check (3 failures), weekly re-read (1), first/last-row check (4).
- **Unresolved:** City events, Green P 2019, TTC GTFS (no API copy) → email draft above, not sent.

## Owner decisions (2026-12-01)

- **M3 and M4 accepted.** Committed from the snapshots: M3 `adf8ef3` on `m3/discovery` (PR #2), M4
  `7c22ae1` on `m4/map` (the M4 tree matches the deployed copy file for file).
- **robots.txt risk for M5: explicitly accepted by the owner** for City events, Green P 2019 and TTC
  GTFS. The email draft stays available, unsent.
