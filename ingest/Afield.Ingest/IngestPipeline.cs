using Afield.Domain;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest;

/// <summary>The connectors <c>ingest --all</c> runs. M2 adds one entry per connector.</summary>
internal static class SourceRegistry
{
    public static IReadOnlyList<IEventSource> All { get; } = [];
}

/// <summary>
/// Thin orchestrator: runs each source in isolation (one failure doesn't stop the others) under a
/// <c>source_key</c> log scope. Today it only drains FetchAsync. M2 adds the steps after it:
/// validate → geocode → normalise → dedupe → upsert → score → mark run (EVENT_DATA_MODEL.md §3).
/// </summary>
internal sealed class IngestPipeline(IReadOnlyList<IEventSource> sources, ILogger log, IClock clock)
{
    /// <returns>True when every source succeeded.</returns>
    public async Task<bool> RunAllAsync(CancellationToken ct)
    {
        if (sources.Count == 0)
        {
            log.LogInformation("No sources registered; nothing to ingest");
            return true;
        }

        var failed = 0;
        foreach (var source in sources)
        {
            using var scope = log.BeginScope("{source_key}", source.Key);
            try
            {
                var ctx = new SourceContext(source.Key, NoHttpYet, new LoggerSourceLog(log), clock, ct);
                var fetched = 0;
                await foreach (var _ in source.FetchAsync(ctx, ct)) fetched++;
                log.LogInformation("Fetched {Fetched} events", fetched);
            }
            catch (Exception e) when (!ct.IsCancellationRequested)
            {
                failed++;
                log.LogError(e, "Source {SourceKey} failed", source.Key);
            }
        }
        return failed == 0;
    }

    // Refuse rather than hand out a bare HttpClient: connectors must go through the shared HTTP
    // layer (rate limits, robots.txt, User-Agent), which arrives with the first connector in M2.
    private static HttpClient NoHttpYet() =>
        throw new NotSupportedException("The shared HTTP layer is not built yet (M2).");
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
