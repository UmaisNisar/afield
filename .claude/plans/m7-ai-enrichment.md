# M7: AI enrichment (plan, 2026-12-02)

Scope from `docs/ROADMAP.md` (M7, P7): batch classification into subcategories and attributes
(`ai:` provenance), adjacency-graph suggestions (human-reviewed), one-line summaries for
description-less events. **Exit criteria:** a classification spot-check shows ≥ 90 % agreement on
100 events, and the cost of each full run is logged.

Spec:
- `EVENT_DATA_MODEL.md` §2: attributes with provenance. Only `source`/`venue` attributes are shown
  as facts.
- `TECHNICAL_ARCHITECTURE.md`: AI runs in batch at ingestion and never on a request.
- `RECOMMENDATION_ENGINE.md` §3 and §5: the setting and social dimensions and the adjacency graph.
- `research/PLATFORM_SERVICES.md` §10.
- Hard rules 1 (never invent facts) and 5 (no AI on the request path).

The owner said "deploy and then begin M7" on 2026-12-02. M6 was deployed to production first
(afield-oii9um2e5). M7 is built **on top of the uncommitted M6 tree** on branch `m6/personalisation`
in the worktree `R:\repos\afield-release`. An exact copy of M6 is in
`R:\repos\toronto-discovery\.git\m6-snapshot\` (`tracked.patch` against e138e82, plus
`untracked.tar`), so M6 and M7 can be committed separately.

## Provider: Gemini free tier (the only $0 option)

- **Claude Haiku 5.5 is ruled out.** It costs about $0.08 per run, and the budget is hard $0.
- **Gemini API terms** (archived versions found on 2026-12-02; the current page is to be re-checked
  before the first real run):
  - Unpaid use may be used to improve Google's products and may be reviewed by people. Fine for
    public event listings. No personal data is ever sent.
  - Production use is allowed. Models labelled "Preview" are not allowed in production.
  - **Once a Cloud Billing account is active on the project, all Gemini API use counts as paid.**
- **$0 guard.** The owner creates the key in a Google AI Studio project that has **no billing
  account**. A project without billing can't be charged: it gets a 429 at the free limit, not a
  bill. The code can't detect billing, so the runbook states this guard. The code also enforces:
  - an allowlist of non-preview models;
  - a hard cap on requests per run and per day;
  - stop on the first 429. Never retry around a quota, the same principle as hard rule 2.
- **Free-tier limits are unpublished** and set per project. One newer model reportedly allows 20
  requests a day. So the design batches many events into each request, about 25–40, so a full
  first pass is about 40–65 requests spread over several runs. After that, only new or changed
  events are sent: about 100–200 a week, so a few requests a day.

## Data facts (real-data fixture, 308 events)

| Item | Detail |
|---|---|
| Descriptions | **All 149 TPL events have no description.** The TPL feed has none. All 159 City events have one: median 159 characters, p90 787. |
| Source attributes | `booking`, `language`, `accessibility` and `age`, all with provenance `source`. Setting and social mode don't exist yet. |
| Subcategories | Source tags, messy: `cultural` vs `culture`, `book-clubs` vs `book-clubs-and-writers-groups`. |

## Decisions (defaults taken; the owner can overrule)

1. **What gets classified per event:**
   - `topics`: 1–3 values from a fixed Afield vocabulary of about 30, grouped under the 8
     families, so ranking can use them where the source tags are messy.
   - `setting`: indoor, outdoor or mixed.
   - `social`: solo-friendly or social.

   They are stored in `events.attributes` with `p = "ai:<model>@<yyyy-mm>"`. Source tags stay as
   they are. Nothing sensitive is classified (no religion, health or ethnicity as a trait;
   `PRIVACY.md` §2). A source or venue value always wins over an AI value.
2. **Never shown as facts** (`EVENT_DATA_MODEL.md` §2). The candidate payload gains a separate
   ranking-only `features` object (setting, social, topics) that the UI never renders. This lets
   the M6 setting and social dimensions and `weather_fit` work. `facts` keeps only
   `source`/`venue` attributes.
3. **Summaries are only for events that have no description, and they are grounded.** For the
   TPL programs, the only input is the title, the branch, the category and the source tags.
   - The prompt allows the summary to restate only that input. A validator rejects any summary
     with a number, time, price, name or claim that doesn't appear in the input. Rejected
     summaries are dropped, not repaired.
   - Accepted summaries are stored with `summary_provenance = 'ai:…'` and shown under About,
     labelled as a summary written from the listing's title.
   - City events keep their source text.
   - *Alternative: skip summaries entirely.* A one-line restatement of a title adds little, so
     this is the owner's call.
4. **Idempotent and incremental.** A content hash of the inputs plus the model and prompt
   version is kept per event, and only events whose hash changed are sent. Results are cached in
   a new table. `enrichment_runs` logs the model, requests, tokens in/out, events classified,
   events rejected and **cost (USD 0.00 on the free tier, computed from the tokens at list price,
   so the log shows what a paid run would have cost)**. This is migration `0007` (local first;
   Neon needs the owner's go).
5. **Where it runs:** a new `enrich` step in the 6-hourly ingest job, after the sources.
   - It is off unless the secret `GEMINI_API_KEY` and the variable `AI_ENRICH_ENABLED=true` are
     both set.
   - A failure never fails the job.
   - The prompt is built only from public event fields, never from anything about users.
6. **Output validation:** strict JSON schema, enums only, and the event ids in a response must
   equal the ids sent. Anything else rejects that item.
7. **Spot-check (exit criterion):** a CLI command samples 100 enriched events (stratified by
   family and source) and writes a review page. A person marks each label agree or disagree, and
   agreement is computed from those marks. **The person must be the owner,** or the owner must
   accept a reviewer. I can pre-label, but I'm not independent of the prompt.
8. **Adjacency suggestions:** an offline CLI asks the model for adjacency edges between topics
   and families, with reasons, and writes them to a review file. Nothing enters `config.ts`
   until a human approves each edge.
9. **Test without a key:** a fake client plus recorded response fixtures. No real Gemini call is
   made until the owner's key exists.

## Owner actions (gates)

| Gate | What | Needed for |
|---|---|---|
| G1 | Create a Gemini API key in Google AI Studio **in a project with no billing account**. Put it in the untracked `ingest/.env.local` (for local runs) and the GitHub secret `GEMINI_API_KEY`. | Any real run |
| G2 | Approve migration 0007 on Neon, then a first enrichment run | Production data |
| G3 | Do (or delegate) the 100-event spot-check | Exit criterion |
| G4 | Approve or reject the suggested adjacency edges | Graph changes |
| G5 | Decide on the summaries for title-only events (decision 3) | Summaries |

## Build order

- **A. Ingest (.NET):**
  - migration 0007;
  - the Gemini client (allowlist, caps, stop on 429, no retries around quota);
  - the enricher (batching, hashing, validation, merging attributes with provenance precedence);
  - the summary validator;
  - the run log;
  - the CLI (`enrich`, `enrich sample`, `enrich adjacency`);
  - the workflow step;
  - tests with the fake client.
- **B. Web:**
  - the view and candidate mapper carry `features` (never facts);
  - the ranking uses setting and social and `weather_fit` where data exists;
  - About shows a labelled AI summary;
  - the spot-check review page.
- **C.** Review, the full suites, the docs, and a stop for the owner.

## Outcome

(filled in at the end)

### Part B (web), built 2026-12-02 on `m6/personalisation`, uncommitted

- **Contract and mapper:** `Candidate.features?` (`setting`, `social`, `topics`), ranking-only,
  from `toFeatures` in `lib/server/mappers.ts`: any known provenance (`source`, `venue`, `rule:…`,
  `ai:…`), strict enums, the 31-topic vocabulary (`TOPICS_BY_FAMILY` in `contracts.ts`; a test
  compares it with `Vocabulary.cs`), 1–3 unique topics; the key is left out when nothing is known.
  `facts` is unchanged (source/venue only); unit and integration tests check the split.
- **Payload (gzip -6, local real-data fixture DB, 308 events + integration scenarios):** Week
  16,446 → 16,494 bytes, Month 31,074 → 31,122 (one synthetic scenario event has features; the
  real data has no `ai:` attributes). With synthetic labels on every event (2 topics, setting,
  social): Week 16,885 (+2.7 %), Month 31,857 (+2.5 %).
- **Ranking:** signals record topics/setting/social where the card had them (`signalFields`;
  validated in `sanitiseSignal`); the profile folds topic affinity and one affinity per setting and
  per social mode; relevance adds 0.15·topic + 0.10·setting + 0.10·social on top of M6.
  `weather_fit` uses the ECCC forecast `getWeather()` already serves (no new source, route or
  cache), judged on each slot's representative hours; no severe-alert input exists, so that
  condition isn't built. Ranking never waits for it (see the review fixes). The weather reason needs
  `facts.setting` = indoor (source/venue); an AI setting never reaches text. "Why am I seeing this"
  doesn't use the new dimensions. The event page records no features (its read model has facts
  only). The map's list (`rankList` on /map) gets no forecast (the map doesn't fetch weather).
- **Replay:** NDCG@10 on the real week is unchanged (ranked; reading order): music + free 0.506 vs
  0.278; 0.342 vs 0.311 · family weekends 0.105 vs 0.102; 0.223 vs 0.185 · learn-make evenings
  0.150 vs 0.000; 0.026 vs 0.000 · markets & food 0.581 vs 0.000; 0.214 vs 0.063. New persona on a
  synthetic-label copy (outdoor + social): NDCG@10 0.050 vs 0.000 with the first (single-axis)
  profile; with per-value affinities (review 5b) 0 in all cases, so the check is the mean rank of
  its held-out liked events: 266.5 with the M7 fields, 295.8 without, 313.5 cold.
- **Timing:** same 400 real candidates in one run after warm-up: 2.6–3.0 ms with synthetic
  features, a profile and a rain forecast; 2.7–3.9 ms without them (machine under load; no
  measurable cost).
- **About:** an `ai:` summary renders under "Summary written by AI from the listing", italic with
  an inset rule (`data-testid="ai-summary"`). Source summaries are unchanged.
- **Spot-check page:** `scripts/spot-check/index.html` (static, CSP `default-src 'none'`, no
  network), with `sample-synthetic.json` (8 real fixture events, labels written by hand and marked
  synthetic, one deliberately wrong). Checked in headless Chromium: keyboard marking, reload keeps
  the marks, export, 0 network requests, axe 0 violations light and dark, no sideways scroll at 320 px.
- **Tests (first build):** unit 37 files / 561 tests; integration 7 files / 46; e2e 93 passed (new:
  2 in `detail.spec.ts`, using a test-only event from `web/test/db/e2e-scenarios.ts`). 15 mutations
  (14 unit/integration, 1 e2e with a passing build) each made the intended new test fail.
- **Independent review (0 critical, 4 warnings), fixed in the same tree:**
  - W1: the first feed waited up to 800 ms for `/api/weather`. Now `app/page.tsx` ships the forecast
    with the HTML when `getWeather()` has already settled (no wait of its own), the device ranks with
    that or what it has fetched, and nothing waits; a late forecast never re-ranks. LCP locally (4×
    CPU, 9 Mbit/s, 150 ms; synthetic settings on every event; the client weather answer delayed 1 s;
    median of 5), before → after: Today 2.95 → 1.92–1.96 s, Week 3.14 → 2.11–2.46 s, Month 3.30 →
    2.14–2.39 s (two after-runs; the machine was loaded, so absolute values sit above M3's).
  - W2: the reason is worded by its trigger: "Indoors, with rain or snow likely" / "on a bitterly
    cold day" / "on a very hot day".
  - W3/W4: spot-check marks are keyed by id + label type + value + provenance (+ prompt version if
    the sample has one); the verdict needs ≥ 100 events with every classification label marked and
    Unsure ≤ 10 %; summaries have their own row.
  - Info: representative hours per slot (5a); one affinity per setting / social value (5b).
- **Known gap (latent, not fixed here: db/ingest are out of scope for part B):** `venues.indoor`
  never reaches the web. `v_feed_candidates` (`db/migrations/0005_discovery_read_model.sql`) and
  `v_event_detail` (`0006_travel.sql`) expose only `events.attributes`, so a venue's stated setting is
  neither `facts.setting` nor `features.setting`; and the enricher skips the AI setting when the
  venue states one (`ingest/Afield.Ingest/Enrichment/Enricher.cs` `venueStatesSetting`, reading
  `EnrichmentStore.cs` `v.indoor`). Such an event then has no setting at all in ranking. Fix options:
  ingestion copies `venues.indoor` into `attributes.setting` with `p = "venue"`, or the views expose it.
- **Not done:** no real enrichment data exists yet, so nothing has been seen working on real AI
  labels; no browser check by a person.
