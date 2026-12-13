# M6: Personalisation (plan, 2026-12-01)

Scope from `docs/ROADMAP.md` (M6, P6): profile folding (two half-lives), relevance term, bandit
allocation, MMR diversity, explanations, Surprise me, privacy controls ("why am I seeing this",
reset, delete). **Exit criteria:** a replay harness shows personalised NDCG@10 > cold start, and
the echo-chamber check passes. Spec: `RECOMMENDATION_ENGINE.md` §2–7, `UX_DESIGN.md` §3.5
(Surprise), `PRIVACY.md` §1 and §3.

The owner said "go do M6" on 2026-12-01. Work happens on branch `m6/personalisation`, off `main`
e138e82, in the worktree `R:\repos\afield-release`. The main checkout is left alone. There is
nothing to commit until the owner has tried it.

## Already in place (M3–M5), not rebuilt

- **Category affinity** with two half-lives (7 d / 90 d), `c = min(1, evidence/25)`, dismiss plus
  venue dampening, and novelty and repetition from impressions (`lib/ranking/signals.ts`).
- The MMR re-rank (λ 0.3), hard constraints, seeded jitter, the wildcard block, and explanations
  ("You might enjoy this" etc.).
- **Privacy sheet:** personalisation on/off, reset personalisation, delete everything, and a
  category-only "why am I seeing this". Location controls too.
- Surprise ✦ button, which opens a placeholder sheet.

## Data facts (real-data fixture, 308 events)

| Field | Coverage | Usable? |
|---|---|---|
| Subcategories | 308 of 308 (source tags: `family-children`, `live-performances`, `music`, …) | Yes |
| Price status | 83 free / 73 paid / 3 pwyc / 149 unknown | Yes, but unknown never counts as free |
| Neighbourhood | Present on joined events | Yes |
| `facts.setting` (indoor/outdoor) | 0 of 308 | **No.** The setting, social-mode and weather-fit terms stay 0, and Surprise can't claim "indoors since it's raining". This waits for M7 enrichment. |

## Decisions (defaults taken; the owner can overrule)

1. **Profile dimensions built:** category (exists), subcategory (top 24, sparse), price band
   (free, ≤ $25, ≤ $60, > $60), time of day (morning, afternoon, evening, late) × (weekday,
   weekend), neighbourhood (top 10), novelty appetite (from the bandit's wildcard results). Each
   uses the same weights × two half-lives.
   - **Setting and social mode:** no data, so not built.
   - **Distance tolerance:** not built. Learning it means storing the walk distance of each
     engaged event, which amounts to a location history. `PRIVACY.md` §2 rules that out, so τ stays
     25.
2. **Signals:** a signal records the event's subcategories, price band, slot time bucket and
   neighbourhood at signal time, plus the bucket it was shown in where known. These fields are
   optional, so old log entries still fold, using category only.
   - New types: `directions` (the transit/parking directions links, +1.00) and `map_select`
     (marker → card, +0.10).
   - The data inventory in `PRIVACY.md` is updated in the same change.
3. **`relevance`:** a weighted mix of affinities, clamped to −1…+1: category 0.50, subcategory
   0.20, time of day 0.15, neighbourhood 0.15. A dimension with no evidence gives 0, and its weight
   is not redistributed. `price_fit × 0.3·c` is a separate term.
4. **Adjacency graph:** hand-made over the 8 categories, in `config.ts`.
   - *Adjacent* = affinity < 0.3 and a neighbour with affinity ≥ 0.3.
   - *Familiar* = affinity ≥ 0.3.
   - *Wildcard* = everything else with quality ≥ 0.6.
5. **Bandit:** Beta(1,1) per bucket.
   - **Trial:** a session (signals split at 30-minute gaps) in which a card from that bucket was
     seen.
   - **Success:** a save, link out or directions tap on a card from that bucket in the same session.
   - **Allocation:** a Thompson sample seeded by the daily device seed, so it is stable within the
     day and deterministic in tests. It is blended with the 60/25/15 prior.
   - **Clamps:** wildcard 10–35 %. With `c < 0.5` the familiar share shrinks towards 0.
   - **Where it applies:** the order of the head of the "More" list, and the share of familiar
     cards in the theme blocks.
6. **Surprise me:** UX §3.5. Three slots: Close by, Something different, Worth the trip.
   - After 10 pm: nightlife or nothing.
   - One of the three is free when possible.
   - Shuffle draws a new set with no repeats in the session.
   - A ≤ 300 ms card deal, replaced by a fade under Reduce Motion.
   - Fixed card geometry (no layout shift).
   - Weather adaptation is skipped because there is no setting data (see above).
7. **"Why am I seeing this":** plain words from the top profile dimensions, e.g. "You've been
   saving live music and free things around Kensington-Chinatown". Only dimensions with real
   evidence are named. Impressions never count.
8. **Replay harness:** Vitest over the real-data fixture with scripted personas.
   - **NDCG@10:** on held-out saves, personalised beats cold start for every persona.
   - **Wildcard share:** stays inside the clamp.
   - **Echo-chamber check:** after 100 simulated sessions, each persona still sees ≥ 4 of the 8
     categories in the Week feed.
9. **Performance:** ranking stays well under 15 ms for 400 candidates, measured as in M5.

## Build order

A. Ranking library: profile fold, relevance, adjacency, bandit, allocation, Surprise selection,
   profile description, replay harness. All pure TypeScript with Vitest. Owned by
   `web/src/lib/ranking/**`, plus the signal fields in `contracts.ts`.

B. UI: the Surprise sheet, the new signal capture (directions, map select, the extra fields), the
   Privacy "why" text, e2e coverage. Then the docs: RECOMMENDATION_ENGINE "What M6 adds", PRIVACY
   inventory, ROADMAP status, CLAUDE.md status.

C. Independent review, then the full web suite (lint, typecheck, unit, build, e2e).

## Outcome

Built 2026-12-01 on `m6/personalisation`, uncommitted. An independent review of parts A and B
followed; its findings were fixed in the same tree (below). Awaiting the owner's check.

- **Store:** `sanitiseSignal` copies the M6 fields with validation (≤ 6 subcategories of ≤ 64
  characters, deduplicated; known price bands, time buckets and slate buckets only; neighbourhood
  ≤ 100 characters); `directions` and `map_select` are accepted. Search and filter stay
  context-only. A save or unsave carries the card's fields; an unsave or restore from the Saved list
  mirrors the fields of the save it withdraws (without its bucket), or what the saved copy states.
- **Capture:** impressions, dismiss and undismiss, and saves from feed cards record the ranked
  item's bucket. Search rows record no bucket and no subcategories. Detail view, long view, link
  out, save and directions record no bucket, and a time of day only when the event has exactly one
  upcoming slot. Directions (walking or transit) is recorded at most once per page view. Map:
  `map_select` on a marker tap and saves record a bucket only for the ranked horizon's markers.
  "Open in Maps" (the Where section) is not counted as directions.
- **Surprise me:** `components/surprise/SurpriseSheet.tsx` on the Week listings (same client
  store and inputs as Discover; nothing loads before the first open). Three fixed 104 px slots,
  skeleton in the same boxes, a quiet line for an empty slot that says whether nothing qualifies
  or only already-shown events do (with night wording after 22:00). The first slot is "Close by"
  with an origin and "Downtown" without one (`labels.ts`). Shuffle is in the sheet header (new
  optional `action` slot on `Sheet`); with nothing new left it keeps the cards, says so and offers
  "Start again". Shown ids in sessionStorage (`afield.surprise.shown`). The set stays while the
  page lives and is redrawn on an open after 30 minutes or after Reset personalisation. Deal
  180 ms + 120 ms stagger; Reduce Motion: 120 ms fade.
- **Why am I seeing this:** `whyText` from `describeProfile`. "You've been saving X" only for
  dimensions current saves back; everything else is "From what you've saved, opened or tapped in
  Afield, your feed leans towards Y", true for any positive signal (saves later removed, opens, map
  taps). "Mostly" only when a time of day holds over half of the positive time-of-day affinity.
  `describe.savedMin` and `adjacency.savedMin` are 0.5 (one current save from the last 90 days):
  at 1 a single save never counted, because it decays below 1 within milliseconds.
- **Ranking fixes from the review:** price band by the cheapest stated price (`min`, else `max`).
  The bandit credits a success without a bucket (made on the event's page) to the bucket that
  event was shown in earlier in the same session. Each bandit arm is shrunk by its own trials
  towards the pooled success rate and weighted by the prior, so an arm with no data keeps its prior
  weight (before: β from the largest trial count, and a no-data arm's uniform draw swung the
  feed). Theme blocks apply the familiar limit only from c ≥ 0.5 and fill by score below it.
- **Replay** (relevance = held-out liked events: a share of each persona's liked events kept out of
  the simulated sessions, so never shown or saved). NDCG@10, personalised vs cold start, ranked
  list; reading order. Before the review fixes → after:
  - music + free: 0.482 vs 0.257; 0.316 vs 0.281 → 0.474 vs 0.278; 0.309 vs 0.281
  - family weekends: 0.135 vs 0.080; 0.230 vs 0.182 → 0.135 vs 0.080; 0.189 vs 0.182
  - learn-make evenings: 0.201 vs 0.000; 0.026 vs 0.000 → 0.173 vs 0.000; 0.026 vs 0.000
  - markets & food: 0.456 vs 0.000; 0.234 vs 0.063 → 0.493 vs 0.000; 0.206 vs 0.063

  New echo-chamber check on the ranking: More's first 40 span 5–8 families on the real code (every
  persona and seed), 2 for "learn-make evenings" with MMR and the wildcard allocation off.
  Threshold ≥ 4.
- **Tests:** unit 540 passed. e2e 91 passed (`surprise.spec.ts`: 5 tests) on the third full run;
  the first two each had one different failure that passed on repeat (location "inert f=walk",
  map "pinned by Show on map"), both while the suite ran slowly (5.8 s and 29 s for those tests).
  Every new or changed test was broken on purpose once and failed.
- **Open:** offline Surprise (served from the last snapshot through `useCandidates`) has no e2e of
  its own. The new More-head check catches a disabled MMR + wildcard allocation through one persona
  only (the other three stay at 4–6 families). `docs/PRODUCT.md` and plan D8 still say "held-out
  saves".
