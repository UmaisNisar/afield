using Afield.Domain;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;

namespace Afield.Tests.Pipeline;

[Collection("postgres")]
public class PipelineTests : PipelineTest
{
    private const string A = "test-city", B = "test-tm";

    protected override async Task SetUpAsync()
    {
        await base.SetUpAsync();
        await AddSourceAsync(A, reliability: 0.9m);
        await AddSourceAsync(B, kind: "api", images: true, reliability: 0.8m, interval: "24 hours");
    }

    private Task<string> RunStatusAsync(string key) => ScalarAsync<string>($"""
        SELECT r.status::text FROM source_runs r JOIN sources s ON s.id = r.source_id
        WHERE s.key = '{key}' ORDER BY r.id DESC LIMIT 1
        """);

    private Task<string> EventStatusAsync(string sourceEventId) => ScalarAsync<string>($"""
        SELECT e.status::text FROM events e JOIN source_records r ON r.event_id = e.id WHERE r.source_event_id = '{sourceEventId}'
        """);

    [Fact]
    public async Task A_run_creates_events_occurrences_venues_records_and_an_ok_run()
    {
        var source = FakeSource.Yielding(A, [
            Ev("1", "Jazz at the Hall", Evening(3)),
            Ev("2", "Folk Night", Evening(4), venue: "The Great Hall", lat: 43.6426, lng: -79.4208),
            Ev("3", "Past show", Evening(-5)), // rejected: all past
        ]);

        Assert.True(await RunAsync(source));

        Assert.Equal(2L, await CountAsync("events"));
        Assert.Equal(2L, await CountAsync("event_occurrences"));
        Assert.Equal(2L, await CountAsync("venues"));
        Assert.Equal(2L, await CountAsync("source_records WHERE event_id IS NOT NULL"));
        Assert.Equal("ok", await RunStatusAsync(A));
        Assert.Equal("3 2 0 0 1", await ScalarAsync<string>(
            "SELECT concat_ws(' ', fetched, created, updated, unchanged, rejected) FROM source_runs"));
        Assert.Equal(1L, await ScalarAsync<long>("SELECT (error_summary -> 'rejected' ->> 'AllPast')::bigint FROM source_runs"));
        Assert.Equal("Massey Hall|scheduled", await ScalarAsync<string>(
            "SELECT venue_name || '|' || status FROM events WHERE title = 'Jazz at the Hall'"));
        Assert.True(await ScalarAsync<bool>("SELECT quality > 0 AND quality_detail IS NOT NULL AND uniqueness IS NOT NULL FROM events LIMIT 1"));
    }

    [Fact]
    public async Task Rerunning_unchanged_data_counts_as_unchanged()
    {
        var events = new[] { Ev("1", "Jazz at the Hall", Evening(3)), Ev("2", "Blues Night", Evening(5)) };
        var source = FakeSource.Yielding(A, events, events);

        await RunAsync(source);
        Clock.Advance(TimeSpan.FromHours(7));
        await RunAsync(source);

        Assert.Equal("2 0 0 2", await ScalarAsync<string>(
            "SELECT concat_ws(' ', fetched, created, updated, unchanged) FROM source_runs ORDER BY id DESC LIMIT 1"));
        Assert.Equal(2L, await CountAsync("events"));
        Assert.Equal(Clock.UtcNow.UtcDateTime, await ScalarAsync<DateTime>("SELECT min(last_seen_at) FROM source_records"));
    }

    [Fact]
    public async Task A_rules_version_bump_updates_unchanged_payloads_once_then_they_are_unchanged()
    {
        var events = new[] { Ev("1", "Jazz at the Hall", Evening(3)), Ev("2", "Blues Night", Evening(5)) };
        var source = FakeSource.Yielding(A, events);
        await RunAsync(source);

        // As if stored by the previous rules version: same payload, older version in the hash.
        foreach (var e in events)
            await ExecAsync($"""
                UPDATE source_records SET payload_hash = '{Payload.Hash(Payload.Serialize(e), Payload.RulesVersion - 1)}'
                WHERE source_event_id = '{e.SourceEventId}'
                """);

        Clock.Advance(TimeSpan.FromHours(7));
        await RunAsync(source);
        Assert.Equal("2 0 2 0", await ScalarAsync<string>(
            "SELECT concat_ws(' ', fetched, created, updated, unchanged) FROM source_runs ORDER BY id DESC LIMIT 1"));
        Assert.Equal(0L, await CountAsync($"source_records WHERE payload_hash <> '{Payload.Hash(Payload.Serialize(events[0]))}' AND source_event_id = '1'"));

        Clock.Advance(TimeSpan.FromHours(7));
        await RunAsync(source);
        Assert.Equal("2 0 0 2", await ScalarAsync<string>(
            "SELECT concat_ws(' ', fetched, created, updated, unchanged) FROM source_runs ORDER BY id DESC LIMIT 1"));
        Assert.Equal(2L, await CountAsync("events"));
    }

    [Fact]
    public async Task A_record_missing_from_two_ok_runs_is_unlisted_and_restored_when_it_returns()
    {
        var both = new[] { Ev("1", "Jazz at the Hall", Evening(3)), Ev("2", "Blues Night", Evening(5)) };
        var source = FakeSource.Yielding(A, both, [both[0]], [both[0]], both);

        await RunAsync(source);
        Clock.Advance(TimeSpan.FromHours(7));
        await RunAsync(source);
        Assert.Equal("scheduled", await EventStatusAsync("2")); // one miss is not enough
        Clock.Advance(TimeSpan.FromHours(7));
        await RunAsync(source);
        Assert.Equal("unlisted", await EventStatusAsync("2"));
        Assert.Equal("scheduled", await EventStatusAsync("1"));

        Clock.Advance(TimeSpan.FromHours(7));
        await RunAsync(source);
        Assert.Equal("scheduled", await EventStatusAsync("2"));
        Assert.Equal(0L, await CountAsync("source_records WHERE missed_runs > 0"));
    }

    [Fact]
    public async Task A_failed_run_does_not_unlist_or_save_validators()
    {
        var both = new[] { Ev("1", "Jazz at the Hall", Evening(3)), Ev("2", "Blues Night", Evening(5)) };
        var fail = (Func<SourceContext, IAsyncEnumerable<SourceEvent>>)(_ => FakeSource.Yield([both[0]], new HttpRequestException("feed broke")));
        var source = new FakeSource(A, _ => FakeSource.Yield(both), fail, fail);
        Http.NextState["https://example.org/feed"] = new HttpValidators("\"v1\"", null);

        await RunAsync(source);
        Assert.Contains("v1", await ScalarAsync<string>($"SELECT http_state::text FROM sources WHERE key = '{A}'"));

        Http.NextState["https://example.org/feed"] = new HttpValidators("\"v2\"", null);
        for (var i = 0; i < 2; i++)
        {
            Clock.Advance(TimeSpan.FromHours(7));
            Assert.False(await RunAsync(source));
            Assert.Equal("failed", await RunStatusAsync(A));
        }

        Assert.Equal("scheduled", await EventStatusAsync("2"));
        Assert.Equal(0L, await CountAsync("source_records WHERE missed_runs > 0"));
        var state = await ScalarAsync<string>($"SELECT http_state::text FROM sources WHERE key = '{A}'");
        Assert.Contains("v1", state);
        Assert.DoesNotContain("v2", state);
    }

    [Fact]
    public async Task Source_unchanged_refreshes_last_seen_and_does_not_unlist()
    {
        var both = new[] { Ev("1", "Jazz at the Hall", Evening(3)), Ev("2", "Blues Night", Evening(5)) };
        var source = new FakeSource(A, _ => FakeSource.Yield(both), _ => FakeSource.Unchanged());

        await RunAsync(source);
        for (var i = 0; i < 3; i++)
        {
            Clock.Advance(TimeSpan.FromHours(7));
            Assert.True(await RunAsync(source));
        }

        Assert.Equal("ok 0 2", await ScalarAsync<string>(
            "SELECT concat_ws(' ', status, fetched, unchanged) FROM source_runs ORDER BY id DESC LIMIT 1"));
        Assert.Equal(0L, await CountAsync("events WHERE status = 'unlisted'"));
        Assert.Equal(0L, await CountAsync("source_records WHERE missed_runs > 0"));
        Assert.Equal(Clock.UtcNow.UtcDateTime, await ScalarAsync<DateTime>("SELECT min(last_seen_at) FROM source_records"));
    }

    [Fact]
    public async Task Source_unchanged_after_a_yield_fails_the_run()
    {
        var source = new FakeSource(A, _ => FakeSource.Yield([Ev("1", "Jazz at the Hall", Evening(3))], new SourceUnchangedException()));
        Assert.False(await RunAsync(source));
        Assert.Equal("failed", await RunStatusAsync(A));
    }

    [Fact]
    public async Task The_same_event_from_two_sources_merges_but_early_and_late_shows_stay_apart()
    {
        const string ticket = "https://www.ticketmaster.ca/event/abc";
        var city = FakeSource.Yielding(A, [Ev("c1", "Jazz at the Hall", Evening(3), ticket: ticket)]);
        var tm = FakeSource.Yielding(B, [
            // Same title, venue and ticket URL as c1 but 2.5 h later: only the early/late veto keeps it apart.
            Ev("t2", "Jazz at the Hall", Evening(3, 2.5), ticket: ticket),
            Ev("t1", "Jazz at the Hall", Evening(3, 0.25), ticket: ticket),
        ]);

        await RunAsync(city, tm);

        Assert.Equal(2L, await CountAsync("events"));
        Assert.Equal(1L, await ScalarAsync<long>(
            "SELECT count(DISTINCT event_id) FROM source_records WHERE source_event_id IN ('c1', 't1')"));
        Assert.Equal("merge", await ScalarAsync<string>("SELECT decision::text FROM event_merge_log"));
        Assert.True(await ScalarAsync<bool>("SELECT score >= 0.82 AND features ? 'title' FROM event_merge_log"));
        // The more reliable source's start wins; the 15-min-later listing of the same show is folded in.
        Assert.Equal(new[] { Evening(3).UtcDateTime }, await ScalarAsync<DateTime[]>(
            "SELECT array_agg(o.starts_at) FROM event_occurrences o JOIN source_records r ON r.event_id = o.event_id WHERE r.source_event_id = 'c1'"));
    }

    [Fact]
    public async Task A_dedup_override_pair_is_never_merged()
    {
        await ExecAsync($"""
            INSERT INTO dedup_overrides (source_key_a, source_event_id_a, source_key_b, source_event_id_b, decision)
            VALUES ('{A}', 'c1', '{B}', 't1', 'never_merge')
            """);
        const string ticket = "https://www.ticketmaster.ca/event/abc";
        var city = FakeSource.Yielding(A, [Ev("c1", "Jazz at the Hall", Evening(3), ticket: ticket)]);
        var tm = FakeSource.Yielding(B, [Ev("t1", "Jazz at the Hall", Evening(3), ticket: ticket)]);

        await RunAsync(city, tm);

        Assert.Equal(2L, await CountAsync("events"));
        Assert.Equal(0L, await CountAsync("event_merge_log WHERE decision = 'merge'"));
    }

    [Fact]
    public async Task Images_are_stored_only_for_sources_that_allow_them()
    {
        var city = FakeSource.Yielding(A, [Ev("c1", "Pottery Class", Evening(3), venue: "Clay Studio", lat: 43.6600, lng: -79.4000,
            image: "https://example.org/a.jpg")]);
        var tm = FakeSource.Yielding(B, [Ev("t1", "Rock Show", Evening(4), image: "https://s1.ticketm.net/b.jpg")]);

        await RunAsync(city, tm);

        Assert.True(await ScalarAsync<bool>("SELECT image IS NULL FROM events WHERE title = 'Pottery Class'"));
        Assert.Equal($"https://s1.ticketm.net/b.jpg|ok|Source {B}", await ScalarAsync<string>(
            "SELECT concat_ws('|', image ->> 'url', image ->> 'status', image ->> 'credit') FROM events WHERE title = 'Rock Show'"));
    }

    [Theory]
    [InlineData(1, "partial", true)]
    [InlineData(3, "failed", false)]
    public async Task Per_event_exceptions_make_a_run_partial_or_failed(int bad, string expected, bool ok)
    {
        var events = Enumerable.Range(0, 10).Select(i => i < bad
            // NaN can't be written as JSON, so storing this event's payload throws.
            ? Ev($"{i}", $"Broken {i}", Evening(3 + i)) with { Attributes = new Dictionary<string, object> { ["x"] = double.NaN } }
            : Ev($"{i}", $"Show number {i}", Evening(3 + i))).ToArray();

        Assert.Equal(ok, await RunAsync(FakeSource.Yielding(A, events)));

        Assert.Equal(expected, await RunStatusAsync(A));
        Assert.Equal(10 - bad, await CountAsync("events"));
        Assert.Equal(bad, await ScalarAsync<int>("SELECT (error_summary ->> 'event_errors')::int FROM source_runs"));
        Assert.Contains(Log.Lines, l => l.Contains("SourceEventId=0", StringComparison.Ordinal) && l.Contains("RunId=", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_failing_source_does_not_stop_the_others()
    {
        var broken = new FakeSource(A, _ => FakeSource.Yield([], new InvalidOperationException("source down")));
        var good = FakeSource.Yielding(B, [Ev("t1", "Rock Show", Evening(4))]);

        Assert.False(await RunAsync(broken, good));

        Assert.Equal("failed", await RunStatusAsync(A));
        Assert.Equal("ok", await RunStatusAsync(B));
        Assert.Equal(1L, await CountAsync("events"));
    }

    [Fact]
    public async Task Removed_future_occurrences_are_deleted_but_past_ones_kept()
    {
        var series = Ev("s", "Weekly Jam", Evening(3)) with
        {
            Occurrences = [new Occurrence(Evening(3)), new Occurrence(Evening(10)), new Occurrence(Evening(17))],
        };
        var source = FakeSource.Yielding(A, [series], [series with { Occurrences = [new Occurrence(Evening(10))] }]);

        await RunAsync(source);
        Clock.UtcNow = Evening(5);
        await RunAsync(source);

        // The Evening(3) one has ended, so it stays as history; Evening(17) is gone.
        Assert.Equal(new[] { Evening(3).UtcDateTime, Evening(10).UtcDateTime },
            await ScalarAsync<DateTime[]>("SELECT array_agg(starts_at ORDER BY starts_at) FROM event_occurrences"));
    }

    [Fact]
    public async Task Sources_that_are_not_due_are_skipped_unless_forced()
    {
        var source = FakeSource.Yielding(A, [Ev("1", "Jazz at the Hall", Evening(3))]);
        await RunAsync(source);
        Clock.Advance(TimeSpan.FromHours(1));

        await new Afield.Ingest.IngestPipeline(ConnectionString, [source], Http, Log, Clock).RunAsync(null, force: false, default);
        Assert.Equal(1L, await CountAsync("source_runs"));

        Clock.Advance(TimeSpan.FromHours(5)); // 6 h after the last ok run
        await new Afield.Ingest.IngestPipeline(ConnectionString, [source], Http, Log, Clock).RunAsync(null, force: false, default);
        Assert.Equal(2L, await CountAsync("source_runs"));
    }

    // ---- Review fixes -------------------------------------------------------------------------

    private static SourceEvent TmShow(string id = "t1") =>
        Ev(id, "Jazz at the Hall", Evening(3), image: "https://s1.ticketm.net/jazz.jpg", ticket: "https://www.ticketmaster.ca/event/jazz");

    private static SourceEvent Elsewhere(string id) =>
        Ev(id, "Comedy Night", Evening(9), venue: "Comedy Bar", lat: 43.6650, lng: -79.4250);

    [Fact]
    public async Task A_source_dropping_a_merged_event_takes_its_ticket_url_and_image_with_it()
    {
        var city = FakeSource.Yielding(A, [Ev("c1", "Jazz at the Hall", Evening(3))]);
        var tm = FakeSource.Yielding(B, [TmShow(), Elsewhere("t9")], [Elsewhere("t9")]);
        await RunAsync(city, tm);
        Assert.Equal("https://www.ticketmaster.ca/event/jazz", await ScalarAsync<string>(
            "SELECT e.ticket_url FROM events e JOIN source_records r ON r.event_id = e.id WHERE r.source_event_id = 'c1'"));

        for (var i = 0; i < 2; i++)
        {
            Clock.Advance(TimeSpan.FromHours(25));
            await RunAsync(city, tm);
        }

        Assert.Equal("scheduled|-|-", await ScalarAsync<string>("""
            SELECT e.status || '|' || coalesce(e.ticket_url, '-') || '|' || coalesce(e.image::text, '-') FROM events e
            JOIN source_records r ON r.event_id = e.id WHERE r.source_event_id = 'c1'
            """));
    }

    [Fact]
    public async Task A_partial_run_does_not_save_validators()
    {
        Http.NextState["https://example.org/feed"] = new HttpValidators("\"v1\"", null);
        var events = Enumerable.Range(0, 10).Select(i => i == 0
            ? Ev("0", "Broken", Evening(3)) with { Attributes = new Dictionary<string, object> { ["x"] = double.NaN } }
            : Ev($"{i}", $"Show number {i}", Evening(3 + i))).ToArray();

        await RunAsync(FakeSource.Yielding(A, events));

        Assert.Equal("partial", await RunStatusAsync(A));
        Assert.Equal("{}", await ScalarAsync<string>($"SELECT http_state::text FROM sources WHERE key = '{A}'"));
    }

    [Fact]
    public async Task The_shrink_guard_stops_a_feed_that_lost_its_coordinates_from_unlisting_everything()
    {
        var events = Enumerable.Range(0, 4).Select(i => Ev($"{i}", $"Show number {i}", Evening(3 + i))).ToArray();
        var broken = events.Select(e => e with { Latitude = null, Longitude = null }).ToArray();
        var source = FakeSource.Yielding(A, events, broken);

        await RunAsync(source);
        for (var i = 0; i < 2; i++)
        {
            Clock.Advance(TimeSpan.FromHours(7));
            Assert.True(await RunAsync(source));
        }

        Assert.Equal("partial|0|4", await ScalarAsync<string>("""
            SELECT concat_ws('|', status, error_summary -> 'shrink_guard' ->> 'seen', error_summary -> 'shrink_guard' ->> 'live')
            FROM source_runs ORDER BY id DESC LIMIT 1
            """));
        Assert.Equal(0L, await CountAsync("events WHERE status = 'unlisted'"));
        Assert.Equal(0L, await CountAsync("source_records WHERE missed_runs > 0"));
    }

    [Theory]
    [InlineData("Stand-up Comedy Showcase", 2)] // a different show now: split off
    [InlineData("Jazz at the Hall", 1)]         // only the price changed: still the same event
    public async Task A_changed_linked_record_is_rescored_against_its_event(string newTitle, long events)
    {
        var city = FakeSource.Yielding(A, [Ev("c1", "Jazz at the Hall", Evening(3))]);
        var tm = FakeSource.Yielding(B, [TmShow()], [TmShow() with { Title = newTitle, Price = new PriceInfo(PriceStatus.Paid, 30m, 80m) }]);
        await RunAsync(city, tm);
        Assert.Equal(1L, await CountAsync("events"));

        Clock.Advance(TimeSpan.FromHours(25));
        await RunAsync(city, tm);

        Assert.Equal(events, await CountAsync("events"));
        Assert.Equal(events, await ScalarAsync<long>("SELECT count(DISTINCT event_id) FROM source_records"));
    }

    [Fact]
    public async Task A_never_merge_pair_already_merged_is_split_on_the_next_run()
    {
        var city = FakeSource.Yielding(A, [Ev("c1", "Jazz at the Hall", Evening(3))]);
        var tm = FakeSource.Yielding(B, [TmShow()]);
        await RunAsync(city, tm);
        Assert.Equal(1L, await CountAsync("events"));

        await ExecAsync($"""
            INSERT INTO dedup_overrides (source_key_a, source_event_id_a, source_key_b, source_event_id_b, decision)
            VALUES ('{A}', 'c1', '{B}', 't1', 'never_merge')
            """);
        Clock.Advance(TimeSpan.FromHours(25));
        await RunAsync(city, tm);

        Assert.Equal(2L, await ScalarAsync<long>("SELECT count(DISTINCT event_id) FROM source_records"));
        Assert.True(await ScalarAsync<bool>(
            "SELECT e.image IS NULL FROM events e JOIN source_records r ON r.event_id = e.id WHERE r.source_event_id = 'c1'"));
    }

    [Fact]
    public async Task An_event_that_has_ended_is_not_unlisted_when_the_feed_drops_it()
    {
        var source = FakeSource.Yielding(A, [Ev("past", "Jazz at the Hall", Evening(1)), Ev("2", "Blues Night", Evening(10))],
            [Ev("2", "Blues Night", Evening(10))]);
        await RunAsync(source);

        Clock.UtcNow = Evening(2);
        await RunAsync(source);
        Clock.Advance(TimeSpan.FromHours(7));
        await RunAsync(source);

        Assert.Equal("scheduled", await EventStatusAsync("past"));
        Assert.Equal(0L, await CountAsync("source_records WHERE missed_runs > 0"));
    }

    [Fact]
    public async Task Runs_left_open_for_over_an_hour_are_closed_as_abandoned()
    {
        await ExecAsync($"""
            INSERT INTO source_runs (source_id, started_at)
            SELECT id, ts FROM sources, (VALUES (timestamptz '{T0.AddHours(-2):O}'), (timestamptz '{T0.AddMinutes(-10):O}')) t(ts)
            WHERE key = '{A}'
            """);

        await RunAsync();

        Assert.Equal("failed:abandoned,:", await ScalarAsync<string>(
            "SELECT string_agg(coalesce(status::text, '') || ':' || coalesce(error_summary ->> 'reason', ''), ',' ORDER BY started_at) FROM source_runs"));
    }
}
