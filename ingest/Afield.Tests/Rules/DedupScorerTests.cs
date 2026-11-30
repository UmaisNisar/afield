using Afield.Ingest.Rules;
using static Afield.Tests.Rules.RuleBuilders;

namespace Afield.Tests.Rules;

public class TrigramTests
{
    /// <summary>
    /// Expected values come from <c>SELECT similarity(a, b)</c> on the local Postgres 18.7 with
    /// pg_trgm 1.6 (2026-11-30). Postgres returns float4, hence the 1e-6 tolerance.
    /// </summary>
    [Theory]
    [InlineData("massey hall", "massey hall", 1.0)]
    [InlineData("jazz night", "jazz nights", 0.7692308)]
    [InlineData("raptors vs celtics", "raptors vs knicks", 0.42307693)]
    [InlineData("word", "two words", 0.36363637)]
    [InlineData("ago first thursdays", "first thursdays ago", 1.0)]
    [InlineData("hamlet", "macbeth", 0.0)]
    [InlineData("a", "ab", 0.25)]
    [InlineData("", "abc", 0.0)]
    [InlineData("Nuit Blanche 2026!", "nuit-blanche", 0.7222222)]
    [InlineData("r and b brunch", "rb brunch", 0.5)]
    [InlineData("12345", "1234", 0.5714286)]
    [InlineData("tso holiday pops", "toronto symphony orchestra holiday pops", 0.3255814)]
    [InlineData("...", "...", 0.0)]
    public void Matches_pg_trgm(string a, string b, double expected)
    {
        Assert.Equal(expected, Trigram.Similarity(a, b), 1e-6);
        Assert.Equal(expected, Trigram.Similarity(b, a), 1e-6);
    }

    [Fact]
    public void Trigrams_match_pg_show_trgm() =>
        // SELECT show_trgm('Nuit Blanche 2026!')
        Assert.Equal(
            ["  2", "  b", "  n", " 20", " bl", " nu", "026", "202", "26 ", "anc", "bla", "che", "he ", "it ", "lan", "nch", "nui", "uit"],
            Dedup.Trigrams("Nuit Blanche 2026!").Order(StringComparer.Ordinal));
}

public class GeoTests
{
    [Fact]
    public void Distance_is_zero_for_the_same_point() => Assert.Equal(0, Geo.DistanceMetres(43.65, -79.38, 43.65, -79.38));

    [Fact]
    public void Massey_hall_to_roy_thomson_hall_matches_postgis() =>
        // SELECT ST_Distance(ST_MakePoint(-79.37929,43.65406)::geography, ST_MakePoint(-79.38634,43.64660)::geography, false)
        Assert.Equal(1004.90591971, Geo.DistanceMetres(MasseyLat, MasseyLng, 43.64660, -79.38634), 0.01);

    [Fact]
    public void One_degree_of_latitude_matches_postgis() =>
        Assert.Equal(111_195.07973463, Geo.DistanceMetres(43, -79, 44, -79), 0.01);
}

public class DedupScorerTests
{
    private static readonly DateTimeOffset T = Now.AddDays(5);

    [Fact]
    public void Identical_listings_merge_with_full_features()
    {
        var a = Side("Herbie Hancock", T, ticket: "https://www.ticketmaster.ca/event/1?utm_source=a", description: "Jazz legend.");
        var b = Side("Herbie Hancock Tickets", T, sourceId: 2, id: "b", ticket: "https://ticketmaster.ca/event/1/", description: "Jazz legend.");
        var r = DedupScorer.Score(a, b);
        Assert.Equal(new DedupFeatures(1, 1, 1, 1, 1), r.Features);
        Assert.Equal(1.000m, r.Score);
        Assert.Equal(DedupDecision.Merge, r.Decision);
        Assert.Null(r.Veto);
    }

    [Theory]
    [InlineData(0, 1.0)]
    [InlineData(15, 1.0)]
    [InlineData(97.5, 0.5)]
    [InlineData(180, 0.0)]
    [InlineData(600, 0.0)]
    public void Time_feature_is_linear_from_15_min_to_3_h(double minutes, double expected) =>
        Assert.Equal(expected, Dedup.TimeCloseness(minutes), 1e-9);

    [Fact]
    public void Venue_feature_is_1_same_id_half_within_50_m_else_0()
    {
        var a = Side("x", T, venueId: 7);
        Assert.Equal(1, DedupScorer.Score(a, Side("x", T, venueId: 7, lat: North(MasseyLat, 400), id: "b", sourceId: 2)).Features.Venue);
        Assert.Equal(0.5, DedupScorer.Score(a, Side("x", T, venueId: 8, lat: North(MasseyLat, 40), id: "b", sourceId: 2)).Features.Venue);
        Assert.Equal(0.5, DedupScorer.Score(a, Side("x", T, venueId: null, lat: North(MasseyLat, 40), id: "b", sourceId: 2)).Features.Venue);
        Assert.Equal(0, DedupScorer.Score(a, Side("x", T, venueId: null, lat: North(MasseyLat, 60), id: "b", sourceId: 2)).Features.Venue);
        Assert.Equal(0.5, DedupScorer.Score(Side("x", T, venueId: null), Side("x", T, venueId: null, id: "b", sourceId: 2)).Features.Venue);
    }

    [Fact]
    public void Description_feature_is_jaccard_on_the_first_300_chars()
    {
        // {jazz, at} shared out of {jazz, at, the, rex, night}.
        Assert.Equal(0.4, TextRules.DescriptionJaccard("Jazz at the Rex", "jazz at NIGHT!"), 1e-9);
    }

    [Fact]
    public void Description_feature_edge_cases()
    {
        Assert.Equal(0, TextRules.DescriptionJaccard(null, "x"));
        Assert.Equal(0, TextRules.DescriptionJaccard("x", "   "));
        Assert.Equal(0, TextRules.DescriptionJaccard("!!!", "???"));
        var tail = new string('x', 300);
        Assert.Equal(1, TextRules.DescriptionJaccard(tail + " alpha", tail + " beta"));   // only the first 300 chars count
    }

    [Fact]
    public void Score_is_the_weighted_sum_rounded_to_3_decimals()
    {
        // Title 0.7692308 (pg value), same venue, 30 min apart (0.909…), no ticket, no description.
        var r = DedupScorer.Score(Side("jazz night", T), Side("jazz nights", T.AddMinutes(30), sourceId: 2, id: "b"));
        // 0.45 × 0.7692308 + 0.20 + 0.20 × 150/165 = 0.346154 + 0.2 + 0.181818 = 0.727972
        Assert.Equal(0.728m, r.Score);
        Assert.Equal(DedupDecision.PossibleDuplicate, r.Decision);
    }

    [Theory]
    [InlineData("0.820", "Merge")]
    [InlineData("0.819", "PossibleDuplicate")]
    [InlineData("0.620", "PossibleDuplicate")]
    [InlineData("0.619", "Distinct")]
    public void Thresholds_are_inclusive(string score, string expected) =>
        Assert.Equal(Enum.Parse<DedupDecision>(expected), Dedup.Decide(decimal.Parse(score, System.Globalization.CultureInfo.InvariantCulture)));

    [Fact]
    public void A_title_mismatch_cannot_merge_on_place_and_time_alone()
    {
        // Title 0 with full venue/time/ticket/description = 0.55: distinct.
        var r = DedupScorer.Score(Side("hamlet", T, ticket: "https://t.ca/1", description: "same"),
                                  Side("macbeth", T, sourceId: 2, id: "b", ticket: "https://t.ca/1", description: "same"));
        Assert.Equal((0.550m, DedupDecision.Distinct), (r.Score, r.Decision));
    }

    [Fact]
    public void Veto_same_source_different_ids()
    {
        var r = DedupScorer.Score(Side("Nutcracker", T, sourceId: 2, id: "x1"), Side("Nutcracker", T, sourceId: 2, id: "x2"));
        Assert.Equal(DedupDecision.Distinct, r.Decision);
        Assert.Equal(Dedup.VetoSameSource, r.Veto);
        Assert.True(r.Score >= 0.82m, "the score is still reported");
    }

    [Fact]
    public void Same_source_same_id_is_not_vetoed() =>
        Assert.Equal(DedupDecision.Merge, DedupScorer.Score(Side("Nutcracker", T, id: "x"), Side("Nutcracker", T, id: "x")).Decision);

    [Theory]
    [InlineData(90, null)]
    [InlineData(91, Dedup.VetoSameVenueTimeGap)]
    [InlineData(150, Dedup.VetoSameVenueTimeGap)]
    public void Veto_same_venue_more_than_90_min_apart(int minutes, string? veto)
    {
        var r = DedupScorer.Score(Side("Mike Downes Quartet", T), Side("Mike Downes Quartet", T.AddMinutes(minutes), sourceId: 2, id: "b"));
        Assert.Equal(veto, r.Veto);
        Assert.NotEqual(DedupDecision.Merge, r.Decision);
    }

    [Fact]
    public void Time_gap_veto_applies_within_50_m_without_venue_ids()
    {
        var r = DedupScorer.Score(Side("Late Show", T, venueId: null),
                                  Side("Late Show", T.AddMinutes(120), venueId: null, lat: North(MasseyLat, 30), sourceId: 2, id: "b"));
        Assert.Equal(Dedup.VetoSameVenueTimeGap, r.Veto);
    }
}
