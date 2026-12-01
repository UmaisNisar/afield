using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Runtime.CompilerServices;
using Afield.Domain;
using Afield.Ingest.Http;

namespace Afield.Tests.Pipeline;

public class SharedHttpTests
{
    private static readonly Uri Feed = new("https://data.example.org/feed.json");
    private readonly CapturingLogger _log = new();

    private ISourceHttpSession Session(FakeHandler handler, string kind = "open_data",
        IReadOnlyDictionary<string, HttpValidators>? stored = null, double rps = 1000) =>
        new SharedHttp(_log, new HttpOptions(rps, RetryDelay: _ => TimeSpan.Zero), handler)
            .Open("test", kind, stored ?? new Dictionary<string, HttpValidators>());

    [Fact]
    public async Task Retries_a_503_and_then_succeeds()
    {
        var handler = new FakeHandler(HttpStatusCode.ServiceUnavailable, HttpStatusCode.ServiceUnavailable, HttpStatusCode.OK);
        await using var response = await Session(handler).GetAsync(Feed);
        Assert.False(response.NotModified);
        Assert.Equal(3, handler.Requests.Count);
    }

    [Fact]
    public async Task Gives_up_after_three_attempts()
    {
        var handler = new FakeHandler(HttpStatusCode.BadGateway);
        var e = await Assert.ThrowsAsync<SourceHttpException>(() => Session(handler).GetAsync(Feed));
        Assert.Equal(502, e.StatusCode);
        Assert.Equal(3, handler.Requests.Count);
    }

    [Fact]
    public async Task A_request_can_ask_for_a_single_attempt()
    {
        var handler = new FakeHandler(HttpStatusCode.BadGateway, HttpStatusCode.OK);
        await Assert.ThrowsAsync<SourceHttpException>(() => Session(handler).GetAsync(Feed, new FetchOptions(MaxAttempts: 1)));
        Assert.Single(handler.Requests);
    }

    [Theory]
    [InlineData(HttpStatusCode.Forbidden)]
    [InlineData(HttpStatusCode.TooManyRequests)]
    [InlineData(HttpStatusCode.NotFound)]
    public async Task Never_retries_a_refusal(HttpStatusCode status)
    {
        var handler = new FakeHandler(status, HttpStatusCode.OK);
        var e = await Assert.ThrowsAsync<SourceHttpException>(() => Session(handler).GetAsync(Feed));
        Assert.Equal((int)status, e.StatusCode);
        Assert.Single(handler.Requests);
    }

    [Fact]
    public async Task Retries_a_timeout()
    {
        var handler = new FakeHandler(async (_, n, ct) =>
        {
            if (n == 0) await Task.Delay(Timeout.Infinite, ct); // only the layer's 100 ms timeout ends this
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") };
        });
        var session = new SharedHttp(_log, new HttpOptions(1000, DefaultTimeout: TimeSpan.FromMilliseconds(100), RetryDelay: _ => TimeSpan.Zero), handler)
            .Open("test", "open_data", new Dictionary<string, HttpValidators>());
        await using var response = await session.GetAsync(Feed);
        Assert.Equal(2, handler.Requests.Count);
    }

    [Fact]
    public async Task Sends_stored_validators_and_maps_304_to_not_modified()
    {
        var stored = new Dictionary<string, HttpValidators> { [Feed.ToString()] = new("\"abc\"", "Tue, 24 Nov 2026 18:13:59 GMT") };
        var handler = new FakeHandler(HttpStatusCode.NotModified);

        await using var response = await Session(handler, stored: stored).GetAsync(Feed, new FetchOptions(Conditional: true));

        Assert.True(response.NotModified);
        var sent = handler.Requests.Single().Headers;
        Assert.Equal("\"abc\"", sent.GetValues("If-None-Match").Single());
        Assert.Equal("Tue, 24 Nov 2026 18:13:59 GMT", sent.GetValues("If-Modified-Since").Single());
        Assert.Equal("Afield/0.1 (+https://afield-pink.vercel.app)", sent.UserAgent.ToString());
        Assert.Equal("application/json", sent.Accept.ToString());
    }

    [Fact]
    public async Task An_unconditional_request_sends_no_validators()
    {
        var stored = new Dictionary<string, HttpValidators> { [Feed.ToString()] = new("\"abc\"", null) };
        var handler = new FakeHandler(HttpStatusCode.OK);
        await using var _ = await Session(handler, stored: stored).GetAsync(Feed);
        Assert.False(handler.Requests.Single().Headers.Contains("If-None-Match"));
    }

    [Fact]
    public async Task Collects_new_validators_for_conditional_requests_only()
    {
        var handler = new FakeHandler((_, _) =>
        {
            var r = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("[]") };
            r.Headers.ETag = new EntityTagHeaderValue("\"v2\"");
            return Task.FromResult(r);
        });
        var session = Session(handler);

        await using (await session.GetAsync(new Uri("https://data.example.org/other.json"))) { }
        await using (await session.GetAsync(Feed, new FetchOptions(Conditional: true))) { }

        var state = Assert.Single(session.StateToSave);
        Assert.Equal((Feed.ToString(), "\"v2\""), (state.Key, state.Value.ETag));
    }

    [Fact]
    public void Change_markers_are_saved_with_the_validators_and_read_back_next_run()
    {
        var session = Session(new FakeHandler(HttpStatusCode.OK));
        Assert.Null(session.StoredMarker("pkg/table"));
        session.SetMarker("pkg/table", "id@2026-11-26T20:05:03");
        Assert.Null(session.StoredMarker("pkg/table")); // only a saved (ok) run's marker counts

        var saved = HttpState.Parse(HttpState.Serialize(session.StateToSave));
        Assert.Equal("id@2026-11-26T20:05:03", saved["marker:pkg/table"].ETag);
        Assert.Equal("id@2026-11-26T20:05:03", Session(new FakeHandler(HttpStatusCode.OK), stored: saved).StoredMarker("pkg/table"));
    }

    [Fact]
    public async Task Query_strings_never_reach_logs_errors_or_stored_state()
    {
        var url = new Uri("https://app.example.com/discovery/v2/events.json?apikey=SECRET123&city=Toronto");
        var failing = new FakeHandler(HttpStatusCode.ServiceUnavailable);
        var e = await Assert.ThrowsAsync<SourceHttpException>(() => Session(failing).GetAsync(url));

        var ok = new FakeHandler((_, _) =>
        {
            var r = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") };
            r.Headers.ETag = new EntityTagHeaderValue("\"x\"");
            return Task.FromResult(r);
        });
        var session = Session(ok);
        await using (await session.GetAsync(url, new FetchOptions(Conditional: true))) { }

        Assert.NotEmpty(_log.Lines);
        Assert.DoesNotContain(_log.Lines, l => l.Contains("SECRET123", StringComparison.Ordinal));
        Assert.DoesNotContain("SECRET123", e.ToString());
        Assert.Equal("https://app.example.com/discovery/v2/events.json?city=Toronto", session.StateToSave.Keys.Single());
    }

    [Fact]
    public async Task Rate_limits_requests_per_source()
    {
        var handler = new FakeHandler(HttpStatusCode.OK);
        var session = Session(handler, rps: 20); // one request per 50 ms
        var watch = Stopwatch.StartNew();
        for (var i = 0; i < 5; i++)
            await using (await session.GetAsync(Feed)) { }
        Assert.True(watch.Elapsed >= TimeSpan.FromMilliseconds(190), $"5 requests took only {watch.ElapsedMilliseconds} ms");
    }

    [Fact]
    public async Task The_body_is_streamed_not_buffered()
    {
        var gate = new TaskCompletionSource();
        var handler = new FakeHandler((_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StreamContent(new GatedStream(gate.Task)),
        }));

        // Headers arrive while the body is still blocked: GetAsync must return without reading it.
        await using var response = await Session(handler).GetAsync(Feed).WaitAsync(TimeSpan.FromSeconds(5));
        gate.SetResult();
        Assert.Equal(3, await response.Content.ReadAsync(new byte[10]));
    }

    [Fact]
    public async Task Page_sources_obey_robots_txt()
    {
        var handler = new FakeHandler((req, _) => Task.FromResult(req.RequestUri!.AbsolutePath == "/robots.txt"
            ? new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("User-agent: *\nDisallow: /private\n") }
            : new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("<html/>") }));
        var session = Session(handler, kind: "jsonld_page");

        await using (await session.GetAsync(new Uri("https://venue.example.org/events"))) { }
        await Assert.ThrowsAsync<SourceHttpException>(() => session.GetAsync(new Uri("https://venue.example.org/private/x")));
        Assert.Equal(1, handler.Requests.Count(r => r.RequestUri!.AbsolutePath == "/robots.txt")); // cached per host
    }

    [Fact]
    public async Task Api_sources_skip_robots_txt()
    {
        var handler = new FakeHandler(HttpStatusCode.OK);
        await using (await Session(handler, kind: "api").GetAsync(Feed)) { }
        Assert.DoesNotContain(handler.Requests, r => r.RequestUri!.AbsolutePath == "/robots.txt");
    }

    [Theory]
    [InlineData("User-agent: *\nDisallow: /", "/events", false)]
    [InlineData("User-agent: *\nDisallow: /\n\nUser-agent: afield\nAllow: /", "/events", true)]
    [InlineData("User-agent: *\nDisallow: /cal\nAllow: /cal/public", "/cal/public/x", true)]
    [InlineData("User-agent: *\nDisallow: /*.ics$", "/feed.ics", false)]
    [InlineData("User-agent: *\nDisallow: /*.ics$", "/feed.ics?x=1", true)]
    [InlineData("User-agent: *\nDisallow:", "/anything", true)]
    [InlineData("User-agent: other\nDisallow: /", "/anything", true)]
    public void Robots_rules(string robots, string path, bool allowed) =>
        Assert.Equal(allowed, RobotsTxt.Parse(robots).IsAllowed(new Uri("https://x.example" + path)));

    private sealed class GatedStream(Task gate) : MemoryStream("abc"u8.ToArray())
    {
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            await gate.WaitAsync(ct);
            return await base.ReadAsync(buffer, ct);
        }

        public override async Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct)
        {
            await gate.WaitAsync(ct);
            return await base.ReadAsync(buffer, offset, count, ct);
        }
    }
}

/// <summary>Validators reach <c>sources.http_state</c> only when the run succeeds (real HTTP layer, fake network).</summary>
[Collection("postgres")]
public class HttpStatePersistenceTests : PipelineTest
{
    private static readonly Uri Feed = new("https://data.example.org/feed.json");

    [Fact]
    public async Task Validators_are_saved_on_success_and_kept_on_failure()
    {
        await AddSourceAsync("test-feed");
        var etag = "\"v1\"";
        var handler = new FakeHandler((_, _) =>
        {
            var r = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") };
            r.Headers.ETag = new EntityTagHeaderValue(etag);
            return Task.FromResult(r);
        });
        using var http = new SharedHttp(Log, new HttpOptions(1000, RetryDelay: _ => TimeSpan.Zero), handler);
        var source = new FakeSource("test-feed", ctx => Fetch(ctx, fail: false), ctx => Fetch(ctx, fail: true));

        Assert.True(await RunAsync(http, source));
        Assert.Contains("v1", await StateAsync());

        etag = "\"v2\"";
        Clock.Advance(TimeSpan.FromHours(7));
        Assert.False(await RunAsync(http, source));
        Assert.Equal("\"v1\"", handler.Requests[^1].Headers.GetValues("If-None-Match").Single()); // replayed last ok run's
        var state = await StateAsync();
        Assert.Contains("v1", state);
        Assert.DoesNotContain("v2", state);
    }

    private Task<string> StateAsync() => ScalarAsync<string>("SELECT http_state::text FROM sources WHERE key = 'test-feed'");

    private static async IAsyncEnumerable<SourceEvent> Fetch(SourceContext ctx, bool fail, [EnumeratorCancellation] CancellationToken ct = default)
    {
        await using (await ctx.Http.GetAsync(Feed, new FetchOptions(Conditional: true), ct)) { }
        yield return Ev("1", "Jazz at the Hall", Evening(3));
        if (fail) throw new InvalidDataException("feed truncated");
    }
}
