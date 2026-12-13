# AI enrichment (owner only)

M7 labels events with AI at ingestion, never on a request (hard rule 5). Plan:
`.claude/plans/m7-ai-enrichment.md`. The labels (`topics`, `setting`, `social`) go into
`events.attributes` with provenance `ai:<model>@<yyyy-mm>` and are used for ranking only, never shown
as facts. Summaries for title-only events are a separate switch, off by default (gate G5).

The budget is a hard **$0**. The only $0 option found is the Gemini API free tier (Claude Haiku was
ruled out: about $0.08 a run). Re-read the current Gemini API terms and pricing pages before the
first real run; the plan's notes come from archived copies (2026-12-02).

## 1. Create the key (gate G1)

1. In **Google AI Studio**, create the API key in a Google Cloud project that has **NO billing
   account** linked. This is the $0 guard: once a Cloud Billing account is active on the project,
   all Gemini API use on it counts as paid. A project without billing can't be charged; at the free
   limit it gets a 429, not a bill. The code can't see billing, so this step is the guard.
2. Check the project's billing page says no billing account. Don't add one later, and don't reuse a
   project that has one.
3. Confirm the model id. The code's default `gemini-2.5-flash-lite` is a **placeholder**: check it
   is still offered, is not a Preview model (Preview models aren't allowed in production) and has a
   free tier. If a different allowlisted id is right, set it as `AI_MODEL` (below). A model not on the
   allowlist in `ingest/Afield.Ingest/Enrichment/AiModel.cs` (Lite models only: `gemini-2.5-flash-lite`,
   `gemini-2.0-flash-lite`), or with `preview`/`exp`/`latest` in its id, is refused. Also check whether
   the chosen model "thinks" by default: the request sends no `thinkingConfig`, so thinking tokens
   would be billed as output and could cut the JSON short. The run log already counts them as output.
4. Also confirm the list prices in `AiOptions.DefaultPriceIn/Out` (USD per 1M tokens, used only to
   log what a paid run would cost), or set `AI_PRICE_IN_PER_MTOK` / `AI_PRICE_OUT_PER_MTOK`.

## 2. Where it goes

| What | Where |
|---|---|
| The key | GitHub → Settings → Secrets and variables → Actions → **Secret** `GEMINI_API_KEY`. Locally: the environment variable `GEMINI_API_KEY` in your shell (it is read from the environment only, never from user-secrets, and never logged). If you keep it in the untracked `ingest/.env.local`, load it into the shell yourself. |
| On/off switch | Actions **Variable** `AI_ENRICH_ENABLED=true`. Without it the Enrich step is skipped. With it but no secret, the step only re-applies cached labels (`enrich --reapply-only`: no key, no request), because an ingest rebuild drops them. |
| Model (optional) | Variable `AI_MODEL`, e.g. `gemini-2.5-flash-lite` |
| Summaries (optional, G5) | Variable `AI_SUMMARIES_ENABLED=true`. Turning it off again removes AI summaries from events on the next run. |
| Limits (optional) | Variables `AI_MAX_REQUESTS_PER_RUN` (default 15, 1-100), `AI_MAX_REQUESTS_PER_DAY` (60, 1-1000), `AI_BATCH_SIZE` (30, 25-40). |
| Cost log (optional) | Variables `AI_PRICE_IN_PER_MTOK`, `AI_PRICE_OUT_PER_MTOK` (list USD per 1M tokens), `AI_FREE_TIER` (true). |

Every one of these is passed by `.github/workflows/ingest.yml`; an unset variable means the default. A
bad value doesn't stop re-applying cached labels: the run is logged as `failed` with an error naming
the setting, and nothing is sent.

Before the first production run, migration `0007_enrichment.sql` must be on Neon (gate G2):
`db-migrate` workflow, dry-run first (see `NEON_SETUP.md` §1).

## 3. Dry run

Against the local database (or, with your go, Neon), no key needed:

```powershell
$env:AFIELD_DB_URL = 'postgres://afield:afield_dev@localhost:54320/afield'
dotnet run --project ingest/Afield.Ingest -- enrich --dry-run
```

It prints the live events, how many are already cached, how many would be sent in how many batches,
how many requests this run may send (cap 15 per run, 60 per day by default), and the estimated
tokens and list-price cost. It sends nothing and writes nothing.

A real local run is `-- enrich` with `GEMINI_API_KEY` set. `-- enrich --reapply-only` puts cached
labels back without a key or a request. Other commands:
`-- enrich sample --n 100 --out sample.json` (the spot-check file for gate G3) and
`-- enrich adjacency --out adjacency.json` (suggested edges for gate G4; nothing is applied).

## 4. What a 429 means

A 429 (`RESOURCE_EXHAUSTED`) means the free quota for the project is used up for now (per minute or
per day; Google doesn't publish the exact free limits and sets them per project). The run stops at
the first one, retries nothing, and records `status = 'rate_limited'` in `enrichment_runs`. The
events it didn't reach are sent by a later run. Nothing to do unless it happens on every run, in
which case lower `AI_MAX_REQUESTS_PER_RUN` / `AI_MAX_REQUESTS_PER_DAY`. **Never** "fix" a 429 by
adding billing to the project.

## 5. Reading the log

```sql
SELECT started_at, status, requests, tokens_in, tokens_out, events_sent, events_classified,
       events_rejected, summaries_accepted, summaries_rejected, cost_usd, free_tier, error
FROM enrichment_runs ORDER BY started_at DESC LIMIT 20;
```

`cost_usd` is the cost at **list price**; with `free_tier = true` the actual spend is $0. Statuses:
`ok`, `capped` (the request cap or the 5-minute budget stopped it with work left), `rate_limited`,
`failed`. Only one run may be open at a time (the workflow's `concurrency` group serialises scheduled
runs; a run that finds another open one logs `failed` and does nothing; a run killed mid-way is
closed as abandoned after an hour). Each request is written to the row before it is sent, so a
killed run still counts toward the daily cap.

Rejected items are in `event_enrichments` (`status = 'rejected'`, `reason`). An event whose answer
was rejected twice for its own content (bad enum, unknown topic...) is parked until the event
changes. A response that is unusable as a whole (cut short, not JSON, no ids answered) parks nothing:
it is noted in `error` and the events are sent again later (a cut-short answer also halves the batch
for the rest of the run). To send parked events again on purpose:
`dotnet run --project ingest/Afield.Ingest -- enrich --retry-rejected`.
