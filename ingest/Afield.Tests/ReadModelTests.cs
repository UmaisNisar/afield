using Npgsql;

namespace Afield.Tests;

/// <summary>
/// The read-model views (0004, EVENT_DATA_MODEL §8) are the web tier's contract. The column lists
/// below are frozen: M3's web contract test mirrors them, and changing one needs a new migration.
/// </summary>
[Collection("postgres")]
public class ReadModelTests : PostgresTest
{
    protected override Task SetUpAsync() => Runner.ApplyAsync(MigrationsDir, default);

    private static readonly string[] Views = ["v_feed_candidates", "v_event_detail", "v_event_status", "v_search"];

    private const string Tstz = "timestamp with time zone";

    public static TheoryData<string, string[]> Contract => new()
    {
        { "v_feed_candidates", [
            "occurrence_id bigint", "event_id uuid", "slug text", "title text", "summary text", "summary_provenance text",
            "category text", "subcategories text[]", "kind text", $"starts_at {Tstz}", $"ends_at {Tstz}",
            $"effective_ends_at {Tstz}", "all_day boolean", "hours text", "lat double precision", "lng double precision",
            "venue_name text", "neighbourhood_name text", "price_status text", "price_min numeric", "price_max numeric",
            "currency character", "image jsonb", "quality numeric", "uniqueness numeric", "attributes jsonb",
            "duplicate_group uuid", "source_keys text[]", $"last_verified_at {Tstz}", $"final_ends_at {Tstz}"] },
        { "v_event_detail", [
            "event_id uuid", "slug text", "title text", "summary text", "summary_provenance text", "description text",
            "category text", "subcategories text[]", "kind text", "status text", "venue_name text", "venue_address text",
            "venue_website text", "lat double precision", "lng double precision", "neighbourhood_name text",
            "price_status text", "price_min numeric", "price_max numeric", "currency character", "image jsonb",
            "primary_url text", "ticket_url text", "fact_attributes jsonb", "occurrences jsonb", "sources jsonb",
            $"last_verified_at {Tstz}", "quality numeric"] },
        { "v_event_status", [
            "event_id uuid", "title text", "status text", $"next_starts_at {Tstz}", $"next_ends_at {Tstz}",
            $"last_verified_at {Tstz}"] },
        { "v_search", [
            "event_id uuid", "slug text", "title text", "category text", "venue_name text", "neighbourhood_name text",
            "search tsvector", $"next_starts_at {Tstz}", "quality numeric", $"next_ends_at {Tstz}", "next_all_day boolean",
            "kind text", "price_status text", "price_min numeric", "price_max numeric", "currency character",
            "lat double precision", "lng double precision", "source_keys text[]"] },
    };

    [Theory]
    [MemberData(nameof(Contract))]
    public async Task View_columns_match_the_contract(string view, string[] expected)
    {
        var actual = await ScalarAsync<string[]>(
            "SELECT array_agg(column_name || ' ' || CASE WHEN data_type = 'ARRAY' THEN substr(udt_name, 2) || '[]' ELSE data_type END " +
            $"ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '{view}'");
        Assert.Equal(expected, actual);
    }

    [Fact]
    public async Task Feed_excludes_ended_archived_low_quality_cancelled_unlisted_and_far_events()
    {
        await EventAsync("live");
        await EventAsync("at-threshold", quality: "0.350");
        await EventAsync("day-34", start: "now() + interval '34 days'");
        await EventAsync("ended", start: "now() - interval '5 hours'", end: "now() - interval '1 hour'");
        await EventAsync("no-end-4h-ago", start: "now() - interval '4 hours'");  // effective end 1 h ago
        await EventAsync("archived", archived: true);
        await EventAsync("low-quality", quality: "0.349");
        await EventAsync("cancelled", status: "cancelled");
        await EventAsync("unlisted", status: "unlisted");
        await EventAsync("day-36", start: "now() + interval '36 days'");

        Assert.Equal(["at-threshold", "day-34", "live"], await TitlesAsync("v_feed_candidates"));
    }

    [Fact]
    public async Task Exhibition_that_started_last_month_and_ends_next_month_is_in_the_feed()
    {
        var id = await EventAsync("exhibition", start: "now() - interval '30 days'", end: "now() + interval '30 days'");

        Assert.Equal(["exhibition"], await TitlesAsync("v_feed_candidates"));
        Assert.True(await ScalarAsync<bool>($"SELECT next_starts_at < now() FROM v_event_status WHERE event_id = '{id}'"));
    }

    [Fact]
    public async Task Cancelled_and_unlisted_events_stay_in_detail_and_status_but_archived_do_not()
    {
        await EventAsync("live");
        await EventAsync("cancelled", status: "cancelled");
        await EventAsync("unlisted", status: "unlisted");
        var ended = await EventAsync("ended", start: "now() - interval '5 hours'", end: "now() - interval '1 hour'");
        await EventAsync("archived", archived: true);

        string[] expected = ["cancelled", "ended", "live", "unlisted"];
        Assert.Equal(expected, await TitlesAsync("v_event_detail"));
        Assert.Equal(expected, await TitlesAsync("v_event_status"));
        Assert.Equal("cancelled", await ScalarAsync<string>("SELECT status FROM v_event_status WHERE title = 'cancelled'"));
        // Nothing upcoming: the web moves a saved event to Past.
        Assert.Equal(0L, await ScalarAsync<long>($"SELECT count(next_starts_at) + count(next_ends_at) FROM v_event_status WHERE event_id = '{ended}'"));
        Assert.Equal("[]", await ScalarAsync<string>($"SELECT occurrences::text FROM v_event_detail WHERE event_id = '{ended}'"));
    }

    [Fact]
    public async Task Search_keeps_low_quality_but_only_scheduled_live_events_with_an_upcoming_occurrence()
    {
        await EventAsync("live");
        await EventAsync("low-quality", quality: "0.100");
        await EventAsync("cancelled", status: "cancelled");
        await EventAsync("archived", archived: true);
        await EventAsync("ended", start: "now() - interval '5 hours'", end: "now() - interval '1 hour'");

        Assert.Equal(["live", "low-quality"], await TitlesAsync("v_search"));
        Assert.Equal(1L, await ScalarAsync<long>("SELECT count(*) FROM v_search WHERE search @@ websearch_to_tsquery('english', 'quality')"));
    }

    [Fact]
    public async Task Image_is_exposed_only_when_its_status_is_ok()
    {
        foreach (var status in new[] { "ok", "rejected", "none" })
        {
            var id = await EventAsync(status);
            await ExecAsync($$"""UPDATE events SET image = '{"url": "https://example.test/i.jpg", "status": "{{status}}"}' WHERE id = '{{id}}'""");
        }
        await EventAsync("no-image");

        foreach (var view in new[] { "v_feed_candidates", "v_event_detail" })
        {
            Assert.Equal(["ok"], await ScalarAsync<string[]>($"SELECT array_agg(title) FROM {view} WHERE image IS NOT NULL"));
        }
    }

    [Fact]
    public async Task Fact_attributes_drop_rule_and_ai_provenance_but_the_feed_keeps_all_for_ranking()
    {
        var id = await EventAsync("attrs");
        await ExecAsync($$$"""
            UPDATE events SET attributes = '{"age": {"v": "19+", "p": "source"}, "setting": {"v": "indoor", "p": "venue"},
              "solo_friendly": {"v": true, "p": "rule:category"}, "social": {"v": "high", "p": "ai:2026-12"}}' WHERE id = '{{{id}}}'
            """);
        var bad = await EventAsync("array-attrs");
        await ExecAsync($"UPDATE events SET attributes = '[1, 2]' WHERE id = '{bad}'");

        Assert.Equal(["age", "setting"], await ScalarAsync<string[]>(
            $"SELECT array_agg(k ORDER BY k) FROM v_event_detail, jsonb_object_keys(fact_attributes) k WHERE event_id = '{id}'"));
        Assert.Equal(4, await ScalarAsync<int>($"SELECT count(*)::int FROM v_feed_candidates, jsonb_object_keys(attributes) WHERE event_id = '{id}'"));
        Assert.Equal("{}", await ScalarAsync<string>($"SELECT fact_attributes::text FROM v_event_detail WHERE event_id = '{bad}'"));
    }

    [Fact]
    public async Task Duplicate_group_is_set_on_both_sides_of_a_possible_duplicate_pair_only()
    {
        var a = await EventAsync("a");
        var b = await EventAsync("b");
        var merged = await EventAsync("merged");
        await EventAsync("alone");
        await ExecAsync("INSERT INTO event_merge_log (event_id, candidate_event_id, decision, score, features) VALUES " +
                        $"('{a}', '{b}', 'possible_duplicate', 0.7, '{{}}'), ('{merged}', '{a}', 'merge', 0.9, '{{}}')");

        Assert.Equal(["a", "b"], await ScalarAsync<string[]>(
            $"SELECT array_agg(title ORDER BY title) FROM v_feed_candidates WHERE duplicate_group = least('{a}'::uuid, '{b}'::uuid)"));
        Assert.Equal(2L, await ScalarAsync<long>("SELECT count(*) FROM v_feed_candidates WHERE duplicate_group IS NULL"));
    }

    [Fact]
    public async Task Detail_occurrences_are_upcoming_ordered_utc_and_capped_at_60()
    {
        var id = await EventAsync("series", start: "now() - interval '2 days'", end: "now() - interval '2 days' + interval '1 hour'");
        // Inserted newest first, so the view's ORDER BY is what puts them in order.
        await ExecAsync("INSERT INTO event_occurrences (event_id, starts_at) " +
                        $"SELECT '{id}', timestamptz '2099-01-01 18:00Z' + make_interval(days => d) FROM generate_series(70, 1, -1) d");

        Assert.Equal(60, await ScalarAsync<int>($"SELECT jsonb_array_length(occurrences) FROM v_event_detail WHERE event_id = '{id}'"));
        Assert.Equal("2099-01-02T18:00:00Z", await ScalarAsync<string>($"SELECT occurrences->0->>'starts_at' FROM v_event_detail WHERE event_id = '{id}'"));
        Assert.True(await ScalarAsync<bool>(
            "SELECT bool_and((o->>'starts_at')::timestamptz = timestamptz '2099-01-01 18:00Z' + make_interval(days => i::int)) " +
            $"FROM v_event_detail, jsonb_array_elements(occurrences) WITH ORDINALITY x(o, i) WHERE event_id = '{id}'"));
    }

    [Fact]
    public async Task Detail_sources_carry_name_attribution_and_record_url()
    {
        var id = await EventAsync("from-tpl");
        await ExecAsync("INSERT INTO source_records (source_id, source_event_id, event_id, source_url) " +
                        $"SELECT id, 'tpl-1', '{id}', 'https://tpl.test/e/1' FROM sources WHERE key = 'tpl-events'");

        Assert.Equal(
            """[{"key": "tpl-events", "url": "https://tpl.test/e/1", "name": "Toronto Public Library programs", "attribution": "Contains information licensed under the Open Government Licence – Toronto."}]""",
            await ScalarAsync<string>($"SELECT sources::text FROM v_event_detail WHERE event_id = '{id}'"));
    }

    [Fact]
    public async Task Feed_and_search_carry_sorted_distinct_source_keys_and_search_covers_the_description()
    {
        var both = await EventAsync("both");
        var none = await EventAsync("none");
        await ExecAsync("INSERT INTO source_records (source_id, source_event_id, event_id) " +
                        $"SELECT id, 'k-' || key, '{both}' FROM sources WHERE key IN ('tpl-events', 'toronto-open-data-events')");
        await ExecAsync($"UPDATE events SET description = 'An evening of zydeco and bluegrass' WHERE id = '{both}'");

        foreach (var view in new[] { "v_feed_candidates", "v_search" })
        {
            Assert.Equal(["toronto-open-data-events", "tpl-events"],
                await ScalarAsync<string[]>($"SELECT source_keys FROM {view} WHERE event_id = '{both}' LIMIT 1"));
            Assert.Empty(await ScalarAsync<string[]>($"SELECT source_keys FROM {view} WHERE event_id = '{none}' LIMIT 1"));
        }
        Assert.Equal("both", await ScalarAsync<string>(
            "SELECT title FROM v_search WHERE search @@ websearch_to_tsquery('english', 'zydeco')"));
    }

    [Fact]
    public async Task Final_end_covers_occurrences_beyond_the_35_day_window()
    {
        var id = await EventAsync("monthly", start: "now() + interval '2 days'", end: "now() + interval '2 days 2 hours'");
        await ExecAsync($"INSERT INTO event_occurrences (event_id, starts_at, ends_at) VALUES ('{id}', now() + interval '60 days', now() + interval '60 days 2 hours')");

        Assert.Equal(1L, await ScalarAsync<long>($"SELECT count(*) FROM v_feed_candidates WHERE event_id = '{id}'"));
        Assert.True(await ScalarAsync<bool>(
            $"SELECT final_ends_at > now() + interval '59 days' FROM v_feed_candidates WHERE event_id = '{id}'"));
    }

    [Fact]
    public async Task Read_login_can_select_every_view_and_no_table()
    {
        // spatial_ref_sys is PostGIS reference data that PostGIS itself grants to PUBLIC.
        Assert.Equal(0L, await ScalarAsync<long>(
            "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' " +
            "AND c.relkind IN ('r', 'p') AND c.relname <> 'spatial_ref_sys' AND has_table_privilege('afield_read', c.oid, 'SELECT')"));
        var viewList = string.Join(", ", Views.Select(v => $"'{v}'"));
        Assert.Equal(0L, await ScalarAsync<long>(
            $"SELECT count(*) FROM unnest(ARRAY[{viewList}]) v WHERE has_table_privilege('afield_write', v, 'INSERT, UPDATE, DELETE')"));

        await EventAsync("visible");
        var login = DbName + "_web";
        var password = Guid.NewGuid().ToString("N");
        await ExecAsync($"CREATE ROLE {login} LOGIN PASSWORD '{password}' IN ROLE afield_read");
        try
        {
            var asWeb = new NpgsqlConnectionStringBuilder(ConnectionString) { Username = login, Password = password }.ConnectionString;
            await using var conn = new NpgsqlConnection(asWeb);
            await conn.OpenAsync();
            foreach (var view in Views)
            {
                await using var ok = new NpgsqlCommand($"SELECT count(*) FROM {view}", conn);
                Assert.Equal(1L, (long)(await ok.ExecuteScalarAsync())!);
            }
            foreach (var table in new[] { "events", "dedup_overrides" })
            {
                await using var denied = new NpgsqlCommand($"SELECT * FROM {table}", conn);
                var e = await Assert.ThrowsAsync<PostgresException>(() => denied.ExecuteScalarAsync());
                Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, e.SqlState);
            }
        }
        finally
        {
            await ExecAsync($"DROP ROLE {login}");
        }
    }

    private Task<string[]> TitlesAsync(string view) =>
        ScalarAsync<string[]>($"SELECT coalesce(array_agg(DISTINCT title ORDER BY title), '{{}}') FROM {view}");

    /// <summary>An event with one occurrence. Arguments are SQL expressions (test data only).</summary>
    private async Task<Guid> EventAsync(string title, string start = "now() + interval '1 day'", string end = "NULL",
        string status = "scheduled", string quality = "0.500", bool archived = false)
    {
        var id = await ScalarAsync<Guid>(
            "INSERT INTO events (title, slug, category, status, quality, archived_at) " +
            $"VALUES ('{title}', '{title}', 'family', '{status}', {quality}, {(archived ? "now()" : "NULL")}) RETURNING id");
        await ExecAsync($"INSERT INTO event_occurrences (event_id, starts_at, ends_at) VALUES ('{id}', {start}, {end})");
        return id;
    }
}
