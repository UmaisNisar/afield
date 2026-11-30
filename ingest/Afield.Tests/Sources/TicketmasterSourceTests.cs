using System.Diagnostics;
using System.Globalization;
using System.Web;
using Afield.Domain;
using Afield.Sources.Ticketmaster;

namespace Afield.Tests.Sources;

public class TicketmasterSourceTests
{
    private const string ApiKey = "SeCrEt-Key_0123456789";
    private static readonly DateTimeOffset Now = new(2026, 11, 30, 15, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset WindowStart = new(2026, 11, 30, 5, 0, 0, TimeSpan.Zero); // Toronto midnight

    private static TicketmasterSource Source(TimeSpan? gap = null) => new(ApiKey, gap ?? TimeSpan.Zero);

    private static string Param(Uri url, string name) => HttpUtility.ParseQueryString(url.Query)[name] ?? "";

    private static int Page(Uri url) => int.Parse(Param(url, "page"), CultureInfo.InvariantCulture);

    private static DateTimeOffset Time(Uri url, string name) =>
        DateTimeOffset.Parse(Param(url, name), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal);

    private static FakeSourceHttp TwoPages() => new FakeSourceHttp()
        .ServeFile(u => Page(u) == 0, "tm-page0.json")
        .ServeFile(u => Page(u) == 1, "tm-page1.json");

    private static async Task<(Dictionary<string, SourceEvent> Events, FakeSourceHttp Http, ListLog Log)> FetchAsync(FakeSourceHttp? http = null)
    {
        http ??= TwoPages();
        var log = new ListLog();
        var events = await Fixtures.CollectAsync(Source(), Fixtures.Context(http, Now, log));
        return (events.ToDictionary(e => e.SourceEventId), http, log);
    }

    [Fact]
    public async Task Queries_downtown_toronto_for_the_next_60_days_with_the_key_in_the_query()
    {
        var (_, http, _) = await FetchAsync();

        var url = http.Requests[0].Url;
        Assert.Equal("https://app.ticketmaster.com/discovery/v2/events.json", url.GetLeftPart(UriPartial.Path));
        Assert.Equal(ApiKey, Param(url, "apikey"));
        Assert.Equal("43.6532,-79.3832", Param(url, "latlong"));
        Assert.Equal(("30", "km", "CA", "200", "date,asc"), (Param(url, "radius"), Param(url, "unit"), Param(url, "countryCode"), Param(url, "size"), Param(url, "sort")));
        Assert.Equal("2026-11-30T05:00:00Z", Param(url, "startDateTime"));
        Assert.Equal("2027-01-29T05:00:00Z", Param(url, "endDateTime"));
    }

    [Fact]
    public async Task Follows_pages_and_drops_repeated_events()
    {
        var (events, http, _) = await FetchAsync();

        Assert.Equal([0, 1], http.Requests.Select(r => Page(r.Url)));
        Assert.Equal(["vvG1fZ9kJ0aBcD", "Z7r9jZ1A7bQkP", "G5diZ4mPqLsYt"], events.Keys);
    }

    [Fact]
    public async Task Splits_a_crowded_window_by_date_instead_of_paging_past_1000()
    {
        var full = TicketmasterSource.Window;
        var http = new FakeSourceHttp()
            .ServeFile(u => Time(u, "endDateTime") - Time(u, "startDateTime") == full, "tm-crowded.json")
            .ServeFile(_ => true, "tm-quiet.json");

        var (events, _, _) = await FetchAsync(http);

        var windows = http.Requests.Select(r => (From: Time(r.Url, "startDateTime"), To: Time(r.Url, "endDateTime"), Page: Page(r.Url))).ToList();
        var mid = WindowStart + full / 2;
        Assert.Equal([(WindowStart, WindowStart + full, 0), (WindowStart, mid, 0), (mid, WindowStart + full, 0)], windows);
        Assert.Equal(["QuietB2"], events.Keys); // the crowded page was only used to decide to split
    }

    [Fact]
    public async Task Never_requests_a_page_beyond_the_deep_paging_limit()
    {
        var http = new FakeSourceHttp().ServeFile(_ => true, "tm-crowded.json"); // every window claims 1,500 events

        var (events, _, log) = await FetchAsync(http);

        Assert.All(http.Requests, r => Assert.True(Page(r.Url) * TicketmasterSource.PageSize < TicketmasterSource.DeepPagingLimit));
        Assert.Contains(http.Requests, r => Page(r.Url) == 4);
        Assert.All(http.Requests, r => Assert.True(Time(r.Url, "endDateTime") - Time(r.Url, "startDateTime") >= TimeSpan.FromHours(12)));
        Assert.Contains(log.Lines, l => l.StartsWith("WARN", StringComparison.Ordinal) && l.Contains("only the first 1000", StringComparison.Ordinal));
        Assert.Single(events);
    }

    [Fact]
    public async Task Maps_a_music_event()
    {
        var e = (await FetchAsync()).Events["vvG1fZ9kJ0aBcD"];

        Assert.Equal("Example Band: Winter Tour", e.Title);
        Assert.Equal(new DateTimeOffset(2026, 12, 5, 1, 0, 0, TimeSpan.Zero), Assert.Single(e.Occurrences).StartsAt);
        Assert.Equal(EventCategory.MusicNightlife, e.Category);
        Assert.Equal(["Music", "Rock", "Pop"], e.Subcategories);
        Assert.Equal((PriceStatus.Paid, (decimal?)45.5m, (decimal?)149.25m, "CAD"), (e.Price.Status, e.Price.Min, e.Price.Max, e.Price.Currency));
        Assert.Equal(EventStatus.Scheduled, e.Status);
        Assert.Equal("onsale", e.Attributes["on_sale"]);
        Assert.Equal(("Massey Hall", "178 Victoria Street, Toronto, ON, M5B 1T7"), (e.VenueName, e.Address));
        Assert.Equal((43.65413, -79.37888), (e.Latitude!.Value, e.Longitude!.Value));
        Assert.Equal("https://s1.ticketm.net/dam/a/123/example_TABLET_LANDSCAPE_LARGE_16_9.jpg", e.ImageUrl);
        Assert.Equal("https://www.ticketmaster.ca/example-band-winter-tour-toronto-ontario-12-04-2026/event/10006123ABCD", e.TicketUrl);
        Assert.Equal("All ages. Doors 7pm.", e.Description);
    }

    [Fact]
    public async Task Maps_local_times_cancellation_sports_and_missing_images()
    {
        var events = (await FetchAsync()).Events;

        var play = events["Z7r9jZ1A7bQkP"];
        Assert.Equal(EventStatus.Cancelled, play.Status);
        Assert.Equal(EventCategory.StageScreen, play.Category);
        Assert.Equal(new DateTimeOffset(2026, 12, 11, 0, 30, 0, TimeSpan.Zero), play.Occurrences[0].StartsAt); // 19:30 EST
        Assert.Equal(new DateTimeOffset(2026, 12, 11, 3, 0, 0, TimeSpan.Zero), play.Occurrences[0].EndsAt);
        Assert.Null(play.ImageUrl);           // only a 640 px 16:9 and a 4:3
        Assert.Equal(PriceInfo.Unknown, play.Price);
        Assert.False(play.Attributes.ContainsKey("on_sale"));

        var game = events["G5diZ4mPqLsYt"];
        Assert.Equal(EventStatus.Postponed, game.Status);
        Assert.Null(game.Category);           // Sports: deliberately no family
        Assert.Equal(["Sports", "Hockey", "NHL"], game.Subcategories);
        Assert.True(game.Occurrences[0].AllDay);
        Assert.Equal(new DateTimeOffset(2027, 1, 15, 5, 0, 0, TimeSpan.Zero), game.Occurrences[0].StartsAt);
        Assert.Equal(new DateTimeOffset(2027, 1, 16, 5, 0, 0, TimeSpan.Zero), game.Occurrences[0].EndsAt);
        Assert.Null(game.ImageUrl);
    }

    [Fact]
    public void A_multi_day_all_day_span_ends_at_midnight_after_its_last_day_across_dst()
    {
        var o = TicketmasterMapping.MapOccurrence(new TmDates(
            new TmDate("2026-10-31", null, null, true), new TmDate("2026-11-01", null, null, true), null, null))!;
        Assert.True(o.AllDay);
        Assert.Equal(new DateTimeOffset(2026, 10, 31, 4, 0, 0, TimeSpan.Zero), o.StartsAt); // midnight EDT
        Assert.Equal(new DateTimeOffset(2026, 11, 2, 5, 0, 0, TimeSpan.Zero), o.EndsAt);    // midnight EST after 1 Nov
        Assert.Equal(TimeSpan.FromHours(49), o.EndsAt - o.StartsAt);                        // 24 h + the 25 h change day
    }

    [Theory]
    [InlineData("onsale", EventStatus.Scheduled, "onsale")]
    [InlineData("offsale", EventStatus.Scheduled, "offsale")]
    [InlineData("cancelled", EventStatus.Cancelled, null)]
    [InlineData("postponed", EventStatus.Postponed, null)]
    [InlineData("rescheduled", EventStatus.Scheduled, null)]
    [InlineData(null, EventStatus.Scheduled, null)]
    public void Maps_status_codes(string? code, EventStatus status, string? onSale) =>
        Assert.Equal((status, onSale), TicketmasterMapping.MapStatus(code));

    [Theory]
    [InlineData("Music", null, EventCategory.MusicNightlife)]
    [InlineData("Arts & Theatre", "Theatre", EventCategory.StageScreen)]
    [InlineData("Arts & Theatre", "Fine Art", EventCategory.ArtsExhibitions)]
    [InlineData("Film", "Documentary", EventCategory.StageScreen)]
    [InlineData("Sports", "Family", null)]
    [InlineData("Miscellaneous", null, null)]
    [InlineData("Undefined", null, null)]
    public void Maps_segment_and_genre(string segment, string? genre, EventCategory? expected) =>
        Assert.Equal(expected, TicketmasterMapping.MapClassification(
            [new TmClassification(true, new TmNamed(null, segment), genre is null ? null : new TmNamed(null, genre), null)]).Category);

    [Fact]
    public async Task The_key_never_appears_in_an_exception_from_the_http_layer()
    {
        var http = new FakeSourceHttp().Throw(_ => true,
            u => new HttpRequestException($"Response status code does not indicate success: 401 (Unauthorized) for {u}",
                new InvalidOperationException("inner " + u), System.Net.HttpStatusCode.Unauthorized));

        var e = await Assert.ThrowsAsync<SourceHttpException>(() => FetchAsync(http));

        Assert.Equal(401, e.StatusCode);
        Assert.Contains("apikey=***", e.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(ApiKey, e.ToString(), StringComparison.Ordinal);
        Assert.Null(e.InnerException);
    }

    [Fact]
    public async Task The_key_is_redacted_from_shared_layer_errors_and_bad_json_too()
    {
        var shared = new FakeSourceHttp().Throw(_ => true, u => new SourceHttpException($"403 from {u} (key {ApiKey})", 403));
        var e = await Assert.ThrowsAsync<SourceHttpException>(() => FetchAsync(shared));
        Assert.Equal(403, e.StatusCode);
        Assert.DoesNotContain(ApiKey, e.ToString(), StringComparison.Ordinal);

        var garbled = new FakeSourceHttp().Serve(_ => true, _ => new MemoryStream("{\"page\":"u8.ToArray()));
        var bad = await Assert.ThrowsAsync<InvalidDataException>(() => FetchAsync(garbled));
        Assert.DoesNotContain(ApiKey, bad.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_key_never_appears_in_log_lines()
    {
        var (_, _, log) = await FetchAsync();
        Assert.NotEmpty(log.Lines);
        Assert.All(log.Lines, l => Assert.DoesNotContain(ApiKey, l, StringComparison.Ordinal));
    }

    [Fact]
    public void Constructor_rejects_a_missing_key() =>
        Assert.Throws<ArgumentException>(() => new TicketmasterSource(" "));

    [Fact]
    public async Task Waits_between_requests()
    {
        var gap = TimeSpan.FromMilliseconds(150);
        var clock = Stopwatch.StartNew();
        var times = new List<TimeSpan>();
        var http = new FakeSourceHttp()
            .Serve(u => Page(u) == 0, _ => { times.Add(clock.Elapsed); return Fixtures.Open("tm-page0.json"); })
            .Serve(u => Page(u) == 1, _ => { times.Add(clock.Elapsed); return Fixtures.Open("tm-page1.json"); });

        await Fixtures.CollectAsync(Source(gap), Fixtures.Context(http, Now));

        Assert.Equal(2, times.Count);
        Assert.True(times[1] - times[0] >= gap - TimeSpan.FromMilliseconds(20), $"Gap was {times[1] - times[0]}");
    }
}
