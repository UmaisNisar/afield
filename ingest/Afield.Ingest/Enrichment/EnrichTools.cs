using System.Globalization;
using System.Text.Json;
using Afield.Domain;
using Afield.Ingest.Pipeline;
using Dapper;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest.Enrichment;

internal sealed record SampleRow
{
    public Guid Id { get; init; }
    public string Title { get; init; } = "";
    public string Category { get; init; } = "";
    public string Source { get; init; } = "";
    public string[] SourceTags { get; init; } = [];
    public string? DescriptionExcerpt { get; init; }
    public string[] Topics { get; init; } = [];
    public string? Setting { get; init; }
    public string? Social { get; init; }
    public string? Summary { get; init; }
    public string Provenance { get; init; } = "";
}

/// <summary>
/// <c>enrich sample</c> (plan decision 7) and <c>enrich adjacency</c> (decision 8). Both write a review
/// file for a person; neither changes events or configuration.
/// </summary>
internal static class EnrichTools
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        WriteIndented = true,
    };

    /// <summary>
    /// Up to <paramref name="n"/> AI-labelled live events, stratified by family × source: each stratum
    /// gets its share of n (largest remainder, at least one each while n allows), picked in a stable
    /// pseudo-random order (md5 of the id), so a re-run gives the same sample for the same data.
    /// </summary>
    public static async Task<int> SampleAsync(string connectionString, int n, string outFile, IClock clock, TextWriter stdout, CancellationToken ct)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        var rows = (await conn.QueryAsync<SampleRow>(new CommandDefinition("""
            SELECT e.id, e.title, e.category::text AS category,
                   coalesce((SELECT min(s.key) FROM source_records r JOIN sources s ON s.id = r.source_id WHERE r.event_id = e.id), '') AS source,
                   e.subcategories AS source_tags, left(e.description, 280) AS description_excerpt,
                   ARRAY(SELECT jsonb_array_elements_text(e.attributes -> 'topics' -> 'v')) AS topics,
                   CASE WHEN e.attributes -> 'setting' ->> 'p' LIKE 'ai:%' THEN e.attributes -> 'setting' ->> 'v' END AS setting,
                   CASE WHEN e.attributes -> 'social' ->> 'p' LIKE 'ai:%' THEN e.attributes -> 'social' ->> 'v' END AS social,
                   CASE WHEN e.summary_provenance LIKE 'ai:%' THEN e.summary END AS summary,
                   e.attributes -> 'topics' ->> 'p' AS provenance
            FROM events e
            WHERE e.archived_at IS NULL AND e.status = 'scheduled'
              AND e.attributes -> 'topics' ->> 'p' LIKE 'ai:%'
              AND jsonb_typeof(e.attributes -> 'topics' -> 'v') = 'array'
              AND EXISTS (SELECT 1 FROM event_occurrences o WHERE o.event_id = e.id AND o.effective_ends_at > @now)
            ORDER BY md5(e.id::text), e.id
            """, new { now = clock.UtcNow }, cancellationToken: ct))).ToList();

        var strata = rows.GroupBy(r => (r.Category, r.Source)).OrderBy(g => g.Key.Category, StringComparer.Ordinal)
            .ThenBy(g => g.Key.Source, StringComparer.Ordinal).Select(g => g.ToList()).ToList();
        var quotas = Allocate([.. strata.Select(s => s.Count)], Math.Min(n, rows.Count));
        var picked = strata.SelectMany((s, i) => s.Take(quotas[i])).ToList();

        var file = new
        {
            GeneratedAt = clock.UtcNow.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture),
            Requested = n,
            Enriched = rows.Count,
            Note = "AI labels for a human spot-check (M7 exit: >= 90 % agreement on 100 events). Labels are ranking-only, never facts.",
            Strata = strata.Select((s, i) => new { s[0].Category, s[0].Source, Available = s.Count, Sampled = quotas[i] }),
            Events = picked,
        };
        await WriteFileAsync(outFile, JsonSerializer.Serialize(file, Json), ct);
        await stdout.WriteLineAsync($"Wrote {picked.Count} of {rows.Count} enriched events ({strata.Count} family x source strata) to {outFile}");
        return picked.Count;
    }

    /// <summary>
    /// Proportional shares of <paramref name="total"/> (capped at <c>min(total, sum of sizes)</c>): every
    /// non-empty stratum gets one first (largest first while total allows), then each next pick goes to
    /// the stratum with the highest size / (taken + 1), the D'Hondt rule, never past a stratum's size.
    /// </summary>
    internal static int[] Allocate(int[] sizes, int total)
    {
        var quotas = new int[sizes.Length];
        var left = Math.Min(total, sizes.Sum());
        foreach (var i in Enumerable.Range(0, sizes.Length).Where(i => sizes[i] > 0).OrderByDescending(i => sizes[i]).ThenBy(i => i))
        {
            if (left == 0) break;
            quotas[i] = 1;
            left--;
        }
        for (; left > 0; left--)
        {
            var next = Enumerable.Range(0, sizes.Length).Where(i => quotas[i] < sizes[i])
                .OrderByDescending(i => (double)sizes[i] / (quotas[i] + 1)).ThenBy(i => i).First();
            quotas[next]++;
        }
        return quotas;
    }

    internal sealed record Edge(string From, string To, string Reason);

    /// <summary>One request for topic/family adjacency edges with reasons, validated and written to a review file.</summary>
    /// <returns>The run status (ok, capped, rate_limited or failed).</returns>
    public static async Task<string> AdjacencyAsync(string connectionString, AiOptions options, Func<int, IAiModel>? createModel,
        string outFile, IClock clock, ILogger log, TextWriter stdout, CancellationToken ct)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        var store = new EnrichmentStore(conn, ct);
        var started = clock.UtcNow;
        var runId = await store.StartRunAsync("adjacency", options.Model, Prompts.AdjacencyVersion, options, started);
        var totals = new RunTotals();
        IAiModel? model = null;
        string status = "ok";
        string? error = null;
        try
        {
            var cap = Math.Min(1, options.MaxRequestsPerDay - await store.RequestsSinceAsync(started.AddHours(-24)));
            if (cap <= 0) (status, error) = ("capped", $"Daily cap of {options.MaxRequestsPerDay} requests reached.");
            else
            {
                model = (createModel ?? throw new InvalidOperationException($"{AiOptions.ApiKeyVariable} is not set; nothing sent."))(cap);
                var result = await model.GenerateAsync(Prompts.Adjacency(), ct);
                var (edges, rejected) = ValidateEdges(result);
                var file = new
                {
                    GeneratedAt = started.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture),
                    options.Model,
                    PromptVersion = Prompts.AdjacencyVersion,
                    Status = "Suggestions only. Nothing changes until a person approves each edge into web/src/lib/ranking/config.ts (plan decision 8).",
                    Rejected = rejected,
                    Edges = edges,
                };
                await WriteFileAsync(outFile, JsonSerializer.Serialize(file, Json), ct);
                await stdout.WriteLineAsync($"Wrote {edges.Count} suggested edges ({rejected} rejected) to {outFile}");
            }
        }
        catch (AiQuotaException e) { (status, error) = ("rate_limited", e.Message); }
        catch (AiCapException e) { (status, error) = ("capped", e.Message); }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            (status, error) = ("failed", $"{e.GetType().Name}: {e.Message}");
            log.LogError(e, "Adjacency run {RunId} failed", runId);
        }
        finally
        {
            if (model is not null) (totals.Requests, totals.TokensIn, totals.TokensOut) = (model.Requests, model.TokensIn, model.TokensOut);
            await new EnrichmentStore(conn, CancellationToken.None).FinishRunAsync(runId, ct.IsCancellationRequested ? "failed" : status, totals,
                options.CostUsd(totals.TokensIn, totals.TokensOut), ct.IsCancellationRequested ? "Cancelled" : error, clock.UtcNow);
            if (error is not null) await stdout.WriteLineAsync($"Adjacency run {runId} {status}: {error}");
        }
        return status;
    }

    /// <summary>Keeps edges between two different known keys with a 1–140 character reason, each pair once.</summary>
    internal static (List<Edge> Edges, int Rejected) ValidateEdges(AiResult result)
    {
        if (!result.Complete) throw new AiCallException("Adjacency answer was incomplete.");
        var keys = Prompts.AdjacencyKeys.ToHashSet(StringComparer.Ordinal);
        var edges = new List<Edge>();
        var rejected = 0;
        using var doc = JsonDocument.Parse(result.Json);
        if (!doc.RootElement.TryGetProperty("edges", out var arr) || arr.ValueKind != JsonValueKind.Array)
            throw new AiCallException("Adjacency answer has no edges array.");
        foreach (var el in arr.EnumerateArray())
        {
            string? Str(string name) => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(name, out var v)
                && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            var (from, to, reason) = (Str("from"), Str("to"), Str("reason")?.Trim());
            if (from is null || to is null || reason is not { Length: > 0 and <= 140 } || from == to
                || !keys.Contains(from) || !keys.Contains(to) || edges.Any(e => e.From == from && e.To == to))
            {
                rejected++;
                continue;
            }
            edges.Add(new Edge(from, to, reason));
        }
        return (edges, rejected);
    }

    private static async Task WriteFileAsync(string path, string json, CancellationToken ct)
    {
        var full = Path.GetFullPath(path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        await File.WriteAllTextAsync(full, json.ReplaceLineEndings("\n") + "\n", ct);
    }
}
