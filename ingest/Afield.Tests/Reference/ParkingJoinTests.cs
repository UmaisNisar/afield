using Afield.Ingest.Reference;
using Afield.Tests.Sources;

namespace Afield.Tests.Reference;

/// <summary>Plan D1 rules over recorded fixtures: green-p-2019.json and parking-occupancy-datastore.json (trimmed, real shape).</summary>
public class ParkingJoinTests
{
    private static async Task<ParkingJoinResult> JoinFixturesAsync()
    {
        await using var json = Fixtures.Open("green-p-2019.json");
        var greenP = await ParkingJoin.ReadGreenPAsync(json, default);
        using var page = System.Text.Json.JsonDocument.Parse(Fixtures.Read("parking-occupancy-datastore.json"));
        var (records, total) = ParkingJoin.ReadDatastorePage(page.RootElement);
        Assert.Equal(13, total);
        return ParkingJoin.Join(greenP, records);
    }

    [Fact]
    public void A_datastore_page_without_a_needed_field_or_success_is_refused()
    {
        var noPeak = """{"success": true, "result": {"fields": [{"id": "Car Park Number"}], "records": [], "total": 0}}""";
        Assert.Contains("Car Park Location", Assert.Throws<InvalidDataException>(() =>
            ParkingJoin.ReadDatastorePage(System.Text.Json.JsonDocument.Parse(noPeak).RootElement)).Message);
        Assert.Throws<InvalidDataException>(() => ParkingJoin.ReadDatastorePage(System.Text.Json.JsonDocument.Parse("""{"success": false}""").RootElement));
    }

    [Fact]
    public async Task Lots_whose_location_shares_no_street_word_with_2019_are_kept_and_listed()
    {
        // Fixture CP13: "10 Delisle Ave" vs 2019 "20 Delisle Avenue" shares "delisle"; none of the five differ.
        Assert.Empty((await JoinFixturesAsync()).NameMismatches);

        Assert.False(ParkingJoin.SharesStreetWord("40 Bushby Dr", "100 Grangeway Avenue"));   // real CP710 alias
        Assert.False(ParkingJoin.SharesStreetWord("205 Mc Caul St", "205 McCaul Street"));     // real spelling variant
        Assert.True(ParkingJoin.SharesStreetWord("1880 Avenue Rd", "1880 Avenue Road"));       // street-type words kept when alone
        Assert.True(ParkingJoin.SharesStreetWord("730 Mount Pleasant Rd", "730 Mt. Pleasant Road"));

        var greenP = new Dictionary<int, ParkingJoin.GreenPLot> { [710] = new("710", "100 Grangeway Avenue", "43.77", "-79.25", "surface", "$1.00") };
        var result = ParkingJoin.Join(greenP, [new OccupancyRecord("CP710", "40 Bushby Dr", "215", "33%", "2026", "Q3")]);
        Assert.Equal("40 Bushby Dr", Assert.Single(result.Lots).Name);
        Assert.Equal(new NameMismatch("CP710", "40 Bushby Dr", "100 Grangeway Avenue"), Assert.Single(result.NameMismatches));
    }

    [Fact]
    public async Task Keeps_only_latest_quarter_lots_present_in_both_files()
    {
        var result = await JoinFixturesAsync();

        Assert.Equal("2026 Q3", result.Period);
        Assert.Equal(["CP1", "CP3", "CP5", "CP13", "CP36"], result.Lots.Select(l => l.Number));
        // CP404 has no 2019 lot, CP99 has no coordinates, CP777 is only in an older quarter, XX9 is unreadable.
        Assert.Equal((7, 1, 1, 1), (result.QuarterRows, result.Unjoined, result.Unplaceable, result.BadRows));
        Assert.All(result.Lots, l => Assert.Equal("2026 Q3", l.Period));
    }

    [Fact]
    public async Task Takes_facts_from_the_latest_quarter_and_place_and_rate_from_2019()
    {
        var lots = (await JoinFixturesAsync()).Lots.ToDictionary(l => l.Number);

        var cp1 = lots["CP1"];
        Assert.Equal(("20 Charles St E", "garage", 646, (short?)16, "$2.50 / Half Hour"), (cp1.Name, cp1.Kind, cp1.Capacity, cp1.PeakPct, cp1.RateText));
        Assert.Equal((43.669282202140174, -79.3852894625656), (cp1.Lat, cp1.Lng));
        Assert.Equal(("surface", (short?)79), (lots["CP3"].Kind, lots["CP3"].PeakPct));
        Assert.Equal("$3.50 / Half Hour", lots["CP36"].RateText); // trimmed
        Assert.Null(lots["CP13"].RateText);                        // empty 2019 rate
    }

    [Fact]
    public async Task Unparseable_or_impossible_peaks_stay_null_and_are_counted()
    {
        var result = await JoinFixturesAsync();
        var lots = result.Lots.ToDictionary(l => l.Number);

        Assert.Null(lots["CP13"].PeakPct); // "n/a"
        Assert.Null(lots["CP36"].PeakPct); // "112%": over 100 is not a percentage of capacity
        Assert.Equal((2, 0, 1), (result.NullPeak, result.NullCapacity, result.NoRate));
    }

    [Fact]
    public async Task Names_are_trimmed_and_take_2019_casing_only_when_trivially_equal()
    {
        var lots = (await JoinFixturesAsync()).Lots.ToDictionary(l => l.Number);

        Assert.Equal("13 Isabella Street", lots["CP3"].Name);  // "13 ISABELLA  STREET"
        Assert.Equal("15 Wellesley St E", lots["CP5"].Name);   // " 15 Wellesley St E " vs "15 Wellesley Street East"
        Assert.Equal("10 Delisle Ave", lots["CP13"].Name);     // differs from "20 Delisle Avenue": as given
        Assert.Equal("110 Queen St W, Nathan Phillips Sq", lots["CP36"].Name); // quoted field with a comma
    }

    [Theory]
    [InlineData("23%", (short)23)]
    [InlineData(" 7 % ", (short)7)]
    [InlineData("0%", (short)0)]
    [InlineData("100%", (short)100)]
    [InlineData("23.5%", (short)24)]
    [InlineData("101%", null)]
    [InlineData("-3%", null)]
    [InlineData("", null)]
    [InlineData("n/a", null)]
    public void Parses_percentages(string raw, short? expected) => Assert.Equal(expected, ParkingJoin.ParsePercent(raw));

    [Fact]
    public void Guards_refuse_too_few_lots_or_a_point_outside_toronto()
    {
        ParkingLot Lot(int i, double lat = 43.65) => new($"CP{i}", $"{i} Main St", "surface", lat, -79.38, 10, 50, "2026 Q3", null);
        ParkingJoinResult With(IEnumerable<ParkingLot> lots) => new([.. lots], "2026 Q3", 0, 0, 0, 0, 0, 0, 0, []);

        ParkingJoin.CheckGuards(With(Enumerable.Range(1, 50).Select(i => Lot(i))));
        Assert.Contains("49", Assert.Throws<InvalidDataException>(() => ParkingJoin.CheckGuards(With(Enumerable.Range(1, 49).Select(i => Lot(i))))).Message);
        var stray = Enumerable.Range(1, 60).Select(i => Lot(i, i == 30 ? 44.2 : 43.65));
        Assert.Contains("CP30", Assert.Throws<InvalidDataException>(() => ParkingJoin.CheckGuards(With(stray))).Message);

        // Relative to the last load: 124 of 146 is under 85 %, 125 is not; the floor of 50 still applies.
        ParkingJoin.CheckGuards(With(Enumerable.Range(1, 125).Select(i => Lot(i))), previousRows: 146);
        Assert.Contains("below 85 % of the last load's 146", Assert.Throws<InvalidDataException>(() =>
            ParkingJoin.CheckGuards(With(Enumerable.Range(1, 124).Select(i => Lot(i))), previousRows: 146)).Message);
        Assert.Throws<InvalidDataException>(() => ParkingJoin.CheckGuards(With(Enumerable.Range(1, 49).Select(i => Lot(i))), previousRows: 50));
    }

    [Fact]
    public void Csv_reads_quotes_escaped_quotes_and_line_breaks()
    {
        var rows = Csv.Read(new StringReader("a,b,c\r\n1,\"x, \"\"y\"\"\",\"two\nlines\"\r\n\r\n2,,\n")).ToList();
        Assert.Equal([["a", "b", "c"], ["1", "x, \"y\"", "two\nlines"], ["2", "", ""]], rows);
        Assert.Throws<InvalidDataException>(() => Csv.Read(new StringReader("a\n\"open")).ToList());
    }
}
