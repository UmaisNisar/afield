using System.Diagnostics;
using Afield.Domain;
using Afield.Sources.CityEvents;
using Afield.Sources.Common;
using Afield.Sources.TplEvents;
using Xunit.Abstractions;

namespace Afield.Tests.Sources;

/// <summary>
/// Manual check against the live keyless feeds (downloads ~250 MB). Remove the Skip locally to run it;
/// never commit it un-skipped. It stops on any non-2xx answer and never retries a 403/429.
/// </summary>
public class RealFeedCheck(ITestOutputHelper output)
{
    private const string Skip = "Manual: hits the live City and TPL feeds.";

    [Fact(Skip = Skip)]
    public async Task City_feed()
    {
        var log = new ListLog();
        using var sampler = new HeapSampler();
        var clock = Stopwatch.StartNew();
        var events = await Fixtures.CollectAsync(new CityEventsSource(), Context(log));
        clock.Stop();
        sampler.Stop();

        Report(events, log);
        output.WriteLine($"City: without coordinates {events.Count(e => e.Latitude is null)}, online-only {events.Count(e => e.OnlineOnly)}, " +
            $"null category {events.Count(e => e.Category is null)}, took {clock.Elapsed}, " +
            $"peak managed heap {sampler.PeakBytes / 1_048_576} MB (start {sampler.StartBytes / 1_048_576} MB), " +
            $"peak working set {Process.GetCurrentProcess().PeakWorkingSet64 / 1_048_576} MB");
    }

    [Fact(Skip = Skip)]
    public async Task Tpl_feed()
    {
        var log = new ListLog();
        var events = await Fixtures.CollectAsync(new TplEventsSource(), Context(log));
        Report(events, log);
        output.WriteLine($"TPL: without coordinates {events.Count(e => e.Latitude is null)}, series {events.Count(e => e.SourceEventId.StartsWith("series-", StringComparison.Ordinal))}");
    }

    /// <summary>Checks our zone conversion against the offsets the City writes into <c>calendar_date</c>, on a local copy.</summary>
    [Fact(Skip = Skip)]
    public async Task City_offsets_agree_with_tz_conversion()
    {
        int rows = 0, mismatches = 0;
        await using var file = File.OpenRead(@"R:\tmp\afield-fixtures\city.json");
        await foreach (var row in Json.ReadArrayPropertyAsync<CityRow>(file, "value", Json.SnakeCase, CancellationToken.None))
        {
            rows++;
            if (!CityMapping.TryLocalDateTime(row.CalendarDate, out var local)) continue;
            if (TorontoTime.ToUtc(local) != DateTimeOffset.Parse(row.CalendarDate!, System.Globalization.CultureInfo.InvariantCulture)) mismatches++;
        }
        output.WriteLine($"{rows} rows, {mismatches} offset mismatches");
        Assert.Equal(0, mismatches);
    }

    private SourceContext Context(ListLog log) =>
        new("real", new LiveHttp(), log, new FixedClock(DateTimeOffset.UtcNow), CancellationToken.None);

    private void Report(List<SourceEvent> events, ListLog log)
    {
        var now = DateTimeOffset.UtcNow;
        int Within(int days) => events.Count(e => e.Occurrences.Any(o => (o.EndsAt ?? o.StartsAt) >= now && o.StartsAt < now.AddDays(days)));
        foreach (var line in log.Lines) output.WriteLine(line);
        output.WriteLine($"events {events.Count}; next 7 days {Within(7)}; next 30 days {Within(30)}");
    }

    private sealed class LiveHttp : ISourceHttp
    {
        public string? StoredMarker(string name) => null; // always a full read
        public void SetMarker(string name, string value) { }

        private static readonly HttpClient Client = CreateClient();

        private static HttpClient CreateClient()
        {
            var client = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("AfieldIngestCheck/0.1");
            return client;
        }

        public async Task<SourceResponse> GetAsync(Uri url, FetchOptions? options = null, CancellationToken ct = default)
        {
            var response = await Client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                response.Dispose();
                throw new SourceHttpException($"{(int)response.StatusCode} from {url.Host}", (int)response.StatusCode);
            }
            var stream = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            return new SourceResponse(false, stream, response.Content.Headers.ContentType?.MediaType, url);
        }
    }

    /// <summary>Samples the managed heap every 50 ms.</summary>
    private sealed class HeapSampler : IDisposable
    {
        private readonly CancellationTokenSource _stop = new();
        private readonly Task _loop;

        public HeapSampler()
        {
            StartBytes = PeakBytes = GC.GetTotalMemory(forceFullCollection: true);
            _loop = Task.Run(async () =>
            {
                while (!_stop.IsCancellationRequested)
                {
                    PeakBytes = Math.Max(PeakBytes, GC.GetTotalMemory(false));
                    try { await Task.Delay(50, _stop.Token).ConfigureAwait(false); } catch (OperationCanceledException) { }
                }
            });
        }

        public long StartBytes { get; }
        public long PeakBytes { get; private set; }

        public void Stop()
        {
            _stop.Cancel();
            _loop.Wait();
        }

        public void Dispose()
        {
            if (!_stop.IsCancellationRequested) Stop();
            _stop.Dispose();
        }
    }
}
