# M3: Core discovery (plan, 2026-11-30)

Goal: Afield becomes a real iPhone-first Toronto discovery product on live Neon data: Discover
(Today / This week / This month), ranked and diverse; cards; detail; saves; search and filters;
local-only signals that actually move ranking. Stop at the M3 boundary for owner approval.

## Data facts that shape the design (measured on the real data, 2026-11-30)

- 1,615 events: TPL 1,236 (77 %), City 379. Next 7 days: 594 (TPL 439). Today: ~110.
- TPL is 78 % `learn-make` (966) + 21 % `community-culture`. City spreads across all 8 families.
- Quality: TPL 0.63–0.68 (no description, no image, no price); City 0.74–0.88.
- Uniqueness: TPL mostly high (985 of 1,236 in the top bucket); City mixed.
- Kind: 1,211 single, 398 series, 6 run.
- Price: free 171, paid 205 (202 with amounts), pwyc 3, **unknown 1,236 (all TPL)**.
- **TPL price decision:** the TPL feed has no price field. TPL describes many program families as
  free but publishes no "all programs are free" statement we could ground on (searched
  tpl.ca 2026-11-30). So TPL prices stay `unknown` and render "Price not listed", visibly
  different from "Free". The Free filter therefore excludes TPL events. Revisit if TPL publishes
  a fee policy or the feed gains a field.
- No event images are displayable yet (City image rights unresolved; TPL only generic icons;
  Ticketmaster has no key). Every card renders the typographic poster today, so the poster must
  carry the design. The card system still supports event / venue (credited) images.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Migration **0005** (additive): `source_keys` + `last_verified_at` on `v_feed_candidates`; search vector also covers `description` (weight D); `v_search` gains price, end, coords, source keys; detail sources carry `key`. | Source diversity, freshness/stale states, description search. Existing columns unchanged. |
| D2 | Web DB driver **`pg`** (node-postgres), server-only, against the Neon **pooler** host as login `afield_web` (member of `afield_read` only). | Same driver for local Postgres (integration tests, e2e) and Neon; `@neondatabase/serverless` would need a WebSocket proxy locally. Deviation from TECHNICAL_ARCHITECTURE §3, recorded there. |
| D3 | `/api/candidates?h=` takes **only the horizon**; filters apply on the device. | One CDN-cached payload per horizon shared by everyone (≤ 3 Neon queries per 10 min per region), filters instant and offline. |
| D4 | Horizon windows: going-out days end at **05:00 Toronto**; today = now→next 05:00; week = 7 such days; month = 30. `web/src/lib/time/horizon.ts` (done, tested incl. DST). | Late-night events belong to "tonight"; same module on server and device. |
| D5 | Library programs are **not suppressed**: they get an "At the library" carousel; every other block caps one source at ≤ 50 % and one category at ≤ 40 % when alternatives exist; MMR similarity includes source. | Fixes the 77 % skew without hiding worthwhile programs. |
| D6 | Personalisation in M3 = **category affinity only** (RECOMMENDATION_ENGINE §2 weights, 7 d/90 d half-lives, c = min(1, evidence/25)) + dismiss (hide + venue dampening) + impressions (novelty / repetition). Bandit, subcategory/time/price/distance profiles stay M6. | The user asked that actions influence ranking; c ramps from 0 so cold start isn't faked. |
| D7 | No location in M3 ("Near me" is M4's location flow). Proximity term = 0, centrality not used. | ROADMAP puts the location flow in M4. |
| D8 | No zod: four tiny parameter shapes get hand-written validators with tests. | Avoids a dependency for 4 params; still rejects unknown values with 400. |
| D9 | Weather line: ECCC City Page Weather if the endpoint is verified keyless and cheap, else deferred and reported. | ROADMAP M3 item; optional. |
| D10 | `afield_web` is created on Neon by the coordinator (SQL, generated password, never printed); its URL goes to Vercel env (`AFIELD_WEB_DB_URL`, production) and the untracked `web/.env.local`. 0005 is applied to Neon by the coordinator after local validation. | User asked for the restricted read path, validated end to end. |

## Ownership (no two agents edit the same file)

| Stream | Owns | Must not touch |
|---|---|---|
| Coordinator | `web/src/lib/contracts.ts`, `web/src/lib/ranking/types.ts`, `web/src/lib/time/horizon.ts`, `db/migrations/`, `ingest/`, `docs/`, `CLAUDE.md`, `.claude/`, `package.json` deps, `next.config.ts` CSP | |
| A server (backend-developer) | `web/src/lib/db/**`, `web/src/lib/server/**`, `web/src/app/api/**`, `web/src/app/e/**/page data loader only via lib/server`, `web/test/**` (DB fixtures + integration), `web/scripts/snapshot-*.mjs`, `.github/workflows/ci-web.yml` | UI components, ranking, store |
| B logic (pure TS) | `web/src/lib/ranking/**` (except types.ts), `web/src/lib/format/**` | everything else |
| C device data | `web/src/lib/store/**`, `web/src/lib/client/**`, `web/public/sw.js` | UI components, ranking |
| D UI (frontend-developer) | `web/src/components/**`, `web/src/app/**` pages and CSS (not `app/api/**`), `web/src/lib/discovery-context.ts`, `web/e2e/**`, `web/src/styles/**` | lib/db, lib/server, ranking, store internals |

## Exit checks

Real data on a real iPhone; LCP ≤ 2.5 s; Discover JS ≤ 150 KB gz (or a measured, explained
exception); payload ≤ 60 KB gz per horizon; all suites green (ingest, web unit, integration on
real-data fixture, e2e); `afield_web` tested end to end against Neon; review findings fixed.
