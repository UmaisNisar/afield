using Afield.Domain;
using Afield.Ingest.Rules;
using static Afield.Tests.Rules.RuleBuilders;

namespace Afield.Tests.Rules;

public class QualityScorerTests
{
    private static readonly string LongText = new('x', 140);

    private static NormalisedEvent Complete() => Normalised(
        Source("Herbie Hancock", Now.AddDays(2), Now.AddDays(2).AddHours(2), description: LongText) with
        {
            Category = EventCategory.MusicNightlife,
            Price = new PriceInfo(PriceStatus.Paid, 50m, 120m),
        });

    private static QualityInput Input(NormalisedEvent e, decimal reliability = 0.8m, bool hasVenue = true,
        int intervals = 0, bool imageOk = true, bool possibleDuplicate = false) =>
        new(reliability, e, hasVenue, intervals, imageOk, possibleDuplicate);

    [Fact]
    public void A_complete_fresh_event_scores_by_the_formula()
    {
        var r = QualityScorer.Score(Input(Complete()));
        // 0.8 × 0.25 + 1 × 0.35 + 1 × 0.15 + 1 × 0.15 + 1 × 0.10 = 0.95
        Assert.Equal(0.950m, r.Score);
        Assert.Equal(["completeness", "content", "freshness", "image", "penalties", "reliability"], r.Components.Keys.Order());
        Assert.Equal(1m, r.Components["completeness"]);
        Assert.Equal(0m, r.Components["penalties"]);
    }

    [Fact]
    public void A_bare_event_scores_low()
    {
        // No end, no venue, unknown price, no description, inferred category; generic title in caps; stale.
        var bare = Normalised(Source("TICKETS", venue: null));
        var r = QualityScorer.Score(Input(bare, reliability: 0.5m, hasVenue: false, intervals: 3, imageOk: false, possibleDuplicate: true));
        // 0.5 × 0.25 + 0 + 0 + content max(0, 1 − 0.5 − 0.3 − 0.3) = 0 → 0.125 − 0.1 = 0.025
        Assert.Equal(0.025m, r.Score);
        Assert.Equal(0m, r.Components["content"]);
        Assert.Equal(0m, r.Components["completeness"]);
        Assert.Equal(0.1m, r.Components["penalties"]);
    }

    [Theory]
    [InlineData(0, "1")]
    [InlineData(1, "0.667")]
    [InlineData(2, "0.333")]
    [InlineData(3, "0")]
    [InlineData(10, "0")]
    public void Freshness_decays_over_3_intervals(int intervals, string expected) =>
        Assert.Equal(decimal.Parse(expected, System.Globalization.CultureInfo.InvariantCulture),
            QualityScorer.Score(Input(Complete(), intervals: intervals)).Components["freshness"]);

    [Fact]
    public void Completeness_counts_each_of_five_signals()
    {
        var e = Complete();
        Assert.Equal(0.8m, QualityScorer.Score(Input(e, hasVenue: false)).Components["completeness"]);
        Assert.Equal(0.8m, QualityScorer.Score(Input(e with { CategoryConfident = false })).Components["completeness"]);
        Assert.Equal(0.8m, QualityScorer.Score(Input(e with { Price = PriceInfo.Unknown })).Components["completeness"]);
        Assert.Equal(0.8m, QualityScorer.Score(Input(e with { Description = new string('x', 139) })).Components["completeness"]);
        Assert.Equal(0.8m, QualityScorer.Score(Input(e with { Occurrences = [new Occurrence(Now.AddDays(2))] })).Components["completeness"]);
    }

    [Theory]
    [InlineData("Herbie Hancock", "1")]
    [InlineData("Event", "0.5")]
    [InlineData("untitled", "0.5")]
    [InlineData("DJ", "0.5")]                   // fewer than 3 letters
    [InlineData("HERBIE HANCOCK", "0.7")]       // source title in caps (the clean title is not)
    public void Content_signal(string sourceTitle, string expected)
    {
        var e = Complete() with { Title = Normalisation.CleanTitle(sourceTitle, null) };
        e = e with { Source = e.Source with { Title = sourceTitle } };
        Assert.Equal(decimal.Parse(expected, System.Globalization.CultureInfo.InvariantCulture), QualityScorer.Score(Input(e)).Components["content"]);
    }

    [Fact]
    public void Missing_description_costs_content_and_completeness()
    {
        var r = QualityScorer.Score(Input(Complete() with { Description = null }));
        Assert.Equal(0.7m, r.Components["content"]);
        Assert.Equal(0.8m, r.Components["completeness"]);
    }

    [Fact]
    public void Score_is_clamped_and_rounded()
    {
        var r = QualityScorer.Score(Input(Complete(), reliability: 1m / 3m, intervals: 1));
        // 0.0833… + 0.35 + 0.1 + 0.15 + 0.1 = 0.78333…
        Assert.Equal(0.783m, r.Score);
        Assert.Equal(1.000m, QualityScorer.Score(Input(Complete(), reliability: 5m)).Score);
    }

    [Theory]
    [InlineData(EventKind.Single, 1, "0.9")]
    [InlineData(EventKind.Run, 1, "0.6")]
    [InlineData(EventKind.Series, 2, "0.7")]
    [InlineData(EventKind.Series, 8, "0.4")]      // weekly for two months
    [InlineData(EventKind.Series, 14, "0.1")]
    [InlineData(EventKind.Series, 60, "0.1")]     // daily: floored at 0.1
    [InlineData(EventKind.Series, -3, "0.8")]
    public void Uniqueness(EventKind kind, int count, string expected) =>
        Assert.Equal(Dec(expected), Quality.Uniqueness(kind, count));

    /// <summary>Occurrences at noon in Toronto (17:00 UTC in winter) on the given days after <see cref="RuleBuilders.Now"/>.</summary>
    private static Occurrence[] OnDays(IEnumerable<int> days) =>
        [.. days.Select(d => new Occurrence(Now.AddDays(d), Now.AddDays(d).AddHours(8)))];

    [Theory]
    [InlineData(50, 1, "0.6")]   // daily for 50 days (Distillery Winter Village): a continuous run
    [InlineData(7, 1, "0.6")]    // daily for exactly a week: the shortest continuous run
    [InlineData(8, 7, "0.4")]    // weekly for 8 weeks: unchanged decay
    [InlineData(5, 1, "0.55")]   // daily for 5 days: span < 7, unchanged decay
    public void A_series_on_nearly_every_day_of_a_week_or_more_scores_as_a_run(int count, int everyDays, string expected) =>
        Assert.Equal(Dec(expected), QualityScorer.Uniqueness(EventKind.Series, OnDays(Enumerable.Range(0, count).Select(i => i * everyDays))));

    [Theory]
    [InlineData(3, "0.6")]   // 17 of 20 days = 85 %: a run
    [InlineData(4, "0.1")]   // 16 of 20 days = 80 %: decay (16 occurrences, floored)
    public void The_continuous_run_share_is_85_percent_of_the_span(int missingDays, string expected) =>
        Assert.Equal(Dec(expected), QualityScorer.Uniqueness(EventKind.Series, OnDays(Enumerable.Range(0, 20).Where(d => d == 0 || d > missingDays))));

    [Fact]
    public void Continuous_run_days_are_toronto_dates_and_other_kinds_are_unchanged()
    {
        // Every Toronto day for a week, alternating 20:00 (01:00 UTC the next day) and 10:00 (15:00 UTC): 7 of 7
        // Toronto dates, but only 4 of 7 UTC dates.
        var occurrences = Enumerable.Range(0, 7)
            .Select(d => new Occurrence(Now.AddDays(d).AddHours(d % 2 == 0 ? 8 : -2))).ToArray();
        Assert.True(Quality.IsContinuousRun(occurrences));
        Assert.False(Quality.IsContinuousRun([]));
        Assert.Equal(0.9m, QualityScorer.Uniqueness(EventKind.Single, OnDays([0])));
        Assert.Equal(0.6m, QualityScorer.Uniqueness(EventKind.Run, OnDays([0])));
    }

    private static decimal Dec(string s) => decimal.Parse(s, System.Globalization.CultureInfo.InvariantCulture);
}

public class CanonicalMergerTests
{
    private static readonly DateTimeOffset Start = Now.AddDays(6);

    private static SourceContribution Contribution(SourceEvent e, decimal reliability, bool ticketing = false, int seenHoursAgo = 0) =>
        new(Normaliser.Normalise(e), reliability, ticketing, Now.AddHours(-seenHoursAgo));

    [Fact]
    public void Throws_on_no_contributions() => Assert.Throws<ArgumentException>(() => CanonicalMerger.Merge([]));

    [Fact]
    public void One_contribution_comes_back_unchanged()
    {
        var c = Contribution(Source(description: "Hello"), 0.8m);
        Assert.Equivalent(c.Event, CanonicalMerger.Merge([c]), strict: true);
    }

    [Fact]
    public void Each_field_comes_from_the_most_reliable_source_that_has_it()
    {
        var venueCal = Source("Herbie Hancock", Start) with
        {
            SourceEventId = "venue-1",
            Attributes = new Dictionary<string, object> { ["age"] = "all ages" },
        };
        var city = Source("HERBIE HANCOCK AT MASSEY HALL", Start, description: "City description.") with
        {
            SourceEventId = "city-1",
            Category = EventCategory.MusicNightlife,
            Address = "178 Victoria St",
            TicketUrl = "https://masseyhall.com/buy/1",
            Attributes = new Dictionary<string, object> { ["age"] = "19+", ["accessibility"] = new[] { "step_free" } },
        };
        var tm = Source("Herbie Hancock", Start.AddMinutes(30)) with
        {
            SourceEventId = "tm-1",
            Price = new PriceInfo(PriceStatus.Paid, 59m, 150m),
            TicketUrl = "https://www.ticketmaster.ca/event/ABC",
            ImageUrl = "https://s1.ticketm.net/x.jpg",
            Status = EventStatus.SoldOut,
        };

        var m = CanonicalMerger.Merge([Contribution(tm, 0.6m, ticketing: true), Contribution(city, 0.8m), Contribution(venueCal, 0.9m)]);

        Assert.Equal("venue-1", m.Source.SourceEventId);
        Assert.Equal("Herbie Hancock", m.Title);
        Assert.Equal("City description.", m.Description);
        Assert.Equal((EventCategory.MusicNightlife, true), (m.Category, m.CategoryConfident));   // confident beats inferred
        Assert.Equal("178 Victoria St", m.Address);
        Assert.Equal(new PriceInfo(PriceStatus.Paid, 59m, 150m), m.Price);
        Assert.Equal("https://www.ticketmaster.ca/event/ABC", m.TicketUrl);                    // ticketing source wins
        Assert.Equal("ticketmaster.ca/event/ABC", m.TicketUrlMatch);
        Assert.Equal("https://s1.ticketm.net/x.jpg", m.ImageUrl);
        Assert.Equal("all ages", m.Attributes["age"].Value);                                   // per key, most reliable
        Assert.Equal("source", m.Attributes["accessibility"].Provenance);
        Assert.Equal([Start], m.Occurrences.Select(o => o.StartsAt));     // 30 min apart = one slot, the reliable source's
        Assert.Equal(EventStatus.SoldOut, m.Status);                     // a source's sold out survives a scheduled listing
    }

    [Fact]
    public void Ticket_url_falls_back_to_any_source_when_no_ticketing_source_has_one()
    {
        var a = Source() with { SourceEventId = "a", TicketUrl = "https://venue.ca/t" };
        var b = Source() with { SourceEventId = "b" };
        Assert.Equal("https://venue.ca/t", CanonicalMerger.Merge([Contribution(b, 0.9m), Contribution(a, 0.5m), Contribution(b, 0.4m, ticketing: true)]).TicketUrl);
    }

    [Fact]
    public void Ties_go_to_the_most_recently_seen()
    {
        var older = Source(description: "Old text") with { SourceEventId = "a" };
        var newer = Source(description: "New text") with { SourceEventId = "b" };
        var m = CanonicalMerger.Merge([Contribution(older, 0.7m, seenHoursAgo: 12), Contribution(newer, 0.7m, seenHoursAgo: 1)]);
        Assert.Equal("New text", m.Description);
    }

    [Theory]
    [InlineData(EventStatus.Cancelled)]
    [InlineData(EventStatus.Postponed)]
    [InlineData(EventStatus.MovedOnline)]
    [InlineData(EventStatus.SoldOut)]
    public void Any_non_scheduled_status_from_any_source_wins(EventStatus status)
    {
        var reliable = Source() with { SourceEventId = "a" };
        var other = Source() with { SourceEventId = "b", Status = status };
        Assert.Equal(status, CanonicalMerger.Merge([Contribution(reliable, 0.9m), Contribution(other, 0.2m)]).Status);
    }

    [Fact]
    public void Cancelled_beats_postponed()
    {
        var p = Source() with { SourceEventId = "a", Status = EventStatus.Postponed };
        var c = Source() with { SourceEventId = "b", Status = EventStatus.Cancelled };
        Assert.Equal(EventStatus.Cancelled, CanonicalMerger.Merge([Contribution(p, 0.9m), Contribution(c, 0.2m)]).Status);
    }

    [Fact]
    public void Less_reliable_occurrences_far_from_kept_ones_are_added()
    {
        var reliable = Source() with { SourceEventId = "a", Occurrences = [new Occurrence(Start), new Occurrence(Start.AddDays(7))] };
        var other = Source() with
        {
            SourceEventId = "b",
            Occurrences = [new Occurrence(Start.AddMinutes(-45)), new Occurrence(Start.AddDays(3)), new Occurrence(Start.AddDays(3))],
        };
        var m = CanonicalMerger.Merge([Contribution(reliable, 0.9m), Contribution(other, 0.2m)]);
        Assert.Equal([Start, Start.AddDays(3), Start.AddDays(7)], m.Occurrences.Select(o => o.StartsAt));
    }
}
