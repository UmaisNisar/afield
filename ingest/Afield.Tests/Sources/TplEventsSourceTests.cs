using System.Text.Json;
using System.Text.Json.Nodes;
using Afield.Domain;
using Afield.Sources.TplEvents;

namespace Afield.Tests.Sources;

public class TplEventsSourceTests
{
    private const string ProgramsId = "c73bbe54-3a48-4ada-8eef-a1a2864021e4";
    private const string BranchesId = "7420a950-e62b-41da-826c-32d31c46e8f8";
    private static readonly DateTimeOffset Now = new(2026, 11, 30, 15, 0, 0, TimeSpan.Zero);

    /// <summary>The 21 recorded programs rows (they carry the datastore <c>_id</c>) as a datastore table.</summary>
    private static FakeDatastore Programs() => FakeDatastore.FromRecords(TplEventsSource.ProgramsPackageId,
        TplEventsSource.ProgramsResourceName, ProgramsId,
        JsonNode.Parse(Fixtures.Read("tpl-programs.json"))!.AsArray().Select(r => r!.AsObject()));

    /// <summary>The live <c>tpl-branch-general-information</c> datastore, recorded 2026-12-01 (112 rows).</summary>
    private static FakeDatastore Branches() => FakeDatastore.FromRecorded(TplEventsSource.BranchesPackageId,
        TplEventsSource.BranchesResourceName, BranchesId, "tpl-branches-datastore.json");

    private static FakeSourceHttp Http(FakeDatastore? programs = null) =>
        new FakeSourceHttp().ServeDatastore(programs ?? Programs()).ServeDatastore(Branches());

    private static async Task<(List<SourceEvent> Events, ListLog Log, FakeSourceHttp Http)> FetchAsync()
    {
        var http = Http();
        var log = new ListLog();
        var events = await Fixtures.CollectAsync(new TplEventsSource(), Fixtures.Context(http, Now, log));
        return (events, log, http);
    }

    private static async Task<int> CountYieldedAsync(FakeSourceHttp http)
    {
        var yielded = 0;
        await foreach (var _ in new TplEventsSource().FetchAsync(Fixtures.Context(http, Now), CancellationToken.None)) yielded++;
        return yielded;
    }

    [Fact]
    public async Task Reads_both_tables_through_datastore_search_and_never_a_download_url()
    {
        var (events, _, http) = await FetchAsync();

        Assert.Equal(10, events.Count);
        Assert.Single(http.Requests, r => r.Url.AbsolutePath.EndsWith("/datastore_search", StringComparison.Ordinal) && r.Url.Query.Contains(ProgramsId, StringComparison.Ordinal) && !r.Url.Query.Contains("limit=1&", StringComparison.Ordinal));
        Assert.Single(http.Requests, r => r.Url.AbsolutePath.EndsWith("/datastore_search", StringComparison.Ordinal) && r.Url.Query.Contains(BranchesId, StringComparison.Ordinal) && !r.Url.Query.Contains("limit=1&", StringComparison.Ordinal));
        Assert.All(http.Requests, r => Assert.StartsWith("/api/3/action/", r.Url.AbsolutePath, StringComparison.Ordinal));
        Assert.DoesNotContain(http.Requests, r => r.Url.ToString().Contains("/download/", StringComparison.Ordinal));
        Assert.Equal(TplEventsSource.RunMarker($"{ProgramsId}@2026-11-26T20:05:03.169022|2026-11-26T20:05:03.468143", Now), http.SetMarkers[TplEventsSource.ProgramsMarker]);
    }

    [Fact]
    public async Task An_unchanged_marker_throws_before_yielding_and_reads_no_rows()
    {
        var programs = Programs();
        var http = Http(programs);
        http.StoredMarkers[TplEventsSource.ProgramsMarker] = TplEventsSource.RunMarker(programs.Marker, Now);

        var yielded = 0;
        await Assert.ThrowsAsync<SourceUnchangedException>(async () => yielded = await CountYieldedAsync(http));
        Assert.Equal(0, yielded);
        Assert.DoesNotContain(http.Requests, r => r.Url.AbsolutePath.EndsWith("/datastore_search", StringComparison.Ordinal));
        Assert.Empty(http.SetMarkers);
    }

    [Fact]
    public async Task A_changed_marker_reads_everything_and_stores_the_new_one()
    {
        var programs = Programs();
        var http = Http(programs);
        http.StoredMarkers[TplEventsSource.ProgramsMarker] = $"{ProgramsId}@2026-11-19T20:05:01.000000";

        Assert.Equal(10, await CountYieldedAsync(http));
        Assert.Equal(TplEventsSource.RunMarker(programs.Marker, Now), http.SetMarkers[TplEventsSource.ProgramsMarker]);
    }

    [Fact]
    public async Task The_same_refresh_stamp_from_last_week_still_reads_everything()
    {
        // Insurance against a portal refresh that doesn't move datastore_cache_last_update.
        var programs = Programs();
        var http = Http(programs);
        http.StoredMarkers[TplEventsSource.ProgramsMarker] = TplEventsSource.RunMarker(programs.Marker, Now.AddDays(-7));

        Assert.Equal(10, await CountYieldedAsync(http));
        Assert.Equal(TplEventsSource.RunMarker(programs.Marker, Now), http.SetMarkers[TplEventsSource.ProgramsMarker]);
    }

    [Fact]
    public async Task A_refresh_during_the_read_fails_the_run_and_stores_no_marker()
    {
        var programs = Programs();
        programs.LastUpdateAfterRead = "2026-12-01T20:05:03.000000";
        var http = Http(programs);

        var e = await Assert.ThrowsAsync<InvalidDataException>(() => CountYieldedAsync(http));
        Assert.Contains("refreshed during the read", e.Message, StringComparison.Ordinal);
        Assert.Empty(http.SetMarkers);
    }

    [Fact]
    public async Task A_short_programs_read_fails_the_run_instead_of_yielding_a_partial_list()
    {
        var programs = Programs();
        programs.PageFilter = (_, rows) => rows.Skip(1).ToList();
        var http = Http(programs);

        await Assert.ThrowsAsync<InvalidDataException>(() => CountYieldedAsync(http));
        Assert.Empty(http.SetMarkers);
    }

    [Fact]
    public async Task Datastore_text_values_map_exactly_as_the_json_file_did()
    {
        var programs = Programs();
        var rows = (await Afield.Sources.Common.CkanDatastore.ReadAllAsync(new FakeSourceHttp().ServeDatastore(programs),
                await Afield.Sources.Common.CkanDatastore.ResolveAsync(new FakeSourceHttp().ServeDatastore(programs),
                    TplEventsSource.ProgramsPackageId, TplEventsSource.ProgramsResourceName, default),
                TplEventsSource.ProgramFields, default))
            .Select(r => r.Deserialize<TplRow>(Afield.Sources.Common.Json.Exact)!).ToList();
        var fromFile = JsonSerializer.Deserialize<List<TplRow>>(Fixtures.Read("tpl-programs.json"), Afield.Sources.Common.Json.Exact)!;

        Assert.Equal(fromFile.Select(r => (r.EventId, r.StartTime, r.EndTime, r.LocationName, r.IsRecurring)),
            rows.Select(r => (r.EventId, r.StartTime, r.EndTime, r.LocationName, r.IsRecurring)));
        Assert.Equal(new DateTime(2026, 11, 28, 14, 0, 0), TplMapping.ParseLocal(rows[0].StartTime));
        Assert.Contains(rows, r => r.LocationName == "None");
    }

    [Theory]
    [InlineData("Adults (18+)", true)]
    [InlineData("Older Adults", true)]
    [InlineData("Younger Adults (18-24)", true)]
    [InlineData("Teens (13-17)", true)]
    [InlineData("School Age Children (6-12), Teens (13-17)", true)]
    [InlineData("All Ages", true)]
    [InlineData("Families", true)]
    [InlineData("Preschool Children (0-5)", false)]
    [InlineData("School Age Children (6-12)", false)]
    [InlineData("Preschool Children (0-5), School Age Children (6-12)", false)]
    [InlineData("", false)]
    public void Audience_filter_drops_children_only_programs(string audiences, bool kept) =>
        Assert.Equal(kept, TplMapping.PassesAudience(audiences));

    [Fact]
    public async Task Children_only_rows_are_not_yielded()
    {
        var (events, log, _) = await FetchAsync();

        Assert.DoesNotContain(events, e => e.Title.StartsWith("EarlyON", StringComparison.Ordinal) || e.Title == "Snap Circuits");
        Assert.Contains(events, e => e.Title == "Intro to D&D for Teens");
        Assert.Contains(events, e => e.Title == "Tech Help"); // Older Adults only
        Assert.Contains(log.Lines, l => l.Contains("14 passed the audience filter", StringComparison.Ordinal));
    }

    [Fact]
    public void Every_real_branch_name_in_the_feed_joins_to_the_branch_file()
    {
        using var recorded = JsonDocument.Parse(Fixtures.Read("tpl-branches-datastore.json"));
        var branches = TplEventsSource.ParseBranches(recorded.RootElement.GetProperty("result").GetProperty("records").EnumerateArray());
        var names = JsonSerializer.Deserialize<List<string>>(Fixtures.Read("tpl-location-names.json"))!;

        Assert.Equal(109, names.Count); // every LocationName in the 2026-11-26 feed
        var unmatched = names.Where(TplMapping.HasLocation).Where(n => !branches.ContainsKey(TplMapping.BranchKey(n))).ToList();
        Assert.Empty(unmatched);
        Assert.All(names.Where(TplMapping.HasLocation), n => Assert.NotNull(branches[TplMapping.BranchKey(n)].Latitude));
    }

    [Theory]
    [InlineData("Dufferin/St.Clair", "Dufferin/St. Clair")]
    [InlineData("Cedarbrae - Closed", "Cedarbrae")]
    [InlineData("Daniel G. Hill", "Daniel G. Hill (formely Jane/Dundas)")]
    [InlineData("Ethennonnhawahstihnen'", "Ethennonnhawahstihnen' (formely Bayview) ")]
    public void Branch_key_normalises_both_spellings_alike(string feedName, string branchFileName) =>
        Assert.Equal(TplMapping.BranchKey(branchFileName), TplMapping.BranchKey(feedName));

    [Fact]
    public async Task Joined_events_get_branch_coordinates_and_address()
    {
        var (events, log, _) = await FetchAsync();

        var chess = Assert.Single(events, e => e.Title == "Chess Club");
        Assert.Equal("Runnymede Library", chess.VenueName);
        Assert.Equal("2178 Bloor Street West, Toronto, ON, M6S 1M8", chess.Address);
        Assert.Equal((43.65188, -79.47388), (chess.Latitude!.Value, chess.Longitude!.Value));
        Assert.Contains(events, e => e.VenueName == "Dufferin/St.Clair Library" && e.Latitude is not null);
        Assert.DoesNotContain(log.Lines, l => l.StartsWith("WARN", StringComparison.Ordinal));
    }

    [Fact]
    public void Unmatched_branch_names_are_counted()
    {
        var rows = new List<TplRow> { Row("1", "Talk", "Nowhere Branch", "Adults (18+)", recurring: false) };
        var events = TplEventsSource.Build(rows, new Dictionary<string, TplBranch>(), new FixedClock(Now), out var stats);

        Assert.Null(Assert.Single(events).Latitude);
        Assert.Equal(["Nowhere Branch"], stats.UnmatchedBranches);
    }

    [Fact]
    public async Task Recurring_rows_group_by_title_and_branch_capped_at_60_days()
    {
        var (events, _, _) = await FetchAsync();

        var chess = Assert.Single(events, e => e.Title == "Chess Club");
        // 28 Nov is past and 6 Feb 2027 is beyond 60 days; 5, 12, 19 Dec at 14:00 EST remain.
        Assert.Equal([5, 12, 19], chess.Occurrences.Select(o => o.StartsAt.Day));
        Assert.All(chess.Occurrences, o => Assert.Equal(19, o.StartsAt.Hour));
        Assert.Equal(TplEventsSource.SeriesId("chess club", "runnymede"), chess.SourceEventId);
        Assert.Equal("https://tpl.bibliocommons.com/events/69304fca51da852800c49e65", chess.SourceUrl); // 5 Dec
        Assert.Equal(EventCategory.CommunityCulture, chess.Category);
        Assert.Equal(["Games & Sports"], chess.Subcategories);
        Assert.Equal(["English"], (string[])chess.Attributes["language"]);
        Assert.Equal(["English", "French"], TplMapping.Split("English, French"));
    }

    [Fact]
    public void Series_id_is_stable_and_differs_by_branch()
    {
        Assert.Equal(TplEventsSource.SeriesId("chess club", "runnymede"), TplEventsSource.SeriesId("chess club", "runnymede"));
        Assert.NotEqual(TplEventsSource.SeriesId("chess club", "runnymede"), TplEventsSource.SeriesId("chess club", "parkdale"));
        Assert.StartsWith("series-", TplEventsSource.SeriesId("a", "b"), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Single_rows_keep_their_event_id_and_closed_duplicates_collapse()
    {
        var (events, _, _) = await FetchAsync();

        var talk = Assert.Single(events, e => e.Title.StartsWith("Art of Darkness", StringComparison.Ordinal));
        Assert.Equal("6a85b6ff4c610f0038954f12", talk.SourceEventId);
        Assert.Equal("https://tpl.bibliocommons.com/events/6a85b6ff4c610f0038954f12", talk.SourceUrl);
        Assert.Equal(new DateTimeOffset(2026, 12, 5, 0, 0, 0, TimeSpan.Zero), talk.Occurrences.Single().StartsAt);

        var austen = Assert.Single(events, e => e.Title == "Austen & Company Book Club");
        Assert.Equal("Cedarbrae Library", austen.VenueName);
        Assert.Equal("Toronto Reference Library", TplMapping.VenueName(" Toronto Reference Library "));
        Assert.Single(austen.Occurrences);
        Assert.Equal(10, events.Count);
    }

    [Fact]
    public async Task No_price_image_or_venue_is_invented()
    {
        var (events, _, _) = await FetchAsync();

        Assert.All(events, e => Assert.Equal(PriceInfo.Unknown, e.Price));
        Assert.All(events, e => Assert.Null(e.ImageUrl));
        var online = Assert.Single(events, e => e.Title == "Mystery Book Club"); // LocationName "None"
        Assert.Null(online.VenueName);
        Assert.Null(online.Latitude);
    }

    [Theory]
    [InlineData("ACTIVE", EventStatus.Scheduled)]
    [InlineData("UPCOMING", EventStatus.Scheduled)]
    [InlineData("ENDED", EventStatus.Scheduled)]
    [InlineData("CANCELLED", EventStatus.Cancelled)]
    [InlineData("POSTPONED", EventStatus.Postponed)]
    public void Maps_status(string status, EventStatus expected) => Assert.Equal(expected, TplMapping.MapStatus(status));

    /// <summary>All 29 EventTypes values in the 2026-11-26 feed.</summary>
    [Theory]
    [InlineData("Crafts & Hobbies", EventCategory.LearnMake)]
    [InlineData("Culture", EventCategory.CommunityCulture)]
    [InlineData("Arts & Entertainment", EventCategory.CommunityCulture)]
    [InlineData("Reading Programs & Storytimes", EventCategory.Family)]
    [InlineData("Science & Engineering", EventCategory.LearnMake)]
    [InlineData("Coding & Robotics", EventCategory.LearnMake)]
    [InlineData("Games & Sports", EventCategory.CommunityCulture)]
    [InlineData("Personal Development", EventCategory.LearnMake)]
    [InlineData("Book Clubs", EventCategory.LearnMake)]
    [InlineData("Book Clubs & Writers Groups", EventCategory.LearnMake)]
    [InlineData("Civic & Community Engagement", EventCategory.CommunityCulture)]
    [InlineData("Computer Basics & Office Software", EventCategory.LearnMake)]
    [InlineData("Personal Finance", EventCategory.LearnMake)]
    [InlineData("Conversation Circles", EventCategory.LearnMake)]
    [InlineData("Writing Groups", EventCategory.LearnMake)]
    [InlineData("Health & Wellness", EventCategory.LearnMake)]
    [InlineData("Audio & Visual", EventCategory.LearnMake)]
    [InlineData("3D Printing", EventCategory.LearnMake)]
    [InlineData("Artificial Intelligence", EventCategory.LearnMake)]
    [InlineData("Author Talks & Lectures", EventCategory.LearnMake)]
    [InlineData("Nature & the Environment", EventCategory.LearnMake)]
    [InlineData("Exhibits", EventCategory.ArtsExhibitions)]
    [InlineData("Career & Job Search", EventCategory.LearnMake)]
    [InlineData("Language Learning", EventCategory.LearnMake)]
    [InlineData("Small Business & Entrepreneurship", EventCategory.LearnMake)]
    [InlineData("Fabrication Studio​", EventCategory.LearnMake)]
    [InlineData("Library Visits & Tours", EventCategory.LearnMake)]
    [InlineData("History & Genealogy", EventCategory.LearnMake)]
    [InlineData("Digital Safety", EventCategory.LearnMake)]
    public void Every_event_type_is_mapped(string type, EventCategory expected) =>
        Assert.Equal(expected, TplMapping.MapCategory(TplMapping.Split(type)));

    [Fact]
    public void Specific_types_win_over_the_loose_culture_tags() =>
        Assert.Equal(EventCategory.LearnMake, TplMapping.MapCategory(TplMapping.Split("Culture, Arts & Entertainment, Book Clubs")));

    private static TplRow Row(string id, string title, string location, string audiences, bool recurring) => new()
    {
        EventId = id,
        Title = title,
        StartTime = "2026-12-10T18:00:00",
        EndTime = "2026-12-10T19:00:00",
        LocationName = location,
        Audiences = audiences,
        EventTypes = "Culture",
        IsRecurring = recurring ? "True" : "False",
        Status = "ACTIVE",
    };
}
