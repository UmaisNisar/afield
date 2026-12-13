using Afield.Domain;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Dapper;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest;

/// <summary>The connectors <c>ingest</c> runs. A source also needs an enabled <c>sources</c> row.</summary>
internal static class SourceRegistry
{
    public const string TicketmasterKeyVariable = "TICKETMASTER_API_KEY";

    public static IReadOnlyList<IEventSource> Create(Func<string, string?> config)
    {
        List<IEventSource> sources = [new Afield.Sources.CityEvents.CityEventsSource(), new Afield.Sources.TplEvents.TplEventsSource()];
        if (config(TicketmasterKeyVariable) is { Length: > 0 } key)
            sources.Add(new Afield.Sources.Ticketmaster.TicketmasterSource(key));
        return sources;
    }
}

/// <summary>
/// Thin orchestrator (EVENT_DATA_MODEL.md §3): runs each registered, enabled and due source in
/// isolation (one failure doesn't stop the others), then the cleanup step (§6).
/// </summary>
internal sealed class IngestPipeline(
    string connectionString, IReadOnlyList<IEventSource> sources, ISourceHttpFactory http,
    ILogger log, IClock clock, PipelineOptions? options = null)
{
    /// <summary>Cron jitter: a run that started slightly less than one interval ago still counts as due.</summary>
    public static readonly TimeSpan DueSlack = TimeSpan.FromMinutes(30);

    private readonly PipelineOptions _options = options ?? new();

    /// <param name="only">Run just this source key (null = all).</param>
    /// <param name="force">Ignore <c>sync_interval</c>.</param>
    /// <returns>True when no source run failed.</returns>
    public async Task<bool> RunAsync(string? only, bool force, CancellationToken ct)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        var store = new IngestStore(conn, ct);
        var rows = (await store.LoadSourcesAsync()).ToDictionary(s => s.Key);
        var failed = 0;

        var abandoned = await store.CloseAbandonedRunsAsync(clock.UtcNow);
        if (abandoned > 0) log.LogWarning("Closed {Count} abandoned source runs as failed", abandoned);
        await ApplyOverridesAsync(conn, store, rows, ct);

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(_options.Budget);
        foreach (var connector in sources.Where(s => only is null || s.Key == only))
        {
            if (!rows.TryGetValue(connector.Key, out var row))
            {
                log.LogError("Source {SourceKey} is registered but has no sources row", connector.Key);
                failed++;
                continue;
            }
            if (!row.Enabled)
            {
                log.LogInformation("Source {SourceKey} is disabled; skipped", row.Key);
                continue;
            }
            if (!force && !IsDue(row, clock.UtcNow))
            {
                log.LogInformation("Source {SourceKey} is not due (last ok run {LastOk:O})", row.Key, row.LastOkAt);
                continue;
            }

            if (deadline.IsCancellationRequested)
            {
                log.LogWarning("Run time budget spent; {SourceKey} skipped until the next run", row.Key);
                continue;
            }

            try
            {
                var status = await new SourceRun(conn, connector, row, http, log, clock, _options).RunAsync(ct, deadline.Token);
                if (status == "failed") failed++;
            }
            catch (Exception e) when (!ct.IsCancellationRequested)
            {
                failed++; // e.g. the run row couldn't be written; the other sources and cleanup still run
                log.LogError(e, "Source {SourceKey} could not run", row.Key);
            }
        }

        var (archived, deleted, trimmed) = await new IngestStore(conn, ct).CleanupAsync(clock.UtcNow);
        log.LogInformation("Cleanup: archived {Archived} events, deleted {Deleted} occurrences, trimmed {Trimmed} payloads",
            archived, deleted, trimmed);
        return failed == 0;
    }

    /// <summary>§4.7 unmerge: a <c>never_merge</c> pair whose records share an event gets split, side b re-placed.</summary>
    private async Task ApplyOverridesAsync(Npgsql.NpgsqlConnection conn, IngestStore store, Dictionary<string, SourceRow> rows, CancellationToken ct)
    {
        foreach (var link in await store.OverriddenLinksAsync())
        {
            if (!rows.TryGetValue(link.SourceKey, out var row)) continue;
            await using var tx = await conn.BeginTransactionAsync(ct);
            store.Tx = tx;
            try
            {
                await new EventWriter(store, row, log).RelinkOverriddenAsync(link, clock.UtcNow);
                await tx.CommitAsync(ct);
            }
            finally { store.Tx = null; }
        }
    }

    public static bool IsDue(SourceRow row, DateTimeOffset now) =>
        row.LastOkAt is not { } last || Times.Utc(last) <= now - row.SyncInterval + DueSlack;
}

/// <summary>
/// <c>health</c>: a registered, enabled source is unhealthy when it has no ok run within 2×
/// <c>sync_interval</c>. One that has never had an ok run gets one interval's grace from its first run.
/// </summary>
internal static class Health
{
    public static async Task<bool> CheckAsync(string connectionString, IReadOnlyList<IEventSource> registered,
        IClock clock, TextWriter stdout, CancellationToken ct)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        var rows = (await new IngestStore(conn, ct).LoadSourcesAsync()).ToDictionary(s => s.Key);
        var now = clock.UtcNow;
        var healthy = true;
        foreach (var source in registered)
        {
            string line;
            var ok = true;
            if (!rows.TryGetValue(source.Key, out var row)) (ok, line) = (false, "no sources row");
            else if (!row.Enabled) line = "disabled";
            else if (row.LastOkAt is { } last)
            {
                var age = now - Times.Utc(last);
                ok = age <= 2 * row.SyncInterval;
                line = $"last ok {Times.Utc(last):yyyy-MM-dd HH:mm}Z ({age.TotalHours:0.#} h ago, interval {row.SyncInterval.TotalHours:0.#} h)";
            }
            else if (row.FirstRunAt is { } first)
            {
                ok = now - Times.Utc(first) <= row.SyncInterval;
                line = $"no ok run yet; first run {Times.Utc(first):yyyy-MM-dd HH:mm}Z";
            }
            else line = "never run";

            healthy &= ok;
            await stdout.WriteLineAsync($"{(ok ? "ok  " : "FAIL")}  {source.Key,-26} {line}");
        }

        // Reference data (0006+): warnings only, never a failure.
        if (await conn.ExecuteScalarAsync<bool>(new CommandDefinition("SELECT to_regclass('reference_loads') IS NOT NULL", cancellationToken: ct)))
        {
            var refs = (await conn.QueryAsync<Reference.ReferenceLoadRow>(new CommandDefinition(
                "SELECT key, etag, last_modified, version, checked_at, loaded_at, row_count FROM reference_loads", cancellationToken: ct)))
                .ToDictionary(r => r.Key);
            foreach (var line in Reference.ReferenceLoads.HealthLines(refs, now)) await stdout.WriteLineAsync(line);
        }

        // AI enrichment (0007+): information only, never a failure (plan decision 5).
        if (await conn.ExecuteScalarAsync<bool>(new CommandDefinition("SELECT to_regclass('enrichment_runs') IS NOT NULL", cancellationToken: ct)))
        {
            var last = await conn.QueryFirstOrDefaultAsync<(DateTime StartedAt, string? Status, int Requests)?>(new CommandDefinition(
                "SELECT started_at, status, requests FROM enrichment_runs WHERE kind = 'enrich' ORDER BY started_at DESC, id DESC LIMIT 1",
                cancellationToken: ct));
            await stdout.WriteLineAsync(last is { } r
                ? $"info  enrich {"",-23} last run {Times.Utc(r.StartedAt):yyyy-MM-dd HH:mm}Z {r.Status ?? "running"} ({r.Requests} requests)"
                : $"info  enrich {"",-23} never run");
        }
        return healthy;
    }
}

internal sealed class SystemClock : IClock
{
    public DateTimeOffset UtcNow => DateTimeOffset.UtcNow;
}

/// <summary>Adapts the Domain's package-free <see cref="ISourceLog"/> to ILogger.</summary>
internal sealed class LoggerSourceLog(ILogger log) : ISourceLog
{
#pragma warning disable CA2254 // Templates come from connectors and are passed through unchanged.
    public void Info(string template, params object?[] args) => log.LogInformation(template, args);
    public void Warn(string template, params object?[] args) => log.LogWarning(template, args);
    public void Error(Exception? exception, string template, params object?[] args) => log.LogError(exception, template, args);
#pragma warning restore CA2254
}
