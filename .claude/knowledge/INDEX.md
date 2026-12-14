# Knowledge index

Quirks and gotchas, newest first. Each line: the fact, then where it came from.

## Launch (learned in M8, 2026-12-14)
- **An e2e that clicks the capsule after `page.reload()` must `settle(page)` first.** The capsule is
  prerendered without the query string and swapped for the live one on hydration; a click in that
  gap lands on `/map` with no context (round-trip spec failed 2 of 8; 10/10 with `settle`).
- **A workflow step without `shell:` runs `bash -e {0}`, with no pipefail.** `cmd | tee f` then
  hides cmd's exit code. Set `shell: bash` (it adds `-o pipefail`), as the ingest Health step does.
- **`vercel firewall rules add --condition '{json}'` must run from Git Bash.** PowerShell's native
  argument passing mangles the quotes ("Invalid condition JSON"). Hobby allows 1 rate-limit rule
  (of 3 custom rules) and 1 M checked requests a month; rules stage first, then `firewall publish`.
- **GitHub auto-merge is disabled on UmaisNisar/afield**: wait for checks (`gh pr checks --watch`),
  then `gh pr merge --merge`.

## AI enrichment, web side (learned in M7 part B, 2026-12-02)
- **e2e test-only rows in the database go through `web/test/db/e2e-scenarios.ts`**, seeded by
  `setupE2eDatabase` after the fixture loads. Use it when the page is server-rendered (event
  detail), where `page.route` can't help. Put the event's only slot past every horizon (45 days) so
  no feed, map or Surprise test sees it.
- **ECCC's `lop` is the likelihood of any precipitation**, snow included: never word it as "rain"
  ("Indoors, with rain or snow likely"). Review finding W2.
- **The weather reason almost never wins the top two terms.** weather_fit for indoor is +0.06,
  below timing (≥ 0.2 on Week) and uniqueness (0.4 × uniqueness): a test of the weather reason
  needs uniqueness 0 and a slot with no timing fact.
- **Ranking timings are JIT-sensitive.** The first test in a file measured 5 ms for what is 2.6 ms
  warm; compare variants on the same input in one file, after warm-up runs.
- **Never make the first feed wait for weather.** An 800 ms client wait (fetch starts after
  hydration) cost ~0.8–1 s of LCP (Week 3.14 → 2.1–2.5 s locally). The page ships the forecast with
  the HTML when `getWeather()` is already settled (one macrotask, no wait); the device ranks with
  what it has. e2e can't see such a wait unless the payload has features and the clock is paused
  (`weather-wait.spec.ts`).
- **A single −1…+1 axis for a two-sided attribute inherits the supply mix** (77 % indoor library
  programs): use one affinity per value, as for categories. With per-value affinities a taste that
  lives only in setting/social lifts an event by ≤ ~0.2·c, not into the top 10 of 592.

## Personalisation (learned in M6, 2026-12-01)
- **A threshold of 1 on a decayed count never holds for one event.** A save decays below 1 within
  milliseconds (90-day half-life), so "≥ 1 decayed save" needs two saves. `describe.savedMin` and
  `adjacency.savedMin` use 0.5 (one current save from the last 90 days).
- **Affinity isn't only from what the text names.** A family leans positive from saves later
  removed (+1.0 − 0.6), page opens (+0.05) and map taps (+0.1) too, so "Why am I seeing this" says
  "saving" only for current saves, and otherwise "from what you've saved, opened or tapped".
- **A bandit arm with no data must not be drawn from Beta(1,1)** and blended at another arm's
  weight: the feed swung 15–80 % familiar with no evidence. Each arm is shrunk by its own trials.
- **An e2e that loads the feed twice and compares must clear the signal log in between.** On a
  slow run, cards stay visible ≥ 1 s, impressions are recorded, novelty drops and the second feed
  legitimately differs (set and order). Reproduced on main with a 2.5 s dwell (3/3). `location.spec.ts`
  goes via `/saved` (no cards), calls `clearSignals`, then reloads. Under heavy machine load, other
  tests (axe on Discover, the map pin test) can hit their timeouts: re-run before suspecting code.
- **The slate's structure alone shows ≥ 4 families**, so the spec's echo-chamber check can't fail.
  `replay.test.ts` also checks the first 40 of More, which MMR and the wildcard allocation shape.
- **The medium sheet leaves ~375 px of body at 390 × 844** (480 px minus the handle/header and the
  body's padding). Three fixed 104 px Surprise cards plus a status line fit; a Shuffle button
  below them didn't (it sat under the fold), so it lives in the Sheet header's `action` slot.
- **Playwright's `click()` scrolls a sheet's inner scroll container** to reach the button, so
  `getBoundingClientRect` reports a shift that isn't one. Geometry checks inside a sheet compare
  `offsetTop`/`offsetLeft` (`surprise.spec.ts`).
- **Surprise e2e needs test-only Week events**: its rules depend on the hour (Close by: a start
  within 4 h; after 22:00 only nightlife). The spec opens the sheet from `/saved`, which embeds no
  listing, so Week is fetched through `page.route` (with service workers blocked).
- **Python `open(p, 'w')` on Windows writes CRLF.** The repo's blobs and this worktree are LF
  (`core.autocrlf=true` hides it in most diffs, but not all). Write with `newline=''` or bytes.

## Travel reference data (learned in M5, 2026-11-30)
- **CKAN robots.txt disallows `/dataset/*/resource/*/download/*` for every agent and allows
  `/api/`.** Datasets with a datastore copy can be read through `/api/3/action/datastore_search`
  (Parking Occupancy since M5; TPL programs, TPL branches and Neighbourhoods since 2026-12-01, via
  `CkanDatastore` in `Afield.Sources/Common/Ckan.cs`). City events, Green P 2019 and TTC GTFS have no
  datastore copy; a question to the City is drafted (`DATA_SOURCE_RESEARCH.md` §7).
- **datastore_search has no ETag/Last-Modified.** Detect change from the resource's
  `datastore_cache_last_update` (resource_show/package_show) and keep it as a session marker
  (`ISourceHttp.StoredMarker/SetMarker`, saved only on an ok run). TPL adds the ISO week to the
  marker so it re-reads at least weekly. Responses can carry `total_was_estimated: true`; a row count
  check against an estimated total proves nothing, so the reader refuses it.
- **GitHub Actions cron at :00 is unreliable**: the first two 6-hourly slots never fired and
  the third started 2 h 19 min late (2026-11-30/12-01).
- **Parking Occupancy** reports peaks above 100 % (6 lots at 2026 Q3, up to 235 %): stored as unknown,
  never capped. Green P 2019 joins to it on car-park number only ("1" ↔ "CP1"); 146 of 154 join.
- **TTC GTFS quirks:** Spadina's Line 1 platforms have no `parent_station`; Scarborough Centre is
  a parent station with no rail service after Line 3 closed; interchanges (Kennedy, Eglinton,
  Cedarvale, Finch West) are stored as one `subway` row listing every line. `stop_times.txt` is
  285 MB uncompressed: stream it (the full transit load is ~4 s, ~80 MB peak).
- **A missing reference is NULL, not `[]`** in `v_event_detail.transit/parking`: `[]` renders a
  confident "nothing nearby", so the view returns NULL until `reference_loads` says loaded, and the
  web hides the rows. Fixture DBs insert `reference_loads` rows with `travel.json`.
- **Grid columns need `minmax(0, 1fr)`** when items hold no-wrap (ellipsised) lines, or the page
  scrolls sideways on a phone (the wildcard block did on Week and Month). `discover.spec.ts` checks
  scrollWidth at 320/375/390 px with `isMobile`.
- **Cluster e2e** can't control the server's clock, so Today clusters are unit-tested only;
  `cluster.spec.ts` adds four labelled test-only events through route interception for Week.
## Map and location (learned in M4, 2026-11-30)
- **MapLibre GL 6 finds its worker via `import.meta.url`, which the bundler rewrites.** The build
  copies `maplibre-gl-worker.js` to `web/public/map/vendor/` (git-ignored, `predev`/`prebuild`,
  `scripts/copy-map-worker.mjs`) and the app points MapLibre at it, so the CSP keeps
  `worker-src 'self'` (no `blob:`).
- **OpenFreeMap terms (re-checked 2026-11-30):** free, keyless, commercial OK, no SLA; no automated
  collection beyond small user-started offline downloads. So the service worker never caches its
  tiles/glyphs, and every Playwright project blocks `tiles.openfreemap.org` (`map.spec.ts` also
  intercepts it).
- Headless Chromium needs SwiftShader for MapLibre's WebGL: the `map` Playwright project sets it
  (same rendering on CI, which has no GPU).
- Chromium reports **0 transfer bytes for lazily loaded chunks**; measure the Map tab's JS from the
  built files (gzip -6), not from the network panel.
- React Compiler lint rules flag memos that depend on objects parsed during render (e.g.
  `parseDiscoveryContext(...)`); memoise the parse itself.
- **`overflow: hidden` is still a scroll container.** On the map host it let the browser scroll the
  whole screen ~400 px when the sheet expanded, then slide back (every control jumped). Fixed boxes
  that must never move use `overflow: clip` (`MapHost.module.css`).
- **`next build` type-checks the e2e specs.** A mutation check whose build fails leaves the old
  `.next` in place, and the tests then "pass" against unmutated code. Check the build's exit code
  before trusting a mutation result.
- The map's viewport list is built from bounds that settle 300 ms after the camera stops; tests wait
  on `map-canvas[data-bounds]` containing the point, never on a timer.
- A chunk that fails while `navigator.onLine` is true means a page older than the latest deploy
  (or a dropped download): retrying the same file can't help, so `MapHost` offers Reload. Offline,
  it waits for "online".
- A local Postgres stopped by a host restart makes e2e fail with a bare `AggregateError`:
  `pwsh scripts/local-db.ps1 start`.
- Neon's `neighbourhoods` names are City names ("Kensington-Chinatown"); start points in
  `web/src/lib/geo/start-points.ts` use them so "from …" matches `Candidate.neighbourhood`.
## Discovery web tier (learned in M3, 2026-11-30)
- **Neon's pooler (PgBouncer, transaction mode) drops the `statement_timeout` startup parameter
  and doesn't apply `ALTER ROLE … SET` either**: through `-pooler` hosts `SHOW statement_timeout`
  is 0; direct connections get the role setting. The web relies on pg's client-side
  `query_timeout` (`web/src/lib/db/pool.ts`); `scripts/check-web-login.mjs` reports it as a NOTE.
- `web/scripts/check-web-login.mjs` with `AFIELD_WEB_DB_URL` set is the end-to-end proof that the
  web login can read the four views and nothing else. The URL for Neon lives in the untracked
  `web/.env.neon.local` (and Vercel env, production, sensitive).
- **Playwright starts `webServer` before `globalSetup`**, so a per-run test database URL can't
  reach it. `web/e2e/global-setup.ts` creates the fixture DB and starts `next start` itself.
- Real-data fixture (`web/test/fixtures/realdata.json`, from `web/scripts/snapshot-realdata.mjs`)
  is loaded **time-shifted in whole 30-minute steps**; an exact shift turned real 7 pm starts into
  "6:19 pm".
- After `history.replaceState`, Next's `useSearchParams` updates a tick late; the Discover screen
  keeps the value it just wrote until the router catches up, or chips flick back.
- Library programs are 77 % of events and their prices are unknown (no price field, no TPL
  "all free" policy). Never show them as Free; ranking gives them their own block and keeps
  library-only themes out (`web/src/lib/ranking/slate.ts`).
- `next dev` writes a `web/AGENTS.md`; delete it (not part of the repo).
- Measuring Discover: `scratchpad`-style script with CDP throttling (4× CPU, 9 Mbit/s, 150 ms)
  gave LCP 1.5–1.9 s; JS ~166 KB gz of own code (budget 150, documented exception).

## Ingestion (learned in M2, 2026-11-30)
- **Parallel agents building the same .NET solution clash on `obj/` locks.** Give each its own
  output: `dotnet test -p:UseArtifactsOutput=true -p:ArtifactsPath=R:/repos/toronto-discovery/ingest/.artifacts/<name>`.
  The path must be **inside the repo**: the tests find `db/migrations` by walking up from the
  test binary. `.artifacts/` is git-ignored.
- Concurrent test suites on one local server can hit `XX000: tuple concurrently updated` while
  0003 grants roles (roles are cluster-wide). It's a race between suites, not a bug. Re-run.
- **City feed quirks:** a single-date event that runs past midnight also appears as a second row
  on the end date (about 108 "phantom" rows; dropped). Weekly schedule entries start on Sunday.
  117 rows have two venues; they're split into `{submission_id}#n`, one event per venue.
- **TPL:** audiences are Adults (18+), Older Adults, Younger Adults (18-24), Teens (13-17), School
  Age Children (6-12), Preschool Children (0-5); there is no all-ages value. Some programs are
  listed twice, once under "<branch> - Closed". Branch names are bare ("Weston"), so the
  connector appends "Library". All 108 branch names join to `library-branch-general-information`.
- **Real volume (2026-11-30):** City 162 events in 7 days, TPL 445 after the audience filter.
  TPL is about 55 % `learn-make`, so Discover will be library-heavy unless ranking diversifies (M3).
- Neighbourhoods GeoJSON fields are `AREA_SHORT_CODE` and `AREA_NAME` (158 MultiPolygons).
- A source counts as due 30 min before its interval ends, or cron jitter would halve its rate.
- Local psql: `R:\tools\afield-pg\pgsql\bin\psql.exe -w` with `PGPASSWORD` set. Without `-w`
  and the variable, it waits for a password prompt forever.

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
  Inside it, `gps_lat`/`gps_lng` are usually numbers but **some rows quote them** (`"43.6505"`):
  9 of 347 current submissions on 2026-12-13, including the featured Distillery Winter Village. Reading
  numbers only silently rejected them as `NoLocation`; `CityMapping.Number` now accepts both.
- City rows carry `featured_event` (Yes/No): the City's own pick of headline events (11 of ~347 current
  submissions on 2026-12-13: Distillery Winter Village, Skate by the Lake, the big winter markets).
  Stored as `attributes.featured` (source), read as `facts.featured`: a +0.25 score term and the
  "Big this season" block (`.claude/plans/big-events.md`).
- **A City "Daily" event is one row per day**, so a 7-week market became a `series` of ~50 and scored
  uniqueness 0.10 (below a one-off library talk's 0.9). A series on ≥ 85 % of the days of a ≥ 7-day
  span now scores as a run (0.6). It also lifts museum exhibitions and theatre runs listed daily; no
  TPL series qualifies (densest 64 %).
- **Changing an ingest rule doesn't re-score stored events** unless the payload changes:
  `Payload.RulesVersion` is folded into the hash, so bump it with any rule that changes stored output.
  A source that answers 304 is still not re-read; production catches up on the feed's next change.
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
