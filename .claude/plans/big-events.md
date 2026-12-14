# Big events: surface the city's headline events (owner request 2026-12-13)

Owner: "there's a Christmas market in the Distillery District but the app doesn't tell me. I want to
know these bigger events are happening rather than mostly the smaller ones in libraries." Owner chose
B (ranking) + C (a strip). Branch `fix/city-gps-strings` (also carries the GPS fix below).

## Findings (2026-12-13, City feed of 2026-12-12)

1. **Bug, fixed:** 9 of 347 current City submissions quote their GPS (`"gps_lat":"43.6505"`);
   `CityMapping.Number` read numbers only, so they were rejected as NoLocation. Included the featured
   Distillery Winter Village, National Home Show, Interior Design Show. Fix + tests done.
2. **Long seasonal runs score as routine.** A City "Daily" event becomes a `series` with one
   occurrence per day, so `Uniqueness = max(0.1, 0.8 − 0.05·n)` = **0.10** (Distillery, Cavalcade of
   Lights, Skate by the Lake). A one-off library talk gets 0.9. Uniqueness weighs 0.4 in the score.
3. **The City marks its headline events:** `featured_event = "Yes"` on 11 of ~347 current
   submissions (Distillery Winter Village, Skate by the Lake, St. Lawrence / Evergreen winter
   markets, EU Film Festival, ...). Unused.
4. TPL programs outnumber City events ~2:1 (already handled by the library block, M3).

## Decisions

- **D1 `featured` attribute (ingest).** City `featured_event = Yes` → `attributes.featured =
  {"v": true, "p": "source"}`. "No" or missing → no key. It is a stated source fact.
- **D2 Seasonal run uniqueness (ingest).** A `series` whose occurrences fall on ≥ 85 % of the
  calendar days of its span (Toronto dates), with a span ≥ 7 days, is a *continuous run*: uniqueness
  = the Run value (0.6), not the per-occurrence decay. Weekly/occasional series are unchanged.
  The kind stays `series` (no UI change). Report how many current City and TPL events flip.
- **D3 Re-score existing events.** Ingest skips records whose payload hash is unchanged, so a rules
  change never reaches stored events. Add a rules version to what decides "changed" (bump it here)
  so the next run that reads the feed re-scores every event once.
- **D4 `facts.featured` (web).** Read `featured` with source provenance only into `EventFacts`
  (true or absent). Shown only through the grounded explanation and the strip.
- **D5 Score term (web).** New term `featured`: weight 0.25 × (facts.featured ? 1 : 0), so a City
  headline event outranks an equal one-off library talk. Explanation sentence: "Featured on the City
  of Toronto's events calendar" (grounded in the source fact).
- **D6 Strip (web).** New block kind `season`, title "Big this season", presentation `carousel`,
  every horizon, placed directly after the Feature. Pool: placeable events with `facts.featured`.
  Target 6, min 2 (fewer → no block), the usual venue/category/source caps. Its cards lead with the
  featured reason. No layout change elsewhere; an existing carousel's fixed sizes (no jumpiness).

- **D7 Drop-in slots (web, found in the local check).** On Today a non-run, non-all-day slot that
  started > 1 h ago scores −0.5 and leaves every block, so the Distillery (a series of daily
  10 am–9 pm slots) vanished from Today after 11 am. A slot ≥ 5 h long (`timing.today.dropInMinHours`)
  now counts as run-like (open hours you drop into). A 5 h+ one-off workshop is treated the same; rare.

## Rollout
Production re-scores (D2/D3) and picks up the 9 quoted-GPS events only when the City feed is next
read in full: the ingest step skips a source whose ETag hasn't changed (`--force` only skips the
sync interval). The City feed changes most days, so this normally lands within a day of deploying
the ingest. To make it immediate, the owner can run on Neon:
`UPDATE sources SET http_state = '{}'::jsonb WHERE key = 'toronto-open-data-events';`
then trigger the ingest workflow. The web part works as soon as it is deployed, but "Big this
season" stays empty until ingestion has written `featured`.

## Outcome (2026-12-13)
Built by two agents + D7 by me. Review: 0 critical, 2 warnings (rollout note → above; ranking doc →
RECOMMENDATION_ENGINE §4–6 updated) and nits (featured now source-provenance only; no source cap on
the season block, with a test). Local check on today's real feed: the strip shows on Today, Week and
Month with featured events only; the Distillery is in Week's strip and in "Markets & food" on Today
and Month (the strip's 2-per-category cap keeps 2 other markets ahead of it there).

## Out of scope
Ticketmaster (owner's key, A). Changing kinds. Any new migration (attributes already flow through
`v_feed_candidates.attributes`).

## Verification
Ingest + web full suites; local DB re-ingest of today's feed shows the Distillery etc. with
uniqueness 0.6 and `featured`; the local web shows "Big this season" on Today/Week; e2e; review.
