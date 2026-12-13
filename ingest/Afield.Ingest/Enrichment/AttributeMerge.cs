using System.Text.Json.Nodes;

namespace Afield.Ingest.Enrichment;

/// <summary>
/// Merges AI labels into <c>events.attributes</c> (<c>{"name": {"v": ..., "p": ...}}</c>). Precedence
/// (plan decision 1): a key holding a <c>source</c>, <c>venue</c> or <c>rule:</c> value, or anything
/// whose provenance can't be read, is never touched. AI may write a key that is absent or already
/// <c>ai:</c>, and removes its own stale value when the new answer is "unknown". <c>setting</c> is
/// also left alone when the event's venue states indoor/outdoor (<c>venues.indoor</c>).
/// </summary>
internal static class AttributeMerge
{
    /// <returns>The new attributes JSON, or null when nothing changes.</returns>
    public static string? Apply(string? existingJson, AiLabels labels, string provenance, bool venueStatesSetting)
    {
        if (!provenance.StartsWith("ai:", StringComparison.Ordinal)) throw new ArgumentException("AI provenance must start with ai:.", nameof(provenance));
        JsonObject attributes;
        try { attributes = JsonNode.Parse(string.IsNullOrWhiteSpace(existingJson) ? "{}" : existingJson) as JsonObject ?? throw new FormatException(); }
        catch (Exception e) when (e is FormatException or System.Text.Json.JsonException)
        {
            return null; // not an object: leave it for a human, write nothing
        }

        var before = attributes.DeepClone();
        Set(attributes, Vocabulary.TopicsKey, new JsonArray([.. labels.Topics.Select(t => (JsonNode)JsonValue.Create(t))]), provenance);
        Set(attributes, Vocabulary.SettingKey, venueStatesSetting || labels.Setting is null ? null : JsonValue.Create(labels.Setting), provenance);
        Set(attributes, Vocabulary.SocialKey, labels.Social is null ? null : JsonValue.Create(labels.Social), provenance);
        // Structural, not textual: Postgres jsonb returns keys in its own order ({"p", "v"}).
        return JsonNode.DeepEquals(before, attributes) ? null : attributes.ToJsonString();
    }

    /// <summary>True when AI may write (or remove) <paramref name="key"/>: absent, or currently ai:.</summary>
    public static bool AiMayWrite(JsonObject attributes, string key) =>
        !attributes.TryGetPropertyValue(key, out var current) || current is null
        || (current is JsonObject o && o["p"] is JsonValue p && p.TryGetValue<string>(out var prov)
            && prov.StartsWith("ai:", StringComparison.Ordinal));

    private static void Set(JsonObject attributes, string key, JsonNode? value, string provenance)
    {
        if (!AiMayWrite(attributes, key)) return;
        if (value is null) attributes.Remove(key);
        else attributes[key] = new JsonObject { ["v"] = value, ["p"] = provenance };
    }
}
