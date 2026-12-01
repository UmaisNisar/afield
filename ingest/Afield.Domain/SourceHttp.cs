namespace Afield.Domain;

/// <summary>
/// The shared HTTP layer every connector must use (EVENT_DATA_MODEL.md §3). The host implements it
/// with a per-source rate limit, retries with jitter on 5xx/timeouts, an identifying User-Agent,
/// conditional GETs and, for page-based sources, a robots.txt check. It never retries or works
/// around a 403, 429 or challenge page: those surface as <see cref="SourceHttpException"/>.
/// </summary>
public interface ISourceHttp
{
    /// <summary>
    /// GET <paramref name="url"/>. When <see cref="FetchOptions.Conditional"/> is set, the request
    /// carries the ETag / Last-Modified stored from this source's last <b>successful</b> run, and a
    /// 304 comes back as <see cref="SourceResponse.NotModified"/>. New validators are only persisted
    /// when the whole source run succeeds, so a failed run can never hide data behind a 304.
    /// </summary>
    Task<SourceResponse> GetAsync(Uri url, FetchOptions? options = null, CancellationToken ct = default);

    /// <summary>
    /// The change marker set under <paramref name="name"/> in this source's last <b>successful</b> run,
    /// or null. For feeds with no ETag / Last-Modified (CKAN datastore): the connector compares it with
    /// the feed's own "last updated" value and throws <see cref="SourceUnchangedException"/> when equal.
    /// </summary>
    string? StoredMarker(string name);

    /// <summary>Records this run's marker. Persisted with the validators, so only when the whole source run succeeds.</summary>
    void SetMarker(string name, string value);
}

/// <param name="Conditional">Send stored validators and allow a 304.</param>
/// <param name="Timeout">Whole-request timeout including the body; null = the layer's default (60 s).</param>
/// <param name="Accept">Accept header; null = <c>application/json</c>.</param>
/// <param name="MaxAttempts">Total tries for this request; null = the layer's default. 1 = never retried.</param>
public sealed record FetchOptions(bool Conditional = false, TimeSpan? Timeout = null, string? Accept = null, int? MaxAttempts = null);

/// <summary>
/// A response. Dispose it: <see cref="Content"/> is the live network stream (not buffered), so a
/// 247 MB file can be parsed as it arrives.
/// </summary>
public sealed class SourceResponse(bool notModified, Stream content, string? contentType, Uri finalUrl) : IAsyncDisposable
{
    public bool NotModified { get; } = notModified;

    /// <summary>Empty when <see cref="NotModified"/>.</summary>
    public Stream Content { get; } = content;

    public string? ContentType { get; } = contentType;
    public Uri FinalUrl { get; } = finalUrl;

    public ValueTask DisposeAsync() => Content.DisposeAsync();
}

/// <summary>A non-success response the layer won't retry (4xx, challenge, robots disallow).</summary>
public sealed class SourceHttpException(string message, int? statusCode = null, Exception? inner = null)
    : Exception(message, inner)
{
    public int? StatusCode { get; } = statusCode;
}

/// <summary>
/// Thrown by a connector, <b>before yielding anything</b>, when its main feed answered 304. The
/// pipeline then records an ok run, refreshes <c>last_seen_at</c> on the source's live records and
/// skips the "disappeared from source" check. Throwing it after a yield fails the run.
/// </summary>
public sealed class SourceUnchangedException(string message = "Source unchanged since the last successful run.")
    : Exception(message);
