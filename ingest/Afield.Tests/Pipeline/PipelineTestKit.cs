using System.Net;
using System.Runtime.CompilerServices;
using Afield.Domain;
using Afield.Ingest;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace Afield.Tests.Pipeline;

/// <summary>A migrated database per test, plus helpers to run the pipeline against fake sources.</summary>
public abstract class PipelineTest : PostgresTest
{
    /// <summary>A Tuesday at 12:00 UTC; events in tests start a few days later.</summary>
    internal static readonly DateTimeOffset T0 = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);

    internal FakeClock Clock { get; } = new(T0);
    internal FakeHttp Http { get; } = new();
    internal CapturingLogger Log { get; } = new();

    protected override Task SetUpAsync() => Runner.ApplyAsync(MigrationsDir, default);

    /// <summary>A test-only source row (the seeded ones stay as 0004 made them).</summary>
    protected Task AddSourceAsync(string key, string kind = "open_data", bool images = false, decimal reliability = 0.9m,
        string interval = "6 hours", bool enabled = true) => ExecAsync($"""
        INSERT INTO sources (key, name, kind, licence_note, images_allowed, reliability, enabled, sync_interval)
        VALUES ('{key}', 'Source {key}', '{kind}', 'test', {images}, {reliability.ToString(System.Globalization.CultureInfo.InvariantCulture)}, {enabled}, interval '{interval}')
        """);

    internal Task<bool> RunAsync(params IEventSource[] sources) => RunAsync(null, sources);

    internal Task<bool> RunAsync(ISourceHttpFactory? http, params IEventSource[] sources) =>
        new IngestPipeline(ConnectionString, sources, http ?? Http, Log, Clock).RunAsync(null, force: true, CancellationToken.None);

    /// <summary>Massey Hall, unless told otherwise.</summary>
    internal static SourceEvent Ev(string id, string title, DateTimeOffset start, string venue = "Massey Hall",
        double lat = 43.6540, double lng = -79.3790, string? image = null, string? ticket = null) => new()
    {
        SourceEventId = id,
        Title = title,
        Occurrences = [new Occurrence(start, start.AddHours(2))],
        Category = EventCategory.MusicNightlife,
        VenueName = venue,
        Address = "178 Victoria St, Toronto",
        Latitude = lat,
        Longitude = lng,
        Description = "An evening of live music with a full band, playing standards and new work in the main hall.",
        Price = new PriceInfo(PriceStatus.Paid, 25m, 60m),
        SourceUrl = $"https://example.org/events/{id}",
        TicketUrl = ticket,
        ImageUrl = image,
    };

    /// <summary><paramref name="days"/> after T0's date at <paramref name="hourUtc"/> (00:00 UTC = 19:00 in Toronto).</summary>
    internal static DateTimeOffset Evening(int days, double hourUtc = 0) =>
        new DateTimeOffset(T0.Date, TimeSpan.Zero).AddDays(days).AddHours(hourUtc);

    protected Task<long> CountAsync(string fromWhere) => ScalarAsync<long>($"SELECT count(*) FROM {fromWhere}");
}

internal sealed class FakeClock(DateTimeOffset now) : IClock
{
    public DateTimeOffset UtcNow { get; set; } = now;
    public void Advance(TimeSpan by) => UtcNow += by;
}

/// <summary>An in-memory connector. Each run takes the next script; the last one repeats.</summary>
internal sealed class FakeSource(string key, params Func<SourceContext, IAsyncEnumerable<SourceEvent>>[] runs) : IEventSource
{
    private int _run;
    public string Key => key;

    public static FakeSource Yielding(string key, params SourceEvent[][] runs) =>
        new(key, [.. runs.Select(r => (Func<SourceContext, IAsyncEnumerable<SourceEvent>>)(_ => Yield(r)))]);

    public IAsyncEnumerable<SourceEvent> FetchAsync(SourceContext ctx, CancellationToken ct) =>
        runs[Math.Min(_run++, runs.Length - 1)](ctx);

    public static async IAsyncEnumerable<SourceEvent> Yield(IEnumerable<SourceEvent> events, Exception? thenThrow = null)
    {
        await Task.Yield();
        foreach (var e in events) yield return e;
        if (thenThrow is not null) throw thenThrow;
    }

    public static async IAsyncEnumerable<SourceEvent> Unchanged([EnumeratorCancellation] CancellationToken ct = default)
    {
        await Task.Yield();
        ct.ThrowIfCancellationRequested();
        throw new SourceUnchangedException();
#pragma warning disable CS0162 // makes this an iterator
        yield break;
#pragma warning restore CS0162
    }
}

/// <summary>A fake HTTP layer whose sessions report whatever validators the test sets.</summary>
internal sealed class FakeHttp : ISourceHttpFactory
{
    public Dictionary<string, HttpValidators> NextState { get; } = [];

    public ISourceHttpSession Open(string sourceKey, string kind, IReadOnlyDictionary<string, HttpValidators> stored) =>
        new Session(this, stored);

    private sealed class Session(FakeHttp owner, IReadOnlyDictionary<string, HttpValidators> stored) : ISourceHttpSession
    {
        public IReadOnlyDictionary<string, HttpValidators> StateToSave =>
            stored.Concat(owner.NextState).GroupBy(kv => kv.Key).ToDictionary(g => g.Key, g => g.Last().Value);

        public Task<SourceResponse> GetAsync(Uri url, FetchOptions? options = null, CancellationToken ct = default) =>
            throw new NotSupportedException("FakeHttp serves no URLs");

        public string? StoredMarker(string name) => stored.GetValueOrDefault(SourceHttpSession.MarkerKey(name))?.ETag;
        public void SetMarker(string name, string value) => owner.NextState[SourceHttpSession.MarkerKey(name)] = new HttpValidators(value, null);
    }
}

/// <summary>A message handler that answers from a function and records every request.</summary>
internal sealed class FakeHandler(Func<HttpRequestMessage, int, CancellationToken, Task<HttpResponseMessage>> respond) : HttpMessageHandler
{
    public List<HttpRequestMessage> Requests { get; } = [];

    public FakeHandler(Func<HttpRequestMessage, int, Task<HttpResponseMessage>> respond) : this((r, n, _) => respond(r, n)) { }

    public FakeHandler(params HttpStatusCode[] statuses)
        : this((_, n, _) => Task.FromResult(new HttpResponseMessage(statuses[Math.Min(n, statuses.Length - 1)]) { Content = new StringContent("{}") })) { }

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        lock (Requests) Requests.Add(request);
        return respond(request, Requests.Count - 1, ct);
    }
}

/// <summary>Keeps every formatted log line, its structured values and exception text.</summary>
internal sealed class CapturingLogger : ILogger
{
    public List<string> Lines { get; } = [];

    public IDisposable? BeginScope<TState>(TState state) where TState : notnull => NullLogger.Instance.BeginScope(state);
    public bool IsEnabled(LogLevel logLevel) => true;

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
    {
        var values = state is IEnumerable<KeyValuePair<string, object?>> kv ? string.Join(" ", kv.Select(p => $"{p.Key}={p.Value}")) : "";
        lock (Lines) Lines.Add($"{logLevel}: {formatter(state, exception)} | {values} | {exception}");
    }
}
