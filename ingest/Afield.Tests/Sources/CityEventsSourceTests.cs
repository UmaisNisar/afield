using Afield.Domain;
using Afield.Sources.CityEvents;

namespace Afield.Tests.Sources;

public class CityEventsSourceTests
{
    private const string FileUrl = "https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/x/resource/y/download/file.json";

    /// <summary>2026-11-30 10:00 in Toronto: the fixture was cut from the feed on this day.</summary>
    private static readonly DateTimeOffset Now = new(2026, 11, 30, 15, 0, 0, TimeSpan.Zero);

    private static FakeSourceHttp Http(Func<Uri, Stream>? body = null) =>
        new FakeSourceHttp()
            .ServePackage(CityEventsSource.PackageId,
                ("festivals-and-events-readme", "XLS", "https://example.test/readme.xls"),
                ("Festivals and events json feed", "JSON", FileUrl))
            .Serve(u => u.ToString() == FileUrl, body ?? (_ => Fixtures.Open("city-events.json")));

    private static async Task<Dictionary<string, SourceEvent>> FetchAsync(DateTimeOffset? now = null, FakeSourceHttp? http = null)
    {
        var events = await Fixtures.CollectAsync(new CityEventsSource(), Fixtures.Context(http ?? Http(), now ?? Now));
        // Short keys: the first 8 characters of submission_id, plus "#n" for a split multi-venue event.
        return events.ToDictionary(e => e.SourceEventId[..8] + (e.SourceEventId.IndexOf('#') is var i and >= 0 ? e.SourceEventId[i..] : ""));
    }

    [Fact]
    public async Task Resolves_the_json_resource_through_package_show_and_gets_it_conditionally()
    {
        var http = Http();
        await FetchAsync(http: http);

        Assert.Equal("https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/package_show?id=festivals-events",
            http.Requests[0].Url.ToString());
        var (url, options) = http.Requests[1];
        Assert.Equal(FileUrl, url.ToString());
        Assert.Equal(new FetchOptions(Conditional: true, Timeout: TimeSpan.FromMinutes(10)), options);
    }

    [Fact]
    public async Task Not_modified_throws_unchanged_before_yielding_anything()
    {
        var http = new FakeSourceHttp()
            .ServePackage(CityEventsSource.PackageId, ("feed", "JSON", FileUrl))
            .NotModified(u => u.ToString() == FileUrl);
        var yielded = 0;

        await Assert.ThrowsAsync<SourceUnchangedException>(async () =>
        {
            await foreach (var _ in new CityEventsSource().FetchAsync(Fixtures.Context(http, Now), CancellationToken.None)) yielded++;
        });
        Assert.Equal(0, yielded);
    }

    [Fact]
    public async Task Drops_past_rows_and_events_with_only_past_rows()
    {
        var events = await FetchAsync();

        Assert.Equal(16, events.Count); // 15 submissions, one split across two venues
        Assert.DoesNotContain("f7b9357c", events.Keys); // Lady Marge, 2025-11-29 only
        Assert.DoesNotContain("d517ab66", events.Keys); // October/November rows, all past on 2026-11-30
        // Bata Shoe Museum: the 2026-09-11 row is gone, the December one stays.
        Assert.Equal([new DateTimeOffset(2026, 12, 11, 22, 0, 0, TimeSpan.Zero)], events["d52b37a9"].Occurrences.Select(o => o.StartsAt));
    }

    [Fact]
    public async Task An_occurrence_from_earlier_today_is_kept()
    {
        // 2026-12-01 23:00 Toronto: the 09:00–20:00 Mud Pies slot on the 1st is over, but it is
        // still today in Toronto. The 30th has gone.
        var events = await FetchAsync(new DateTimeOffset(2026, 12, 2, 4, 0, 0, TimeSpan.Zero));
        Assert.Contains(events["50c6bf71"].Occurrences, o => o.StartsAt == new DateTimeOffset(2026, 12, 1, 14, 0, 0, TimeSpan.Zero));
        Assert.DoesNotContain(events["50c6bf71"].Occurrences, o => o.StartsAt.Day == 30);
    }

    [Fact]
    public async Task Groups_rows_by_submission_id_into_one_event_with_distinct_occurrences()
    {
        var events = await FetchAsync();

        var mudPies = events["50c6bf71"]; // three weekly rows
        Assert.Equal("50c6bf71-ef78-42de-8bda-b4c5bf4f1da6", mudPies.SourceEventId);
        Assert.Equal(3, mudPies.Occurrences.Count);
        Assert.Equal(new DateTimeOffset(2026, 11, 30, 14, 0, 0, TimeSpan.Zero), mudPies.Occurrences[0].StartsAt);
        Assert.Equal(new DateTimeOffset(2026, 12, 1, 1, 0, 0, TimeSpan.Zero), mudPies.Occurrences[0].EndsAt); // Monday slot 09:00–20:00

        Assert.Single(events["be3a894c"].Occurrences); // three identical rows for one book-club evening
    }

    [Fact]
    public async Task Converts_times_across_the_2026_11_01_dst_change()
    {
        var events = await FetchAsync(new DateTimeOffset(2026, 10, 30, 12, 0, 0, TimeSpan.Zero));

        var occurrences = events["d517ab66"].Occurrences;
        // 12:00–17:00 on Saturday 31 Oct is EDT (UTC-4); on Monday 2 Nov it is EST (UTC-5).
        Assert.Equal(new DateTimeOffset(2026, 10, 31, 16, 0, 0, TimeSpan.Zero), occurrences[0].StartsAt);
        Assert.Equal(new DateTimeOffset(2026, 10, 31, 21, 0, 0, TimeSpan.Zero), occurrences[0].EndsAt);
        Assert.Equal(new DateTimeOffset(2026, 11, 2, 17, 0, 0, TimeSpan.Zero), occurrences[1].StartsAt);
        Assert.Equal(new DateTimeOffset(2026, 11, 2, 22, 0, 0, TimeSpan.Zero), occurrences[1].EndsAt);
        Assert.All(occurrences, o => Assert.Equal(TimeSpan.Zero, o.StartsAt.Offset));
    }

    [Fact]
    public async Task A_single_date_past_midnight_is_one_occurrence_not_two()
    {
        var events = await FetchAsync();

        var nye = Assert.Single(events["6966caee"].Occurrences); // 9 PM 31 Dec to 3 AM 1 Jan
        Assert.Equal(new DateTimeOffset(2027, 1, 1, 2, 0, 0, TimeSpan.Zero), nye.StartsAt);
        Assert.Equal(new DateTimeOffset(2027, 1, 1, 8, 0, 0, TimeSpan.Zero), nye.EndsAt);
    }

    [Fact]
    public async Task All_day_rows_run_from_toronto_midnight_to_the_next()
    {
        var o = (await FetchAsync())["1e895104"].Occurrences[0];
        Assert.True(o.AllDay);
        Assert.Equal(new DateTimeOffset(2026, 11, 30, 5, 0, 0, TimeSpan.Zero), o.StartsAt);
        Assert.Equal(new DateTimeOffset(2026, 12, 1, 5, 0, 0, TimeSpan.Zero), o.EndsAt);
    }

    [Fact]
    public void An_all_day_row_on_the_dst_change_day_lasts_25_hours()
    {
        var row = new CityRow
        {
            CalendarDate = "2026-11-01T00:00:00-04:00",
            EventLocations = [new CityLocation { LocationDates = """[{"startdate":"2026-10-31","enddate":"2026-11-02","allday_chk":"Yes","event_frequency":"Single Date"}]""" }],
        };
        var o = CityMapping.ToOccurrence(row)!;
        Assert.True(o.AllDay);
        Assert.Equal(new DateTimeOffset(2026, 11, 1, 4, 0, 0, TimeSpan.Zero), o.StartsAt); // midnight EDT
        Assert.Equal(new DateTimeOffset(2026, 11, 2, 5, 0, 0, TimeSpan.Zero), o.EndsAt);   // next midnight, EST
        Assert.Equal(TimeSpan.FromHours(25), o.EndsAt - o.StartsAt);
    }

    [Fact]
    public async Task Maps_event_fields_and_leaves_images_unset()
    {
        var e = (await FetchAsync())["d52b37a9"];

        Assert.Equal("Late Night at the Bata Shoe Museum", e.Title);
        Assert.NotNull(e.Summary);
        Assert.NotNull(e.Description);
        Assert.Equal(EventCategory.ArtsExhibitions, e.Category);
        Assert.Equal(["Arts/Exhibits", "History", "Museum"], e.Subcategories);
        Assert.Equal("Bata Shoe Museum", e.VenueName);
        Assert.Equal("327 Bloor St W, Toronto, ON, M5S 1W7", e.Address);
        Assert.Equal(43.667232212, e.Latitude);
        Assert.Equal(-79.400148381, e.Longitude);
        Assert.Equal("https://batashoemuseum.ca/", e.SourceUrl);
        Assert.Equal("https://batashoemuseum.ca/", e.TicketUrl);
        Assert.Equal(EventStatus.Scheduled, e.Status);
        Assert.Null(e.ImageUrl);
        Assert.Null(e.Kind);
    }

    [Fact]
    public async Task A_multi_venue_event_splits_per_located_venue_and_occurrences_follow_their_slot()
    {
        var events = await FetchAsync();

        // Toronto Comedy All Stars lists Second City then Yuk Yuk's; 4 Dec 22:30 is a Yuk Yuk's slot, 2 Jan 20:00 a Second City one.
        Assert.DoesNotContain("10d782fa", events.Keys);
        var secondCity = events["10d782fa#" + Sha8("the second city toronto")];
        var yukYuks = events["10d782fa#" + Sha8("yuk yuk's comedy club")];
        Assert.Equal("10d782fa-8484-4252-9f19-657e88fdb04f#" + Sha8("the second city toronto"), secondCity.SourceEventId);
        Assert.Equal(("The Second City Toronto", 43.641557), (secondCity.VenueName, secondCity.Latitude!.Value));
        Assert.Equal([new DateTimeOffset(2027, 1, 3, 1, 0, 0, TimeSpan.Zero)], secondCity.Occurrences.Select(o => o.StartsAt));
        Assert.Equal(("Yuk Yuk's Comedy Club", "224 Richmond St W, Toronto, ON, M5V 1V6"), (yukYuks.VenueName, yukYuks.Address));
        Assert.Equal([new DateTimeOffset(2026, 12, 5, 3, 30, 0, TimeSpan.Zero)], yukYuks.Occurrences.Select(o => o.StartsAt));

        // One located venue plus "Online" stays a single event with the plain id.
        Assert.Equal(2, events["ad2c5f05"].Occurrences.Count);
    }

    [Fact]
    public void Split_id_suffix_comes_from_the_venue_identity_not_its_position_or_gps()
    {
        var plain = new CityLocation { LocationName = "Yuk Yuk's Comedy Club", LocationAddress = "224 Richmond St W" };
        var located = new CityLocation { LocationName = "  YUK YUK'S   Comedy Club ", LocationAddress = "224 Richmond St W", LocationGps = """[{"gps_lat":43.6,"gps_lng":-79.3}]""" };
        Assert.Equal(Sha8("yuk yuk's comedy club"), CityMapping.LocationSuffix(plain));
        Assert.Equal(CityMapping.LocationSuffix(plain), CityMapping.LocationSuffix(located));
        Assert.Equal(Sha8("224 richmond st w"), CityMapping.LocationSuffix(new CityLocation { LocationName = " ", LocationAddress = "224 Richmond St W" }));
    }

    private static string Sha8(string text) =>
        Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(text)))[..8];

    [Fact]
    public async Task Maps_booking_and_age_only_when_stated()
    {
        var events = await FetchAsync();

        Assert.Equal("required", events["6966caee"].Attributes["booking"]); // Tranzac NYE
        Assert.Equal("19+", events["6966caee"].Attributes["age"]);
        Assert.Equal("none", events["10d782fa#" + Sha8("the second city toronto")].Attributes["booking"]);
        Assert.False(events["d52b37a9"].Attributes.ContainsKey("age")); // Bata Shoe Museum states no age
        var silent = CityMapping.MapAttributes(new CityRow { EventFeatures = ["Free Parking"] });
        Assert.False(silent.ContainsKey("booking"));
        Assert.False(silent.ContainsKey("age"));
    }

    [Theory]
    [InlineData("Yes", true)]
    [InlineData(" yes ", true)]
    [InlineData("No", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void Maps_featured_only_when_the_city_says_yes(string? featuredEvent, bool featured)
    {
        var attributes = CityMapping.MapAttributes(new CityRow { FeaturedEvent = featuredEvent });
        Assert.Equal(featured, attributes.ContainsKey("featured"));
        if (featured) Assert.Equal(true, attributes["featured"]);
    }

    [Fact]
    public async Task Reads_featured_event_from_the_feed()
    {
        // Every row in the fixture says "No"; the same feed with "Yes" marks every event featured.
        Assert.All((await FetchAsync()).Values, e => Assert.False(e.Attributes.ContainsKey("featured")));

        var yes = Fixtures.Read("city-events.json").Replace("\"featured_event\": \"No\"", "\"featured_event\": \"Yes\"");
        var featured = await FetchAsync(http: Http(_ => new MemoryStream(System.Text.Encoding.UTF8.GetBytes(yes))));
        Assert.NotEmpty(featured);
        Assert.All(featured.Values, e => Assert.Equal(true, e.Attributes["featured"]));
    }

    [Fact]
    public async Task Event_without_gps_has_no_coordinates_and_an_online_event_says_so()
    {
        var events = await FetchAsync();

        var webinar = events["90d58b28"];
        Assert.Null(webinar.Latitude);
        Assert.Null(webinar.Longitude);
        Assert.True(webinar.OnlineOnly);
        Assert.All(events.Values.Where(e => e != webinar), e => Assert.False(e.OnlineOnly));
    }

    [Theory]
    [InlineData("29e3a7d1", PriceStatus.Pwyc, null, null)]   // event_price_pwyc set
    [InlineData("d52b37a9", PriceStatus.Paid, 5.0, 16.0)]    // adult/child/... amounts
    [InlineData("be3a894c", PriceStatus.Paid, 10.0, 21.0)]   // low/high
    [InlineData("6966caee", PriceStatus.Paid, 30.0, 30.0)]   // single event_price
    [InlineData("60f48903", PriceStatus.Paid, null, null)]   // free_event No, no amount stated
    [InlineData("50c6bf71", PriceStatus.Free, null, null)]   // free_event Yes
    public async Task Maps_prices_without_guessing(string id, PriceStatus status, double? min, double? max)
    {
        var price = (await FetchAsync())[id].Price;
        Assert.Equal((status, (decimal?)min, (decimal?)max), (price.Status, price.Min, price.Max));
    }

    [Fact]
    public void Price_is_unknown_when_the_feed_states_nothing() =>
        Assert.Equal(PriceInfo.Unknown, CityMapping.MapPrice(new CityRow()));

    [Fact]
    public async Task Accessibility_comes_only_from_what_the_organiser_ticked()
    {
        var events = await FetchAsync();

        Assert.Equal(["accessible_event", "accessible_washroom", "accessible_parking"], (string[])events["29e3a7d1"].Attributes["accessibility"]);
        Assert.Empty(CityMapping.MapAccessibility(new CityRow { AccessibleEvent = "No", EventFeatures = ["Public Washrooms", "Paid Parking"] }));
    }

    [Theory]
    [InlineData("Approved", "", EventStatus.Scheduled)]
    [InlineData("Cancelled", "", EventStatus.Cancelled)]
    [InlineData("Approved", "Postponed", EventStatus.Postponed)]
    public void Maps_cancel_and_postpone_markers(string eventStatus, string recordStatus, EventStatus expected) =>
        Assert.Equal(expected, CityMapping.MapStatus(eventStatus, recordStatus));

    [Theory]
    [InlineData("""[{"gps_lat":43.676366,"gps_lng":-79.488301}]""", 43.676366, -79.488301)]
    [InlineData("""[{"gps_lat":43.0,"gps_lng":-79.0},{"gps_lat":44.0,"gps_lng":-80.0}]""", 43.5, -79.5)]
    // Some rows quote the numbers (the Distillery Winter Village, 2026-12-13 feed): 9 of 347 current
    // submissions, all rejected as NoLocation before this was read.
    [InlineData("""[{"gps_lat":"43.6505","gps_lng":"-79.3595"}]""", 43.6505, -79.3595)]
    [InlineData("""[{"gps_lat":" 43.0 ","gps_lng":-79.0},{"gps_lat":"44.0","gps_lng":"-80.0"}]""", 43.5, -79.5)]
    public void Parses_the_gps_string(string gps, double lat, double lng) =>
        Assert.Equal((lat, lng), CityMapping.ParseGps(gps));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("[]")]
    [InlineData("not json")]
    [InlineData("""[{"gps_lat":"","gps_lng":""}]""")]
    [InlineData("""[{"gps_lat":"north","gps_lng":"-79.3"}]""")]
    [InlineData("""[{"gps_lat":"NaN","gps_lng":"-79.3"}]""")]
    [InlineData("""{"gps_lat":43.6,"gps_lng":-79.3}""")]
    public void Unusable_gps_is_null(string? gps) => Assert.Null(CityMapping.ParseGps(gps));

    /// <summary>The 31 categories on future rows of the 2026-11-30 feed, each with its family or an explicit null.</summary>
    [Theory]
    [InlineData("Arts/Exhibits", EventCategory.ArtsExhibitions)]
    [InlineData("Cultural", EventCategory.CommunityCulture)]
    [InlineData("Family/Children", EventCategory.Family)]
    [InlineData("Museum", EventCategory.ArtsExhibitions)]
    [InlineData("Live Performances", EventCategory.StageScreen)]
    [InlineData("Food/Culinary", EventCategory.FoodMarkets)]
    [InlineData("Celebrations", EventCategory.CommunityCulture)]
    [InlineData("Theatre", EventCategory.StageScreen)]
    [InlineData("History", EventCategory.ArtsExhibitions)]
    [InlineData("Artisan", EventCategory.FoodMarkets)]
    [InlineData("Other", null)]
    [InlineData("Tour", null)]
    [InlineData("Music", EventCategory.MusicNightlife)]
    [InlineData("Farmers' Market", EventCategory.FoodMarkets)]
    [InlineData("Comedy", EventCategory.StageScreen)]
    [InlineData("Seminars/Workshops", EventCategory.LearnMake)]
    [InlineData("Environmental", EventCategory.OutdoorsActive)]
    [InlineData("Sports", EventCategory.OutdoorsActive)]
    [InlineData("Film", EventCategory.StageScreen)]
    [InlineData("Street Festival", EventCategory.CommunityCulture)]
    [InlineData("Literary", EventCategory.LearnMake)]
    [InlineData("Talks", EventCategory.LearnMake)]
    [InlineData("Nightlife", EventCategory.MusicNightlife)]
    [InlineData("Public Square", EventCategory.CommunityCulture)]
    [InlineData("Dance", EventCategory.StageScreen)]
    [InlineData("Charity/Cause", EventCategory.CommunityCulture)]
    [InlineData("2SLGBTQ+", EventCategory.CommunityCulture)]
    [InlineData("Consumer Show/Convention", null)]
    [InlineData("Run/Walk", EventCategory.OutdoorsActive)]
    [InlineData("Trivia", EventCategory.CommunityCulture)]
    [InlineData("Virtual/Online Event", null)]
    public void Every_city_category_is_mapped_or_explicitly_null(string value, EventCategory? expected)
    {
        Assert.Contains(CityMapping.CategoryTable, row => row.Value == value && row.Category == expected);
        Assert.Equal(expected, CityMapping.MapCategory([value]));
    }

    [Fact]
    public void Unknown_category_is_null_and_priority_picks_the_specific_family()
    {
        Assert.Null(CityMapping.MapCategory(["Something New"]));
        Assert.Equal(EventCategory.ArtsExhibitions, CityMapping.MapCategory(["Family/Children", "Museum"]));
        Assert.Equal(EventCategory.FoodMarkets, CityMapping.MapCategory(["Arts/Exhibits", "Farmers' Market", "Live Performances"]));
        Assert.Equal(CityMapping.CategoryTable.Count, CityMapping.CategoryTable.Select(r => r.Value).Distinct().Count());
    }
}
