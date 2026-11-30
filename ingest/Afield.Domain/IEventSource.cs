namespace Afield.Domain;

/// <summary>
/// A connector: fetch + parse + map only (EVENT_DATA_MODEL.md §3). Everything after
/// <see cref="FetchAsync"/> is shared pipeline code. Adding a source = a class + a sources row.
/// </summary>
public interface IEventSource
{
    /// <summary>Matches <c>sources.key</c>, e.g. <c>ticketmaster</c>.</summary>
    string Key { get; }

    IAsyncEnumerable<SourceEvent> FetchAsync(SourceContext ctx, CancellationToken ct);
}

/// <summary>What the pipeline hands a connector for one run.</summary>
/// <param name="SourceKey">The connector's key.</param>
/// <param name="CreateHttpClient">
/// Placeholder. M2 replaces it with the shared HTTP layer (per-source rate limit, retries with
/// jitter, conditional GETs, identifying User-Agent, robots.txt checks). Connectors must not
/// create their own HttpClient.
/// </param>
/// <param name="Log">Structured log, already scoped with the source key.</param>
/// <param name="Clock">Current time; use this, never DateTimeOffset.UtcNow, so tests can pin it.</param>
/// <param name="CancellationToken">Cancelled when the whole run's time budget is spent.</param>
public sealed record SourceContext(
    string SourceKey,
    Func<HttpClient> CreateHttpClient,
    ISourceLog Log,
    IClock Clock,
    CancellationToken CancellationToken);

/// <summary>Testable time.</summary>
public interface IClock
{
    DateTimeOffset UtcNow { get; }
}

/// <summary>
/// Minimal structured log for connectors. Domain takes no package dependencies, so this stands
/// in for ILogger; the host adapts it. Templates use named holes: <c>"Fetched {Count}"</c>.
/// </summary>
public interface ISourceLog
{
    void Info(string template, params object?[] args);
    void Warn(string template, params object?[] args);
    void Error(Exception? exception, string template, params object?[] args);
}
