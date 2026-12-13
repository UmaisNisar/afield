using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Afield.Ingest.Enrichment;

/// <summary>
/// The public fields of one event that may be sent to the model (plan decision 5: nothing about
/// users, nothing that isn't on the public listing). <see cref="Text"/> is the source's own
/// description, or its summary when the summary's provenance is <c>source</c>, cut to
/// <see cref="Prompts.MaxTextChars"/>; never an AI summary, or writing one would change the hash.
/// </summary>
internal sealed record EnrichInput(
    Guid EventId, string Title, string? Text, string Category, IReadOnlyList<string> Tags, string? VenueName, bool WantsSummary);

/// <summary>Prompt text, response schema and input hash. Changing a prompt or the vocabulary bumps a version.</summary>
internal static class Prompts
{
    public const string ClassifyVersion = "c1";
    public const string SummaryVersion = "s1";
    public const string AdjacencyVersion = "a1";
    public const int MaxTextChars = 600;

    /// <summary><c>c1</c>, or <c>c1+s1</c> when the event also asks for a summary.</summary>
    public static string VersionFor(bool wantsSummary) => wantsSummary ? $"{ClassifyVersion}+{SummaryVersion}" : ClassifyVersion;

    /// <summary>SHA-256 over exactly what the prompt sends for the event, plus the model and prompt version.</summary>
    public static string InputHash(EnrichInput e, string model)
    {
        var canonical = JsonSerializer.Serialize(new object?[]
        {
            VersionFor(e.WantsSummary), model, e.Title, e.Text, e.Category, e.Tags, e.VenueName,
        });
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)));
    }

    public static string? SourceText(string? description, string? summary, string? summaryProvenance)
    {
        var text = description is { Length: > 0 } ? description : summaryProvenance == "source" ? summary : null;
        if (string.IsNullOrWhiteSpace(text)) return null;
        text = text.Trim();
        return text.Length <= MaxTextChars ? text : text[..MaxTextChars];
    }

    public static AiPrompt Classify(IReadOnlyList<(string Id, EnrichInput Input)> batch)
    {
        var anySummary = batch.Any(b => b.Input.WantsSummary);
        var items = new JsonArray();
        foreach (var (id, e) in batch)
        {
            var item = new JsonObject
            {
                ["id"] = id,
                ["title"] = e.Title,
                ["category"] = e.Category,
                ["tags"] = new JsonArray([.. e.Tags.Select(t => (JsonNode)JsonValue.Create(t))]),
            };
            if (e.VenueName is not null) item["venue"] = e.VenueName;
            if (e.Text is not null) item["text"] = e.Text;
            if (e.WantsSummary) item["summarise"] = true;
            items.Add(item);
        }

        var system = new StringBuilder("""
            You label public event listings from Toronto for a ranking system. For EVERY item in the input,
            return exactly one result with the same "id". Never add, drop, merge or rename ids.

            For each item:
            - "topics": 1 to 3 values, only from this list (family: topics):
            """);
        foreach (var (family, topics) in Vocabulary.TopicsByFamily)
            system.Append($"\n  {Domain.EnumKeys.Key(family)}: {string.Join(", ", topics)}");
        system.Append("""


            - "setting": "indoor", "outdoor" or "mixed" when the listing makes it clear (a library
              branch is indoor; a park walk is outdoor). Otherwise "unknown".
            - "social": "solo-friendly" when someone could comfortably come alone (talks, classes,
              exhibitions, screenings), "social" when it is built around a group or mingling (parties,
              meetups, team games). Otherwise "unknown".
            Use only what the item says. Never guess about people, faith, ethnicity, health or politics.
            """);
        if (anySummary)
            system.Append("""


                Only for items with "summarise": true, also return "summary": one plain sentence of at
                most 120 characters that restates the title, venue, category and tags in other words.
                Use no numbers, dates, times, ages, prices, the word "free", names of people,
                requirements (registration, materials), or anything that is not in the item. If you
                cannot, return null. Never return "summary" for other items.
                """);

        return new AiPrompt(system.ToString(), new JsonObject { ["items"] = items }.ToJsonString(), ClassifySchema(anySummary));
    }

    /// <summary>Gemini's OpenAPI-subset schema: enums for every label, 1–3 topics.</summary>
    public static JsonObject ClassifySchema(bool withSummary)
    {
        var properties = new JsonObject
        {
            ["id"] = new JsonObject { ["type"] = "STRING" },
            ["topics"] = new JsonObject
            {
                ["type"] = "ARRAY",
                ["minItems"] = 1,
                ["maxItems"] = 3,
                ["items"] = Enum([.. Vocabulary.Topics.Order(StringComparer.Ordinal)]),
            },
            ["setting"] = Enum([.. Vocabulary.Settings, Vocabulary.Unknown]),
            ["social"] = Enum([.. Vocabulary.SocialModes, Vocabulary.Unknown]),
        };
        if (withSummary) properties["summary"] = new JsonObject { ["type"] = "STRING", ["nullable"] = true };
        return new JsonObject
        {
            ["type"] = "OBJECT",
            ["properties"] = new JsonObject
            {
                ["items"] = new JsonObject
                {
                    ["type"] = "ARRAY",
                    ["items"] = new JsonObject
                    {
                        ["type"] = "OBJECT",
                        ["properties"] = properties,
                        ["required"] = new JsonArray("id", "topics", "setting", "social"),
                    },
                },
            },
            ["required"] = new JsonArray("items"),
        };
    }

    public static AiPrompt Adjacency()
    {
        var vocabulary = string.Join("\n", Vocabulary.TopicsByFamily.Select(f =>
            $"{Domain.EnumKeys.Key(f.Family)}: {string.Join(", ", f.Topics)}"));
        var system = $"""
            You help design a "you might also like" graph for an events app in Toronto. Families and
            their topics:
            {vocabulary}

            Suggest up to 40 edges between two different families or topics where someone who enjoys
            the first would plausibly enjoy the second. Give each a one-line reason of at most 120
            characters. Use only the keys above. Never base an edge on faith, ethnicity, health,
            politics or money.
            """;
        var schema = new JsonObject
        {
            ["type"] = "OBJECT",
            ["properties"] = new JsonObject
            {
                ["edges"] = new JsonObject
                {
                    ["type"] = "ARRAY",
                    ["items"] = new JsonObject
                    {
                        ["type"] = "OBJECT",
                        ["properties"] = new JsonObject
                        {
                            ["from"] = Enum(AdjacencyKeys),
                            ["to"] = Enum(AdjacencyKeys),
                            ["reason"] = new JsonObject { ["type"] = "STRING" },
                        },
                        ["required"] = new JsonArray("from", "to", "reason"),
                    },
                },
            },
            ["required"] = new JsonArray("edges"),
        };
        return new AiPrompt(system, """{"task": "suggest adjacency edges"}""", schema);
    }

    public static string[] AdjacencyKeys => [.. Vocabulary.Families, .. Vocabulary.Topics.Order(StringComparer.Ordinal)];

    private static JsonObject Enum(string[] values) => new()
    {
        ["type"] = "STRING",
        ["enum"] = new JsonArray([.. values.Select(v => (JsonNode)JsonValue.Create(v))]),
    };
}
