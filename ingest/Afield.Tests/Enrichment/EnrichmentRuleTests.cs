using System.Text.Json.Nodes;
using Afield.Ingest.Enrichment;

namespace Afield.Tests.Enrichment;

public class SummaryValidatorTests
{
    // A TPL program as the summary prompt sees it: title, branch, category and tags only.
    private static readonly EnrichInput CodingClub = new(Guid.Empty, "Coding Club for Teens", null, "learn-make",
        ["technology", "coding"], "Weston Library", WantsSummary: true);

    private static readonly EnrichInput Storytime = new(Guid.Empty, "Saturday Morning Storytime", null, "family",
        ["storytime"], "Parkdale Library", WantsSummary: true);

    [Theory]
    [InlineData("A coding club for teens at Weston Library.")]
    [InlineData("Teens explore coding and technology at the Weston Library.")]
    [InlineData("A technology club focused on coding, held at Weston Library.")]
    public void Accepts_a_restatement_of_the_input(string summary) => Assert.Null(SummaryValidator.Check(summary, CodingClub));

    [Fact]
    public void Schedule_words_are_rejected_even_when_the_title_has_them()
    {
        Assert.Null(SummaryValidator.Check("A family storytime at Parkdale Library.", Storytime));
        Assert.Equal("forbidden_word:saturday", SummaryValidator.Check("A storytime at Parkdale Library on Saturday morning.", Storytime));
    }

    [Theory]
    [InlineData("Free coding club for teens at Weston Library.", "forbidden_word:free")]
    [InlineData("A coding club for teens, ages 6–12, at Weston Library.", "digit")]
    [InlineData("A coding club for teens aged twelve and up at Weston Library.", "forbidden_word:aged")]
    [InlineData("Registration required for this coding club at Weston Library.", "forbidden_word:registration")]
    [InlineData("A coding club for teens led by Jane at Weston Library.", "not_in_input:led")]
    [InlineData("Teens learn coding with Jane at Weston Library.", "proper_noun:Jane")]
    [InlineData("A coding club at Weston Library with Jane Smith.", "proper_noun:Jane")]
    [InlineData("Bring your own laptop to the coding club at Weston Library.", "forbidden_word:bring")]
    [InlineData("A coding club for teens at Weston Library at 4 pm.", "digit")]
    [InlineData("A coding club for teens every Tuesday at Weston Library.", "not_in_input:every")]
    [InlineData("Coding club tickets cost $5 at Weston Library.", "currency")]
    [InlineData("A coding club for teens, see tpl.ca for details.", "url_or_email")]
    [InlineData("A coding club for teens at https://tpl.ca today.", "url_or_email")]
    [InlineData("Email club@tpl.ca to join the coding club.", "url_or_email")]
    [InlineData("A coding club. Teens welcome at Weston Library.", "more_than_one_sentence")]
    [InlineData("A coding club for teens at Weston Library!", "symbol")]
    [InlineData("A coding club for teens at Weston Library (beginners).", "symbol")]
    [InlineData("The most popular coding club for teens at Weston Library.", "not_in_input:most")]
    [InlineData("A coding club for teens at Weston Library ⑥.", "digit")]
    [InlineData("Coding", "too_short")]
    [InlineData("", "too_short")]
    public void Rejects_claims_that_are_not_in_the_input(string summary, string reason) =>
        Assert.Equal(reason, SummaryValidator.Check(summary, CodingClub));

    private static readonly EnrichInput TechHelp = new(Guid.Empty, "Tech Help for Older Adults", null, "learn-make",
        ["technology"], "Weston Library", WantsSummary: true);

    [Theory]
    [InlineData("Tech help for older adults at Weston Library.", null)]
    [InlineData("Tech help for anyone interested at Weston Library.", "forbidden_word:anyone")]
    [InlineData("Everyone welcome at this tech help session.", "forbidden_word:everyone")]
    [InlineData("Tech help, all welcome, at Weston Library.", "not_in_input:all")]
    [InlineData("Tech help for all ages at Weston Library.", "not_in_input:all")]
    [InlineData("Tech help for beginners at Weston Library.", "not_in_input:beginners")]
    [InlineData("Tech help for families at Weston Library.", "not_in_input:families")]
    [InlineData("Tech help for kids at Weston Library.", "not_in_input:kids")]
    [InlineData("Tech help open to all at Weston Library.", "not_in_input:open")]
    [InlineData("Join tech help at Weston Library.", "not_in_input:join")]
    [InlineData("Tech help for people like you at Weston Library.", "not_in_input:people")]
    [InlineData("Tech help, perfect for you, at Weston Library.", "not_in_input:perfect")]
    public void Audience_claims_must_come_from_the_input(string summary, string? reason) =>
        Assert.Equal(reason, SummaryValidator.Check(summary, TechHelp));

    [Fact]
    public void Rejects_anything_over_140_characters()
    {
        var longOne = "A coding club for teens at Weston Library, " + string.Join(", ", Enumerable.Repeat("coding and technology", 6)) + ".";
        Assert.True(longOne.Length > SummaryValidator.MaxLength);
        Assert.Equal("too_long", SummaryValidator.Check(longOne, CodingClub));
        Assert.Equal("empty", SummaryValidator.Check(null, CodingClub));
    }

    [Fact]
    public void A_price_word_is_rejected_even_when_the_title_has_it()
    {
        var freeYoga = CodingClub with { Title = "Free Yoga in the Park", Category = "outdoors-active", Tags = [], VenueName = null };
        Assert.Equal("forbidden_word:free", SummaryValidator.Check("Free yoga in the park.", freeYoga));
        Assert.Null(SummaryValidator.Check("Yoga in the park, outdoors and active.", freeYoga));
    }
}

public class ResponseValidatorTests
{
    private static AiResult R(string json, bool complete = true) => new(json, 10, 10, complete);
    private static readonly HashSet<string> NoSummaries = [];

    private const string Good = """{"id": "e1", "topics": ["theatre"], "setting": "indoor", "social": "solo-friendly"}""";

    [Fact]
    public void Keeps_good_items_and_maps_unknown_to_null()
    {
        var o = ResponseValidator.Validate(R($$"""{"items": [{{Good}}, {"id": "e2", "topics": ["comedy", "film"], "setting": "unknown", "social": "unknown"}]}"""),
            ["e1", "e2"], NoSummaries, out var unexpected);
        Assert.Equal(0, unexpected);
        Assert.Equal(["theatre"], o["e1"].Labels!.Topics);
        Assert.Equal(("indoor", "solo-friendly"), (o["e1"].Labels!.Setting, o["e1"].Labels!.Social));
        Assert.Equal((null, null), (o["e2"].Labels!.Setting, o["e2"].Labels!.Social));
    }

    [Theory]
    [InlineData("""{"id": "e2", "topics": [], "setting": "indoor", "social": "social"}""", "topic_count")]
    [InlineData("""{"id": "e2", "topics": ["theatre", "comedy", "film", "music-making"], "setting": "indoor", "social": "social"}""", "topic_count")]
    [InlineData("""{"id": "e2", "topics": ["theatre", "theatre"], "setting": "indoor", "social": "social"}""", "topic_repeated")]
    [InlineData("""{"id": "e2", "topics": ["religion"], "setting": "indoor", "social": "social"}""", "topic_not_in_vocabulary")]
    [InlineData("""{"id": "e2", "topics": ["theatre"], "setting": "sunny", "social": "social"}""", "setting_not_in_enum")]
    [InlineData("""{"id": "e2", "topics": ["theatre"], "setting": "indoor", "social": "high"}""", "social_not_in_enum")]
    [InlineData("""{"id": "e2", "topics": ["theatre"], "setting": "indoor"}""", "social_not_in_enum")]
    [InlineData("""{"id": "e2", "topics": "theatre", "setting": "indoor", "social": "social"}""", "topics_missing")]
    [InlineData("""{"id": "e2", "topics": ["theatre"], "setting": "indoor", "social": "social", "age": "19+"}""", "unknown_key")]
    public void A_bad_item_is_rejected_and_the_rest_of_the_batch_kept(string bad, string reason)
    {
        var o = ResponseValidator.Validate(R($$"""{"items": [{{Good}}, {{bad}}]}"""), ["e1", "e2"], NoSummaries, out _);
        Assert.NotNull(o["e1"].Labels);
        Assert.Equal(reason, o["e2"].Rejected);
    }

    [Fact]
    public void Ids_must_match_what_was_sent()
    {
        var o = ResponseValidator.Validate(R($$"""
            {"items": [{{Good}}, {{Good.Replace("e1", "e3")}}, {{Good.Replace("e1", "e3")}}, {{Good.Replace("e1", "e99")}}, {"topics": ["film"]}]}
            """), ["e1", "e2", "e3"], NoSummaries, out var unexpected);
        Assert.NotNull(o["e1"].Labels);
        Assert.Equal("missing_from_response", o["e2"].Rejected);
        Assert.Equal("duplicate_id", o["e3"].Rejected);
        Assert.Equal(2, unexpected); // e99 and the item with no id
        Assert.Equal(3, o.Count);
    }

    [Theory]
    [InlineData("not json", true, "invalid_json")]
    [InlineData("""{"results": []}""", true, "invalid_response")]
    [InlineData("""[{"id": "e1"}]""", true, "invalid_response")]
    [InlineData("""{"items": []}""", false, "incomplete_response")]
    public void A_broken_response_rejects_every_item(string json, bool complete, string reason)
    {
        var o = ResponseValidator.Validate(R(json, complete), ["e1", "e2"], NoSummaries, out _);
        Assert.All(o.Values, v => Assert.Equal(reason, v.Rejected));
        Assert.Equal(2, o.Count);
    }

    [Fact]
    public void A_summary_is_kept_only_for_items_that_asked_for_one()
    {
        var withSummary = Good.Replace("}", ", \"summary\": \"A theatre show.\"}");
        var o = ResponseValidator.Validate(R($$"""{"items": [{{withSummary}}, {{withSummary.Replace("e1", "e2")}}]}"""),
            ["e1", "e2"], new HashSet<string> { "e2" }, out _);
        Assert.Null(o["e1"].Labels!.Summary);
        Assert.Equal("A theatre show.", o["e2"].Labels!.Summary);
    }
}

public class AttributeMergeTests
{
    private const string Ai = "ai:gemini-2.5-flash-lite@2026-12";
    private static readonly AiLabels Labels = new(["theatre", "comedy"], "outdoor", "social", null);

    private static JsonObject Merge(string existing, AiLabels? labels = null, bool venueSetting = false) =>
        JsonNode.Parse(AttributeMerge.Apply(existing, labels ?? Labels, Ai, venueSetting) ?? existing)!.AsObject();

    [Fact]
    public void Writes_absent_keys_with_ai_provenance()
    {
        var a = Merge("""{"age": {"v": "19+", "p": "source"}}""");
        Assert.Equal("source", (string?)a["age"]!["p"]);
        Assert.Equal(["theatre", "comedy"], a["topics"]!["v"]!.AsArray().Select(x => (string)x!));
        Assert.Equal(("outdoor", Ai), ((string?)a["setting"]!["v"], (string?)a["setting"]!["p"]));
        Assert.Equal(Ai, (string?)a["social"]!["p"]);
    }

    [Theory]
    [InlineData("source")]
    [InlineData("venue")]
    [InlineData("rule:category")]
    public void Never_overwrites_a_source_venue_or_rule_value(string provenance)
    {
        var a = Merge($$$"""{"setting": {"v": "indoor", "p": "{{{provenance}}}"}, "topics": {"v": ["film"], "p": "{{{provenance}}}"}}""");
        Assert.Equal(("indoor", provenance), ((string?)a["setting"]!["v"], (string?)a["setting"]!["p"]));
        Assert.Equal(["film"], a["topics"]!["v"]!.AsArray().Select(x => (string)x!));
        Assert.Equal(Ai, (string?)a["social"]!["p"]);
    }

    [Fact]
    public void A_value_with_unreadable_provenance_is_left_alone() =>
        Assert.Equal("indoor", (string?)Merge("""{"setting": "indoor"}""")["setting"]);

    [Fact]
    public void Replaces_older_ai_values_and_removes_them_on_unknown()
    {
        var old = """{"setting": {"v": "indoor", "p": "ai:gemini-2.0-flash@2026-11"}, "social": {"v": "solo-friendly", "p": "ai:x@2026-11"}}""";
        var a = Merge(old, Labels with { Setting = null });
        Assert.False(a.ContainsKey("setting"));
        Assert.Equal(("social", Ai), ((string?)a["social"]!["v"], (string?)a["social"]!["p"]));
    }

    [Fact]
    public void A_venue_that_states_indoor_or_outdoor_wins_over_ai_setting() =>
        Assert.False(Merge("{}", venueSetting: true).ContainsKey("setting"));

    [Fact]
    public void No_change_returns_null_and_a_non_object_is_never_touched()
    {
        var once = AttributeMerge.Apply("{}", Labels, Ai, false)!;
        Assert.Null(AttributeMerge.Apply(once, Labels, Ai, false));
        Assert.Null(AttributeMerge.Apply("[1, 2]", Labels, Ai, false));
        Assert.Throws<ArgumentException>(() => AttributeMerge.Apply("{}", Labels, "source", false));
    }
}

public class EnrichmentSettingsTests
{
    [Theory]
    [InlineData("gemini-2.5-flash-preview-09-2025")]
    [InlineData("gemini-2.0-flash-exp")]
    [InlineData("gemini-flash-latest")]
    [InlineData("gemini-3-pro")]
    [InlineData("gemini-2.5-flash")] // thinking-capable; no thinkingConfig is sent
    [InlineData("AIzaSyFakeKeyPastedIntoTheWrongPlace")]
    [InlineData("claude-haiku-5-5")]
    public void Refuses_preview_experimental_alias_and_unlisted_models(string model)
    {
        var e = Assert.Throws<InvalidOperationException>(() => AiOptions.FromConfig(k => k == AiOptions.ModelVariable ? model : null));
        if (model.StartsWith("AIza", StringComparison.Ordinal)) Assert.DoesNotContain(model, e.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Parse_keeps_good_settings_and_names_every_bad_one()
    {
        var (o, error) = AiOptions.Parse(k => k switch
        {
            AiOptions.ModelVariable => "gemini-2.5-pro-preview",
            AiOptions.BatchSizeVariable => "99",
            AiOptions.MaxRequestsVariable => "5",
            _ => null,
        });
        Assert.Equal((AiOptions.DefaultModel, 30, 5), (o.Model, o.BatchSize, o.MaxRequestsPerRun));
        Assert.Contains(AiOptions.ModelVariable, error, StringComparison.Ordinal);
        Assert.Contains(AiOptions.BatchSizeVariable, error, StringComparison.Ordinal);
        Assert.Null(AiOptions.Parse(_ => null).Error);
    }

    [Fact]
    public void Defaults_are_the_placeholder_model_15_requests_and_summaries_off()
    {
        var o = AiOptions.FromConfig(_ => null);
        Assert.Equal((AiOptions.DefaultModel, 15, 60, 30, false, true), (o.Model, o.MaxRequestsPerRun, o.MaxRequestsPerDay, o.BatchSize, o.SummariesEnabled, o.FreeTier));
        Assert.Equal(0.000500m, o.CostUsd(1000, 1000)); // 1000 x 0.10/1M + 1000 x 0.40/1M
    }

    [Theory]
    [InlineData(AiOptions.BatchSizeVariable, "24")]
    [InlineData(AiOptions.BatchSizeVariable, "41")]
    [InlineData(AiOptions.MaxRequestsVariable, "0")]
    [InlineData(AiOptions.SummariesVariable, "yes")]
    [InlineData(AiOptions.PriceInVariable, "-1")]
    public void Rejects_bad_settings(string name, string value) =>
        Assert.Throws<InvalidOperationException>(() => AiOptions.FromConfig(k => k == name ? value : null));

    private static readonly EnrichInput Input = new(Guid.Empty, "Chess Club", null, "learn-make", ["games"], "Weston Library", false);

    [Fact]
    public void Input_hash_covers_the_prompt_fields_model_and_version()
    {
        var h = Prompts.InputHash(Input, "gemini-2.5-flash-lite");
        Assert.Equal(h, Prompts.InputHash(Input with { EventId = Guid.NewGuid() }, "gemini-2.5-flash-lite"));
        Assert.NotEqual(h, Prompts.InputHash(Input with { Title = "Chess Club!" }, "gemini-2.5-flash-lite"));
        Assert.NotEqual(h, Prompts.InputHash(Input with { Tags = ["games", "chess"] }, "gemini-2.5-flash-lite"));
        Assert.NotEqual(h, Prompts.InputHash(Input with { WantsSummary = true }, "gemini-2.5-flash-lite"));
        Assert.NotEqual(h, Prompts.InputHash(Input, "gemini-2.5-flash"));
    }

    [Fact]
    public void Source_text_never_includes_an_ai_summary()
    {
        Assert.Null(Prompts.SourceText(null, "A chess club.", "ai:gemini-2.5-flash-lite@2026-12"));
        Assert.Equal("From the source.", Prompts.SourceText(null, "From the source.", "source"));
        Assert.Equal(Prompts.MaxTextChars, Prompts.SourceText(new string('x', 900), null, null)!.Length);
    }

    [Fact]
    public void Vocabulary_has_about_thirty_unique_topics_under_the_eight_families()
    {
        Assert.Equal(8, Vocabulary.TopicsByFamily.Select(f => f.Family).Distinct().Count());
        Assert.InRange(Vocabulary.Topics.Count, 28, 34);
        Assert.Equal(Vocabulary.TopicsByFamily.Sum(f => f.Topics.Length), Vocabulary.Topics.Count);
        Assert.All(Vocabulary.Topics, t => Assert.Matches("^[a-z]+(-[a-z]+)*$", t));
    }

    [Theory]
    [InlineData(new[] { 50, 30, 20 }, 10, new[] { 5, 3, 2 })]
    [InlineData(new[] { 90, 5, 1 }, 10, new[] { 8, 1, 1 })]
    [InlineData(new[] { 3, 2 }, 100, new[] { 3, 2 })]
    [InlineData(new[] { 10, 10, 10 }, 2, new[] { 1, 1, 0 })]
    public void Sample_allocation_is_proportional_with_one_per_stratum(int[] sizes, int total, int[] expected) =>
        Assert.Equal(expected, EnrichTools.Allocate(sizes, total));

    [Fact]
    public void Adjacency_keeps_only_known_distinct_pairs_with_a_reason()
    {
        var text = System.Text.Json.JsonDocument.Parse(Sources.Fixtures.Read("gemini-adjacency.json"))
            .RootElement.GetProperty("candidates")[0].GetProperty("content").GetProperty("parts")[0].GetProperty("text").GetString()!;
        var (edges, rejected) = EnrichTools.ValidateEdges(new AiResult(text, 0, 0));
        Assert.Equal([("live-music", "dance-performance"), ("books-reading", "writing")], edges.Select(e => (e.From, e.To)));
        Assert.Equal(2, rejected);
    }
}
