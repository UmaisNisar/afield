# Technical Architecture

**Status:** proposed and awaiting owner approval. The decision in §1 deviates from the brief's
default ("ASP.NET Core REST API + Hangfire"), and the reasons are given there. Evidence for every
service choice is in `docs/research/PLATFORM_SERVICES.md` (verified 2026-11-29).

## 1. The key decision: no always-on API in the MVP

### What the research found
- **Render Free** stops a .NET service after 15 idle minutes, and waking it takes about a minute.
  That's an unacceptable first load for a "decide in 40 seconds" app.
- **Hangfire can't schedule while the host sleeps** (Hangfire's own docs). Keeping the host awake
  means Hangfire.PostgreSql polls every 15 s, which stops **Neon Free** from ever scaling to zero.
  That's roughly 182 CU-hours a month against a 100 CU-hour allowance, so the database would be
  suspended around day 16.
- The only $0 always-on .NET hosts are Azure F1 (60 CPU-minutes a day, "production not supported")
  or none. Fly.io's smallest machine costs about $2.19 a month.

### Recommended shape (Option A)

```
          GitHub Actions cron (every 6 h)
                     │  runs
                     ▼
     ┌───────────────────────────────┐     writes      ┌───────────────────────┐
     │ .NET 10 ingestion worker      │ ──────────────▶ │ Neon Postgres +       │
     │ connectors → normalise →      │                 │ PostGIS (Free)        │
     │ geocode → dedup → quality →   │                 │ read model: SQL views │
     │ enrich → expire               │                 └──────────┬────────────┘
     └───────────────────────────────┘                            │ read-only role
                                                                  ▼
                           ┌───────────────────────────────────────────────────┐
                           │ Next.js 16 on Vercel Hobby                        │
                           │ • route handlers read Neon (serverless driver)    │
                           │ • responses cached (revalidate 10 min) at the CDN │
                           │ • candidate sets: ~150–400 events per horizon     │
                           └──────────────────────┬────────────────────────────┘
                                                  │ JSON (cacheable, anonymous)
                                                  ▼
                           ┌───────────────────────────────────────────────────┐
                           │ PWA on the phone                                  │
                           │ • personal ranking + slate composition (TS)       │
                           │ • profile, signals, saves in IndexedDB            │
                           │ • MapLibre + OpenFreeMap tiles                    │
                           └───────────────────────────────────────────────────┘
```

- **.NET keeps the heavy, testable domain work:** connectors, normalisation, geocoding, dedup,
  quality, enrichment and expiry. This is the part where C#'s typing and xUnit pay off most.
- **No .NET API process at runtime.** The web tier reads a small, explicit read model (SQL views)
  through a read-only Postgres role. **The contract between the two halves is the schema of those
  views**, versioned in migrations and checked by a contract test.
- **Personal ranking runs on the device.** The server sends an anonymous candidate set, already
  scored on *non-personal* features (quality, uniqueness, timing). The phone adds relevance,
  proximity, the bandit allocation and diversity. Effects:
  - First load never waits on a cold API, and the candidate JSON is CDN-cached and shared by all
    users.
  - The profile **never leaves the device**, which is stronger privacy than the earlier
    "send the profile per request" design.
  - One ranking implementation (TypeScript) serves feed, map and Surprise, unit-tested with Vitest.
- **Neon stays mostly asleep:** it wakes for ingestion runs (~4 × 10 min a day) and for CDN cache
  misses. Estimate: < 25 CU-hours a month.

### Alternatives (owner's call)

| Option | Shape | Cost | Downsides |
|---|---|---|---|
| **A (recommended)** | Above | $0 | Ranking in TS, not C#. The "backend API" is Next route handlers. |
| B (ORBIT pattern) | ASP.NET Core API on Render Free behind Next's fetch cache, with ingestion still on Actions | $0 | Cold starts on cache misses (~1 min), two hops, and personal ranking still has to be client-side or slow |
| C | ASP.NET Core API always on (Fly.io smallest, or Render Starter) | ~$2–7 a month | Costs money, and always-on DB polling pushes Neon past its free tier, so it needs Supabase or a paid DB |

Option A grows naturally into B or C later: the domain library is already .NET, so adding
`Afield.Api` (for accounts, sync or natural-language search) is an extra project, not a rewrite.

## 2. Repository layout (monorepo)

```
afield/
├── web/                         Next.js 16 + React 19 + TypeScript (PWA)
│   ├── src/app/                 routes: / (Discover), /map, /saved, /e/[id]/[slug]
│   ├── src/app/api/             route handlers: candidates, event, events-by-ids, search, weather
│   ├── src/lib/ranking/         pure TS: score, slate, bandit, explanations (Vitest)
│   ├── src/lib/profile/         IndexedDB signal log + profile folding
│   ├── src/lib/db/              read-only queries against the read-model views
│   ├── src/components/          design-system components (no UI kit)
│   ├── src/styles/tokens.css    DESIGN_SYSTEM.md tokens
│   └── e2e/                     Playwright (default headless Chromium only)
├── ingest/                      .NET 10 solution
│   ├── Afield.Domain/           event model, normalisation, dedup, quality (no I/O)
│   ├── Afield.Sources/          one folder per connector (IEventSource)
│   ├── Afield.Ingest/           console host: pipeline, geocoding, DB writes, migrations runner
│   └── Afield.Tests/            xUnit: domain + connector fixtures (recorded payloads, no network)
├── db/migrations/               numbered plain SQL (schema, views, roles)
├── docker-compose.yml           local PostGIS (postgis/postgis:18-3.6, host port 54320)
├── docs/
└── .github/workflows/           ci-ingest.yml + ci-web.yml (path-filtered), db-migrate.yml
                                 (manual, owner-run), ingest.yml (cron, added in M2)
```

## 3. Stack choices

| Concern | Choice | Why |
|---|---|---|
| Web framework | Next.js 16 (App Router), React 19, TypeScript strict | Brief's default, and the owner's other projects use it |
| Styling | CSS custom properties (tokens) + CSS Modules, no UI kit | The brief requires a custom design. Tailwind is optional later, but tokens come first. |
| Sheets and gestures | **Changed in M1:** our own `Sheet` built on the native `<dialog>` element (inert background, Escape, focus return, swipe down on the handle). No `vaul` dependency. The map's 3-detent sheet will be a separate component in M4. | Fewer dependencies and native accessibility. iOS Safari's close animation is instant (no `allow-discrete` support); the open animation runs. |
| Map | MapLibre GL JS **6.18.0** (pinned) + OpenFreeMap vector tiles, with a warm style JSON in the repo (`web/public/map/style.json`, provenance in its README) and the style URL in config (`NEXT_PUBLIC_MAP_STYLE_URL`). MapLibre's worker is copied same-origin to `/map/vendor/` at `predev`/`prebuild`, so the CSP needs no `blob:`; the only CSP change is `connect-src https://tiles.openfreemap.org`. | Keyless, no view limits, commercial OK (terms re-checked 2026-11-30: no SLA, may discontinue, no automated collection, so tiles are never prefetched or cached by the service worker). Fallback: Protomaps Toronto PMTiles on GitHub Pages (not built). |
| DB driver (web) | **Changed in M3:** `pg` (node-postgres), server-only, against Neon's **pooled** host as the `afield_web` login | One driver for local Postgres (integration tests, e2e on a real-data fixture) and Neon; `@neondatabase/serverless` needs a WebSocket proxy to talk to a plain local Postgres. The pooler (PgBouncer) absorbs per-invocation connections; responses are CDN-cached so Neon sees few queries. |
| Ingestion data access | Npgsql + Dapper, raw SQL upserts | Bulk upserts and PostGIS SQL are clearer than an ORM here |
| Migrations | Plain SQL files applied by a ~50-line runner in `Afield.Ingest` (tracks a `schema_migrations` table) | One source of truth that both halves can read |
| Geometry | PostGIS `geography(Point,4326)`, `ST_DWithin`, `ST_Covers` (geography has no `ST_Contains`) | |
| Local DB | Postgres 18 + PostGIS 3.6 on `localhost:54320`, either Docker `postgis/postgis:18-3.6` (`docker compose up -d db`) or, where Docker can't run, the portable build from `scripts/local-db.ps1` (no admin rights; the owner's laptop has virtualization disabled) | Matches prod (changed in M1 from 17-3.5 because Neon created the project on PG18) |
| Prod DB | Neon Free, project `afield` (`super-wind-04910223`), aws-us-east-1, **PG18 + PostGIS 3.6**, compute fixed at 0.25 CU | 100 CU-h, 1 GB. Don't load the 525k address points into it. |
| Scheduler | GitHub Actions cron (private repo, $12 of included minutes, about 1,200 min/month needed) | No always-on host needed |
| Weather | ECCC MSC GeoMet City Page Weather (commercial use OK), cached 30 min | Open-Meteo's free tier is non-commercial |
| AI (Phase 7) | **Chosen in M7:** the Gemini API free tier (default model `gemini-2.5-flash-lite`, a placeholder the owner confirms at G1), batch classification at ingestion only, plain `HttpClient` (no SDK, no new package). **Rejected:** Claude Haiku 5.5 Batch (~$0.08 per full reclassify), because the budget is a hard $0 (hard rule 8). | Never per request. Results stored with `ai:` provenance. The $0 guard is a key from a Google project with **no billing account** (`docs/runbooks/AI_ENRICHMENT.md`), plus code-side caps: non-preview Lite-only allowlist, 15 requests a run, 60 a day, stop on the first 429. |
| Logging | .NET: `Microsoft.Extensions.Logging` JSON console (Actions logs) plus a `source_runs` table. Web: Vercel logs with a coordinate-scrubbing middleware | |

## 4. Read-model API (Next route handlers)

| Route | Returns | Cache |
|---|---|---|
| `GET /api/candidates?h=today\|week\|month` | Every eligible event in the horizon window, one entry per event with its slots in the window (shape: `Candidate` in `web/src/lib/contracts.ts`). **Changed in M3:** no `f=` and no 400 cap: filters run on the device, so one payload per horizon is shared by everyone and filters work offline | CDN 10 min (`s-maxage=600, stale-while-revalidate=3600`) |
| `GET /api/e/{id}` | Full detail: description, venue, occurrences, parking nearby, transit station, source attribution | CDN 30 min |
| `POST /api/events/by-ids` | Status refresh for saved ids (≤ 200 ids) | No cache. The body holds only ids. |
| `GET /api/search?q=` | Title, venue and neighbourhood matches (tsvector + trigram) | CDN 5 min per query |
| `GET /api/weather` | ECCC Toronto now + 24 h | CDN 30 min |
| `GET /api/neighbourhoods` | Simplified polygons (static) | Build-time static |

Map queries reuse `/api/candidates` (the whole of Toronto is small), filtering the viewport
client-side. If Month candidates grow past ~1,500, add `bbox=` and server-side clustering.

Validation: every query parameter and body is parsed by a small hand-written validator (M3: four
tiny shapes didn't justify zod), and unknown values are rejected with a 400 and a generic message.

**Horizon windows (M3).** A Toronto *going-out day* ends at 05:00, so late-night events belong to
"tonight". Today = now → the next 05:00; This week = seven going-out days; This month = thirty.
One module (`web/src/lib/time/horizon.ts`) serves the server query and the device, DST-safe.

## 5. Ingestion runtime

- `ingest.yml`: cron `0 */6 * * *` (plus manual dispatch). Steps: checkout, set up .NET, run
  `dotnet run --project ingest/Afield.Ingest -c Release -- ingest --all`. The connection string comes from an Actions secret (`NEON_INGEST_URL`,
  a write role).
- City feed (247 MB JSON, no gzip, no datastore): a conditional GET (`If-None-Match` with the ETag)
  skips unchanged runs. Otherwise stream-parse with `Utf8JsonReader` over the response stream,
  keep only occurrences from today onward, and group by `submission_id`. The 247 MB file is never
  held in memory.
- Per-source timeouts and a run budget of ≤ 15 min. Each source run is isolated, so one failure
  doesn't stop the others. A failed run never unlists events (see `EVENT_DATA_MODEL.md` §6).
- Address geocoding (**deferred in M2**): every M2 source already carries coordinates (City feed
  98 % via `location_gps`, TPL via the branch dataset join, Ticketmaster venues), so the Address
  Points + Photon geocoder would have no caller yet. Events without coordinates are rejected and
  counted (`no_location`). When a source without coordinates arrives (the venue connector), the
  plan stands: the City Address Points CSV downloaded to the runner, cached between runs with
  `actions/cache`, and matched in memory, with misses going to Photon (1 req/s, cached forever in
  `geocode_cache`).
- Runs per source are gated by `sources.sync_interval` (City 6 h, TPL 12 h, Ticketmaster 24 h), so
  the 6-hourly cron mostly does conditional GETs. Owner setup steps: `docs/runbooks/NEON_SETUP.md`.
- Alerting: if a source has no `ok` run in 2× its interval, the workflow fails and GitHub emails
  the owner.
- AI enrichment (M7): an `Enrich` step after `Ingest` runs `enrich` when the variable
  `AI_ENRICH_ENABLED=true` and the secret `GEMINI_API_KEY` are set (without the secret it only
  re-applies cached labels). It sends only new or changed
  events (an input hash per event), 30 per request, at most 15 requests, stops on the first 429,
  stops starting requests after 5 min (45 s per request; step timeout 7 min; job timeout raised from 20 to 30 min),
  logs every run in `enrichment_runs` and never fails the job; `health` only prints its last run.
  Runbook: `docs/runbooks/AI_ENRICHMENT.md`.

## 6. Security

- **DB roles** (NOLOGIN groups from `0003_roles.sql`, view grants from `0004`): `afield_write`
  (read/write on tables, for the ingestion login) and `afield_read` (schema USAGE plus SELECT on
  the four read-model views **only, never on tables**). The web login `afield_web` is a member of
  `afield_read`, so it can read the views and nothing else. Views run with their owner's rights
  (`security_invoker = false`), which is what lets them read tables the web role can't.
  Login roles and passwords are never in migrations: the owner creates `afield_ingest` and
  `afield_web` with the SQL in `docs/runbooks/NEON_SETUP.md` (Neon roles created from its console
  or CLI join `neon_superuser`, so they can't be least-privilege). `afield_owner` is used only by
  the manual `db-migrate` workflow. Secrets live in Actions secrets and
  Vercel env vars, never in the repo.
- **Input validation:** a hand-written validator on every route (§4). Ingested HTML is sanitised to plain text, and source
  URLs are validated as `https:` before rendering as links.
- **Content Security Policy:** self, plus OpenFreeMap tiles, allowlisted image hosts
  (Ticketmaster CDN, Wikimedia), and the ECCC API (server-side only).
- **No user data on the server** (`PRIVACY.md`), so there's no auth surface in the MVP.
  `POST /api/events/by-ids` is bounded (≤ 200 ids, ≤ 16 KB body, one indexed query, `no-store`).
  It is rate-limited at the edge to 30 requests per 60 s per IP (Vercel WAF rule "by-ids rate
  limit", M8; Hobby includes one rate-limit rule). Over the limit the client keeps its offline
  snapshot. Launch status: `LAUNCH_CHECKLIST.md`.

## 7. Images (constrained by rights, see `DESIGN_SYSTEM.md` §7)

| Source | Display? | How |
|---|---|---|
| Ticketmaster | Yes, as their API supplies them for display (confirm the branding guide on key signup) | Use their provided sizes directly. No re-hosting. |
| City Festivals & Events | **Not yet.** The image URL pattern is unknown, and OGL excludes third-party rights in organiser uploads | Poster fallback. Ask Open Data for the URL pattern and rights position. |
| TPL | No. Only 78 generic category icons | Poster fallback |
| Venue sites (JSON-LD) | No by default (facts only) | Poster fallback |
| Wikimedia Commons venue photos | Yes, with attribution (CC licences) | Curated per venue, as a "venue photo" fallback for the 100 most common venues |

**Consequence:** at MVP most cards will show either a venue photo or a typographic poster, not
an event photo. The design treats the poster as a first-class card face, not an error state.

## 8. Performance budget

| Metric | Budget (iPhone 12-class, 4G) |
|---|---|
| LCP (Discover, cold) | ≤ 2.5 s |
| JS on Discover (gz) | ≤ 150 KB. MapLibre (~220 KB gz) is lazy-loaded on the Map tab only. |
| Candidate payload (gz) | ≤ 60 KB per horizon |
| Ranking on device | ≤ 15 ms for 400 candidates |
| Interaction to next paint | ≤ 200 ms |

**Measured at M3 (2026-11-30)**, production build, default headless Chromium at 390×844, 4× CPU
slowdown and a 9 Mbit/s, 150 ms-latency network, real data:

| Metric | Budget | Measured | Status |
|---|---|---|---|
| LCP, Discover cold (Today / Week / Month) | ≤ 2.5 s | 1.5 / 1.6–1.8 / 1.85 s (LCP element: the Feature card) | Met |
| JS on Discover (gz) | ≤ 150 KB | ~166 KB of Discover's own code (~177–184 KB transferred incl. the prefetched Saved route) | **Exception.** All growth is our own code (feed, ranking, stores), no libraries. Lazy-loading the sheets saves only 4–6 KB and breaks their first offline open. Revisit in M8 (route-level splitting, prefetch policy). |
| Candidate payload (gz) | ≤ 60 KB per horizon | Today 12.7 KB, Week 62.3 KB, Month 141.5 KB (Neon, 1,365 events) | **Week at the line, Month an exception:** month is 79 % library programs; capping it would break device-side filters. Month is fetched only when chosen, CDN- and SW-cached. |
| Ranking on device | ≤ 15 ms / 400 | ~7–11 ms for 1,500 candidates | Met |

**M4 (2026-11-30):** Discover grew by +1.9 KB gz (192.1 KB transferred, 10 scripts): `MapHost` in the root layout plus Turbopack re-splitting modules shared with the lazy Map chunk. No MapLibre code loads on `/`. The Map tab loads ~629 KB gz on first open (MapLibre 290 KB + its worker 148 KB + ~27 KB map screen + shared app code); it is lazy, then cached by the service worker per build. Accepted for now; M8 revisits (an older MapLibre line with a smaller worker, or route-level splitting). 60 fps panning is unmeasured until the iPhone pass.

**M5 (2026-11-30):** Discover grew by +3.2 KB gz (192.4 → 195.6 KB of scripts on `/?h=week`, same method both times): the cluster detection and card. Event detail gains `transit`/`parking` (about 1 KB of JSON); the view computes them with GiST nearest-neighbour searches, about 6 ms per detail on the local DB. The saved-status refresh joins `v_event_detail` for `next_all_day` and so also runs the parking lookup (about 9 ms for 50 ids); a later migration can move `all_day` onto `v_event_status`. Ingestion gains two reference loaders (`reference parking`, `reference transit`) that run from `ingest --all` at most daily, inside a 17-minute run budget, and never fail the job.

**M8 (2026-12-13), S6.** Same method as M3–M5: production build, default headless Chromium at 390×844, 4× CPU slowdown, 9 Mbit/s with 150 ms latency, the real City + TPL feed in the local database, server weather off so both builds rank alike. LCP comes from interleaved runs of the build before and after (4 cold loads each, the LCP element is the Feature card title throughout).

| Metric | Budget | Before S6 | After S6 | Status |
|---|---|---|---|---|
| LCP cold, Today / Week / Month | ≤ 2.5 s | 1.40–1.47 / 1.66–1.72 / 1.76–1.80 s | 1.26–1.37 / 1.57–1.72 / 1.69–1.86 s | Met |
| JS on Discover (`/?h=week`, gz), first load | ≤ 150 KB | 197.0 KB (11 scripts, 206.5 KB transferred) | 186.9 KB (11 scripts, 196.4 KB transferred) | **Exception, now with a CI ratchet** |
| …after load (not render-blocking) | | Saved route prefetch 4.5 KB | Saved route prefetch 15.9 KB; sheets 10.4 KB and Surprise 19.0 KB, loaded when idle, from the service worker's cache once it is installed | |
| First-load JS of other routes (gz, from the build manifests) | | `/saved` 184.7, `/map` and `/privacy` 180.2 KB | `/saved` 158.9, `/map` and `/privacy` 143.0 KB | |
| Candidate payload (gz), local DB | ≤ 60 KB | | Today 2.3 KB (13 events, measured at 22:40), Week 53.8 KB (540), Month 78.5 KB (782) | Today and Week met; **Month stays an exception** (M3 reason) |
| Map tab, first open (gz, scripts loaded after the tap) | not budgeted | 454.8 KB | 454.2 KB: MapLibre 289.6 + its worker 148.2 + the Map screen ~16.4 | Recorded. M4's 629 KB also counted app code then shared with the Map chunk. |
| Ranking | ≤ 15 ms / 400 | | `slate.test.ts`, `features.test.ts` timing tests pass | Met |

What changed:
- **Sheets are lazy chunks** (`components/lazySheet.tsx`): More, Filters, Neighbourhood, the card menu, Privacy, Starting point and Surprise. The More chip moved to its own file so the filter sheet's code isn't pulled in by it, and `lib/ranking/index.ts` no longer re-exports `surprise`/`describeProfile` (only lazy sheets use them). A sheet's code loads when the browser is idle after the load event and the service worker is ready, or at once if it is opened first; once loaded it renders like a static import, so no sheet opens late, flashes or resizes (screenshots of Privacy, Starting point and Filters open match the eager build pixel for pixel; More differs only in its top 2 px edge, where the feed behind it shows through the rounded corners). Surprise is lazy in the root layout, which is what shrinks `/saved`, `/map` and `/privacy` most.
- **Offline first opens:** M3's objection to lazy sheets was that their first offline open broke. The service worker now also precaches the lazy chunks that the precached pages' scripts load directly (Turbopack's chunk loaders name them as `"static/chunks/…"`). It goes one level only, so MapLibre, which the Map screen loads in turn, still caches on first use. That is about 45.6 KB gz more to download once per deploy, in the background at install, including the Map screen's own code (~16 KB). No test yet covers a first Map open offline. `e2e/offline.spec.ts` clears the HTTP cache, goes offline and opens every sheet for the first time.
- **CI ratchet:** `npm run check:budget` (`web/scripts/check-js-budget.mjs`, in `ci-web.yml` after the build) sums the gzip -6 size of `/`'s first-load scripts from the build output: `build-manifest.json` `rootMainFiles` plus the `/` page's `entryJSFiles` in `server/app/page_client-reference-manifest.js`. That is exactly the set the browser runs, and the totals matched the browser measurement byte for byte. The ceiling is in `web/perf-budget.json` (189,000 B, the measurement plus ~2 KB). The check also fails if the manifests move.

What stays an exception, and why: **Next.js + React alone are 132.2 KB gz** (the five root main files), so 150 KB would leave Discover 18 KB for the feed, ranking, stores and chrome, against the 54.7 KB they are now. Getting there means a product trade-off, not a split. Options left (not taken):
- Keep `lib/geo/start-points.ts` (the 158 neighbourhood points, ~3 KB gz) off the first load. This needs the stored starting point to carry its own coordinates.
- Prefetch the capsule's Saved link on intent, not in the viewport. That saves ~16 KB of background script on Discover, but the tab switch then waits a round trip for its data.

## 9. Costs and triggers

$0 at MVP. Everything that would start costing money is in `PLATFORM_SERVICES.md`, "Costs money
when…". The most likely triggers:
1. The app becomes commercial (ads, subscriptions), so Vercel Pro is needed ($20 a month).
2. An always-on API is needed (accounts, sync), so Option C applies.
3. Ingestion minutes exceed the private-repo allowance (about 2,000 minutes against ~1,200 needed).
