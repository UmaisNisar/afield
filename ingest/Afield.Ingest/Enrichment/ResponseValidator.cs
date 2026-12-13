using System.Text.Json;

namespace Afield.Ingest.Enrichment;

/// <summary>Validated labels for one event. Setting/social are null when the model said "unknown".</summary>
internal sealed record AiLabels(string[] Topics, string? Setting, string? Social, string? Summary);

/// <summary>One sent id's outcome: labels, or the reason the item was rejected.</summary>
internal sealed record ItemOutcome(AiLabels? Labels, string? Rejected)
{
    public static ItemOutcome Ok(AiLabels labels) => new(labels, null);
    public static ItemOutcome Reject(string reason) => new(null, reason);
}

/// <summary>
/// Strict validation of a classification response (plan decision 6). Every sent id gets an outcome;
/// a bad item is rejected and the rest of the batch is kept. Rules: a JSON object with an
/// <c>items</c> array; per item only the keys id/topics/setting/social/summary; 1–3 distinct topics
/// from <see cref="Vocabulary"/>; setting and social from their enums (or "unknown"); ids sent and
/// returned must match, so a duplicate id rejects both copies and a missing id is rejected.
/// Summaries are passed through raw here; <see cref="SummaryValidator"/> judges them with the input.
/// </summary>
internal static class ResponseValidator
{
    private static readonly HashSet<string> AllowedKeys = ["id", "topics", "setting", "social", "summary"];

    /// <param name="summaryIds">Ids that asked for a summary; a summary on any other item is dropped.</param>
    /// <param name="unexpected">Returned ids that were never sent (ignored, counted by the caller).</param>
    public static Dictionary<string, ItemOutcome> Validate(AiResult result, IReadOnlyCollection<string> sentIds,
        IReadOnlySet<string> summaryIds, out int unexpected)
    {
        unexpected = 0;
        var sent = sentIds.ToHashSet(StringComparer.Ordinal);
        if (!result.Complete) return sent.ToDictionary(id => id, _ => ItemOutcome.Reject("incomplete_response"));

        JsonElement items;
        try
        {
            using var doc = JsonDocument.Parse(result.Json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object || !doc.RootElement.TryGetProperty("items", out var arr)
                || arr.ValueKind != JsonValueKind.Array)
                return sent.ToDictionary(id => id, _ => ItemOutcome.Reject("invalid_response"));
            items = arr.Clone();
        }
        catch (JsonException)
        {
            return sent.ToDictionary(id => id, _ => ItemOutcome.Reject("invalid_json"));
        }

        var outcomes = new Dictionary<string, ItemOutcome>(StringComparer.Ordinal);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in items.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object || !item.TryGetProperty("id", out var idEl) || idEl.ValueKind != JsonValueKind.String)
            {
                unexpected++;
                continue;
            }
            var id = idEl.GetString()!;
            if (!sent.Contains(id)) { unexpected++; continue; }
            if (!seen.Add(id)) { outcomes[id] = ItemOutcome.Reject("duplicate_id"); continue; }
            outcomes[id] = Item(item, summaryIds.Contains(id));
        }
        foreach (var id in sent.Where(id => !outcomes.ContainsKey(id)))
            outcomes[id] = ItemOutcome.Reject("missing_from_response");
        return outcomes;
    }

    private static ItemOutcome Item(JsonElement item, bool summaryAsked)
    {
        foreach (var p in item.EnumerateObject())
            if (!AllowedKeys.Contains(p.Name)) return ItemOutcome.Reject("unknown_key");

        if (!item.TryGetProperty("topics", out var t) || t.ValueKind != JsonValueKind.Array) return ItemOutcome.Reject("topics_missing");
        var topics = new List<string>();
        foreach (var el in t.EnumerateArray())
        {
            if (el.ValueKind != JsonValueKind.String || !Vocabulary.Topics.Contains(el.GetString()!)) return ItemOutcome.Reject("topic_not_in_vocabulary");
            if (topics.Contains(el.GetString()!)) return ItemOutcome.Reject("topic_repeated");
            topics.Add(el.GetString()!);
        }
        if (topics.Count is < 1 or > 3) return ItemOutcome.Reject("topic_count");

        if (EnumValue(item, "setting", Vocabulary.Settings) is not { } setting) return ItemOutcome.Reject("setting_not_in_enum");
        if (EnumValue(item, "social", Vocabulary.SocialModes) is not { } social) return ItemOutcome.Reject("social_not_in_enum");

        string? summary = null;
        if (summaryAsked && item.TryGetProperty("summary", out var s) && s.ValueKind == JsonValueKind.String) summary = s.GetString();

        return ItemOutcome.Ok(new AiLabels([.. topics],
            setting == Vocabulary.Unknown ? null : setting, social == Vocabulary.Unknown ? null : social, summary));
    }

    /// <summary>
    /// The reason when the response as a whole is unusable (truncated, not JSON, no items array, or no
    /// sent id answered): a request failure, so nothing is stored and no event is parked. Null otherwise.
    /// </summary>
    public static string? WholeResponseFailure(IReadOnlyDictionary<string, ItemOutcome> outcomes) =>
        outcomes.Count > 0 && outcomes.Values.All(o => o.Rejected is "incomplete_response" or "invalid_json" or "invalid_response" or "missing_from_response")
            ? outcomes.Values.First().Rejected : null;

    /// <summary>The value when it is one of <paramref name="allowed"/> or "unknown"; null otherwise.</summary>
    private static string? EnumValue(JsonElement item, string key, string[] allowed) =>
        item.TryGetProperty(key, out var el) && el.ValueKind == JsonValueKind.String
        && (allowed.Contains(el.GetString()!, StringComparer.Ordinal) || el.GetString() == Vocabulary.Unknown)
            ? el.GetString() : null;
}
