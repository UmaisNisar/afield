using System.Globalization;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using Afield.Ingest;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Afield.Ingest.Reference;
using Afield.Tests.Pipeline;
using Microsoft.Extensions.Logging.Abstractions;

namespace Afield.Tests.Reference;

/// <summary>The parking and transit loaders against a migrated database, over a real SharedHttp and a fake network.</summary>
[Collection("postgres")]
public class ReferenceLoaderTests : PipelineTest
{
    private const string Ckan = "https://ckan0.cf.opendata.inter.prod-toronto.ca/";
    private const string Api = Ckan + "api/3/action/";
    private const string OccupancyId = "2d1bf001-eebf-4f02-a7d3-a51f8acd884e";
    private const string GreenPUrl = Ckan + "dataset/gp/resource/r2/download/green-p-parking-2019.json";
    private const string GtfsUrl = Ckan + "dataset/ttc/resource/r3/download/completegtfs.zip";

    private readonly Network _net = new();

    public ReferenceLoaderTests()
    {
        _net.Serve(Api + "package_show?id=green-p-parking", Package(
            ("green-p-parking-2019", "JSON", GreenPUrl, false, null), ("green-p-parking-2015", "JSON", Ckan + "x/2015.json", false, null)));
        _net.Serve(Api + "package_show?id=merged-gtfs-ttc-routes-and-schedules", Package(("Complete GTFS", "ZIP", GtfsUrl, false, null)));
    }

    private ParkingLoader Parking => new(ConnectionString, _net.Http, Clock, Log);
    private TransitLoader Transit => new(ConnectionString, _net.Http, Clock, Log);

    private Task<ReferenceLoadRow?> StateAsync(string key) => ReferenceLoads.GetAsync(ConnectionString, key, default);

    private async Task<string> RefreshAsync(IReferenceLoader loader, CancellationToken deadline = default)
    {
        var summary = new StringWriter();
        await new ReferenceRefresh(ConnectionString, Clock, Log, summary).RunAsync([loader], force: true, default, deadline);
        return summary.ToString();
    }

    [Fact]
    public async Task Parking_upserts_by_number_and_deletes_lots_that_left_the_join()
    {
        _net.ServeParking(lots: 60, modified: "2026-08-01T02:00:00", pages: 2);
        Assert.Contains("loaded 60 rows (version 2026 Q3)", await RefreshAsync(Parking));
        var idOfCp7 = await ScalarAsync<long>("SELECT id FROM parking_facilities WHERE external_id = 'CP7'");
        Assert.Equal("""Toronto Parking Authority|7 Test St|surface|107|7|2026 Q3|{"text": "$1.50 / Half Hour", "as_of": "2019"}""",
            await ScalarAsync<string>("SELECT concat_ws('|', operator, name, kind, capacity, peak_occupancy_pct, occupancy_period, rates) FROM parking_facilities WHERE external_id = 'CP7'"));
        Assert.Equal("""{"as_of": "2019"}""", await ScalarAsync<string>("SELECT rates::text FROM parking_facilities WHERE external_id = 'CP10'"));

        await ExecAsync("INSERT INTO parking_facilities (operator, name, kind, geom) VALUES ('Someone Else', 'Private lot', 'surface', ST_MakePoint(-79.4, 43.7)::geography)");
        _net.ServeParking(lots: 55, modified: "2026-11-01T02:06:21", capacityBase: 200);
        Assert.Contains("loaded 55 rows", await RefreshAsync(Parking));

        Assert.Equal(55L, await CountAsync("parking_facilities WHERE operator = 'Toronto Parking Authority'"));
        Assert.Equal(0L, await CountAsync("parking_facilities WHERE external_id = 'CP56'"));
        Assert.Equal(1L, await CountAsync("parking_facilities WHERE operator = 'Someone Else'"));
        Assert.Equal(idOfCp7, await ScalarAsync<long>("SELECT id FROM parking_facilities WHERE external_id = 'CP7'")); // updated in place
        Assert.Equal(207, await ScalarAsync<int>("SELECT capacity FROM parking_facilities WHERE external_id = 'CP7'"));
        var state = await StateAsync("parking");
        Assert.Equal(((string?)null, "2026-11-01T02:06:21", "2026 Q3", 55), (state!.Etag, state.LastModified, state.Version, state.RowCount));
        Assert.Equal(T0, Times.Utc(state.LoadedAt!.Value));
    }

    [Fact]
    public async Task Parking_reads_occupancy_only_through_the_api_and_skips_an_unmodified_resource()
    {
        _net.ServeParking(60, modified: "m1");
        await RefreshAsync(Parking);
        await ExecAsync("UPDATE parking_facilities SET name = 'marker' WHERE external_id = 'CP1'");
        Clock.Advance(TimeSpan.FromDays(1));

        Assert.Contains("reference parking      unchanged", await RefreshAsync(Parking));
        Assert.Equal("marker", await ScalarAsync<string>("SELECT name FROM parking_facilities WHERE external_id = 'CP1'"));
        Assert.Single(_net.Requested("datastore_search"));
        Assert.Equal(T0.AddDays(1), Times.Utc((await StateAsync("parking"))!.CheckedAt!.Value));

        _net.ServeParking(60, modified: "m2");
        Assert.Contains("loaded 60 rows", await RefreshAsync(Parking));
        Assert.Equal("1 Test St", await ScalarAsync<string>("SELECT name FROM parking_facilities WHERE external_id = 'CP1'"));
        Assert.All(_net.Requested(""), url => Assert.True(url.StartsWith(Api, StringComparison.Ordinal) || url == GreenPUrl, url));
    }

    [Fact]
    public async Task Parking_refuses_a_thin_join_or_a_big_drop_and_keeps_the_old_rows()
    {
        _net.ServeParking(lots: 60, modified: "a");
        await RefreshAsync(Parking);
        _net.ServeParking(lots: 60, modified: "b", joined: 49);
        Clock.Advance(TimeSpan.FromDays(1));

        Assert.Contains("FAILED: Only 49 Green P lots joined", await RefreshAsync(Parking));
        _net.ServeParking(lots: 60, modified: "c", joined: 50); // 50 of the last load's 60 is 83 %
        Assert.Contains("below 85 % of the last load's 60", await RefreshAsync(Parking));

        Assert.Equal(60L, await CountAsync("parking_facilities"));
        var state = await StateAsync("parking");
        Assert.Equal(("a", T0, T0.AddDays(1)), (state!.LastModified, Times.Utc(state.LoadedAt!.Value), Times.Utc(state.CheckedAt!.Value)));
    }

    [Fact]
    public async Task Transit_replaces_the_agency_rows_and_refuses_a_feed_that_lost_its_lrt()
    {
        await ExecAsync("""
            INSERT INTO transit_stations (agency, stop_id, name, mode, geom) VALUES
              ('ttc', 'gone', 'Closed stop', 'streetcar', ST_MakePoint(-79.4, 43.65)::geography),
              ('go', 'UN', 'Union GO', 'go', ST_MakePoint(-79.38, 43.645)::geography)
            """);
        _net.Serve(GtfsUrl, BigGtfs(subway: 50, streetcar: 300, lrt: 3), "\"g1\"");

        Assert.Contains("loaded 353 rows (version G-1); 50 subway, 3 lrt, 300 streetcar", await RefreshAsync(Transit));

        Assert.Equal(353L, await CountAsync("transit_stations WHERE agency = 'ttc'"));
        Assert.Equal(0L, await CountAsync("transit_stations WHERE stop_id = 'gone'"));
        Assert.Equal(1L, await CountAsync("transit_stations WHERE agency = 'go'"));
        Assert.Equal("Station 7|subway|{\"Line 1 Yonge-University\"}", await ScalarAsync<string>(
            "SELECT concat_ws('|', name, mode, routes) FROM transit_stations WHERE stop_id = 'P7'"));
        Assert.Equal("LRT 1|lrt|{\"Line 5 Eglinton\"}", await ScalarAsync<string>(
            "SELECT concat_ws('|', name, mode, routes) FROM transit_stations WHERE stop_id = 'L1'"));
        Assert.Equal(("G-1", 353), ((await StateAsync("transit-ttc"))!.Version, (await StateAsync("transit-ttc"))!.RowCount));

        _net.Serve(GtfsUrl, BigGtfs(subway: 50, streetcar: 303), "\"g2\"");
        Assert.Contains("FAILED: GTFS gave no LRT stations; the last load had 3", await RefreshAsync(Transit));
        _net.Serve(GtfsUrl, BigGtfs(subway: 49, streetcar: 300, lrt: 3), "\"g3\"");
        Assert.Contains("FAILED: GTFS gave 49 subway stations", await RefreshAsync(Transit));
        Assert.Equal(353L, await CountAsync("transit_stations WHERE agency = 'ttc'"));
    }

    [Fact]
    public async Task An_unchanged_gtfs_zip_is_skipped_by_a_conditional_get()
    {
        _net.Serve(GtfsUrl, BigGtfs(50, 300), "\"g1\"");
        await RefreshAsync(Transit);
        Assert.Null(_net.IfNoneMatch(GtfsUrl).Single()); // nothing loaded yet: no validators sent
        await ExecAsync("UPDATE transit_stations SET name = 'marker' WHERE stop_id = 'P1'");
        Clock.Advance(TimeSpan.FromHours(30));

        Assert.Contains("reference transit-ttc  unchanged", await RefreshAsync(Transit));

        Assert.Equal("\"g1\"", _net.IfNoneMatch(GtfsUrl).Last());
        Assert.Equal("marker", await ScalarAsync<string>("SELECT name FROM transit_stations WHERE stop_id = 'P1'"));
        var state = await StateAsync("transit-ttc");
        Assert.Equal((T0, T0.AddHours(30)), (Times.Utc(state!.LoadedAt!.Value), Times.Utc(state.CheckedAt!.Value)));
    }

    [Fact]
    public async Task The_gtfs_download_is_tried_once()
    {
        _net.Serve(GtfsUrl, [], status: HttpStatusCode.BadGateway);
        Assert.Contains("FAILED: GET", await RefreshAsync(Transit));
        Assert.Single(_net.IfNoneMatch(GtfsUrl));
    }

    [Fact]
    public async Task Ingest_all_checks_references_after_the_sources_when_due_and_not_again_within_a_day()
    {
        await PrepareIngestAsync();
        _net.ServeParking(60, "p");
        _net.Serve(GtfsUrl, BigGtfs(50, 300), "\"g\"");

        var (code, output) = await IngestAllAsync();
        Assert.Equal(Cli.Ok, code);
        Assert.Contains("reference parking      loaded 60 rows", output);
        Assert.Contains("reference transit-ttc  loaded 350 rows", output);
        Assert.Equal(1L, await CountAsync("source_runs WHERE status = 'ok'"));

        Clock.Advance(TimeSpan.FromHours(6));
        (_, output) = await IngestAllAsync();
        Assert.Contains("reference parking      not due", output);
        Assert.Single(_net.IfNoneMatch(GtfsUrl));

        Clock.Advance(TimeSpan.FromHours(18));
        (_, output) = await IngestAllAsync();
        Assert.Contains("reference transit-ttc  unchanged", output);
        Assert.Equal(2, _net.IfNoneMatch(GtfsUrl).Count);
    }

    [Fact]
    public async Task A_reference_failure_is_reported_but_never_fails_ingest()
    {
        await PrepareIngestAsync(); // the network serves no parking or GTFS files: both 404

        var (code, output) = await IngestAllAsync();

        Assert.Equal(Cli.Ok, code);
        Assert.Equal("Jazz", await ScalarAsync<string>("SELECT title FROM events"));
        Assert.Matches(@"reference parking\s+FAILED: GET \S+package_show returned 404", output);
        Assert.Contains("reference transit-ttc  FAILED", output);
        Assert.Null((await StateAsync("parking"))!.LoadedAt);

        Assert.Equal(Cli.Failure, await Cli.RunAsync(["reference", "transit"], Config, [], NullLoggerFactory.Instance,
            new StringWriter(), new StringWriter(), default, _net.Http, Clock)); // the explicit command does report it
    }

    [Fact]
    public async Task References_are_skipped_when_the_run_budget_is_spent()
    {
        await PrepareIngestAsync();
        _net.ServeParking(60, "p");
        _net.Serve(GtfsUrl, BigGtfs(50, 300), "\"g\"");

        var (code, output) = await IngestAllAsync(runBudget: TimeSpan.Zero);

        Assert.Equal(Cli.Ok, code);
        Assert.Contains("reference parking      skipped: run time budget spent", output);
        Assert.Contains("reference transit-ttc  skipped: run time budget spent", output);
        Assert.Empty(_net.Requested("datastore_search"));
        Assert.Empty(_net.IfNoneMatch(GtfsUrl));
        Assert.Equal(1L, await CountAsync("source_runs WHERE status = 'ok'"));
    }

    [Fact]
    public async Task A_reference_cut_off_by_the_deadline_is_reported_as_failed_and_the_next_one_skipped()
    {
        _net.Serve(GtfsUrl, BigGtfs(50, 300), "\"g\"", delay: TimeSpan.FromSeconds(30));
        _net.ServeParking(60, "p");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(1));
        var summary = new StringWriter();
        var started = System.Diagnostics.Stopwatch.StartNew();

        var ok = await new ReferenceRefresh(ConnectionString, Clock, Log, summary).RunAsync([Transit, Parking], force: true, default, deadline.Token);

        Assert.False(ok);
        Assert.True(started.Elapsed < TimeSpan.FromSeconds(20), started.Elapsed.ToString());
        Assert.Contains("reference transit-ttc  FAILED: run time budget spent", summary.ToString());
        Assert.Contains("reference parking      skipped: run time budget spent", summary.ToString());
        Assert.Null((await StateAsync("transit-ttc"))!.LoadedAt);
    }

    [Fact]
    public async Task Health_warns_about_reference_data_but_never_fails()
    {
        var stdout = new StringWriter();
        Assert.Equal(Cli.Ok, await Cli.RunAsync(["health"], Config, [], NullLoggerFactory.Instance, stdout, new StringWriter(), default, _net.Http, Clock));
        Assert.Contains("WARN  reference parking          never loaded", stdout.ToString());

        var now = new DateTimeOffset(2026, 12, 1, 12, 0, 0, TimeSpan.Zero); // 2026 Q4
        ReferenceLoadRow Row(string key, string version) => new() { Key = key, Version = version, LoadedAt = new DateTime(2026, 11, 30, 0, 0, 0, DateTimeKind.Utc) };
        string[] Lines(string parking, string transit) => [.. ReferenceLoads.HealthLines(
            new Dictionary<string, ReferenceLoadRow> { ["parking"] = Row("parking", parking), ["transit-ttc"] = Row("transit-ttc", transit) }, now)];

        Assert.All(Lines("2026 Q2", "S1000544 until 2026-12-01"), l => Assert.StartsWith("ok    reference", l, StringComparison.Ordinal));
        Assert.Equal([
            "WARN  reference parking          occupancy period is more than two quarters old (2026 Q1)",
            "WARN  reference transit-ttc      feed ended 2026-11-30 (S1000544 until 2026-11-30)"], Lines("2026 Q1", "S1000544 until 2026-11-30"));
    }

    private string? Config(string key) => key == Cli.DbUrlVariable ? ConnectionString : null;

    private async Task PrepareIngestAsync()
    {
        await AddSourceAsync("test-city");
        await ExecAsync("INSERT INTO neighbourhoods (city_code, name, geom) " +
                        "VALUES ('001', 'Test', ST_Multi(ST_Buffer(ST_MakePoint(-79.38, 43.65)::geography, 500)::geometry)::geography)");
    }

    private async Task<(int Code, string Out)> IngestAllAsync(TimeSpan? runBudget = null)
    {
        var stdout = new StringWriter();
        var code = await Cli.RunAsync(["ingest", "--all"], Config, [FakeSource.Yielding("test-city", [Ev("1", "Jazz", Evening(3))])],
            NullLoggerFactory.Instance, stdout, new StringWriter(), default, _net.Http, Clock, runBudget);
        return (code, stdout.ToString());
    }

    private static string Package(params (string Name, string Format, string Url, bool Datastore, string? Modified)[] resources) =>
        System.Text.Json.JsonSerializer.Serialize(new
        {
            success = true,
            result = new
            {
                resources = resources.Select((r, i) => new
                {
                    id = r.Datastore ? OccupancyId : $"res-{i}", name = r.Name, format = r.Format, url = r.Url,
                    datastore_active = r.Datastore, last_modified = (string?)null, metadata_modified = r.Modified,
                }),
            },
        });

    /// <summary>A GTFS zip: <paramref name="subway"/> parent stations on Line 1, <paramref name="lrt"/> stops on route 5, <paramref name="streetcar"/> stops on 510.</summary>
    private static byte[] BigGtfs(int subway, int streetcar, int lrt = 0)
    {
        var stops = new StringBuilder("stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\n");
        var times = new StringBuilder("trip_id,stop_id,stop_sequence\n");
        for (var i = 1; i <= subway; i++)
        {
            var lat = (43.65 + (i * 0.001)).ToString(CultureInfo.InvariantCulture);
            stops.Append($"P{i},Station {i},{lat},-79.39,1,\nC{i},Station {i} Platform,{lat},-79.39,0,P{i}\n");
            times.Append($"T1,C{i},{i}\n");
        }
        for (var i = 1; i <= streetcar; i++)
        {
            stops.Append($"S{i},Stop {i},43.64,{(-79.5 + (i * 0.001)).ToString(CultureInfo.InvariantCulture)},0,\n");
            times.Append($"T510,S{i},{i}\n");
        }
        for (var i = 1; i <= lrt; i++)
        {
            stops.Append($"L{i},LRT {i},43.71,{(-79.4 + (i * 0.01)).ToString(CultureInfo.InvariantCulture)},0,\n");
            times.Append($"T5,L{i},{i}\n");
        }
        var files = new Dictionary<string, string>
        {
            ["feed_info.txt"] = "feed_publisher_name,feed_version\nTTC,G-1\n",
            ["routes.txt"] = "route_id,route_short_name,route_long_name,route_type\n1,1,Yonge-University Line,1\n510,510,Spadina,0\n5,5,Eglinton Line,0\n",
            ["trips.txt"] = "route_id,service_id,trip_id\n1,1,T1\n510,1,T510\n5,1,T5\n",
            ["stops.txt"] = stops.ToString(),
            ["stop_times.txt"] = times.ToString(),
        };
        using var buffer = new MemoryStream();
        using (var zip = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
            foreach (var (name, text) in files)
            {
                using var w = new StreamWriter(zip.CreateEntry(name).Open());
                w.Write(text);
            }
        return buffer.ToArray();
    }

    /// <summary>Serves bodies by URL with an ETag, answers a matching If-None-Match with 304, and remembers what was sent.</summary>
    private sealed class Network
    {
        private readonly Dictionary<string, (byte[] Body, string? ETag, HttpStatusCode Status, TimeSpan Delay)> _bodies = [];
        private readonly List<(string Url, string? IfNoneMatch)> _requests = [];

        public ISourceHttpFactory Http { get; }

        public Network() => Http = new SharedHttp(NullLogger.Instance, new HttpOptions(1000, MaxAttempts: 2, RetryDelay: _ => TimeSpan.Zero),
            new FakeHandler((req, _, ct) => RespondAsync(req, ct)));

        public void Serve(string url, string body, string? etag = null) => Serve(url, Encoding.UTF8.GetBytes(body), etag);

        public void Serve(string url, byte[] body, string? etag = null, HttpStatusCode status = HttpStatusCode.OK, TimeSpan delay = default)
        {
            lock (_bodies) _bodies[url] = (body, etag, status, delay);
        }

        /// <summary>
        /// <paramref name="lots"/> 2019 lots, of which the first <paramref name="joined"/> are in the 2026 Q3 occupancy
        /// datastore (resource modified at <paramref name="modified"/>), served in <paramref name="pages"/> pages.
        /// </summary>
        public void ServeParking(int lots, string modified, int? joined = null, int capacityBase = 100, int pages = 1)
        {
            Serve(Api + "package_show?id=parking-occupancy", Package(
                ("Parking Occupancy", "CSV", Ckan + "datastore/dump/" + OccupancyId, true, modified),
                ("Parking Occupancy.csv", "CSV", Ckan + "dataset/occ/resource/r1/download/parking-occupancy.csv", false, modified)));
            var carparks = Enumerable.Range(1, lots).Select(i => new
            {
                id = $"{i}", address = $"{i} Test Street", lat = (43.65 + (i * 0.001)).ToString(CultureInfo.InvariantCulture), lng = "-79.38",
                rate = i == 10 ? "" : "$1.50 / Half Hour", carpark_type = i % 5 == 0 ? "garage" : "surface",
            });
            Serve(GreenPUrl, System.Text.Json.JsonSerializer.Serialize(new { carparks }));

            var records = Enumerable.Range(1, joined ?? lots).Select(i => new Dictionary<string, object>
            {
                ["_id"] = i, ["Car Park Number"] = $"CP{i}", ["Car Park Location"] = $"{i} Test St", ["Total Available Spaces"] = $"{capacityBase + i}",
                ["Average Daily Peak Occupancy %"] = $"{i % 100}%", ["Year"] = "2026", ["Quarter"] = "Q3",
            }).ToList();
            var fields = ParkingJoin.OccupancyFields.Prepend("_id").Select(f => new { id = f, type = "text" });
            var size = (records.Count + pages - 1) / pages;
            for (var offset = 0; offset < records.Count; offset += size)
                Serve($"{Api}datastore_search?resource_id={OccupancyId}&limit={ParkingLoader.PageSize}&offset={offset}",
                    System.Text.Json.JsonSerializer.Serialize(new { success = true, result = new { fields, records = records.Skip(offset).Take(size), total = records.Count } }));
        }

        public List<string?> IfNoneMatch(string url)
        {
            lock (_requests) return [.. _requests.Where(r => r.Url == url).Select(r => r.IfNoneMatch)];
        }

        public List<string> Requested(string fragment)
        {
            lock (_requests) return [.. _requests.Where(r => r.Url.Contains(fragment, StringComparison.Ordinal)).Select(r => r.Url)];
        }

        private async Task<HttpResponseMessage> RespondAsync(HttpRequestMessage req, CancellationToken ct)
        {
            var url = req.RequestUri!.ToString();
            var sent = req.Headers.TryGetValues("If-None-Match", out var v) ? v.Single() : null;
            lock (_requests) _requests.Add((url, sent));
            (byte[] Body, string? ETag, HttpStatusCode Status, TimeSpan Delay) entry;
            lock (_bodies)
                if (!_bodies.TryGetValue(url, out entry)) return new HttpResponseMessage(HttpStatusCode.NotFound);
            if (entry.Delay > TimeSpan.Zero) await Task.Delay(entry.Delay, ct);
            if (entry.Status != HttpStatusCode.OK) return new HttpResponseMessage(entry.Status);
            if (sent is not null && sent == entry.ETag) return new HttpResponseMessage(HttpStatusCode.NotModified);
            var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(entry.Body) };
            if (entry.ETag is not null) response.Headers.ETag = EntityTagHeaderValue.Parse(entry.ETag);
            return response;
        }
    }
}
