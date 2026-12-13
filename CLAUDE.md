# Afield (working name): Toronto discovery PWA

"What should I do today, this week or this month in Toronto?" An iPhone-first PWA that
aggregates legally usable Toronto event data, ranks it on the device, and helps people leave the
house.

**Status:** M1–M7 are merged to `main`. Production (https://afield-pink.vercel.app) runs M6
(personalisation) on Neon schema 6; ingestion runs every 6 h (City + TPL; Ticketmaster waits for its
key). M7 (AI enrichment on the Gemini free tier: topics, setting, social mode with `ai:` provenance,
ranking-only; weather fit) is merged but **off**: it needs the owner's Gemini key from a project with
no billing, migration 0007 on Neon, the `AI_ENRICH_ENABLED` variable and the 100-event spot-check
(`docs/runbooks/AI_ENRICHMENT.md`). The M7 web is not deployed yet. Plans: `.claude/plans/`.

## Commands

| What | Command (from repo root unless noted) |
|---|---|
| Local DB (no Docker) | `pwsh scripts/local-db.ps1 install` once, then `start` / `stop` / `status`, on `localhost:54320` (user `afield`, pw `afield_dev`, db `afield`) |
| Local DB (Docker) | `docker compose up -d db` (same port and credentials; Docker can't run on the owner's laptop) |
| Ingest build / test | `dotnet build ingest` · `dotnet test ingest` (needs the local DB, `AFIELD_TEST_DB_ADMIN_URL=Host=localhost;Port=54320;Username=afield;Password=afield_dev;Database=postgres`) |
| Migrate local | `$env:AFIELD_DB_URL='postgres://afield:afield_dev@localhost:54320/afield'; dotnet run --project ingest/Afield.Ingest -- migrate` (also `status`, `migrate --dry-run`) |
| Ingest local | same `AFIELD_DB_URL`, then `-- ingest --all [--force]`, `-- ingest --source <key>`, `-- reference neighbourhoods|parking|transit`, `-- health` (real keyless feeds; Ticketmaster only if `TICKETMASTER_API_KEY` is set) |
| Enrich local | same `AFIELD_DB_URL` plus `GEMINI_API_KEY` in the shell, then `-- enrich` (options `--dry-run`, `--reapply-only`, `--retry-rejected`), `-- enrich sample --n 100 --out <file>` (review it in `scripts/spot-check/index.html`), `-- enrich adjacency --out <file>`. See `docs/runbooks/AI_ENRICHMENT.md` |
| Neon setup | **Owner only**, see `docs/runbooks/NEON_SETUP.md` (migrate, login roles, secrets, first run) |
| Migrate Neon | **Owner only:** GitHub Actions → `db-migrate` → Run workflow (dry-run first, then apply with confirm `migrate-neon`) |
| Web | in `R:\repos\toronto-discovery\web` (**not** via the C:\ junction, which breaks `next build`): `npm run dev` · `lint` · `typecheck` · `test` · `build` · `e2e` (Playwright, default headless Chromium only) |
| Web integration | in `web/`: `npm run test:integration` (local Postgres; a throwaway DB from the real-data fixture, queried as a read-only login). Neon web-login check: `node scripts/check-web-login.mjs` with `AFIELD_WEB_DB_URL` from the untracked `web/.env.neon.local` |
| Deploy web | in `web/`: `vercel deploy --prod --yes --scope umais-nisars-projects` (until Git is connected) |

## Read first

| Doc | For |
|---|---|
| `docs/PRODUCT.md` | Vision, principles, MVP scope, risks |
| `docs/UX_DESIGN.md` | Navigation, screens, interactions |
| `docs/DESIGN_SYSTEM.md` | Tokens, type, cards, imagery, motion |
| `docs/TECHNICAL_ARCHITECTURE.md` | Stack, the "no always-on API" decision, layout, routes |
| `docs/EVENT_DATA_MODEL.md` | Schema, pipeline, dedup, quality, expiry, read model |
| `docs/RECOMMENDATION_ENGINE.md` | On-device ranking, signals, slate, explanations |
| `docs/MAP_AND_LOCATION.md` | Map, location, walking, transit, parking, weather |
| `docs/PRIVACY.md` | Data inventory and controls |
| `docs/DATA_SOURCE_RESEARCH.md`, `docs/research/PLATFORM_SERVICES.md` | Verified source and service facts (2026-11-29) |
| `docs/ROADMAP.md` | Milestones, testing strategy, agent workstreams |
| `.claude/knowledge/INDEX.md` | Gotchas learned so far |

## Layout

`web/` Next.js 16 PWA · `ingest/` .NET 10 (Domain, Sources, Ingest, Tests) · `db/migrations/` plain
SQL (never edit an applied migration: the runner refuses changed checksums) · `scripts/` ·
`docs/` · `.github/workflows/` (ci-ingest, ci-web, db-migrate, ingest = 6-hourly cron).
Ingest: `Afield.Domain` (contracts) · `Afield.Sources/<Connector>/` (fetch + parse + map only) ·
`Afield.Ingest/Rules/` (pure validate/normalise/dedup/quality/merge) · `Afield.Ingest/Pipeline/`
(DB writes) · `Afield.Ingest/Http/` (the only HTTP client connectors may use).

## Services

GitHub `UmaisNisar/afield` (private) · Neon `afield` / `super-wind-04910223` (aws-us-east-1, PG18,
0.25 CU, free) · Vercel `afield` (Hobby, scope umais-nisars-projects). All are on free tiers. The
owner's rule is a $0 budget: never enable billing or upgrade, and stop and report if a free limit is at risk.

## Hard rules (reject a change that breaks one)

1. **Never invent facts.** No fabricated popularity, attendance, ratings, parking availability,
   transit routes or neighbourhood activity. Every travel, parking or price fact renders in one of
   the three confidence states: verified, estimated or unknown.
2. **Sources must be allowed.** APIs, open data, or allowlisted pages whose robots.txt and terms
   permit extraction, re-checked each run. Never get around a 403, 429 or challenge page. Media
   sites (blogTO, NOW, Toronto.com) are off-limits.
3. **Images need rights.** Display only Ticketmaster images, credited Commons venue photos, or our
   typographic posters. No stock photos, ever.
4. **No personal data on the server.** The profile, signals, saves and location stay on the
   device. Anything that changes this updates `docs/PRIVACY.md` first.
5. **No AI on the request path.** AI runs only in batch at ingestion, and its output is stored with
   `ai:` provenance and never displayed as fact.
6. **Nothing jumps.** Fixed-size chrome, fixed sheet detents with internal scroll, reserved image
   boxes, and skeletons that match the final layout.
7. **Glass only on floating controls** (nav capsule, ✦, circles over images, map controls).
   Content stays flat paper.
8. **$0 first.** A paid service needs a written reason in `TECHNICAL_ARCHITECTURE.md`.

## Working agreements for this repo

- Commits use the personal email (umais.nisar02@gmail.com), on a branch, never on `main`.
- Playwright: default headless Chromium only (headless msedge caused Windows account lockouts).
- Neon is a non-local database: ask before connecting, and hand over write statements instead of
  running them.
