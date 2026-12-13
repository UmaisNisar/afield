using System.Globalization;
using System.Text.Json;
using Afield.Domain;
using Afield.Ingest.Pipeline;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest.Enrichment;

/// <summary>
/// <c>enrich</c> (plan decisions 1–6): classify live events whose input hash has no ok result yet,
/// soonest first, in batches; validate strictly; cache every result; merge labels into
/// <c>events.attributes</c> with <c>ai:&lt;model&gt;@&lt;yyyy-mm&gt;</c> provenance (source, venue and rule
/// values always win); and log the run in <c>enrichment_runs</c>, whatever its outcome.
/// <para>Cached results are re-applied on every run at no cost: an ingest rebuild rewrites
/// <c>events.attributes</c> and <c>summary</c> from the sources, which drops AI values, and the next
/// enrich run puts them back without a request when the input is unchanged.</para>
/// </summary>
internal sealed class Enricher(string connectionString, AiOptions options, ILogger log, IClock clock, TextWriter stdout)
{
    /// <summary>
    /// An event whose current input got this many item-level rejections isn't sent again until it
    /// changes, or until <c>enrich --retry-rejected</c>. A whole-response failure never counts.
    /// </summary>
    public const int MaxRejections = 2;

    /// <summary>A truncated answer halves the batch for the rest of the run, down to this.</summary>
    public const int MinBatchSize = 5;

    internal sealed record Item(EnrichEventRow Row, EnrichInput Input, string Hash);

    internal sealed record Plan(int Live, List<(Item Item, CachedResult Cached)> Cached, List<Item> ToSend, int SkippedAfterRejections);

    /// <param name="createModel">Builds the model with the request cap for this run (per-run, lowered by the per-day cap); null = no API key.</param>
    /// <param name="configError">A bad AI_* setting: cached labels are still re-applied, nothing is sent, and the run is logged as failed with this error.</param>
    /// <param name="retryRejected">Also send events parked after <see cref="MaxRejections"/> rejections.</param>
    /// <returns>The run status: ok, capped, rate_limited or failed.</returns>
    public async Task<string> RunAsync(Func<int, IAiModel>? createModel, CancellationToken ct, string? configError = null, bool retryRejected = false)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        var store = new EnrichmentStore(conn, ct);
        var started = clock.UtcNow;
        if (await store.CloseAbandonedRunsAsync(started) is > 0 and var n) log.LogWarning("Closed {Count} abandoned enrichment runs", n);
        // One run at a time (the workflow's concurrency group already serialises scheduled runs; this
        // covers a manual run at the same time). Runs open for over an hour were just closed above.
        var busy = await store.OpenRunExistsAsync();
        var runId = await store.StartRunAsync("enrich", options.Model, Prompts.VersionFor(options.SummariesEnabled), options, started);
        using var scope = log.BeginScope(new Dictionary<string, object> { ["enrichment_run_id"] = runId });

        var totals = new RunTotals();
        IAiModel? model = null;
        string status = "ok";
        string? error = null;
        int applied = 0, applyErrors = 0, left = 0, unusable = 0;
        try
        {
            if (busy) throw new InvalidOperationException("Another enrichment run is in progress; nothing done.");
            var plan = await PlanAsync(store, started, retryRejected);
            (applied, applyErrors) = await ReapplyAsync(store, plan, clearSummaries: configError is null);
            left = plan.ToSend.Count;
            if (configError is not null)
            {
                (status, error) = ("failed", configError + " Cached labels were re-applied; nothing was sent.");
                return status;
            }

            var usedToday = await store.RequestsSinceAsync(started.AddHours(-24));
            var cap = Math.Min(options.MaxRequestsPerRun, options.MaxRequestsPerDay - usedToday);
            var queue = new Queue<Item>(plan.ToSend);
            if (queue.Count > 0 && cap <= 0)
            {
                (status, error) = ("capped", $"Daily cap of {options.MaxRequestsPerDay} requests reached ({usedToday} in the last 24 h).");
            }
            else if (queue.Count > 0)
            {
                if (createModel is null) throw new InvalidOperationException($"{AiOptions.ApiKeyVariable} is not set; nothing sent.");
                model = createModel(cap);
                // Each request is on the run row before it is sent, so a killed run still counts toward the day.
                model.BeforeSend = requests => store.SetRequestsAsync(runId, requests);
                var deadline = started + options.RunBudget;
                var batchSize = options.BatchSize;
                while (queue.Count > 0)
                {
                    if (model.Requests >= cap) { (status, error) = ("capped", $"Request cap of {cap} reached."); break; }
                    if (clock.UtcNow >= deadline) { (status, error) = ("capped", "Run time budget spent."); break; }
                    var batch = Enumerable.Range(0, Math.Min(batchSize, queue.Count)).Select(_ => queue.Dequeue()).ToArray();
                    var ids = batch.Select((_, i) => "e" + (i + 1).ToString(CultureInfo.InvariantCulture)).ToList();
                    AiResult result;
                    try { result = await model.GenerateAsync(Prompts.Classify([.. ids.Zip(batch, (id, it) => (id, it.Input))]), ct); }
                    catch (AiQuotaException e) { (status, error) = ("rate_limited", e.Message); queue = new Queue<Item>(batch.Concat(queue)); break; }
                    catch (AiCapException e) { (status, error) = ("capped", e.Message); queue = new Queue<Item>(batch.Concat(queue)); break; }

                    totals.EventsSent += batch.Length;
                    if (await SaveBatchAsync(conn, store, runId, ids, batch, result, totals, ct) is not { } failure) continue;

                    // A request failure, not the events' fault: none is parked, all stay eligible.
                    unusable++;
                    log.LogWarning("Response unusable ({Reason}) for a batch of {Count}; its events stay eligible", failure, batch.Length);
                    if (failure == "incomplete_response" && batchSize > MinBatchSize)
                    {
                        batchSize = Math.Max(MinBatchSize, batchSize / 2);
                        queue = new Queue<Item>(batch.Concat(queue)); // try them again, smaller
                    }
                }
                left = queue.Count + (plan.ToSend.Count - queue.Count - totals.EventsClassified - totals.EventsRejected);
            }
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            (status, error) = ("failed", $"{e.GetType().Name}: {e.Message}");
            log.LogError(e, "Enrichment run {RunId} failed", runId);
        }
        finally
        {
            if (ct.IsCancellationRequested) (status, error) = ("failed", "Cancelled");
            var notes = new List<string>();
            if (unusable > 0) notes.Add($"{unusable} unusable responses (their events stay eligible)");
            if (applyErrors > 0) notes.Add($"{applyErrors} events failed to re-apply (see log)");
            if (notes.Count > 0) error = string.Join("; ", error is null ? notes : [error, .. notes]);
            if (model is not null) (totals.Requests, totals.TokensIn, totals.TokensOut) = (model.Requests, model.TokensIn, model.TokensOut);
            var cost = options.CostUsd(totals.TokensIn, totals.TokensOut);
            await new EnrichmentStore(conn, CancellationToken.None).FinishRunAsync(runId, status, totals, cost, error, clock.UtcNow);
            await stdout.WriteLineAsync(string.Create(CultureInfo.InvariantCulture,
                $"Enrich run {runId} {status}: {totals.Requests} requests, {totals.EventsSent} events sent, " +
                $"{totals.EventsClassified} classified, {totals.EventsRejected} rejected; summaries {totals.SummariesAccepted} accepted, " +
                $"{totals.SummariesRejected} rejected; tokens {totals.TokensIn} in / {totals.TokensOut} out; " +
                $"cost ${cost:0.000000} at list price{(options.FreeTier ? " (free tier: actual $0)" : "")}; " +
                $"re-applied from cache {applied}; left to send {left}."));
            if (error is not null) await stdout.WriteLineAsync($"  {error}");
        }
        return status;
    }

    /// <summary>
    /// <c>enrich --reapply-only</c>: puts cached labels (and, when on, summaries) back after an ingest
    /// rebuild. Needs no key, sends nothing and writes no run row.
    /// </summary>
    public async Task<int> ReapplyOnlyAsync(CancellationToken ct, bool clearSummaries = true)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        var store = new EnrichmentStore(conn, ct);
        var plan = await PlanAsync(store, clock.UtcNow);
        var (applied, errors) = await ReapplyAsync(store, plan, clearSummaries);
        await stdout.WriteLineAsync($"Re-applied cached labels to {applied} events ({errors} errors); nothing sent. Not yet labelled: {plan.ToSend.Count}.");
        return errors;
    }

    /// <summary>Applies every cached result; one event that throws is counted and logged by id, and the rest go on.</summary>
    private async Task<(int Applied, int Errors)> ReapplyAsync(EnrichmentStore store, Plan plan, bool clearSummaries)
    {
        int applied = 0, errors = 0;
        foreach (var (item, cached) in plan.Cached)
        {
            try
            {
                if (await ApplyAsync(store, item, Labels(cached.Result), Provenance(cached.Model, cached.CreatedAt), null)) applied++;
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                errors++;
                store.Tx = null;
                log.LogWarning("Re-applying cached labels to event {EventId} failed: {ErrorType}", item.Row.Id, e.GetType().Name);
            }
        }
        if (clearSummaries && !options.SummariesEnabled && await store.ClearAiSummariesAsync() is > 0 and var cleared)
            log.LogInformation("Summaries are off: removed {Count} AI summaries", cleared);
        return (applied, errors);
    }

    /// <summary><c>enrich --dry-run</c>: what a run would send, with estimated tokens. Sends and writes nothing.</summary>
    public async Task DryRunAsync(CancellationToken ct, bool retryRejected = false)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        var store = new EnrichmentStore(conn, ct);
        var now = clock.UtcNow;
        var plan = await PlanAsync(store, now, retryRejected);
        var usedToday = await store.RequestsSinceAsync(now.AddHours(-24));
        var cap = Math.Max(0, Math.Min(options.MaxRequestsPerRun, options.MaxRequestsPerDay - usedToday));
        var batches = plan.ToSend.Chunk(options.BatchSize).ToList();
        int tokensIn = 0, tokensOut = 0;
        foreach (var batch in batches.Take(cap))
        {
            var prompt = Prompts.Classify([.. batch.Select((it, i) => ("e" + (i + 1), it.Input))]);
            tokensIn += (prompt.System.Length + prompt.User.Length + prompt.ResponseSchema.ToJsonString().Length) / 4;
            tokensOut += batch.Sum(it => it.Input.WantsSummary ? 70 : 30);
        }
        var w = stdout;
        await w.WriteLineAsync(string.Create(CultureInfo.InvariantCulture, $"""
            Dry run (nothing sent, nothing written). Model {options.Model}, prompt {Prompts.VersionFor(options.SummariesEnabled)}, summaries {(options.SummariesEnabled ? "on" : "off")}.
              Live events: {plan.Live}; cached (re-applied for free): {plan.Cached.Count}; skipped after {MaxRejections} rejections: {plan.SkippedAfterRejections}
              To send: {plan.ToSend.Count} events ({plan.ToSend.Count(i => i.Input.WantsSummary)} also asking for a summary) in {batches.Count} batches of up to {options.BatchSize}
              This run may send {Math.Min(cap, batches.Count)} requests (cap {options.MaxRequestsPerRun} per run, {options.MaxRequestsPerDay} per day, {usedToday} used in the last 24 h)
              Estimated tokens for those: ~{tokensIn} in, ~{tokensOut} out (about 4 characters per token)
              Estimated cost at list price: ${options.CostUsd(tokensIn, tokensOut):0.000000}{(options.FreeTier ? " (free tier: actual $0)" : "")}
            """));
    }

    internal async Task<Plan> PlanAsync(EnrichmentStore store, DateTimeOffset now, bool retryRejected = false)
    {
        var live = await store.LiveEventsAsync(now);
        var ids = live.Select(r => r.Id).ToArray();
        var ok = (await store.OkResultsAsync(ids)).ToDictionary(c => (c.EventId, c.InputHash));
        var rejected = (await store.RejectionsAsync(ids)).ToDictionary(r => (r.EventId, r.InputHash), r => r.Count);

        var cached = new List<(Item, CachedResult)>();
        var toSend = new List<Item>();
        var skipped = 0;
        foreach (var row in live)
        {
            var text = Prompts.SourceText(row.Description, row.Summary, row.SummaryProvenance);
            // A summary only where none exists, or where the one there is AI's (a rule summary wins).
            var wantsSummary = options.SummariesEnabled && row.Description is null && text is null
                && (row.SummaryProvenance is null || row.SummaryProvenance.StartsWith("ai:", StringComparison.Ordinal));
            var input = new EnrichInput(row.Id, row.Title, text, row.Category, row.Subcategories, row.VenueName, wantsSummary);
            var item = new Item(row, input, Prompts.InputHash(input, options.Model));
            if (ok.TryGetValue((row.Id, item.Hash), out var hit)) cached.Add((item, hit));
            else if (!retryRejected && rejected.GetValueOrDefault((row.Id, item.Hash)) >= MaxRejections) skipped++;
            else toSend.Add(item);
        }
        return new Plan(live.Count, cached, toSend, skipped);
    }

    /// <returns>Null when the response was usable (item outcomes saved); otherwise the whole-response failure, with nothing saved.</returns>
    private async Task<string?> SaveBatchAsync(Npgsql.NpgsqlConnection conn, EnrichmentStore store, long runId, List<string> ids,
        Item[] batch, AiResult result, RunTotals totals, CancellationToken ct)
    {
        var summaryIds = ids.Where((_, i) => batch[i].Input.WantsSummary).ToHashSet(StringComparer.Ordinal);
        var outcomes = ResponseValidator.Validate(result, ids, summaryIds, out var unexpected);
        if (unexpected > 0) log.LogWarning("Response had {Count} items with ids that were not sent; ignored", unexpected);
        if (ResponseValidator.WholeResponseFailure(outcomes) is { } failure) return failure;

        var now = clock.UtcNow;
        var provenance = Provenance(options.Model, now);
        await using var tx = await conn.BeginTransactionAsync(ct);
        store.Tx = tx;
        try
        {
            for (var i = 0; i < batch.Length; i++)
            {
                var (item, outcome) = (batch[i], outcomes[ids[i]]);
                var version = Prompts.VersionFor(item.Input.WantsSummary);
                if (outcome.Labels is not { } labels)
                {
                    totals.EventsRejected++;
                    log.LogInformation("Event {EventId} rejected: {Reason}", item.Row.Id, outcome.Rejected);
                    await store.SaveResultAsync(item.Row.Id, item.Hash, options.Model, version, runId, null, outcome.Rejected, now);
                    continue;
                }

                totals.EventsClassified++;
                string? summaryRejected = null;
                if (item.Input.WantsSummary)
                {
                    summaryRejected = labels.Summary is null ? "not_returned" : SummaryValidator.Check(labels.Summary, item.Input);
                    if (summaryRejected is null) totals.SummariesAccepted++;
                    else totals.SummariesRejected++;
                }
                var kept = labels with { Summary = summaryRejected is null ? labels.Summary?.Trim() : null };
                var json = JsonSerializer.Serialize(new CachedLabels(kept.Topics, kept.Setting, kept.Social, kept.Summary, summaryRejected));
                await store.SaveResultAsync(item.Row.Id, item.Hash, options.Model, version, runId, json, null, now);
                await ApplyAsync(store, item, kept, provenance, tx);
            }
            await tx.CommitAsync(ct);
        }
        finally { store.Tx = null; }
        return null;
    }

    /// <summary>Merges labels (and an accepted summary) into the event. Returns true when anything changed.</summary>
    private async Task<bool> ApplyAsync(EnrichmentStore store, Item item, AiLabels labels, string provenance, Npgsql.NpgsqlTransaction? tx)
    {
        var venueStatesSetting = item.Row.VenueIndoor is not null;
        var changed = false;
        // Cheap check on the snapshot first; lock and recompute only when something would change.
        if (AttributeMerge.Apply(item.Row.Attributes, labels, provenance, venueStatesSetting) is not null)
        {
            var own = tx is null ? await OpenTxAsync(store) : null;
            try
            {
                var current = await store.LockAttributesAsync(item.Row.Id);
                if (current is not null && AttributeMerge.Apply(current, labels, provenance, venueStatesSetting) is { } merged)
                {
                    await store.WriteAttributesAsync(item.Row.Id, merged);
                    changed = true;
                }
                if (own is not null) await own.CommitAsync();
            }
            finally
            {
                if (own is not null) { store.Tx = null; await own.DisposeAsync(); }
            }
        }
        if (options.SummariesEnabled && item.Input.WantsSummary && labels.Summary is { Length: > 0 } summary)
            changed |= await store.WriteSummaryAsync(item.Row.Id, summary, provenance) > 0;
        return changed;
    }

    private static async Task<Npgsql.NpgsqlTransaction> OpenTxAsync(EnrichmentStore store)
    {
        var tx = await store.BeginAsync();
        store.Tx = tx;
        return tx;
    }

    /// <summary><c>ai:&lt;model&gt;@&lt;yyyy-mm&gt;</c>, validated by the Domain's <see cref="Domain.Provenance"/>.</summary>
    public static string Provenance(string model, DateTimeOffset at) =>
        Domain.Provenance.Ai($"{model}@{at.UtcDateTime.ToString("yyyy-MM", CultureInfo.InvariantCulture)}").ToString();

    public static string Provenance(string model, DateTime atUtc) => Provenance(model, Times.Utc(atUtc));

    private static AiLabels Labels(string json)
    {
        var c = JsonSerializer.Deserialize<CachedLabels>(json) ?? throw new InvalidOperationException("Cached result is JSON null.");
        return new AiLabels(c.Topics ?? [], c.Setting, c.Social, c.Summary);
    }

    /// <summary>The <c>event_enrichments.result</c> shape.</summary>
    internal sealed record CachedLabels(
        [property: System.Text.Json.Serialization.JsonPropertyName("topics")] string[]? Topics,
        [property: System.Text.Json.Serialization.JsonPropertyName("setting")] string? Setting,
        [property: System.Text.Json.Serialization.JsonPropertyName("social")] string? Social,
        [property: System.Text.Json.Serialization.JsonPropertyName("summary")] string? Summary,
        [property: System.Text.Json.Serialization.JsonPropertyName("summary_rejected")] string? SummaryRejected);
}
