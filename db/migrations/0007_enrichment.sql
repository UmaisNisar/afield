-- 0007: M7 AI enrichment (.claude/plans/m7-ai-enrichment.md, decisions 1-9). Additive: no existing
-- table or view column changes, so the web tier keeps working with or without it.
--
-- 1. enrichment_runs: one row per `enrich` (or `enrich adjacency`) run, including runs that were
--    capped, rate-limited (HTTP 429) or failed. cost_usd is what the tokens would cost at the
--    configured LIST price; free_tier = true means the actual spend was $0.
-- 2. event_enrichments: the cache of AI results per event and input. input_hash covers exactly what
--    the prompt sends (title, source text, category, source tags, venue name) plus the model and the
--    prompt version, so an unchanged event is never sent again. At most one ok row per (event, hash).
--    A rejected row records why one item of a batch was dropped (bad id, enum, topic count...).
-- 3. The AI labels themselves live in events.attributes as {"v": ..., "p": "ai:<model>@<yyyy-mm>"}
--    under the keys topics (text[]), setting and social, and AI summaries in events.summary with
--    summary_provenance 'ai:<model>@<yyyy-mm>' (0002's CHECK already allows 'ai:...'). No view
--    changes: v_feed_candidates already exposes every attribute for ranking, and
--    v_event_detail.fact_attributes already drops anything that isn't source/venue.

-- 1. Run log ---------------------------------------------------------------------------------------
CREATE TABLE enrichment_runs (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind               text        NOT NULL DEFAULT 'enrich' CHECK (kind IN ('enrich', 'adjacency')),
    started_at         timestamptz NOT NULL DEFAULT now(),
    finished_at        timestamptz,
    -- NULL while running. capped = the request cap stopped it with work left; rate_limited = the
    -- first 429 / quota error stopped it (never retried).
    status             text CHECK (status IN ('ok', 'capped', 'rate_limited', 'failed')),
    model              text        NOT NULL,
    prompt_version     text        NOT NULL,
    requests           integer     NOT NULL DEFAULT 0 CHECK (requests >= 0),
    tokens_in          integer     NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
    tokens_out         integer     NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
    events_sent        integer     NOT NULL DEFAULT 0 CHECK (events_sent >= 0),
    events_classified  integer     NOT NULL DEFAULT 0 CHECK (events_classified >= 0),
    events_rejected    integer     NOT NULL DEFAULT 0 CHECK (events_rejected >= 0),
    summaries_accepted integer     NOT NULL DEFAULT 0 CHECK (summaries_accepted >= 0),
    summaries_rejected integer     NOT NULL DEFAULT 0 CHECK (summaries_rejected >= 0),
    -- USD per 1M tokens used for cost_usd (list prices from configuration, not a bill).
    price_in_per_mtok  numeric(10, 4) NOT NULL CHECK (price_in_per_mtok >= 0),
    price_out_per_mtok numeric(10, 4) NOT NULL CHECK (price_out_per_mtok >= 0),
    cost_usd           numeric(12, 6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
    free_tier          boolean     NOT NULL,
    error              text CHECK (char_length(error) <= 500),
    CHECK ((finished_at IS NULL) = (status IS NULL)),
    CHECK (finished_at >= started_at)
);
-- The per-day request cap sums requests over the last 24 h.
CREATE INDEX enrichment_runs_started_idx ON enrichment_runs (started_at DESC);

-- 2. Result cache ----------------------------------------------------------------------------------
CREATE TABLE event_enrichments (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id       uuid        NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    input_hash     text        NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
    model          text        NOT NULL,
    prompt_version text        NOT NULL,
    run_id         bigint REFERENCES enrichment_runs (id) ON DELETE SET NULL,
    status         text        NOT NULL CHECK (status IN ('ok', 'rejected')),
    reason         text CHECK (char_length(reason) <= 200),
    -- ok: {"topics": [...], "setting": "...", "social": "...", "summary": "..."|null,
    --      "summary_rejected": "<reason>"|null}. "unknown" setting/social are stored as null.
    result         jsonb,
    created_at     timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'rejected') = (reason IS NOT NULL)),
    CHECK (status = 'rejected' OR jsonb_typeof(result) = 'object')
);
CREATE UNIQUE INDEX event_enrichments_ok_key ON event_enrichments (event_id, input_hash) WHERE status = 'ok';
CREATE INDEX event_enrichments_event_idx ON event_enrichments (event_id, input_hash);
CREATE INDEX event_enrichments_run_idx ON event_enrichments (run_id);

-- 3. Privileges ------------------------------------------------------------------------------------
-- Ingestion (afield_write) reads and writes both tables; 0003's default privileges already grant
-- this, and it is stated here so the grant doesn't depend on which role ran 0003. The web tier
-- (afield_read) gets nothing: it sees AI output only through events columns in the views.
GRANT SELECT, INSERT, UPDATE, DELETE ON enrichment_runs, event_enrichments TO afield_write;
GRANT USAGE, SELECT ON SEQUENCE enrichment_runs_id_seq, event_enrichments_id_seq TO afield_write;
REVOKE ALL ON enrichment_runs, event_enrichments FROM afield_read;

COMMENT ON COLUMN v_feed_candidates.attributes IS
    'All attributes {"name": {"v", "p"}}. p = source | venue are facts; rule:... and ai:<model>@<yyyy-mm> '
    '(0007: topics text[], setting, social) are ranking-only features and must never be shown as facts.';

-- Rollback (manual, local dev only). First remove the AI output from events:
--   UPDATE events SET summary = NULL, summary_provenance = NULL WHERE summary_provenance LIKE 'ai:%';
--   UPDATE events SET attributes = (SELECT coalesce(jsonb_object_agg(a.k, a.v), '{}') FROM jsonb_each(attributes) a(k, v)
--                                   WHERE coalesce(a.v ->> 'p', '') NOT LIKE 'ai:%')
--   WHERE jsonb_typeof(attributes) = 'object';
--   COMMENT ON COLUMN v_feed_candidates.attributes IS NULL;
--   DROP TABLE event_enrichments;
--   DROP TABLE enrichment_runs;
--   DELETE FROM schema_migrations WHERE version = 7;
