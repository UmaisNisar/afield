using System.Net;
using System.Text.Json.Nodes;
using Afield.Ingest;
using Afield.Ingest.Enrichment;
using Afield.Tests.Pipeline;
using Npgsql;

namespace Afield.Tests.Enrichment;

/// <summary>A scripted model: each call answers from the prompt's items (or throws). Records every prompt.</summary>
internal sealed class FakeModel(Func<JsonObject[], int, AiResult> answer, int cap = 15) : IAiModel
{
    public string ModelId => AiOptions.DefaultModel;
    public int Requests { get; private set; }
    public int TokensIn { get; private set; }
    public int TokensOut { get; private set; }
    public Func<int, Task>? BeforeSend { get; set; }
    public List<JsonObject[]> Batches { get; } = [];

    public async Task<AiResult> GenerateAsync(AiPrompt prompt, CancellationToken ct)
    {
        if (Requests >= cap) throw new AiCapException(cap);
        Requests++;
        if (BeforeSend is not null) await BeforeSend(Requests);
        var items = JsonNode.Parse(prompt.User)!["items"]!.AsArray().Select(i => i!.AsObject()).ToArray();
        Batches.Add(items);
        var r = answer(items, Requests - 1);
        (TokensIn, TokensOut) = (TokensIn + r.TokensIn, TokensOut + r.TokensOut);
        return r;
    }

    /// <summary>Every item labelled the same way (plus an optional summary for those asked), 1,000 tokens in and 200 out.</summary>
    public static AiResult Label(JsonObject[] items, string topic = "games-hobbies", string setting = "indoor", string social = "social",
        Func<JsonObject, string?>? summary = null, Func<JsonObject, JsonObject, JsonObject?>? edit = null)
    {
        var answers = new JsonArray();
        foreach (var item in items)
        {
            var a = new JsonObject { ["id"] = (string?)item["id"], ["topics"] = new JsonArray(topic), ["setting"] = setting, ["social"] = social };
            if (item["summarise"] is not null && summary?.Invoke(item) is { } s) a["summary"] = s;
            if ((edit is null ? a : edit(item, a)) is { } kept) answers.Add(kept);
        }
        return new AiResult(new JsonObject { ["items"] = answers }.ToJsonString(), 1000, 200);
    }
}

[Collection("postgres")]
public class EnricherTests : PipelineTest
{
    private readonly StringWriter _out = new();

    private AiOptions Options(int perRun = 15, int batch = 30, bool summaries = false) =>
        new() { MaxRequestsPerRun = perRun, BatchSize = batch, SummariesEnabled = summaries };

    private Task<string> RunAsync(FakeModel? model, AiOptions? options = null) =>
        new Enricher(ConnectionString, options ?? Options(), Log, Clock, _out).RunAsync(model is null ? null : _ => model, CancellationToken.None);

    /// <summary>A live event starting <paramref name="hours"/> after T0, at a library branch, with no description (like TPL).</summary>
    private async Task<Guid> EventAsync(string title, double hours = 48, string? description = null, string category = "learn-make",
        string attributes = "{}", string[]? tags = null, string venue = "Weston Library")
    {
        await using var conn = new NpgsqlConnection(ConnectionString);
        await conn.OpenAsync();
        await using var cmd = new NpgsqlCommand("""
            WITH e AS (INSERT INTO events (title, slug, category, subcategories, venue_name, description, attributes, quality)
                       VALUES (@title, 'x', CAST(@category AS event_category), @tags, @venue, @description, CAST(@attributes AS jsonb), 0.6)
                       RETURNING id)
            INSERT INTO event_occurrences (event_id, starts_at) SELECT id, @start FROM e RETURNING event_id
            """, conn);
        cmd.Parameters.AddWithValue("title", title);
        cmd.Parameters.AddWithValue("category", category);
        cmd.Parameters.AddWithValue("tags", tags ?? ["chess"]);
        cmd.Parameters.AddWithValue("venue", venue);
        cmd.Parameters.AddWithValue("description", (object?)description ?? DBNull.Value);
        cmd.Parameters.AddWithValue("attributes", attributes);
        cmd.Parameters.AddWithValue("start", T0.AddHours(hours));
        return (Guid)(await cmd.ExecuteScalarAsync())!;
    }

    private Task<string> AttributesAsync(Guid id) => ScalarAsync<string>($"SELECT attributes::text FROM events WHERE id = '{id}'");

    private Task<string> RunRowAsync(string columns = "status") =>
        ScalarAsync<string>($"SELECT concat_ws('|', {columns}) FROM enrichment_runs ORDER BY id DESC LIMIT 1");

    [Fact]
    public async Task Sends_soonest_first_in_batches_and_stops_at_the_cap()
    {
        for (var i = 0; i < 70; i++) await EventAsync($"Event {i:D2}", hours: 200 - i); // Event 69 is the soonest
        await EventAsync("Ended", hours: -10);
        var model = new FakeModel((items, _) => FakeModel.Label(items));

        Assert.Equal("capped", await RunAsync(model, Options(perRun: 2, batch: 25)));

        Assert.Equal([25, 25], model.Batches.Select(b => b.Length));
        Assert.Equal("Event 69", (string?)model.Batches[0][0]["title"]);
        Assert.Equal("Event 20", (string?)model.Batches[1][^1]["title"]);
        Assert.Equal(Enumerable.Range(1, 25).Select(i => "e" + i), model.Batches[0].Select(i => (string)i["id"]!));
        Assert.Equal("capped|2|50|50|0", await RunRowAsync("status, requests, events_sent, events_classified, events_rejected"));
        Assert.Equal(50L, await CountAsync("events WHERE attributes -> 'topics' ->> 'p' = 'ai:gemini-2.5-flash-lite@2026-12'"));
        Assert.Contains("left to send 20", _out.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_first_429_stops_the_run_and_nothing_more_is_sent()
    {
        for (var i = 0; i < 90; i++) await EventAsync($"Event {i:D2}", hours: 10 + i);
        var model = new FakeModel((items, n) => n == 1 ? throw new AiQuotaException("429 RESOURCE_EXHAUSTED") : FakeModel.Label(items));

        Assert.Equal("rate_limited", await RunAsync(model));

        Assert.Equal(2, model.Requests); // the 429 call counts; the third batch is never tried
        Assert.Equal("rate_limited|2|30|30|429 RESOURCE_EXHAUSTED", await RunRowAsync("status, requests, events_sent, events_classified, error"));
        Assert.Equal(30L, await CountAsync("event_enrichments WHERE status = 'ok'"));
    }

    [Fact]
    public async Task A_429_from_the_real_client_stops_the_run_without_a_retry()
    {
        await EventAsync("Chess Club");
        var handler = new FakeHandler(HttpStatusCode.TooManyRequests);
        using var client = new GeminiClient("k", new AiOptions(), Log, handler);

        Assert.Equal("rate_limited", await new Enricher(ConnectionString, Options(), Log, Clock, _out).RunAsync(_ => client, CancellationToken.None));
        Assert.Single(handler.Requests);
        Assert.Equal("rate_limited|1", await RunRowAsync("status, requests"));
    }

    [Fact]
    public async Task Fixture_answer_through_the_real_client_labels_both_events_and_logs_tokens_and_cost()
    {
        var chess = await EventAsync("Chess Club", hours: 5);
        var walk = await EventAsync("Ravine Walk", hours: 6, description: "A guided walk.", category: "outdoors-active", tags: [], venue: "Glen Stewart Park");
        var handler = new FakeHandler((_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(Sources.Fixtures.Read("gemini-classify-ok.json")),
        }));
        using var client = new GeminiClient("k", new AiOptions(), Log, handler);

        Assert.Equal("ok", await new Enricher(ConnectionString, Options(), Log, Clock, _out).RunAsync(_ => client, CancellationToken.None));

        Assert.Contains("\"games-hobbies\"", await AttributesAsync(chess), StringComparison.Ordinal);
        Assert.Contains("\"outdoor\"", await AttributesAsync(walk), StringComparison.Ordinal);
        // 1210 x 0.10/1M + 70 x 0.40/1M = 0.000149; free tier, so the real spend is $0.
        Assert.Equal("ok|1|1210|70|0.000149|t|0.1000|0.4000",
            await RunRowAsync("status, requests, tokens_in, tokens_out, cost_usd, free_tier, price_in_per_mtok, price_out_per_mtok"));
    }

    [Fact]
    public async Task Mismatched_ids_and_bad_enums_reject_only_those_items()
    {
        var ids = new List<Guid>();
        for (var i = 0; i < 5; i++) ids.Add(await EventAsync($"Event {i}", hours: 10 + i));
        var model = new FakeModel((items, _) => FakeModel.Label(items, edit: (item, a) => (string?)item["id"] switch
        {
            "e2" => null,                                                     // missing
            "e3" => a.ReplaceWith("setting", "sunny"),                        // bad enum
            "e4" => a.ReplaceWith("topics", new JsonArray("religion")),       // not in the vocabulary
            "e5" => a.ReplaceWith("id", "e9"),                                // an id that was never sent
            _ => a,
        }));

        Assert.Equal("ok", await RunAsync(model));

        Assert.Equal("ok|5|1|4", await RunRowAsync("status, events_sent, events_classified, events_rejected"));
        Assert.Equal(["missing_from_response", "missing_from_response", "setting_not_in_enum", "topic_not_in_vocabulary"],
            await ScalarAsync<string[]>("SELECT array_agg(reason ORDER BY reason) FROM event_enrichments WHERE status = 'rejected'"));
        Assert.Contains("ai:", await AttributesAsync(ids[0]), StringComparison.Ordinal);
        Assert.Equal("{}", await AttributesAsync(ids[2]));
    }

    [Fact]
    public async Task Ai_never_overwrites_a_source_venue_or_rule_value()
    {
        var id = await EventAsync("Chess Club", attributes: """
            {"setting": {"v": "indoor", "p": "source"}, "topics": {"v": ["film"], "p": "rule:tags"}, "age": {"v": "19+", "p": "source"}}
            """);
        var venueSays = await EventAsync("Park Chess", venue: "Trinity Bellwoods");
        await ExecAsync($"""
            INSERT INTO venues (name, indoor) VALUES ('Trinity Bellwoods', 'outdoor');
            UPDATE events SET venue_id = (SELECT id FROM venues WHERE name = 'Trinity Bellwoods') WHERE id = '{venueSays}';
            """);
        var model = new FakeModel((items, _) => FakeModel.Label(items, setting: "mixed"));

        await RunAsync(model);

        var a = JsonNode.Parse(await AttributesAsync(id))!;
        Assert.Equal(("indoor", "source"), ((string?)a["setting"]!["v"], (string?)a["setting"]!["p"]));
        Assert.Equal(("film", "rule:tags"), ((string?)a["topics"]!["v"]![0], (string?)a["topics"]!["p"]));
        Assert.Equal("ai:gemini-2.5-flash-lite@2026-12", (string?)a["social"]!["p"]);
        Assert.Null(JsonNode.Parse(await AttributesAsync(venueSays))!["setting"]); // the venue states it
        // The web's fact list (v_event_detail) still holds only the source values.
        Assert.Equal(["age", "setting"], await ScalarAsync<string[]>(
            $"SELECT array_agg(k ORDER BY k) FROM v_event_detail, jsonb_object_keys(fact_attributes) k WHERE event_id = '{id}'"));
    }

    [Fact]
    public async Task A_second_run_with_nothing_changed_sends_nothing_and_an_edit_sends_just_that_event()
    {
        var a = await EventAsync("Chess Club");
        await EventAsync("Knitting Circle");
        var model = new FakeModel((items, _) => FakeModel.Label(items));
        await RunAsync(model);
        Assert.Equal(1, model.Requests);

        var again = new FakeModel((items, _) => FakeModel.Label(items));
        Assert.Equal("ok", await RunAsync(again));
        Assert.Equal(0, again.Requests);
        Assert.Equal("ok|0|0", await RunRowAsync("status, requests, events_sent"));

        await ExecAsync($"UPDATE events SET title = 'Chess Club for Beginners' WHERE id = '{a}'");
        var edited = new FakeModel((items, _) => FakeModel.Label(items));
        await RunAsync(edited);
        Assert.Equal(["Chess Club for Beginners"], edited.Batches.Single().Select(i => (string)i["title"]!));
    }

    [Fact]
    public async Task Labels_dropped_by_an_ingest_rebuild_come_back_from_the_cache_for_free()
    {
        var id = await EventAsync("Chess Club");
        await RunAsync(new FakeModel((items, _) => FakeModel.Label(items)));
        var labelled = await AttributesAsync(id);

        await ExecAsync($$$"""UPDATE events SET attributes = '{"age": {"v": "19+", "p": "source"}}' WHERE id = '{{{id}}}'"""); // what a rebuild writes
        var model = new FakeModel((items, _) => FakeModel.Label(items));
        await RunAsync(model);

        Assert.Equal(0, model.Requests);
        var a = JsonNode.Parse(await AttributesAsync(id))!;
        Assert.Equal("source", (string?)a["age"]!["p"]);
        Assert.Equal(JsonNode.Parse(labelled)!["topics"]!.ToJsonString(), a["topics"]!.ToJsonString());
        Assert.Contains("re-applied from cache 1", _out.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_input_rejected_twice_is_not_sent_again_until_it_changes()
    {
        var id = await EventAsync("Chess Club");
        var bad = new FakeModel((items, _) => FakeModel.Label(items, setting: "sunny"));
        await RunAsync(bad);
        await RunAsync(bad);
        await RunAsync(bad);
        Assert.Equal(2, bad.Requests);

        await ExecAsync($"UPDATE events SET title = 'Chess Club!' WHERE id = '{id}'");
        await RunAsync(bad);
        Assert.Equal(3, bad.Requests);
    }

    [Fact]
    public async Task Summaries_only_for_title_only_events_and_only_when_they_pass_the_validator()
    {
        var tpl = await EventAsync("Chess Club", hours: 5);
        var rejected = await EventAsync("Knitting Circle", hours: 6, tags: ["knitting"]);
        var city = await EventAsync("Ravine Walk", hours: 7, description: "A guided walk.", category: "outdoors-active");
        var model = new FakeModel((items, _) => FakeModel.Label(items, summary: item => (string?)item["title"] == "Chess Club"
            ? "A chess club at Weston Library." : "A free knitting circle for ages 8 and up."));

        await RunAsync(model, Options(summaries: true));

        Assert.Equal(["e1", "e2"], model.Batches.Single().Where(i => i["summarise"] is not null).Select(i => (string)i["id"]!));
        Assert.Equal("A chess club at Weston Library.|ai:gemini-2.5-flash-lite@2026-12",
            await ScalarAsync<string>($"SELECT concat_ws('|', summary, summary_provenance) FROM events WHERE id = '{tpl}'"));
        Assert.Equal(0L, await CountAsync($"events WHERE id IN ('{rejected}', '{city}') AND summary IS NOT NULL"));
        Assert.Equal("1|1", await RunRowAsync("summaries_accepted, summaries_rejected"));
        Assert.Equal("digit", await ScalarAsync<string>(
            $"SELECT result ->> 'summary_rejected' FROM event_enrichments WHERE event_id = '{rejected}'"));

        // The stored summary isn't an input, so a second run sends nothing.
        var again = new FakeModel((items, _) => FakeModel.Label(items));
        await RunAsync(again, Options(summaries: true));
        Assert.Equal(0, again.Requests);

        // Switched off: the AI summary comes off the event.
        await RunAsync(again, Options(summaries: false));
        Assert.Equal(0L, await CountAsync("events WHERE summary_provenance LIKE 'ai:%'"));
    }

    [Fact]
    public async Task A_source_summary_always_wins_over_an_ai_one()
    {
        var id = await EventAsync("Chess Club");
        await ExecAsync($"UPDATE events SET summary = 'From the source.', summary_provenance = 'rule:test' WHERE id = '{id}'");
        await RunAsync(new FakeModel((items, _) => FakeModel.Label(items, summary: _ => "A chess club at Weston Library.")), Options(summaries: true));
        Assert.Equal("From the source.|rule:test", await ScalarAsync<string>($"SELECT concat_ws('|', summary, summary_provenance) FROM events WHERE id = '{id}'"));
    }

    [Fact]
    public async Task Every_run_is_logged_including_failures_and_a_missing_key()
    {
        await EventAsync("Chess Club");

        Assert.Equal("failed", await RunAsync(null));
        Assert.Equal("failed|0|InvalidOperationException: GEMINI_API_KEY is not set; nothing sent.", await RunRowAsync("status, requests, error"));

        Assert.Equal("failed", await RunAsync(new FakeModel((_, _) => throw new AiCallException("Gemini returned 400 INVALID_ARGUMENT", 400))));
        Assert.StartsWith("failed|1|AiCallException", await RunRowAsync("status, requests, error"), StringComparison.Ordinal);

        Assert.Equal(0L, await CountAsync("enrichment_runs WHERE finished_at IS NULL OR status IS NULL"));
    }

    [Fact]
    public async Task The_daily_cap_counts_earlier_runs()
    {
        await EventAsync("Chess Club");
        await ExecAsync($"""
            INSERT INTO enrichment_runs (started_at, finished_at, status, model, prompt_version, requests, price_in_per_mtok, price_out_per_mtok, free_tier)
            VALUES ('{T0.AddHours(-3):O}', '{T0.AddHours(-3):O}', 'ok', 'gemini-2.5-flash-lite', 'c1', 60, 0.1, 0.4, true)
            """);
        var model = new FakeModel((items, _) => FakeModel.Label(items));

        Assert.Equal("capped", await RunAsync(model));
        Assert.Equal(0, model.Requests);
    }

    [Fact]
    public async Task Dry_run_counts_and_estimates_but_sends_and_writes_nothing()
    {
        for (var i = 0; i < 40; i++) await EventAsync($"Event {i}", hours: 10 + i);
        await new Enricher(ConnectionString, Options(batch: 25), Log, Clock, _out).DryRunAsync(CancellationToken.None);

        Assert.Contains("To send: 40 events (0 also asking for a summary) in 2 batches of up to 25", _out.ToString(), StringComparison.Ordinal);
        Assert.Contains("This run may send 2 requests", _out.ToString(), StringComparison.Ordinal);
        Assert.Equal(0L, await CountAsync("enrichment_runs"));
        Assert.Equal(0L, await CountAsync("event_enrichments"));
    }

    [Fact]
    public async Task Sample_is_stratified_and_written_as_json()
    {
        for (var i = 0; i < 6; i++) await EventAsync($"Library {i}");
        for (var i = 0; i < 2; i++) await EventAsync($"Walk {i}", category: "outdoors-active");
        await RunAsync(new FakeModel((items, _) => FakeModel.Label(items)));
        var file = Path.Combine(Path.GetTempPath(), $"afield-sample-{Guid.NewGuid():N}.json");
        try
        {
            Assert.Equal(4, await EnrichTools.SampleAsync(ConnectionString, 4, file, Clock, _out, CancellationToken.None));
            var json = JsonNode.Parse(await File.ReadAllTextAsync(file))!;
            var events = json["events"]!.AsArray();
            Assert.Equal(1, events.Count(e => (string?)e!["category"] == "outdoors-active"));
            Assert.Equal(["games-hobbies"], events[0]!["topics"]!.AsArray().Select(t => (string)t!));
            Assert.All(events, e => Assert.NotNull(e!["source_tags"]));
        }
        finally { File.Delete(file); }
    }

    // ---- Review fixes (W1, W3, W4, 7a, 7b) ---------------------------------------------------------

    private Task<string> XminAsync(Guid id) => ScalarAsync<string>($"SELECT xmin::text FROM events WHERE id = '{id}'");

    [Fact]
    public async Task Identical_labels_read_back_through_postgres_are_not_rewritten()
    {
        var id = await EventAsync("Chess Club");
        await RunAsync(new FakeModel((items, _) => FakeModel.Label(items)));
        var stored = await AttributesAsync(id);
        Assert.StartsWith("{\"social\": {\"p\"", stored, StringComparison.Ordinal); // jsonb orders keys its own way
        var xmin = await XminAsync(id);

        _out.GetStringBuilder().Clear();
        await RunAsync(new FakeModel((items, _) => FakeModel.Label(items)));

        Assert.Contains("re-applied from cache 0", _out.ToString(), StringComparison.Ordinal);
        Assert.Equal(xmin, await XminAsync(id)); // no write at all
    }

    [Theory]
    [InlineData("{\"items\": []}", true)]
    [InlineData("not json", true)]
    [InlineData("{\"items\": [{\"id\": \"e1\"", false)]
    public async Task A_whole_bad_response_parks_nothing_and_the_events_stay_eligible(string json, bool complete)
    {
        await EventAsync("Chess Club");
        await EventAsync("Knitting Circle");
        var bad = new FakeModel((_, _) => new AiResult(json, 100, 10, complete));
        for (var i = 0; i < 3; i++) Assert.Equal("ok", await RunAsync(bad, Options(batch: 5)));

        Assert.Equal(0L, await CountAsync("event_enrichments"));
        Assert.Contains("unusable responses", await RunRowAsync("error"), StringComparison.Ordinal);
        var good = new FakeModel((items, _) => FakeModel.Label(items));
        await RunAsync(good);
        Assert.Equal(2, good.Batches.Single().Length);
    }

    [Fact]
    public async Task A_truncated_answer_halves_the_batch_and_retries_those_events_in_the_same_run()
    {
        for (var i = 0; i < 30; i++) await EventAsync($"Event {i:D2}", hours: 10 + i);
        var model = new FakeModel((items, n) => n == 0 ? new AiResult("{\"items\": [", 100, 8192, Complete: false) : FakeModel.Label(items));

        Assert.Equal("ok", await RunAsync(model));

        Assert.Equal([30, 15, 15], model.Batches.Select(b => b.Length));
        Assert.Equal("3|30|0", await RunRowAsync("requests, events_classified, events_rejected"));
    }

    [Fact]
    public async Task A_missing_item_is_logged_but_never_parks_the_event()
    {
        await EventAsync("Chess Club", hours: 5);
        await EventAsync("Knitting Circle", hours: 6);
        // Chess gets a bad enum (its own fault, parked after 2); Knitting is left out of the answer twice.
        var model = new FakeModel((items, _) => FakeModel.Label(items, edit: (item, a) =>
            (string?)item["title"] == "Knitting Circle" ? null : a.ReplaceWith("setting", "sunny")));
        await RunAsync(model);
        await RunAsync(model);
        Assert.Equal(2L, await CountAsync("event_enrichments WHERE reason = 'missing_from_response'"));

        await RunAsync(model);
        Assert.Equal(["Knitting Circle"], model.Batches[^1].Select(i => (string)i["title"]!)); // Chess parked, Knitting not
    }

    [Fact]
    public async Task Retry_rejected_sends_parked_events_again()
    {
        await EventAsync("Chess Club");
        var bad = new FakeModel((items, _) => FakeModel.Label(items, setting: "sunny"));
        await RunAsync(bad);
        await RunAsync(bad);
        var good = new FakeModel((items, _) => FakeModel.Label(items));
        await RunAsync(good);
        Assert.Equal(0, good.Requests); // parked

        await new Enricher(ConnectionString, Options(), Log, Clock, _out).RunAsync(_ => good, CancellationToken.None, retryRejected: true);
        Assert.Equal(1, good.Requests);
        Assert.Equal(1L, await CountAsync("event_enrichments WHERE status = 'ok'"));
    }

    private async Task<(Guid Id, string Labelled)> LabelledThenRebuiltAsync()
    {
        var id = await EventAsync("Chess Club");
        await RunAsync(new FakeModel((items, _) => FakeModel.Label(items)));
        var labelled = await AttributesAsync(id);
        await ExecAsync($"UPDATE events SET attributes = '{{}}' WHERE id = '{id}'"); // what a rebuild does to AI keys
        return (id, labelled);
    }

    private Task<int> CliAsync(string[] args, Dictionary<string, string> settings, Func<int, IAiModel>? model = null, string? key = null) =>
        Cli.RunAsync(args, k => k == Cli.DbUrlVariable ? ConnectionString : settings.GetValueOrDefault(k),
            [], Microsoft.Extensions.Logging.Abstractions.NullLoggerFactory.Instance, _out, _out, CancellationToken.None,
            clock: Clock, environment: k => k == AiOptions.ApiKeyVariable ? key : null, aiModel: model);

    [Fact]
    public async Task Reapply_only_needs_no_key_sends_nothing_and_logs_no_run()
    {
        var (id, labelled) = await LabelledThenRebuiltAsync();
        var runs = await CountAsync("enrichment_runs");

        Assert.Equal(Cli.Ok, await CliAsync(["enrich", "--reapply-only"], []));

        Assert.Equal(labelled, await AttributesAsync(id));
        Assert.Equal(runs, await CountAsync("enrichment_runs"));
    }

    [Fact]
    public async Task A_bad_setting_still_reapplies_and_logs_a_failed_run_without_the_key()
    {
        var (id, labelled) = await LabelledThenRebuiltAsync();
        var called = false;

        var code = await CliAsync(["enrich"], new() { [AiOptions.ModelVariable] = "gemini-2.5-pro-preview", [AiOptions.BatchSizeVariable] = "x" },
            _ => { called = true; throw new InvalidOperationException("must not be built"); }, key: "secret-key-5d0c");

        Assert.Equal(Cli.Failure, code);
        Assert.False(called);
        Assert.Equal(labelled, await AttributesAsync(id));
        var row = await RunRowAsync("status, requests, error");
        Assert.StartsWith("failed|0|Invalid AI settings: AI_MODEL 'gemini-2.5-pro-preview'", row, StringComparison.Ordinal);
        Assert.Contains(AiOptions.BatchSizeVariable, row, StringComparison.Ordinal);
        Assert.DoesNotContain("secret-key-5d0c", row + _out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Each_request_is_on_the_run_row_before_it_is_sent()
    {
        for (var i = 0; i < 4; i++) await EventAsync($"Event {i}", hours: 10 + i);
        var seen = new List<string>();
        var model = new FakeModel((items, _) =>
        {
            seen.Add(RunRowAsync("requests").GetAwaiter().GetResult());
            return FakeModel.Label(items);
        });
        await RunAsync(model, Options(batch: 2));
        Assert.Equal(["1", "2"], seen);
    }

    [Fact]
    public async Task A_second_run_while_one_is_open_does_nothing()
    {
        await EventAsync("Chess Club");
        await ExecAsync($"""
            INSERT INTO enrichment_runs (started_at, model, prompt_version, price_in_per_mtok, price_out_per_mtok, free_tier)
            VALUES ('{T0.AddMinutes(-10):O}', 'gemini-2.5-flash-lite', 'c1', 0.1, 0.4, true)
            """);
        var model = new FakeModel((items, _) => FakeModel.Label(items));

        Assert.Equal("failed", await RunAsync(model));
        Assert.Equal(0, model.Requests);
        Assert.Contains("in progress", await RunRowAsync("error"), StringComparison.Ordinal);
    }

    [Fact]
    public async Task One_event_that_fails_to_reapply_does_not_stop_the_others()
    {
        var a = await EventAsync("Chess Club", hours: 5);
        var b = await EventAsync("Knitting Circle", hours: 6);
        await RunAsync(new FakeModel((items, _) => FakeModel.Label(items)));
        await ExecAsync($$"""
            UPDATE event_enrichments SET result = '{"topics": 5}' WHERE event_id = '{{a}}';
            UPDATE events SET attributes = '{}' WHERE id IN ('{{a}}', '{{b}}');
            """);

        Assert.Equal("ok", await RunAsync(new FakeModel((items, _) => FakeModel.Label(items))));

        Assert.Equal("{}", await AttributesAsync(a));
        Assert.Contains("games-hobbies", await AttributesAsync(b), StringComparison.Ordinal);
        Assert.Contains("1 events failed to re-apply", await RunRowAsync("error"), StringComparison.Ordinal);
    }
}

[Collection("postgres")]
public class EnrichmentSchemaTests : PipelineTest
{
    [Fact]
    public async Task Writers_may_write_both_tables_and_readers_see_neither()
    {
        foreach (var t in new[] { "enrichment_runs", "event_enrichments" })
            Assert.True(await ScalarAsync<bool>($"SELECT has_table_privilege('afield_write', '{t}', 'SELECT, INSERT, UPDATE')"));
        var member = DbName + "_reader";
        await ExecAsync($"CREATE ROLE {member} NOLOGIN IN ROLE afield_read");
        try
        {
            foreach (var t in new[] { "enrichment_runs", "event_enrichments" })
            {
                var e = await Assert.ThrowsAsync<PostgresException>(() => ExecAsync($"SET ROLE {member}; SELECT * FROM {t}"));
                Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, e.SqlState);
            }
        }
        finally { await ExecAsync($"DROP ROLE {member}"); }
    }

    [Theory]
    [InlineData("INSERT INTO event_enrichments (event_id, input_hash, model, prompt_version, status, result) VALUES ('{0}', '{1}', 'm', 'c1', 'ok', '{{}}')", PostgresErrorCodes.UniqueViolation)]
    [InlineData("INSERT INTO event_enrichments (event_id, input_hash, model, prompt_version, status) VALUES ('{0}', '{1}', 'm', 'c1', 'rejected')", PostgresErrorCodes.CheckViolation)]
    [InlineData("INSERT INTO event_enrichments (event_id, input_hash, model, prompt_version, status, result) VALUES ('{0}', 'not-a-hash', 'm', 'c1', 'ok', '{{}}')", PostgresErrorCodes.CheckViolation)]
    [InlineData("INSERT INTO enrichment_runs (model, prompt_version, price_in_per_mtok, price_out_per_mtok, free_tier, status) VALUES ('m', 'c1', 0, 0, true, 'ok')", PostgresErrorCodes.CheckViolation)]
    public async Task Constraints_keep_one_ok_result_per_input_and_consistent_rows(string sqlTemplate, string sqlState)
    {
        var hash = new string('a', 64);
        var id = await ScalarAsync<Guid>("INSERT INTO events (title, slug, category) VALUES ('x', 'x', 'family') RETURNING id");
        await ExecAsync($"INSERT INTO event_enrichments (event_id, input_hash, model, prompt_version, status, result) VALUES ('{id}', '{hash}', 'm', 'c1', 'ok', '{{}}')");
        await ExecAsync($"INSERT INTO event_enrichments (event_id, input_hash, model, prompt_version, status, reason) VALUES ('{id}', '{hash}', 'm', 'c1', 'rejected', 'x')");
        var e = await Assert.ThrowsAsync<PostgresException>(() => ExecAsync(string.Format(null, sqlTemplate, id, hash)));
        Assert.Equal(sqlState, e.SqlState);
    }

    [Fact]
    public async Task The_feed_view_column_documents_ai_attributes_as_ranking_only() =>
        Assert.Contains("never be shown as facts", await ScalarAsync<string>(
            "SELECT col_description('v_feed_candidates'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'v_feed_candidates'::regclass AND attname = 'attributes'))"),
            StringComparison.Ordinal);
}

internal static class JsonObjectEdits
{
    public static JsonObject ReplaceWith(this JsonObject o, string key, JsonNode? value)
    {
        o[key] = value;
        return o;
    }
}
