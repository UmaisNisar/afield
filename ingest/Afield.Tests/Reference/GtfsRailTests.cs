using System.IO.Compression;
using System.Text;
using Afield.Ingest.Reference;
using Afield.Tests.Sources;

namespace Afield.Tests.Reference;

/// <summary>
/// Plan D2 over <c>Fixtures/gtfs-mini</c>, a hand-made feed in TTC's column layout: Bloor-Yonge
/// (Lines 1+2), Spadina (Line 2 platform under the parent, Line 1 platform with no parent, as in the
/// real feed), Eglinton (Line 1 + Line 5), Leaside and Science Centre (Line 5 only), streetcar stops
/// on 504/510 (one inside a subway parent, one with a comma in its name), a bus-only stop and a
/// streetcar stop outside Toronto.
/// </summary>
public class GtfsRailTests
{
    internal static MemoryStream MiniZip(Action<ZipArchive>? extra = null)
    {
        var buffer = new MemoryStream();
        using (var zip = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
        {
            foreach (var path in Directory.GetFiles(Path.Combine(Fixtures.Dir, "gtfs-mini")))
                zip.CreateEntryFromFile(path, Path.GetFileName(path));
            extra?.Invoke(zip);
        }
        buffer.Position = 0;
        return buffer;
    }

    private static GtfsRailResult ReadMini()
    {
        using var zip = new ZipArchive(MiniZip(), ZipArchiveMode.Read);
        return GtfsRail.Read(zip);
    }

    [Fact]
    public void Classifies_subway_parents_lrt_and_streetcar_stops_and_drops_buses_and_strays()
    {
        var result = ReadMini();
        var rows = result.Stops.ToDictionary(s => s.StopId);

        Assert.Equal(["P1", "P2", "P3"], result.Stops.Where(s => s.Mode == "subway").Select(s => s.StopId));
        Assert.Equal(["402", "P4"], result.Stops.Where(s => s.Mode == "lrt").Select(s => s.StopId));
        Assert.Equal(["501", "502", "505"], result.Stops.Where(s => s.Mode == "streetcar").Select(s => s.StopId));
        Assert.DoesNotContain("503", rows.Keys); // bus only
        Assert.DoesNotContain("P5", rows.Keys);  // a parent with no rail service
        Assert.Equal((1, 0, 1), (result.OutOfBounds, result.NoCoordinates, result.OrphanPlatforms)); // 504 at 44.2 N; Spadina's Line 1 platform
        Assert.Equal(("T0001", new DateOnly(2026, 12, 19), "T0001 until 2026-12-19"), (result.FeedVersion, result.FeedEnd, result.Version));
        Assert.Equal((5, 15L), (result.RailTrips, result.StopTimeRows));
    }

    [Fact]
    public void Rows_carry_station_names_parent_points_and_ordered_route_names()
    {
        var rows = ReadMini().Stops.ToDictionary(s => s.StopId);

        Assert.Equal(("Bloor-Yonge", 43.6709, -79.3857), (rows["P1"].Name, rows["P1"].Lat, rows["P1"].Lng));
        Assert.Equal(["Line 1 Yonge-University", "Line 2 Bloor-Danforth"], rows["P1"].Routes);
        Assert.Equal(["Line 1 Yonge-University", "Line 2 Bloor-Danforth"], rows["P2"].Routes); // un-parented platform joined by name
        Assert.Equal(["Line 1 Yonge-University", "Line 5 Eglinton"], rows["P3"].Routes);
        Assert.Equal(("Leaside", "lrt"), (rows["P4"].Name, rows["P4"].Mode));
        Assert.Equal(["Line 5 Eglinton"], rows["402"].Routes);
        Assert.Equal(["504 King", "510 Spadina"], rows["501"].Routes); // the 29 bus at the same stop is not listed
        Assert.Equal(("Spadina Station Streetcar Platform", "streetcar"), (rows["502"].Name, rows["502"].Mode));
        Assert.Equal("King St West at Bathurst St, East Side", rows["505"].Name);
    }

    [Theory]
    [InlineData("2", "Bloor-Danforth Line", true, "Line 2 Bloor-Danforth")]
    [InlineData("5", "Eglinton Line", true, "Line 5 Eglinton")]
    [InlineData("4", "Sheppard", true, "Line 4 Sheppard")]
    [InlineData("510", "Spadina", false, "510 Spadina")]
    [InlineData("", "Harbourfront", false, "Harbourfront")]
    [InlineData("509", "", false, "509")]
    public void Names_routes_from_short_and_long_names(string shortName, string longName, bool rapid, string expected) =>
        Assert.Equal(expected, GtfsRail.RouteName(shortName, longName, rapid));

    [Fact]
    public void Guards_refuse_a_feed_with_too_few_stations_or_stops()
    {
        var e = Assert.Throws<InvalidDataException>(() => GtfsRail.CheckGuards(ReadMini()));
        Assert.Contains("3 subway stations and 3 streetcar stops", e.Message);
    }

    [Fact]
    public void Guards_refuse_a_big_drop_from_the_last_load_or_losing_lrt()
    {
        static GtfsRailResult Feed(int subway, int lrt, int streetcar) => new([
            .. Enumerable.Range(0, subway).Select(i => Stop($"P{i}", "subway")),
            .. Enumerable.Range(0, lrt).Select(i => Stop($"L{i}", "lrt")),
            .. Enumerable.Range(0, streetcar).Select(i => Stop($"S{i}", "streetcar"))], "v", 0, 0, 0, 0, 0);
        static TransitStop Stop(string id, string mode) => new(id, id, mode, 43.65, -79.38, []);

        GtfsRail.CheckGuards(Feed(70, 39, 526), previousRows: 747, previousLrt: 39); // 635 = 85.0 % of 747
        Assert.Contains("below 85 % of the last load's 747", Assert.Throws<InvalidDataException>(() =>
            GtfsRail.CheckGuards(Feed(70, 39, 525), previousRows: 747, previousLrt: 39)).Message);
        Assert.Contains("no LRT stations; the last load had 39", Assert.Throws<InvalidDataException>(() =>
            GtfsRail.CheckGuards(Feed(70, 0, 700), previousRows: 747, previousLrt: 39)).Message);
        GtfsRail.CheckGuards(Feed(70, 0, 638)); // a first load needs no LRT
        Assert.Throws<InvalidDataException>(() => GtfsRail.CheckGuards(Feed(49, 39, 638), previousRows: 600));
    }

    [Theory]
    [InlineData(0, "5", "Eglinton Line", true)]
    [InlineData(0, "6", "Finch West Line", true)]
    [InlineData(0, "905", "Eglinton Crosstown", true)]  // renumbered: still found by name
    [InlineData(0, "", "Line 6 Finch West", true)]
    [InlineData(0, "510", "Spadina", false)]
    [InlineData(3, "36", "Finch West", false)]           // a bus
    [InlineData(1, "5", "Eglinton", false)]              // route_type 1 is subway
    public void Detects_lrt_by_short_or_long_name(int type, string shortName, string longName, bool expected) =>
        Assert.Equal(expected, GtfsRail.IsLrt(type, shortName, longName));

    [Fact]
    public void Stop_times_is_streamed_forward_only()
    {
        // 300k extra bus rows ahead of the fixture's rows, served through a stream that cannot seek or
        // report its length, so the reader can only go forward one buffer at a time.
        var fixture = File.ReadAllLines(Path.Combine(Fixtures.Dir, "gtfs-mini", "stop_times.txt"));
        var big = new StringBuilder(fixture[0]).Append('\n');
        for (var i = 0; i < 300_000; i++) big.Append("T29,09:00:00,09:00:00,503,").Append(i).Append(",,0,0,,1\n");
        foreach (var line in fixture.Skip(1)) big.Append(line).Append('\n');
        var bytes = Encoding.UTF8.GetBytes(big.ToString());

        using var zip = new ZipArchive(MiniZip(), ZipArchiveMode.Read);
        var opened = new List<string>();
        var result = GtfsRail.Read(name =>
        {
            opened.Add(name);
            return name == "stop_times.txt" ? new ForwardOnlyStream(bytes)
                : zip.Entries.FirstOrDefault(e => e.Name == name)?.Open();
        });

        Assert.Equal(300_015L, result.StopTimeRows); // the fixture has 15 records (one spans two lines)
        Assert.Equal(["402", "P1", "P2", "P3", "P4", "501", "502", "505"], result.Stops.Select(s => s.StopId));
        Assert.Equal(1, opened.Count(n => n == "stop_times.txt"));
    }

    [Fact]
    public void A_feed_without_stop_times_is_refused()
    {
        var e = Assert.Throws<InvalidDataException>(() => GtfsRail.Read(name =>
            name == "stop_times.txt" ? null : File.OpenRead(Path.Combine(Fixtures.Dir, "gtfs-mini", name))));
        Assert.Contains("stop_times.txt", e.Message);
    }

    /// <summary>A read-only stream that refuses Length, Position and Seek.</summary>
    private sealed class ForwardOnlyStream(byte[] data) : Stream
    {
        private readonly MemoryStream _inner = new(data);
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count) => _inner.Read(buffer, offset, Math.Min(count, 4096));
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
