using System.Text.Json;
using Afield.Domain;
using Afield.Ingest.Http;
using Afield.Ingest.Rules;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace Afield.Ingest.Pipeline;

internal sealed record RunCounts
{
    public int Fetched { get; set; }
    public int Created { get; set; }
    public int Updated { get; set; }
    public int Unchanged { get; set; }
    public int Rejected { get; set; }
    public int Failed { get; set; }
}

/// <param name="RunBudget">One deadline shared by every source in an <c>ingest</c> run (default
/// 14 min, inside the 20 minutes the workflow gives ingestion, with setup and build).</param>
/// <param name="MaxFailedShare">More failed events than this share of those fetched fails the run.</param>
/// <param name="MinSeenShare">Shrink guard: an otherwise-ok run that saw fewer than this share of the
/// source's live records doesn't count anything as missed, and is marked partial.</param>
internal sealed record PipelineOptions(TimeSpan? RunBudget = null, double MaxFailedShare = 0.2, double MinSeenShare = 0.5)
{
    public TimeSpan Budget => RunBudget ?? TimeSpan.FromMinutes(14);
}

/// <summary>
/// One source's run: a <c>source_runs</c> row, every event in its own transaction, and the
/// end-of-run bookkeeping that only an ok/partial run may do (missed runs, unlisting, validators).
/// </summary>
internal sealed class SourceRun(
    NpgsqlConnection conn, IEventSource connector, SourceRow source, ISourceHttpFactory http,
    ILogger log, IClock clock, PipelineOptions options)
{
    /// <param name="deadline">The whole ingest run's deadline (linked to <paramref name="outer"/>).</param>
    /// <returns>The run's final status: <c>ok</c>, <c>partial</c> or <c>failed</c>.</returns>
    public async Task<string> RunAsync(CancellationToken outer, CancellationToken deadline)
    {
        var started = clock.UtcNow;
        var bookkeeping = new IngestStore(conn, CancellationToken.None); // must finish even when the budget is spent
        var runId = await bookkeeping.StartRunAsync(source.Id, started);
        using var scope = log.BeginScope(new Dictionary<string, object> { ["source_key"] = source.Key, ["run_id"] = runId });

        var ct = deadline;
        var store = new IngestStore(conn, ct);
        var session = http.Open(source.Key, source.Kind, HttpState.Parse(source.HttpState));
        var counts = new RunCounts();
        var rejections = new SortedDictionary<string, int>(StringComparer.Ordinal);
        string status;
        string? error = null;

        try
        {
            var ctx = new SourceContext(source.Key, session, new LoggerSourceLog(log), clock, ct);
            var writer = new EventWriter(store, source, log);
            try
            {
                await foreach (var raw in connector.FetchAsync(ctx, ct).WithCancellation(ct))
                {
                    counts.Fetched++;
                    await ProcessAsync(raw, writer, store, counts, rejections, runId, ct);
                }
            }
            catch (SourceUnchangedException) when (counts.Fetched == 0)
            {
                counts.Unchanged = await bookkeeping.RefreshUnchangedSourceAsync(source.Id, clock.UtcNow);
                await bookkeeping.SaveHttpStateAsync(source.Id, HttpState.Serialize(session.StateToSave));
                log.LogInformation("Source unchanged since its last ok run; refreshed {Count} records", counts.Unchanged);
                await FinishAsync(bookkeeping, runId, "ok", counts, rejections, null);
                return "ok";
            }

            status = counts.Failed == 0 ? "ok"
                : counts.Failed > counts.Fetched * options.MaxFailedShare ? "failed"
                : "partial";
            if (status == "failed") error = $"{counts.Failed} of {counts.Fetched} events failed";
        }
        catch (Exception e) when (e is not OperationCanceledException || !outer.IsCancellationRequested)
        {
            status = "failed";
            error = deadline.IsCancellationRequested && !outer.IsCancellationRequested
                ? $"Run time budget of {options.Budget.TotalMinutes:0.#} min spent"
                : $"{e.GetType().Name}: {e.Message}";
            log.LogError(e, "Source {SourceKey} run {RunId} failed", source.Key, runId);
        }
        catch (OperationCanceledException)
        {
            await FinishAsync(bookkeeping, runId, "failed", counts, rejections, "Cancelled");
            throw;
        }

        object? shrinkGuard = null;
        try
        {
            // A failed run never unlists (EVENT_DATA_MODEL.md §6); only an ok run saves validators,
            // so a partial or failed run can't hide data behind a 304 next time.
            if (status != "failed")
            {
                var now = clock.UtcNow;
                var (seen, live) = await bookkeeping.SeenAndLiveAsync(source.Id, started, now);
                if (live > 0 && seen < live * options.MinSeenShare)
                {
                    status = "partial";
                    shrinkGuard = new { seen, live };
                    log.LogWarning("Shrink guard: saw {Seen} of {Live} live records; nothing marked missed", seen, live);
                }
                else
                {
                    var (unlisted, lostASource) = await bookkeeping.MarkMissedAndUnlistAsync(source.Id, started, now);
                    var writer = new EventWriter(bookkeeping, source, log);
                    foreach (var eventId in lostASource)
                        await writer.RebuildAsync(eventId, now); // drop that source's fields (ticket URL, image)
                    if (unlisted > 0) log.LogInformation("Unlisted {Count} events gone from the source", unlisted);
                }
                if (status == "ok") await bookkeeping.SaveHttpStateAsync(source.Id, HttpState.Serialize(session.StateToSave));
            }
        }
        catch (Exception e) when (e is not OperationCanceledException || !outer.IsCancellationRequested)
        {
            status = "failed";
            error = $"End-of-run bookkeeping failed: {e.GetType().Name}: {e.Message}";
            log.LogError(e, "Source {SourceKey} run {RunId} bookkeeping failed", source.Key, runId);
        }

        try { await FinishAsync(bookkeeping, runId, status, counts, rejections, error, shrinkGuard); }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogError(e, "Could not record the end of run {RunId}", runId);
            status = "failed";
        }
        return status;
    }

    private async Task ProcessAsync(SourceEvent raw, EventWriter writer, IngestStore store, RunCounts counts,
        SortedDictionary<string, int> rejections, long runId, CancellationToken ct)
    {
        var now = clock.UtcNow;
        try
        {
            var validation = EventValidator.Validate(raw, now);
            if (!validation.IsValid)
            {
                counts.Rejected++;
                var reason = validation.Reason!.Value.ToString();
                rejections[reason] = rejections.GetValueOrDefault(reason) + 1;
                return;
            }

            await using var tx = await conn.BeginTransactionAsync(ct);
            store.Tx = tx;
            var outcome = await writer.WriteAsync(raw, validation.Event!, now);
            await tx.CommitAsync(ct);
            switch (outcome)
            {
                case WriteOutcome.Created: counts.Created++; break;
                case WriteOutcome.Updated: counts.Updated++; break;
                default: counts.Unchanged++; break;
            }
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            counts.Failed++;
            log.LogError(e, "Event {SourceEventId} failed in run {RunId} of {SourceKey}", raw.SourceEventId, runId, source.Key);
            store.Tx = null;
            try { await store.MarkSeenAsync(source.Id, raw.SourceEventId, now); }
            catch (NpgsqlException inner) { log.LogWarning(inner, "Could not mark {SourceEventId} seen", raw.SourceEventId); }
        }
        finally
        {
            store.Tx = null;
        }
    }

    private Task FinishAsync(IngestStore store, long runId, string status, RunCounts counts,
        SortedDictionary<string, int> rejections, string? error, object? shrinkGuard = null)
    {
        var summary = new Dictionary<string, object>();
        if (shrinkGuard is not null) summary["shrink_guard"] = shrinkGuard;
        if (rejections.Count > 0) summary["rejected"] = rejections;
        if (counts.Failed > 0) summary["event_errors"] = counts.Failed;
        if (error is not null) summary["error"] = error.Length > 500 ? error[..500] : error;
        log.LogInformation(
            "Run {RunId} {Status}: fetched {Fetched}, created {Created}, updated {Updated}, unchanged {Unchanged}, rejected {Rejected}, failed {Failed}",
            runId, status, counts.Fetched, counts.Created, counts.Updated, counts.Unchanged, counts.Rejected, counts.Failed);
        return store.FinishRunAsync(runId, status, counts, JsonSerializer.Serialize(summary), clock.UtcNow);
    }
}
