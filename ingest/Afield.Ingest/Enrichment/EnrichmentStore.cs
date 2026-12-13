using Dapper;
using Npgsql;

namespace Afield.Ingest.Enrichment;

/// <summary>A live event as the enricher reads it.</summary>
internal sealed record EnrichEventRow
{
    public Guid Id { get; init; }
    public string Title { get; init; } = "";
    public string? Description { get; init; }
    public string? Summary { get; init; }
    public string? SummaryProvenance { get; init; }
    public string Category { get; init; } = "";
    public string[] Subcategories { get; init; } = [];
    public string? VenueName { get; init; }
    public string? VenueIndoor { get; init; }
    public string Attributes { get; init; } = "{}";
    public DateTime NextStartsAt { get; init; }
}

internal sealed record CachedResult
{
    public Guid EventId { get; init; }
    public string InputHash { get; init; } = "";
    public string Model { get; init; } = "";
    public string Result { get; init; } = "{}";
    public DateTime CreatedAt { get; init; }
}

internal sealed record RejectionCount
{
    public Guid EventId { get; init; }
    public string InputHash { get; init; } = "";
    public int Count { get; init; }
}

/// <summary>The counters of one <c>enrichment_runs</c> row.</summary>
internal sealed record RunTotals
{
    public int Requests { get; set; }
    public int TokensIn { get; set; }
    public int TokensOut { get; set; }
    public int EventsSent { get; set; }
    public int EventsClassified { get; set; }
    public int EventsRejected { get; set; }
    public int SummariesAccepted { get; set; }
    public int SummariesRejected { get; set; }
}

/// <summary>Every statement the enricher runs. Times are parameters from the clock, never <c>now()</c>.</summary>
internal sealed class EnrichmentStore(NpgsqlConnection conn, CancellationToken ct)
{
    static EnrichmentStore() => DefaultTypeMap.MatchNamesWithUnderscores = true;

    public NpgsqlTransaction? Tx { get; set; }

    public async Task<NpgsqlTransaction> BeginAsync() => await conn.BeginTransactionAsync(ct);

    private Task<int> Exec(string sql, object? args = null) => conn.ExecuteAsync(new CommandDefinition(sql, args, Tx, cancellationToken: ct));

    private async Task<List<T>> Query<T>(string sql, object? args = null) =>
        [.. await conn.QueryAsync<T>(new CommandDefinition(sql, args, Tx, cancellationToken: ct))];

    /// <summary>Scheduled, live events with an occurrence that hasn't ended, soonest first.</summary>
    public Task<List<EnrichEventRow>> LiveEventsAsync(DateTimeOffset now) => Query<EnrichEventRow>("""
        SELECT e.id, e.title, e.description, e.summary, e.summary_provenance, e.category::text AS category,
               e.subcategories, e.venue_name, v.indoor::text AS venue_indoor, e.attributes::text AS attributes,
               n.starts_at AS next_starts_at
        FROM events e
        LEFT JOIN venues v ON v.id = e.venue_id
        JOIN LATERAL (SELECT min(o.starts_at) AS starts_at FROM event_occurrences o
                      WHERE o.event_id = e.id AND o.effective_ends_at > @now) n ON n.starts_at IS NOT NULL
        WHERE e.status = 'scheduled' AND e.archived_at IS NULL
        ORDER BY n.starts_at, e.id
        """, new { now });

    public Task<List<CachedResult>> OkResultsAsync(Guid[] ids) => Query<CachedResult>("""
        SELECT event_id, input_hash, model, result::text AS result, created_at
        FROM event_enrichments WHERE status = 'ok' AND event_id = ANY(@ids)
        """, new { ids });

    public Task<List<RejectionCount>> RejectionsAsync(Guid[] ids) => Query<RejectionCount>("""
        SELECT event_id, input_hash, count(*)::int AS count
        FROM event_enrichments
        WHERE status = 'rejected' AND event_id = ANY(@ids) AND reason <> 'missing_from_response' -- the model's slip, not the event's
        GROUP BY event_id, input_hash
        """, new { ids });

    public async Task<long> StartRunAsync(string kind, string model, string promptVersion, AiOptions o, DateTimeOffset now) =>
        await conn.ExecuteScalarAsync<long>(new CommandDefinition("""
            INSERT INTO enrichment_runs (kind, started_at, model, prompt_version, price_in_per_mtok, price_out_per_mtok, free_tier)
            VALUES (@kind, @now, @model, @promptVersion, @PriceInPerMTok, @PriceOutPerMTok, @FreeTier) RETURNING id
            """, new { kind, now, model, promptVersion, o.PriceInPerMTok, o.PriceOutPerMTok, o.FreeTier }, cancellationToken: ct));

    public Task FinishRunAsync(long runId, string status, RunTotals t, decimal costUsd, string? error, DateTimeOffset now) => Exec("""
        UPDATE enrichment_runs SET finished_at = greatest(@now, started_at), status = @status,
               requests = @Requests, tokens_in = @TokensIn, tokens_out = @TokensOut, events_sent = @EventsSent,
               events_classified = @EventsClassified, events_rejected = @EventsRejected,
               summaries_accepted = @SummariesAccepted, summaries_rejected = @SummariesRejected,
               cost_usd = @costUsd, error = @error
        WHERE id = @runId
        """, new
    {
        runId, status, now, costUsd, error = error is { Length: > 500 } ? error[..500] : error,
        t.Requests, t.TokensIn, t.TokensOut, t.EventsSent, t.EventsClassified, t.EventsRejected, t.SummariesAccepted, t.SummariesRejected,
    });

    /// <summary>Requests logged by runs that started in the 24 h before <paramref name="now"/> (the per-day cap).</summary>
    public Task<int> RequestsSinceAsync(DateTimeOffset since) => conn.ExecuteScalarAsync<int>(new CommandDefinition(
        "SELECT coalesce(sum(requests), 0)::int FROM enrichment_runs WHERE started_at >= @since", new { since }, cancellationToken: ct));

    /// <summary>True when an enrich run is still open (call after <see cref="CloseAbandonedRunsAsync"/>).</summary>
    public Task<bool> OpenRunExistsAsync() => conn.ExecuteScalarAsync<bool>(new CommandDefinition(
        "SELECT EXISTS (SELECT 1 FROM enrichment_runs WHERE status IS NULL AND kind = 'enrich')", cancellationToken: ct));

    /// <summary>Claims a request on the run row before it is sent, so a killed run still counts toward the day cap.</summary>
    public Task SetRequestsAsync(long runId, int requests) =>
        conn.ExecuteAsync(new CommandDefinition("UPDATE enrichment_runs SET requests = @requests WHERE id = @runId",
            new { runId, requests }, cancellationToken: CancellationToken.None));

    /// <summary>Runs left open for an hour died with their process.</summary>
    public Task<int> CloseAbandonedRunsAsync(DateTimeOffset now) => Exec("""
        UPDATE enrichment_runs SET status = 'failed', finished_at = greatest(@now, started_at), error = 'abandoned'
        WHERE status IS NULL AND started_at < @cutoff
        """, new { now, cutoff = now.AddHours(-1) });

    public Task SaveResultAsync(Guid eventId, string inputHash, string model, string promptVersion, long runId,
        string? result, string? reason, DateTimeOffset now) => Exec("""
        INSERT INTO event_enrichments (event_id, input_hash, model, prompt_version, run_id, status, reason, result, created_at)
        VALUES (@eventId, @inputHash, @model, @promptVersion, @runId, CASE WHEN @reason IS NULL THEN 'ok' ELSE 'rejected' END,
                @reason, CAST(@result AS jsonb), @now)
        ON CONFLICT (event_id, input_hash) WHERE status = 'ok' DO NOTHING
        """, new { eventId, inputHash, model, promptVersion, runId, result, reason, now });

    /// <summary>The event's current attributes, locked for the merge.</summary>
    public async Task<string?> LockAttributesAsync(Guid id) =>
        (await Query<string>("SELECT attributes::text FROM events WHERE id = @id FOR UPDATE", new { id })).FirstOrDefault();

    public Task WriteAttributesAsync(Guid id, string attributes) =>
        Exec("UPDATE events SET attributes = CAST(@attributes AS jsonb) WHERE id = @id", new { id, attributes });

    /// <summary>
    /// An AI summary goes only on an event with no description whose summary is empty or already AI;
    /// a source or rule summary always wins.
    /// </summary>
    public Task<int> WriteSummaryAsync(Guid id, string summary, string provenance) => Exec("""
        UPDATE events SET summary = @summary, summary_provenance = @provenance
        WHERE id = @id AND description IS NULL
          AND (summary_provenance LIKE 'ai:%' OR (summary_provenance IS NULL AND coalesce(summary, '') = ''))
          AND (summary IS DISTINCT FROM @summary OR summary_provenance IS DISTINCT FROM @provenance)
        """, new { id, summary, provenance });

    /// <summary>With summaries switched off, AI summaries come off the events (the owner hasn't decided, G5).</summary>
    public Task<int> ClearAiSummariesAsync() =>
        Exec("UPDATE events SET summary = NULL, summary_provenance = NULL WHERE summary_provenance LIKE 'ai:%'");
}
