using System.Net;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Afield.Ingest.Reference;
using Npgsql;

namespace Afield.Tests.Pipeline;

[Collection("postgres")]
public class CleanupTests : PipelineTest
{
    /// <summary>An event with one occurrence per given end (days relative to T0) and a source record with a payload.</summary>
    private async Task EventEndingAsync(string title, params int[] endDays)
    {
        await ExecAsync($"""
            INSERT INTO events (title, slug, category) VALUES ('{title}', '{title}', 'family');
            INSERT INTO source_records (source_id, source_event_id, event_id, payload, payload_hash, first_seen_at, last_seen_at)
            SELECT s.id, '{title}', e.id, jsonb_build_object(), 'h', timestamptz '2025-01-01Z', timestamptz '2025-01-01Z'
            FROM sources s, events e WHERE s.key = 'tpl-events' AND e.title = '{title}';
            """);
        foreach (var d in endDays)
            await ExecAsync($"""
                INSERT INTO event_occurrences (event_id, starts_at, ends_at)
                SELECT id, timestamptz '{T0.AddDays(d).AddHours(-2):O}', timestamptz '{T0.AddDays(d):O}' FROM events WHERE title = '{title}'
                """);
    }

    private async Task CleanupAsync()
    {
        await using var conn = new NpgsqlConnection(ConnectionString);
        await conn.OpenAsync();
        await new IngestStore(conn, default).CleanupAsync(Clock.UtcNow);
    }

    [Fact]
    public async Task Deletes_old_occurrences_but_keeps_each_events_latest()
    {
        await EventEndingAsync("series", -60, -40, -10, 5);
        await EventEndingAsync("old", -90, -45);

        await CleanupAsync();

        Assert.Equal(2L, await CountAsync("event_occurrences o JOIN events e ON e.id = o.event_id WHERE e.title = 'series'"));
        Assert.Equal(1L, await CountAsync($"event_occurrences o JOIN events e ON e.id = o.event_id WHERE e.title = 'old' AND o.ends_at = timestamptz '{T0.AddDays(-45):O}'"));
        Assert.Equal(1L, await CountAsync("event_occurrences o JOIN events e ON e.id = o.event_id WHERE e.title = 'old'"));
    }

    [Fact]
    public async Task Archives_events_that_ended_over_180_days_ago()
    {
        await EventEndingAsync("ancient", -200);
        await EventEndingAsync("recent", -100);

        await CleanupAsync();

        Assert.Equal("ancient", await ScalarAsync<string>("SELECT string_agg(title, ',') FROM events WHERE archived_at IS NOT NULL"));
    }

    [Fact]
    public async Task Trims_payloads_of_records_whose_event_ended_over_30_days_ago()
    {
        await EventEndingAsync("ended", -31);
        await EventEndingAsync("fresh", -29);
        await EventEndingAsync("ongoing", -60, 10);

        await CleanupAsync();

        Assert.Equal("ended", await ScalarAsync<string>("SELECT string_agg(source_event_id, ',') FROM source_records WHERE payload IS NULL"));
    }
}

[Collection("postgres")]
public class NeighbourhoodsLoaderTests : PipelineTest
{
    private const string GeoJsonUrl = "https://ckan0.cf.opendata.inter.prod-toronto.ca/download/neighbourhoods-4326.geojson";

    private static string PackageShow => System.Text.Json.JsonSerializer.Serialize(new
    {
        result = new
        {
            resources = new[]
            {
                new { name = "Neighbourhoods - historical 140 - 4326.geojson", format = "GeoJSON", url = "https://ckan0.cf.opendata.inter.prod-toronto.ca/download/historical.geojson" },
                new { name = "Neighbourhoods - 4326.geojson", format = "GeoJSON", url = GeoJsonUrl },
            },
        },
    });

    /// <summary>
    /// <paramref name="count"/> 0.01-degree squares in a row from Massey Hall westward, shaped like the
    /// City file (AREA_SHORT_CODE, AREA_NAME, MultiPolygon).
    /// </summary>
    private static string GeoJson(int count, string firstName) => System.Text.Json.JsonSerializer.Serialize(new
    {
        type = "FeatureCollection",
        features = Enumerable.Range(0, count).Select(i =>
        {
            var x = -79.375 - (i * 0.01);
            double[][] ring = [[x, 43.65], [x - 0.01, 43.65], [x - 0.01, 43.66], [x, 43.66], [x, 43.65]];
            return new
            {
                type = "Feature",
                properties = new Dictionary<string, object?>
                {
                    ["_id"] = i + 1,
                    ["AREA_SHORT_CODE"] = $"{i + 1:D3}",
                    ["AREA_NAME"] = i == 0 ? firstName : $"Area {i + 1}",
                },
                geometry = new { type = "MultiPolygon", coordinates = new[] { new[] { ring } } },
            };
        }),
    });

    private ServingHttp Serving(int count, string firstName = "Downtown Yonge East") => new(new()
    {
        [NeighbourhoodsLoader.PackageShow.ToString()] = PackageShow,
        [GeoJsonUrl] = GeoJson(count, firstName),
    });

    [Fact]
    public async Task Loads_and_then_updates_neighbourhoods_by_city_code()
    {
        var loader = (int n, string name) => new NeighbourhoodsLoader(ConnectionString, Serving(n, name).Factory, Log).LoadAsync(default);
        Assert.Equal(158, await loader(158, "Downtown Yonge East"));
        Assert.Equal(158, await loader(158, "Yonge-Bay Corridor"));

        Assert.Equal(158L, await CountAsync("neighbourhoods"));
        Assert.Equal("Yonge-Bay Corridor", await ScalarAsync<string>("SELECT name FROM neighbourhoods WHERE city_code = '001'"));
        Assert.Equal("001", await ScalarAsync<string>(
            "SELECT city_code FROM neighbourhoods WHERE ST_Covers(geom, ST_MakePoint(-79.3790, 43.6540)::geography)"));
    }

    [Fact]
    public async Task Refuses_a_file_that_is_clearly_incomplete()
    {
        var loader = new NeighbourhoodsLoader(ConnectionString, Serving(3).Factory, Log);
        await Assert.ThrowsAsync<InvalidDataException>(() => loader.LoadAsync(default));
        Assert.Equal(0L, await CountAsync("neighbourhoods"));
    }

    [Fact]
    public async Task Ingest_loads_them_when_empty_and_events_get_a_neighbourhood()
    {
        await AddSourceAsync("test-city");
        var serving = Serving(158);
        var (stdout, stderr) = (new StringWriter(), new StringWriter());
        string? Config(string key) => key == Afield.Ingest.Cli.DbUrlVariable ? ConnectionString : null;

        var code = await Afield.Ingest.Cli.RunAsync(["ingest", "--all"], Config,
            [FakeSource.Yielding("test-city", [Ev("1", "Jazz at the Hall", Evening(3))])],
            Microsoft.Extensions.Logging.Abstractions.NullLoggerFactory.Instance, stdout, stderr, default, serving.Factory, Clock);

        Assert.Equal(Afield.Ingest.Cli.Ok, code);
        Assert.Equal("Downtown Yonge East|Downtown Yonge East", await ScalarAsync<string>(
            "SELECT e.neighbourhood_name || '|' || n.name FROM events e JOIN venues v ON v.id = e.venue_id JOIN neighbourhoods n ON n.id = v.neighbourhood_id"));
    }

    /// <summary>A real <see cref="SharedHttp"/> over a handler that serves fixed bodies by URL.</summary>
    private sealed class ServingHttp(Dictionary<string, string> bodies)
    {
        public ISourceHttpFactory Factory { get; } = new SharedHttp(
            Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance, new HttpOptions(1000, RetryDelay: _ => TimeSpan.Zero),
            new FakeHandler((req, _) => Task.FromResult(bodies.TryGetValue(req.RequestUri!.ToString(), out var body)
                ? new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body) }
                : new HttpResponseMessage(HttpStatusCode.NotFound))));
    }
}
