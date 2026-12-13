using Afield.Domain;

namespace Afield.Tests;

public class OccurrenceTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 5, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Accepts_utc_times_with_end_at_or_after_start()
    {
        Assert.Equal(Start, new Occurrence(Start, Start).EndsAt);
        Assert.Null(new Occurrence(Start).EndsAt);
        Assert.Equal(Start.AddHours(2), new Occurrence(Start, Start.AddHours(2)).EndsAt);
    }

    [Fact]
    public void Rejects_end_before_start()
    {
        var e = Assert.Throws<ArgumentException>(() => new Occurrence(Start, Start.AddMinutes(-1)));
        Assert.Equal("endsAt", e.ParamName);
    }

    [Fact]
    public void Rejects_non_utc_start_and_end()
    {
        var toronto = TimeSpan.FromHours(-5);
        Assert.Equal("startsAt", Assert.Throws<ArgumentException>(() => new Occurrence(Start.ToOffset(toronto))).ParamName);
        Assert.Equal("endsAt", Assert.Throws<ArgumentException>(() => new Occurrence(Start, Start.AddHours(1).ToOffset(toronto))).ParamName);
    }
}

public class PriceInfoTests
{
    [Fact]
    public void Unknown_has_no_amounts() =>
        Assert.Equal((PriceStatus.Unknown, (decimal?)null, (decimal?)null, "CAD"),
            (PriceInfo.Unknown.Status, PriceInfo.Unknown.Min, PriceInfo.Unknown.Max, PriceInfo.Unknown.Currency));

    [Fact]
    public void Accepts_a_valid_range() => Assert.Equal(45m, new PriceInfo(PriceStatus.Paid, 20m, 45m).Max);

    [Fact]
    public void Rejects_max_below_min() => Assert.Throws<ArgumentException>(() => new PriceInfo(PriceStatus.Paid, 50m, 10m));

    [Fact]
    public void Rejects_negative_amounts() => Assert.Throws<ArgumentOutOfRangeException>(() => new PriceInfo(PriceStatus.Paid, -1m));

    [Theory]
    [InlineData("cad")]
    [InlineData("CA")]
    [InlineData("CADX")]
    public void Rejects_bad_currency(string currency) =>
        Assert.Throws<ArgumentException>(() => new PriceInfo(PriceStatus.Free, 0m, 0m, currency));
}

public class ProvenanceTests
{
    [Theory]
    [InlineData("source", true)]
    [InlineData("venue", true)]
    [InlineData("rule:category", false)]
    [InlineData("ai:2026-12", false)]
    [InlineData("ai:gemini-2.5-flash-lite@2026-12", false)]
    public void Parses_round_trips_and_only_source_or_venue_is_fact(string text, bool isFact)
    {
        var p = Provenance.Parse(text);
        Assert.Equal(text, p.ToString());
        Assert.Equal(isFact, p.IsFact);
    }

    [Theory]
    [InlineData("")]
    [InlineData("guess")]
    [InlineData("rule:")]
    [InlineData("ai:has space")]
    [InlineData("rule:name@2026-12")]
    public void Rejects_unknown_or_empty(string text) =>
        Assert.ThrowsAny<Exception>(() => Provenance.Parse(text));

    [Fact]
    public void Value_keeps_its_provenance() =>
        Assert.Equal("ai:2026-12", new ProvenancedValue<string>("high", Provenance.Ai("2026-12")).Provenance.ToString());
}

public class EnumKeyTests
{
    [Fact]
    public void Category_keys_are_the_eight_families() =>
        Assert.Equal(
            ["music-nightlife", "arts-exhibitions", "stage-screen", "food-markets", "outdoors-active",
             "learn-make", "community-culture", "family"],
            Enum.GetValues<EventCategory>().Select(c => c.Key()));

    [Fact]
    public void Status_keys_are_snake_case()
    {
        Assert.Equal("sold_out", EventStatus.SoldOut.Key());
        Assert.Equal("moved_online", EventStatus.MovedOnline.Key());
        Assert.Equal("pwyc", PriceStatus.Pwyc.Key());
    }
}
