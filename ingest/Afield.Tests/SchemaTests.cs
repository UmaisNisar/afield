using Afield.Domain;
using Npgsql;

namespace Afield.Tests;

[Collection("postgres")]
public class SchemaTests : PostgresTest
{
    protected override Task SetUpAsync() => Runner.ApplyAsync(MigrationsDir, default);

    private Task<string[]> NamesAsync(string sql) => ScalarAsync<string[]>($"SELECT coalesce(array_agg(n ORDER BY n), '{{}}') FROM ({sql}) s(n)");

    [Fact]
    public async Task Extensions_are_installed()
    {
        var names = await NamesAsync("SELECT extname::text FROM pg_extension");
        Assert.Contains("postgis", names);
        Assert.Contains("pg_trgm", names);
        Assert.DoesNotContain("btree_gist", names);
    }

    [Fact]
    public async Task Geography_insert_and_ST_DWithin_work()
    {
        // Massey Hall, and a point about 160 m away near Yonge-Dundas.
        await ExecAsync("INSERT INTO venues (name, geom) VALUES ('Massey Hall', ST_MakePoint(-79.3790, 43.6540)::geography)");
        const string near = "SELECT count(*) FROM venues WHERE ST_DWithin(geom, ST_MakePoint(-79.3807, 43.6532)::geography, {0})";
        Assert.Equal(1L, await ScalarAsync<long>(string.Format(null, near, 300)));
        Assert.Equal(0L, await ScalarAsync<long>(string.Format(null, near, 100)));
    }

    [Fact]
    public async Task Expected_tables_exist_and_weather_snapshots_does_not()
    {
        var tables = await NamesAsync("SELECT tablename::text FROM pg_tables WHERE schemaname = 'public'");
        string[] expected = ["sources", "source_runs", "source_records", "venues", "neighbourhoods", "events",
            "event_occurrences", "event_merge_log", "parking_facilities", "transit_stations", "geocode_cache", "schema_migrations",
            "dedup_overrides"];
        Assert.All(expected, t => Assert.Contains(t, tables));
        Assert.DoesNotContain("weather_snapshots", tables);
    }

    [Fact]
    public async Task Enum_labels_match_domain_keys()
    {
        Task<string[]> Labels(string type) => ScalarAsync<string[]>(
            $"SELECT array_agg(enumlabel::text ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = '{type}'::regtype");

        Assert.Equal(Enum.GetValues<EventCategory>().Select(v => v.Key()), await Labels("event_category"));
        Assert.Equal(Enum.GetValues<EventStatus>().Select(v => v.Key()), await Labels("event_status"));
        Assert.Equal(Enum.GetValues<EventKind>().Select(v => v.Key()), await Labels("event_kind"));
        Assert.Equal(Enum.GetValues<PriceStatus>().Select(v => v.Key()), await Labels("price_status"));
    }

    [Fact]
    public async Task Key_indexes_exist()
    {
        var indexes = await NamesAsync("SELECT indexname::text FROM pg_indexes WHERE schemaname = 'public'");
        string[] expected = ["event_occurrences_time_idx", "event_occurrences_range_idx", "events_geom_idx",
            "events_search_idx", "events_title_trgm_idx", "events_feed_idx", "source_records_source_id_source_event_id_key",
            "event_occurrences_event_id_starts_at_key", "venues_match_name_trgm_idx", "source_records_source_last_seen_idx",
            "event_merge_log_candidate_idx", "dedup_overrides_pair_key"];
        Assert.All(expected, i => Assert.Contains(i, indexes));
    }

    [Fact]
    public async Task Roles_are_nologin_groups_with_the_right_grants()
    {
        Assert.Equal(0L, await ScalarAsync<long>("SELECT count(*) FROM pg_roles WHERE rolname IN ('afield_read','afield_write') AND rolcanlogin"));
        Assert.Equal(2L, await ScalarAsync<long>("SELECT count(*) FROM pg_roles WHERE rolname IN ('afield_read','afield_write')"));
        Assert.True(await ScalarAsync<bool>("SELECT has_table_privilege('afield_write', 'events', 'SELECT, INSERT, UPDATE, DELETE')"));
        Assert.False(await ScalarAsync<bool>("SELECT has_table_privilege('afield_write', 'schema_migrations', 'INSERT')"));
        await ExecAsync("CREATE TABLE later_table (id int)"); // default privileges cover future tables
        Assert.True(await ScalarAsync<bool>("SELECT has_table_privilege('afield_write', 'later_table', 'SELECT, INSERT')"));
        Assert.False(await ScalarAsync<bool>("SELECT has_table_privilege('afield_read', 'later_table', 'SELECT')"));
    }

    [Theory]
    [InlineData("events")]
    [InlineData("source_records")]
    [InlineData("dedup_overrides")]
    public async Task Read_group_member_cannot_select_tables(string table)
    {
        var member = DbName + "_reader";
        await ExecAsync($"CREATE ROLE {member} NOLOGIN IN ROLE afield_read");
        try
        {
            var e = await Assert.ThrowsAsync<PostgresException>(() => ExecAsync($"SET ROLE {member}; SELECT * FROM {table}"));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, e.SqlState);
        }
        finally
        {
            await ExecAsync($"DROP ROLE {member}");
        }
    }

    [Fact]
    public async Task Event_at_exactly_the_feed_threshold_matches_the_feed_predicate()
    {
        var id = await InsertEventAsync();
        await ExecAsync($"UPDATE events SET quality = 0.350 WHERE id = '{id}'");
        Assert.Equal(1L, await ScalarAsync<long>($"SELECT count(*) FROM events WHERE id = '{id}' AND status = 'scheduled' AND quality >= 0.35"));
    }

    [Fact]
    public async Task All_day_occurrence_without_end_lasts_the_day()
    {
        var id = await InsertEventAsync();
        await ExecAsync($"INSERT INTO event_occurrences (event_id, starts_at, all_day) VALUES ('{id}', '2026-12-05T05:00:00Z', true)");
        Assert.Equal(DateTime.Parse("2026-12-06T05:00:00Z").ToUniversalTime(),
            (await ScalarAsync<DateTime>($"SELECT effective_ends_at FROM event_occurrences WHERE event_id = '{id}'")).ToUniversalTime());
    }

    [Fact]
    public async Task Writers_have_no_dml_on_postgis_metadata_views()
    {
        Assert.False(await ScalarAsync<bool>("SELECT has_table_privilege('afield_write', 'geometry_columns', 'INSERT')"));
        Assert.False(await ScalarAsync<bool>("SELECT has_table_privilege('afield_write', 'geography_columns', 'DELETE')"));
    }

    [Fact]
    public async Task Occurrence_without_end_counts_as_three_hours_long()
    {
        var id = await InsertEventAsync();
        await ExecAsync($"INSERT INTO event_occurrences (event_id, starts_at) VALUES ('{id}', now() - interval '4 hours'), ('{id}', now() - interval '1 hour')");
        const string overlapping = "SELECT array_agg(round(extract(epoch FROM now() - starts_at) / 3600)) FROM event_occurrences " +
            "WHERE tstzrange(starts_at, effective_ends_at, '[]') && tstzrange(now(), now() + interval '1 day', '[]')";
        Assert.Equal(new[] { 1m }, await ScalarAsync<decimal[]>(overlapping));
    }

    [Theory]
    [InlineData("INSERT INTO event_occurrences (event_id, starts_at, ends_at) VALUES ('{0}', now(), now() - interval '1 hour')")]
    [InlineData("UPDATE events SET quality = 1.5 WHERE id = '{0}'")]
    [InlineData("UPDATE events SET price_min = 50, price_max = 10 WHERE id = '{0}'")]
    [InlineData("UPDATE events SET summary_provenance = 'guess' WHERE id = '{0}'")]
    public async Task Check_constraints_reject_bad_rows(string sqlTemplate)
    {
        var id = await InsertEventAsync();
        var e = await Assert.ThrowsAsync<PostgresException>(() => ExecAsync(string.Format(null, sqlTemplate, id)));
        Assert.Equal(PostgresErrorCodes.CheckViolation, e.SqlState);
    }

    [Fact]
    public async Task Search_column_is_generated_from_title_venue_and_subcategories()
    {
        var id = await InsertEventAsync();
        Assert.True(await ScalarAsync<bool>($"SELECT search @@ websearch_to_tsquery('english', 'market rex') FROM events WHERE id = '{id}'"));
    }

    [Fact]
    public async Task Feed_index_excludes_archived_events()
    {
        var def = await ScalarAsync<string>("SELECT pg_get_indexdef('events_feed_idx'::regclass)");
        Assert.Contains("archived_at IS NULL", def, StringComparison.Ordinal);
        Assert.Contains("quality >= 0.35", def, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Sources_are_seeded_with_empty_http_state()
    {
        Assert.Equal(["ticketmaster", "toronto-open-data-events", "tpl-events"],
            await NamesAsync("SELECT key FROM sources WHERE enabled AND http_state = '{}' AND licence_note <> '' AND attribution <> ''"));
        Assert.Equal(["ticketmaster"], await NamesAsync("SELECT key FROM sources WHERE images_allowed"));
        Assert.Equal("24:00:00", await ScalarAsync<string>("SELECT sync_interval::text FROM sources WHERE key = 'ticketmaster'"));
    }

    [Fact]
    public async Task New_event_columns_default_to_live_and_unscored()
    {
        var id = await InsertEventAsync();
        Assert.Equal(0L, await ScalarAsync<long>($"SELECT count(archived_at) + count(quality_detail) FROM events WHERE id = '{id}'"));
    }

    [Fact]
    public async Task Missed_runs_starts_at_zero_and_cannot_go_negative()
    {
        await ExecAsync("INSERT INTO source_records (source_id, source_event_id) SELECT id, 'x1' FROM sources WHERE key = 'tpl-events'");
        Assert.Equal((short)0, await ScalarAsync<short>("SELECT missed_runs FROM source_records WHERE source_event_id = 'x1'"));
        var e = await Assert.ThrowsAsync<PostgresException>(() => ExecAsync("UPDATE source_records SET missed_runs = -1"));
        Assert.Equal(PostgresErrorCodes.CheckViolation, e.SqlState);
    }

    private const string Override = "INSERT INTO dedup_overrides (source_key_a, source_event_id_a, source_key_b, source_event_id_b, decision) VALUES ";

    [Theory]
    [InlineData("('tpl-events', '1', 'ticketmaster', '9', 'never_merge')", PostgresErrorCodes.CheckViolation)]  // a > b
    [InlineData("('tpl-events', '2', 'tpl-events', '1', 'never_merge')", PostgresErrorCodes.CheckViolation)]    // same key, ids reversed
    [InlineData("('tpl-events', '1', 'tpl-events', '1', 'never_merge')", PostgresErrorCodes.CheckViolation)]    // a pair with itself
    [InlineData("('ticketmaster', '9', 'tpl-events', '1', 'merge')", PostgresErrorCodes.CheckViolation)]
    [InlineData("('ticketmaster', '9', 'tpl-events', '1', 'never_merge')", PostgresErrorCodes.UniqueViolation)] // already stored
    public async Task Dedup_overrides_accept_only_ordered_unique_never_merge_pairs(string values, string sqlState)
    {
        await ExecAsync(Override + "('ticketmaster', '9', 'tpl-events', '1', 'never_merge')");
        var e = await Assert.ThrowsAsync<PostgresException>(() => ExecAsync(Override + values));
        Assert.Equal(sqlState, e.SqlState);
    }

    [Fact]
    public async Task Dedup_override_pair_order_is_bytewise_whatever_the_database_collation()
    {
        // In C order 'Z' < 'a'; a linguistic collation would order them the other way.
        await ExecAsync(Override + "('tpl-events', 'Z1', 'tpl-events', 'a1', 'never_merge')");
        Assert.Equal(["C", "C", "C", "C"], await ScalarAsync<string[]>(
            "SELECT array_agg(collation_name::text ORDER BY column_name) FROM information_schema.columns " +
            "WHERE table_name = 'dedup_overrides' AND column_name ~ '^source_'"));
    }

    private Task<Guid> InsertEventAsync() => ScalarAsync<Guid>(
        "INSERT INTO events (title, slug, category, venue_name, subcategories) " +
        "VALUES ('Jazz Night', 'jazz-night', 'music-nightlife', 'The Rex', '{jazz,night-market}') RETURNING id");
}
