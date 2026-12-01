using System.Globalization;
using System.Text.Json;
using Afield.Domain;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Dapper;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace Afield.Ingest.Reference;

/// <summary>A <c>reference_loads</c> row (0006): the file's validators and when it was last checked and loaded.</summary>
internal sealed record ReferenceLoadRow
{
    public string Key { get; init; } = "";
    public string? Etag { get; init; }
    public string? LastModified { get; init; }
    public string? Version { get; init; }
    public DateTime? CheckedAt { get; init; }
    public DateTime? LoadedAt { get; init; }
    public int? RowCount { get; init; }
}

/// <summary>What one reference check did.</summary>
internal sealed record ReferenceOutcome(string Status, int? Rows = null, string? Version = null, string? Detail = null)
{
    public static ReferenceOutcome Unchanged { get; } = new("unchanged");
}

/// <summary>A reference data set refreshed from a conditional GET (parking, transit).</summary>
internal interface IReferenceLoader
{
    /// <summary>The <c>reference_loads.key</c>, e.g. <c>parking</c>.</summary>
    string Key { get; }

    /// <summary>
    /// Fetch and load. Sends the stored validators only when a load has succeeded before, so a 304
    /// never hides a table that was never filled. Throws on any failure, leaving the old rows.
    /// </summary>
    Task<ReferenceOutcome> RunAsync(ReferenceLoadRow? state, CancellationToken ct);
}

internal static class ReferenceLoads
{
    /// <summary>Checked at most once a day; the same cron slack as event sources.</summary>
    public static readonly TimeSpan Interval = TimeSpan.FromHours(24);

    public static bool IsDue(ReferenceLoadRow? row, DateTimeOffset now) =>
        row?.LoadedAt is null || row.CheckedAt is not { } checkedAt
        || Times.Utc(checkedAt) <= now - Interval + IngestPipeline.DueSlack;

    public static async Task<ReferenceLoadRow?> GetAsync(string connectionString, string key, CancellationToken ct)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        return await conn.QueryFirstOrDefaultAsync<ReferenceLoadRow>(new CommandDefinition(
            "SELECT key, etag, last_modified, version, checked_at, loaded_at, row_count FROM reference_loads WHERE key = @key",
            new { key }, cancellationToken: ct));
    }

    /// <summary>Records a check that loaded nothing (unchanged, or failed).</summary>
    public static async Task MarkCheckedAsync(string connectionString, string key, DateTimeOffset now, CancellationToken ct)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        await conn.ExecuteAsync(new CommandDefinition("""
            INSERT INTO reference_loads (key, checked_at) VALUES (@key, @now)
            ON CONFLICT (key) DO UPDATE SET checked_at = EXCLUDED.checked_at
            """, new { key, now }, cancellationToken: ct));
    }

    /// <summary>Records a successful load, inside the transaction that wrote the rows.</summary>
    public static Task MarkLoadedAsync(NpgsqlConnection conn, NpgsqlTransaction tx, string key, HttpValidators? validators,
        string? version, int rowCount, DateTimeOffset now, CancellationToken ct) =>
        conn.ExecuteAsync(new CommandDefinition("""
            INSERT INTO reference_loads (key, etag, last_modified, version, checked_at, loaded_at, row_count)
            VALUES (@key, @etag, @lastModified, @version, @now, @now, @rowCount)
            ON CONFLICT (key) DO UPDATE SET etag = EXCLUDED.etag, last_modified = EXCLUDED.last_modified,
                version = EXCLUDED.version, checked_at = EXCLUDED.checked_at, loaded_at = EXCLUDED.loaded_at,
                row_count = EXCLUDED.row_count
            """, new { key, etag = validators?.ETag, lastModified = validators?.LastModified, version, rowCount, now }, tx, cancellationToken: ct));

    /// <summary>
    /// <c>health</c>'s reference lines: a warning when a reference never loaded, when the TTC feed's
    /// end date (stored as "S1000544 until 2026-12-19") has passed, or when the parking period is more
    /// than two quarters old. Warnings only: they never fail the job.
    /// </summary>
    public static IEnumerable<string> HealthLines(IReadOnlyDictionary<string, ReferenceLoadRow> rows, DateTimeOffset now)
    {
        foreach (var key in new[] { "parking", "transit-ttc" })
        {
            string? warning = null;
            var row = rows.GetValueOrDefault(key);
            var version = row?.Version ?? "";
            if (row?.LoadedAt is null) warning = "never loaded";
            else if (key == "transit-ttc" && version.LastIndexOf(" until ", StringComparison.Ordinal) is var at and >= 0
                     && DateOnly.TryParseExact(version[(at + 7)..], "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var end)
                     && end < DateOnly.FromDateTime(now.UtcDateTime))
                warning = $"feed ended {end:yyyy-MM-dd}";
            else if (key == "parking" && version.Length == 7 && int.TryParse(version[..4], CultureInfo.InvariantCulture, out var year)
                     && version[5] == 'Q' && version[6] is >= '1' and <= '4'
                     && (now.Year * 4) + ((now.Month - 1) / 3) - ((year * 4) + (version[6] - '1')) > 2)
                warning = "occupancy period is more than two quarters old";
            yield return warning is null
                ? $"ok    reference {key,-16} {version} (loaded {Times.Utc(row!.LoadedAt!.Value):yyyy-MM-dd})"
                : $"WARN  reference {key,-16} {warning}{(version.Length > 0 ? $" ({version})" : "")}";
        }
    }

    /// <summary>The stored validators as the HTTP layer's per-URL state, or none if nothing was ever loaded.</summary>
    public static IReadOnlyDictionary<string, HttpValidators> StoredFor(ReferenceLoadRow? state, Uri url) =>
        state is { LoadedAt: not null } && (state.Etag ?? state.LastModified) is not null
            ? new Dictionary<string, HttpValidators> { [Redaction.StateKey(url)] = new(state.Etag, state.LastModified) }
            : new Dictionary<string, HttpValidators>();

    public static readonly Uri CkanApi = new("https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/");

    /// <summary>The first resource of a CKAN package (via <c>package_show</c>, under the robots-allowed <c>/api/</c>) that <paramref name="pick"/> accepts.</summary>
    public static async Task<CkanResourceInfo> FindCkanResourceAsync(ISourceHttp http, string packageId, Func<CkanResourceInfo, bool> pick, CancellationToken ct)
    {
        await using var response = await http.GetAsync(new Uri(CkanApi, "package_show?id=" + Uri.EscapeDataString(packageId)), ct: ct);
        using var doc = await JsonDocument.ParseAsync(response.Content, cancellationToken: ct);
        foreach (var r in doc.RootElement.GetProperty("result").GetProperty("resources").EnumerateArray())
        {
            string? Str(string name) => r.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            var url = Uri.TryCreate(Str("url"), UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps ? u : null;
            var resource = new CkanResourceInfo(Str("id") ?? "", Str("name") ?? "", (Str("format") ?? "").Trim(), url,
                r.TryGetProperty("datastore_active", out var ds) && ds.ValueKind == JsonValueKind.True,
                Str("last_modified") ?? Str("metadata_modified"));
            if (pick(resource)) return resource;
        }
        throw new InvalidDataException($"CKAN package '{packageId}' has no matching resource.");
    }
}

/// <param name="Url">The https download URL, or null.</param>
/// <param name="Modified">The resource's <c>last_modified</c>, else its <c>metadata_modified</c>.</param>
internal sealed record CkanResourceInfo(string Id, string Name, string Format, Uri? Url, bool DatastoreActive, string? Modified);

/// <summary>
/// Runs reference loaders in isolation. A failure is logged, recorded as a check and reported in the
/// summary on stdout, and never stops the next loader or fails event ingestion.
/// </summary>
internal sealed class ReferenceRefresh(string connectionString, IClock clock, ILogger log, TextWriter summary)
{
    /// <param name="force">Check now even if checked within the last day.</param>
    /// <param name="deadline">Cancels the loaders when the run's time is up; a loader it stops counts as failed.</param>
    /// <returns>True when no loader failed.</returns>
    public async Task<bool> RunAsync(IEnumerable<IReferenceLoader> loaders, bool force, CancellationToken ct, CancellationToken deadline = default)
    {
        var ok = true;
        foreach (var loader in loaders)
        {
            string line;
            if (deadline.IsCancellationRequested)
            {
                log.LogWarning("Run time budget spent; reference {Key} skipped until the next run", loader.Key);
                await summary.WriteLineAsync($"reference {loader.Key,-12} skipped: run time budget spent");
                continue;
            }
            using var both = CancellationTokenSource.CreateLinkedTokenSource(ct, deadline);
            try
            {
                var state = await ReferenceLoads.GetAsync(connectionString, loader.Key, ct);
                if (!force && !ReferenceLoads.IsDue(state, clock.UtcNow))
                {
                    log.LogInformation("Reference {Key} is not due (checked {CheckedAt:O})", loader.Key, state?.CheckedAt);
                    line = "not due";
                }
                else
                {
                    var outcome = await loader.RunAsync(state, both.Token);
                    if (outcome.Status != "loaded") await ReferenceLoads.MarkCheckedAsync(connectionString, loader.Key, clock.UtcNow, ct);
                    line = outcome.Status == "loaded"
                        ? $"loaded {outcome.Rows} rows (version {outcome.Version ?? "unknown"}){(outcome.Detail is { } d ? "; " + d : "")}"
                        : outcome.Status;
                }
            }
            catch (Exception e) when (!ct.IsCancellationRequested)
            {
                ok = false;
                var reason = deadline.IsCancellationRequested && e is OperationCanceledException ? "run time budget spent" : e.Message;
                log.LogError(e, "Reference {Key} failed: {Reason}", loader.Key, reason);
                line = $"FAILED: {reason}";
                try { await ReferenceLoads.MarkCheckedAsync(connectionString, loader.Key, clock.UtcNow, ct); }
                catch (Exception inner) when (!ct.IsCancellationRequested)
                {
                    log.LogWarning(inner, "Could not record the check for reference {Key}", loader.Key);
                }
            }
            await summary.WriteLineAsync($"reference {loader.Key,-12} {line}");
        }
        return ok;
    }
}
