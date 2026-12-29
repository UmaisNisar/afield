# Afield

A mobile-first web app that helps people in Toronto decide what to do today, this week or this month. It gathers public event listings, ranks them on your own phone, and shows how practical each one is to get to.

**Live:** https://afield-pink.vercel.app

![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs)
![React](https://img.shields.io/badge/React-19-20232A?logo=react)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![.NET](https://img.shields.io/badge/.NET-10-512BD4?logo=dotnet&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-PostGIS-4169E1?logo=postgresql&logoColor=white)

<img src="docs/screenshots/home.png" alt="Afield on a phone, showing tonight's suggestions in Toronto" width="300">

## What it does

- Three horizons: today, this week and this month, with a short ranked slate for each.
- Filters for free events, near me, walking time, price and category, plus search.
- A map with clustered pins and a sheet of nearby events.
- Event pages with the nearest transit stops, estimated Green P parking cost and links to directions.
- A "why am I seeing this" explanation on suggestions, and a Surprise me button.
- Saved events that still open offline. It installs as a PWA.
- No accounts. Your taste profile stays on the device and can be reset or deleted at any time.

## How it is built

The web app is Next.js. A separate .NET 10 command-line job collects and cleans the data on a schedule, so there is no API server to keep running.

```mermaid
flowchart LR
  S[Toronto Open Data<br/>Toronto Public Library<br/>TTC, Green P] --> I[.NET ingest job<br/>GitHub Actions, every 6 h]
  I --> G[Gemini labels<br/>batch only, validated]
  G --> I
  I --> D[(Postgres + PostGIS)]
  D -->|read-only views| N[Next.js route handlers<br/>CDN cached]
  N --> R[Ranking on the phone]
  R --> U[Feed, map, event pages]
  U -->|taps, saves, skips| L[(IndexedDB on device)]
  L --> R
```

### Decisions worth reading

**Ranking happens on the phone, not the server.** The server sends everyone the same cacheable list of candidates, and the device orders it. A Thompson-sampling bandit, seeded once a day so the feed does not reshuffle on refresh, decides how much of the slate is familiar, adjacent or a wildcard. A diversity pass then stops one category or venue from taking over. The replay tests check that a learned profile beats a cold start on NDCG@10, and that 100 simulated sessions do not collapse into an echo chamber. See [slate.ts](web/src/lib/ranking/slate.ts), [bandit.ts](web/src/lib/ranking/bandit.ts) and [replay.test.ts](web/src/lib/ranking/replay.test.ts).

**Duplicate detection that can explain itself.** The same event often appears in more than one source. Each pair gets a weighted score from title, venue, time, ticket link and description. A score of 0.82 or more merges, and 0.62 to 0.82 is recorded as a possible match. Hard vetoes override the score, for example the same venue with start times over 90 minutes apart. See [Dedup.cs](ingest/Afield.Ingest/Rules/Dedup.cs).

**The website can only read what it needs.** The web database login can select from four views and nothing else. [Integration tests](web/test/integration/security-and-routes.test.ts) prove this against a real database. Roles are defined in [0003_roles.sql](db/migrations/0003_roles.sql), and the [migration runner](ingest/Afield.Ingest/MigrationRunner.cs) refuses to continue if an applied migration has been edited.

**AI output is treated as untrusted input.** Gemini adds topic, setting and social labels during the batch job, never while a user waits. Every response is checked by a [strict validator](ingest/Afield.Ingest/Enrichment/ResponseValidator.cs), stored with its provenance, and used only for ranking. If the quota runs out, the job stops asking and events go out without labels.

Location is handled the same way: GPS stays in memory and is [rounded](web/src/lib/geo/origin-core.ts) before use.

## Run it locally

Needs Node 24 or later, the .NET 10 SDK, and Docker (or a local Postgres with PostGIS; see `scripts/local-db.ps1`).

```bash
docker compose up -d db                      # Postgres + PostGIS on localhost:54320
```

Set `AFIELD_DB_URL` in your environment (`.env.example` has the local value), then create the schema and load data:

```bash
dotnet run --project ingest/Afield.Ingest -- migrate
dotnet run --project ingest/Afield.Ingest -- ingest --all
```

The first full ingest is a large download: the City events feed is roughly 250 MB and the TTC schedule roughly 70 MB.

For the web app, set `AFIELD_WEB_DB_URL` to a Postgres URI for the same database, for example in `web/.env.local`:

```bash
cd web
npm install
npm run dev                                  # http://localhost:3000
```

| Variable | Needed for |
|---|---|
| `AFIELD_DB_URL` | Migrations and ingest |
| `AFIELD_WEB_DB_URL` | The web app |
| `TICKETMASTER_API_KEY` | Optional: Ticketmaster connector |
| `GEMINI_API_KEY` | Optional: AI labels |
| `AFIELD_TEST_DB_ADMIN_URL`, `AFIELD_WEB_TEST_DB_ADMIN_URL` | Database tests only |

## Tests

```bash
dotnet test ingest              # rules, parsers and database tests

cd web
npm test                        # unit tests and ranking replay
npm run test:integration        # routes and permissions against a real database
npm run e2e                     # Playwright, with axe accessibility checks
npm run typecheck && npm run lint
```

`npm run check:budget` compares the built JavaScript with the limits in [perf-budget.json](web/perf-budget.json). GitHub Actions has separate workflows for the web app, the ingest job, migrations and the scheduled run.

## Project layout

| Path | Contents |
|---|---|
| `web` | Next.js app, ranking, map, offline support |
| `ingest/Afield.Ingest` | Source connectors, dedup, enrichment, migration runner |
| `ingest/Afield.Tests` | xUnit tests and fixtures |
| `db/migrations` | SQL schema, views and roles |
| `docs` | Product, architecture and data-source notes |

## Data sources and attribution

- Contains information licensed under the Open Government Licence - Toronto: City events, Toronto Public Library events, neighbourhoods, TTC schedules and Green P parking.
- Weather: Environment and Climate Change Canada, under the Data Servers End-use Licence.
- Map: [OpenFreeMap](https://openfreemap.org), © OpenMapTiles, data © OpenStreetMap contributors, drawn with MapLibre.
- Fonts: Fraunces and Instrument Sans (SIL Open Font License). Icons: Lucide (ISC).

Afield is an independent project. It is not affiliated with or endorsed by the City of Toronto, the TTC or the library.

## Status and limitations

- Live, with data refreshed by a scheduled job.
- Toronto only. Listings are only as complete as the City and library feeds.
- The Ticketmaster connector is written and tested, but the live site currently shows no Ticketmaster events.
- The parking data dates from 2019, so prices are estimates and are shown as such.
- Personalisation lives on one device. There is no sync, by design.
