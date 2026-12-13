# Roadmap and Implementation Plan

This adapts the brief's Phases 0–8 into milestones. Each milestone ends with something running on
a real iPhone, not just a green build. Estimates are rough focused-days for one developer plus
agents.

## Before M1: owner actions

| # | Action | Why | Blocking? |
|---|---|---|---|
| 1 | Approve or change the architecture option (`TECHNICAL_ARCHITECTURE.md` §1, A/B/C) | It decides whether a .NET API exists at runtime | Yes |
| 2 | React to the design direction (the canvas link in the hand-off) | Tokens and components are built from it in M1 | Yes |
| 3 | Product name: keep "Afield" as a working name? | Repo, manifest, icons | No (rename is cheap until launch) |
| 4 | Register a free Ticketmaster developer key and put it in a local secret | Only verified route to concerts and big shows | Blocks the Ticketmaster connector only |
| 5 | OK to create a **private** GitHub repo, a Neon project and a Vercel project | These are external accounts and resources | Needed by end of M1 |

## Milestones

| M | Name (brief phase) | Scope | Exit criteria | Est. |
|---|---|---|---|---|
| **M0** | Product definition (P0) | Research, docs, design direction, plan (this) | Owner approves the plan | Done |
| **M1** | Foundation (P1) | Monorepo, Docker PostGIS, migration runner + base schema + roles, .NET solution (Domain/Sources/Ingest/Tests), Next 16 app shell: tokens, fonts, capsule nav, safe areas, manifest, icons, SW offline fallback, CI for both halves | Installs to an iPhone home screen; shell has zero layout shift (static-chrome e2e); CI green | 4–5 d · Done (merged) |
| **M2** | Ingestion v1 (P2) | Pipeline core; City Festivals & Events connector (streaming, ETag); TPL connector + branch geo join; neighbourhoods; ~~Address Points geocoding + Photon fallback~~ (deferred: no M2 source lacks coordinates, see TECHNICAL_ARCHITECTURE §5); normalise, dedup, quality, expiry; `source_runs`; Actions cron → Neon; Ticketmaster connector once the key exists | ≥ 150 upcoming events per week in Neon; dedup fixture precision 100 % on the merge set; a run summary per source | 6–8 d · Done (merged) |
| **M3** | Core discovery (P3) | Candidates route + read-model views; Feature / Standard / Row / Ticket / Poster cards; horizons; detail; saves (IndexedDB + status refresh); cold-start ranking + slate rules; basic search; weather line; signal capture (logged locally, not yet used) | Real data on a real iPhone; 3–5 person hallway test of navigation and horizons; LCP ≤ 2.5 s | 7–9 d · Done (merged) |
| **M4** | Map (P4) | MapLibre + warm style, clusters, marker states, 3-detent sheet, shared DiscoveryContext, location flow + "Start from", walk estimates, viewport list, VoiceOver list alternative | Map ↔ feed keeps context; 60 fps pan on iPhone; a11y list works with VoiceOver | 6–7 d · Done (merged) |
| **M5** | Travel intelligence (P5) | Green P (2019 locations × 2026 occupancy), nearest transit station (GTFS), directions deep links, neighbourhood cluster detection + card | Every claim on screen carries the right confidence state (test asserts it) | 4–5 d · Done (merged) |
| **M6** | Personalisation (P6) | Profile folding (two half-lives), relevance term, bandit allocation, MMR diversity, explanations, Surprise me, privacy controls ("why am I seeing this", reset, delete) | Replay harness: personalised NDCG@10 > cold start; echo-chamber check passes | 6–7 d · Done (merged 2026-12-13) |
| **M7** | AI enrichment (P7) | Batch classification into subcategories and attributes (`ai:` provenance), adjacency-graph suggestions (human-reviewed), one-line summaries for description-less events | Classification spot-check ≥ 90 % agreement on 100 events; cost per full run logged | 33–4 d · Built and merged; off until the owner's gates (key, Neon 0007, spot-check) |
| **M8** | Polish and launch (P8) | Performance budgets, accessibility audit, iOS real-device pass, attribution and credits screen, privacy notice, production deploy, source monitoring alerts | All budgets met; launch checklist (written at the start of M8) fully ticked | 4–5 d |

Post-MVP candidates: weekly briefing, dark mode, natural-language search, Eventbrite curated
organisers, Commons venue-photo curation at scale, opt-in sync, TTC alerts badge, Web Push.

### Dependencies

```
M1 ──▶ M2 ──▶ M3 ──▶ M4 ──▶ M5
        │      └──────────────▶ M6 ──▶ M8
        └──▶ M7 (can start once M2's model is stable; runs beside M4/M5)
```

M3's UI work can start on fixture data while M2 is in progress, once the read-model view schema
is frozen. Freezing that schema is the first M2 task.

## Testing strategy

| Layer | Tool | What's covered | Rule |
|---|---|---|---|
| Domain (.NET) | xUnit | Normalisation, dedup (merge / link / distinct fixtures), quality scoring, expiry rules, geocode matching | Every bug fix gets a failing test first. Mutation-check new tests once by breaking the code. |
| Connectors | xUnit + recorded payloads | Parsing real anonymised samples per source, including malformed rows | No network in CI. Re-record fixtures deliberately. |
| Read-model contract | xUnit + Vitest | The same JSON schema of `v_feed_candidates` asserted on both sides | Breaks the build when the halves drift |
| Ranking (TS) | Vitest | Each score term, slate constraints, bandit clamps, explanation grounding, replay harness | Pure functions, no DOM |
| UI | Playwright (default headless Chromium only, never msedge) | Static chrome (no layout shift on horizon or tab switch), save offline, map ↔ feed context, offline fallback | Wait on conditions, never sleeps |
| Accessibility | axe in Playwright + manual VoiceOver | Labels, focus order, contrast, list alternative to the map | Per milestone from M3 |
| Real device | Owner's iPhone, home-screen install | Safe areas, status bar, gestures, sheet feel, performance | The exit criterion for every milestone |

## Agent workstreams (parallel where the work is genuinely independent)

The coordinator (main session) owns: `docs/`, `CLAUDE.md`, `db/migrations/` review,
the read-model contract, integration, and final verification. Agents get a size budget and a
stop rule in every brief.

| Milestone | Parallel streams | Ownership boundary |
|---|---|---|
| M1 | `backend-developer`: .NET solution + migration runner + base schema · `frontend-developer`: Next shell, tokens, PWA | `ingest/` + `db/` vs `web/`. No shared files. |
| M2 | `backend-developer` ×2 after the pipeline core lands: City connector · TPL connector (+ Ticketmaster later) · `database-engineer`: views, indexes, roles | One folder per connector under `Afield.Sources/` |
| M3 | `frontend-developer`: cards, screens · a second agent on `web/src/lib/ranking` (pure TS + Vitest) | UI vs ranking library, joined by the candidate type |
| M4/M5 | `frontend-developer`: map · `backend-developer`: parking, transit, cluster data in ingestion | `web/` vs `ingest/` |
| Every milestone | `code-reviewer` on the finished change, then `test-engineer` for the tests worth keeping | Read-only review |

Not parallelised: M6 (ranking and UI are tightly coupled to evaluation) and anything that touches
the read-model contract.
