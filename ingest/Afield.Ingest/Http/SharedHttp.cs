using System.Diagnostics;
using System.Net;
using Afield.Domain;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest.Http;

/// <summary>An <see cref="ISourceHttp"/> for one source run, plus the validators (and change markers) to save if it succeeds.</summary>
internal interface ISourceHttpSession : ISourceHttp
{
    /// <summary>The stored validators with this run's new ones merged in. Saved only on an ok run.</summary>
    IReadOnlyDictionary<string, HttpValidators> StateToSave { get; }
}

internal interface ISourceHttpFactory
{
    /// <param name="kind">The <c>sources.kind</c> label; <c>jsonld_page</c> and <c>ics</c> get robots.txt checks.</param>
    ISourceHttpSession Open(string sourceKey, string kind, IReadOnlyDictionary<string, HttpValidators> stored);
}

/// <param name="RequestsPerSecond">Per source, counting retries and robots.txt fetches.</param>
/// <param name="MaxAttempts">Total tries for a retryable failure (5xx, 408, network error, timeout).</param>
/// <param name="RetryDelay">Delay before retry n (1-based); null = exponential backoff with jitter.</param>
internal sealed record HttpOptions(
    double RequestsPerSecond = 2,
    int MaxAttempts = 3,
    TimeSpan? DefaultTimeout = null,
    Func<int, TimeSpan>? RetryDelay = null)
{
    public TimeSpan Timeout => DefaultTimeout ?? TimeSpan.FromSeconds(60);
}

/// <summary>
/// The one HttpClient every connector shares (EVENT_DATA_MODEL.md §3): identifying User-Agent,
/// automatic decompression, per-source rate limit, retries with jitter on 5xx/408/network errors,
/// conditional GETs and, for page sources, robots.txt. A 403, 429 or other 4xx is never retried.
/// </summary>
internal sealed class SharedHttp : ISourceHttpFactory, IDisposable
{
    public const string UserAgent = "Afield/0.1 (+https://afield-pink.vercel.app)";

    private readonly HttpClient _client;
    private readonly ILogger _log;
    private readonly HttpOptions _options;

    public SharedHttp(ILogger log, HttpOptions? options = null, HttpMessageHandler? handler = null)
    {
        _log = log;
        _options = options ?? new();
        _client = new HttpClient(handler ?? new SocketsHttpHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            ConnectTimeout = TimeSpan.FromSeconds(15),
            MaxAutomaticRedirections = 5,
        })
        {
            Timeout = System.Threading.Timeout.InfiniteTimeSpan, // per request, see SourceHttpSession
        };
        _client.DefaultRequestHeaders.UserAgent.ParseAdd(UserAgent);
    }

    public ISourceHttpSession Open(string sourceKey, string kind, IReadOnlyDictionary<string, HttpValidators> stored) =>
        new SourceHttpSession(_client, _log, _options, sourceKey, kind is "jsonld_page" or "ics", stored);

    public void Dispose() => _client.Dispose();
}

internal sealed class SourceHttpSession(
    HttpClient client, ILogger log, HttpOptions settings, string sourceKey, bool checkRobots,
    IReadOnlyDictionary<string, HttpValidators> stored) : ISourceHttpSession
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly Dictionary<string, HttpValidators> _fresh = new(StringComparer.Ordinal);
    private readonly Dictionary<string, RobotsTxt> _robots = new(StringComparer.OrdinalIgnoreCase);
    private readonly TimeSpan _spacing = TimeSpan.FromSeconds(1 / settings.RequestsPerSecond);
    private long _nextSlot = Stopwatch.GetTimestamp();

    public IReadOnlyDictionary<string, HttpValidators> StateToSave
    {
        get
        {
            var merged = new Dictionary<string, HttpValidators>(stored, StringComparer.Ordinal);
            lock (_fresh)
                foreach (var (k, v) in _fresh) merged[k] = v;
            return merged;
        }
    }

    /// <summary>
    /// Markers live in the validators map under <c>marker:&lt;name&gt;</c> (a URL state key never starts
    /// that way), value in the <c>etag</c> slot, so they are saved by exactly the same ok-run-only rule.
    /// </summary>
    internal static string MarkerKey(string name) => "marker:" + name;

    public string? StoredMarker(string name) => stored.TryGetValue(MarkerKey(name), out var v) ? v.ETag : null;

    public void SetMarker(string name, string value)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(value);
        lock (_fresh) _fresh[MarkerKey(name)] = new HttpValidators(value, null);
    }

    public async Task<SourceResponse> GetAsync(Uri url, FetchOptions? options = null, CancellationToken ct = default)
    {
        var opts = options ?? new FetchOptions();
        if (url.Scheme is not ("https" or "http")) throw new SourceHttpException($"Unsupported URL scheme '{url.Scheme}'.");
        if (checkRobots && !(await RobotsForAsync(url, ct)).IsAllowed(url))
            throw new SourceHttpException($"robots.txt disallows {Redaction.ForLog(url)}");

        var key = Redaction.StateKey(url);
        var sent = opts.Conditional && stored.TryGetValue(key, out var v) ? v : null;
        var response = await SendWithRetriesAsync(url, opts, sent, ct);
        var (resp, cts) = response;
        try
        {
            if (resp.StatusCode == HttpStatusCode.NotModified)
            {
                log.LogInformation("GET {Url} not modified", Redaction.ForLog(url));
                Dispose(resp, cts);
                return new SourceResponse(true, Stream.Null, null, resp.RequestMessage?.RequestUri ?? url);
            }

            if (opts.Conditional && (resp.Headers.ETag is not null || resp.Content.Headers.LastModified is not null))
            {
                var fresh = new HttpValidators(resp.Headers.ETag?.ToString(), resp.Content.Headers.LastModified?.ToString("R"));
                lock (_fresh) _fresh[key] = fresh;
            }

            var stream = await resp.Content.ReadAsStreamAsync(cts.Token);
            // The timeout covers the body too: when it fires, disposing the response aborts the read.
            var registration = cts.Token.Register(resp.Dispose);
            return new SourceResponse(false, new OwnedStream(stream, resp, registration, cts),
                resp.Content.Headers.ContentType?.ToString(), resp.RequestMessage?.RequestUri ?? url);
        }
        catch
        {
            Dispose(resp, cts);
            throw;
        }
    }

    private async Task<(HttpResponseMessage, CancellationTokenSource)> SendWithRetriesAsync(
        Uri url, FetchOptions opts, HttpValidators? validators, CancellationToken ct)
    {
        var logUrl = Redaction.ForLog(url);
        for (var attempt = 1; ; attempt++)
        {
            await WaitForSlotAsync(ct);
            var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(opts.Timeout ?? settings.Timeout);
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.Accept.ParseAdd(opts.Accept ?? "application/json");
            if (validators?.ETag is { } etag) request.Headers.TryAddWithoutValidation("If-None-Match", etag);
            if (validators?.LastModified is { } lm) request.Headers.TryAddWithoutValidation("If-Modified-Since", lm);

            string reason;
            int? status = null;
            Exception? error = null;
            try
            {
                var resp = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cts.Token);
                var code = (int)resp.StatusCode;
                if (resp.IsSuccessStatusCode || resp.StatusCode == HttpStatusCode.NotModified)
                {
                    if (resp.Headers.TryGetValues("cf-mitigated", out var m) && m.Contains("challenge"))
                    {
                        Dispose(resp, cts);
                        throw new SourceHttpException($"GET {logUrl} returned a challenge page; not retried.", code);
                    }
                    return (resp, cts);
                }

                Dispose(resp, cts);
                if (code is not (>= 500 or 408))
                {
                    log.LogWarning("GET {Url} refused with {Status}; not retried", logUrl, code);
                    throw new SourceHttpException($"GET {logUrl} returned {code}; not retried.", code);
                }
                (reason, status) = ($"status {code}", code);
            }
            catch (OperationCanceledException e) when (!ct.IsCancellationRequested)
            {
                cts.Dispose();
                (reason, error) = ("timeout", e);
            }
            catch (HttpRequestException e)
            {
                cts.Dispose();
                (reason, error) = ($"network error ({e.HttpRequestError})", e);
            }

            if (attempt >= (opts.MaxAttempts ?? settings.MaxAttempts))
            {
                log.LogWarning("GET {Url} failed after {Attempts} attempts: {Reason}", logUrl, attempt, reason);
                throw new SourceHttpException($"GET {logUrl} failed after {attempt} attempts: {reason}.", status, error);
            }

            var delay = settings.RetryDelay?.Invoke(attempt)
                ?? TimeSpan.FromSeconds(Math.Pow(2, attempt - 1) * (0.5 + Random.Shared.NextDouble()));
            log.LogWarning("GET {Url} attempt {Attempt} failed ({Reason}); retrying in {DelayMs} ms",
                logUrl, attempt, reason, (int)delay.TotalMilliseconds);
            await Task.Delay(delay, ct);
        }
    }

    private async Task<RobotsTxt> RobotsForAsync(Uri url, CancellationToken ct)
    {
        var origin = url.GetLeftPart(UriPartial.Authority);
        lock (_robots)
            if (_robots.TryGetValue(origin, out var cached)) return cached;

        RobotsTxt robots;
        try
        {
            var (resp, cts) = await SendWithRetriesAsync(new Uri(origin + "/robots.txt"), new FetchOptions(Accept: "text/plain"), null, ct);
            try { robots = RobotsTxt.Parse(await resp.Content.ReadAsStringAsync(cts.Token)); }
            finally { Dispose(resp, cts); }
        }
        catch (SourceHttpException e) when (e.StatusCode is >= 400 and < 500 and not (401 or 403 or 429))
        {
            robots = RobotsTxt.AllowAll; // RFC 9309: robots.txt "unavailable" (e.g. 404) means no restrictions
        }
        catch (SourceHttpException)
        {
            robots = RobotsTxt.DisallowAll; // unreachable, or refused: assume we may not crawl
        }

        lock (_robots) _robots[origin] = robots;
        return robots;
    }

    private async Task WaitForSlotAsync(CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            var wait = Stopwatch.GetElapsedTime(Stopwatch.GetTimestamp(), _nextSlot);
            if (wait > TimeSpan.Zero) await Task.Delay(wait, ct);
            _nextSlot = Stopwatch.GetTimestamp() + (long)(_spacing.TotalSeconds * Stopwatch.Frequency);
        }
        finally { _gate.Release(); }
    }

    private static void Dispose(HttpResponseMessage resp, CancellationTokenSource cts)
    {
        resp.Dispose();
        cts.Dispose();
    }

    public override string ToString() => $"SourceHttpSession({sourceKey})";
}

/// <summary>The response body; disposing it releases the response and its timeout.</summary>
internal sealed class OwnedStream(Stream inner, HttpResponseMessage response, CancellationTokenRegistration registration,
    CancellationTokenSource cts) : Stream
{
    public override bool CanRead => true;
    public override bool CanSeek => false;
    public override bool CanWrite => false;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
    public override void Flush() { }
    public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, count);
    public override int Read(Span<byte> buffer) => inner.Read(buffer);
    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        inner.ReadAsync(buffer, offset, count, cancellationToken);
    public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
        inner.ReadAsync(buffer, cancellationToken);
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            registration.Dispose();
            inner.Dispose();
            response.Dispose();
            cts.Dispose();
        }
        base.Dispose(disposing);
    }

    public override async ValueTask DisposeAsync()
    {
        await registration.DisposeAsync();
        await inner.DisposeAsync();
        response.Dispose();
        cts.Dispose();
        await base.DisposeAsync();
    }
}
