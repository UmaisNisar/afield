# Knowledge index

Quirks and gotchas, newest first. Each line: the fact, then where it came from.

## Web (learned in M1, 2026-11-29)
- **Build and test `web/` from `R:\repos\toronto-discovery\web`, never through the
  `C:\Users\umais\source\repos\…` junction.** A build made through the junction mixes the two
  paths (`…\web\R:\repos\…\.next\routes-manifest.json` ENOENT), and `next start` / e2e then
  fail with a webServer timeout.
- **Next 16 no longer prints per-route JS sizes** in `next build`. Measure in the browser (sum
  the gzipped script transfers on `/`). The M1 empty shell is already ~144 KB gz against a 150 KB
  budget.
- When calling `history.replaceState` yourself in Next 16, pass `null` as the state, not Next's
  own state object, or the router ignores the URL change and tabs don't update.
- `@axe-core/playwright` pulls in a newer `playwright-core`, which breaks types against a pinned
  `@playwright/test`. `web/package.json` pins it with `overrides`.
- Playwright is pinned to 1.63.0 because it reuses the locally installed
  `chromium_headless_shell-1243`. The CDN download has timed out on this machine. CI installs its
  own with `--only-shell`.
- `PosterFallback` needs `clearTop` wherever glass circles float over it (event detail),
  otherwise the big word sits under the back button.

## Database (M1 review)
- `real` scores break thresholds: `0.35::real >= 0.35` is **false**, so scores are
  `numeric(4,3)`.
- PostGIS has no `ST_Contains(geography, geography)`. For point-in-neighbourhood on geography
  columns, use `ST_Covers` or `ST_Intersects`.
- `tstzrange(start, NULL)` means "never ends". Occurrences carry a trigger-maintained
  `effective_ends_at` (end, or start + 3 h) for range queries and cleanup.
- Neon roles created from its console or CLI join `neon_superuser`. Least-privilege roles must be
  created with SQL.
- This laptop can't run Docker (virtualization off). Use `scripts/local-db.ps1`, which copies
  `libwinpthread-1.dll` from Git for Windows because PostGIS needs it and neither zip ships it.

## Infrastructure (M1)
- Neon project `afield` (`super-wind-04910223`, aws-us-east-1) was created on **PG18** because
  neonctl defaults to it. Local Docker matches it with `postgis/postgis:18-3.6`. Use
  `--pg-version` explicitly next time.
- Neon's default `postgresql://` URI includes `channel_binding=require`, but Npgsql takes keyword
  connection strings, so `Afield.Ingest` converts URIs.

## Data sources (verified 2026-11-29)
- **City Festivals & Events JSON is 247 MB, uncompressed, with no datastore API**, and holds about
  29k occurrence rows including the past. It does send an `ETag`, so use a conditional GET plus a
  streaming parse. The 6 MB XML resource on the same dataset is a **2014–2016 archive**, not a
  lighter feed. (CKAN `package_show?id=festivals-events`)
- City feed coordinates are in `event_locations[].location_gps` (a JSON string). `geo_lat`/
  `geo_long` are empty. Images give `bin_id`/`file_name` with no URL. (DATA_SOURCE_RESEARCH §2.1)
- TPL events feed has no coordinates and no descriptions. Join to `library-branch-general-information`
  for geo. It's about 48 % children's programming, so filter on `Audiences`.
- Green P parking dataset is frozen at 2019 ("Will not be Refreshed"). Current capacity and
  occupancy come from `parking-occupancy` (quarterly, no coordinates).
- Ticketmaster docs conflict on the rate limit (5 vs 2 rps), so design for 2. Its terms require
  removing content within 24 h on request, so sync daily and drop missing events.

## Platform
- Hangfire + Render Free + Neon Free don't mix: no jobs while the host sleeps, and keeping it
  awake burns Neon's 100 CU-h. Use a GitHub Actions cron instead.
- The OSRM public demo's `/foot/` profile returned car routing, and its terms are non-commercial.
- Open-Meteo's free tier is non-commercial. ECCC GeoMet City Page Weather allows commercial use.

## iOS / CSS (carried over from other projects)
- iOS reads `apple-mobile-web-app-status-bar-style` only at Add to Home Screen, so changing it
  needs a reinstall.
- Tailwind v4 / Lightning CSS drops a `backdrop-filter` + `-webkit-backdrop-filter` pair whose
  values differ. Write one var-driven declaration.
- iOS 26.5+ haptics only fire on a real tap on a native switch. The workaround is an invisible
  label + switch overlay (see the Even project's `lib/haptics.ts`).
