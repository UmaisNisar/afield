using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Afield.Domain;

namespace Afield.Ingest.Pipeline;

/// <summary>
/// <c>source_records.payload</c>: the <see cref="SourceEvent"/> exactly as the connector mapped it
/// (before validation drops past occurrences), so the hash only changes when the source or
/// <see cref="RulesVersion"/> does.
/// </summary>
internal static class Payload
{
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Converters = { new JsonStringEnumConverter() },
    };

    public static string Serialize(SourceEvent e) => JsonSerializer.Serialize(e, Options);

    /// <summary>
    /// The version of the rules that turn a stored payload into an event (validation, normalisation, merge,
    /// scoring). It is part of <see cref="Hash"/>, so after a bump the next run that reads a source sees every
    /// record as changed once (the normal update path: re-normalise, re-merge, re-score) and as unchanged after
    /// that. Bump it when a rules change must reach events already stored. A source that answers "unchanged"
    /// (304, same marker) isn't re-read, so its events catch up on its next changed feed.
    /// History: none (plain payload hash) → 2: continuous-run uniqueness and <c>featured</c> (2026-12-13).
    /// </summary>
    public const int RulesVersion = 2;

    public static string Hash(string json, int rulesVersion = RulesVersion) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"rules:{rulesVersion}\n{json}")));

    public static SourceEvent Deserialize(string json)
    {
        var e = JsonSerializer.Deserialize<SourceEvent>(json, Options)
            ?? throw new InvalidOperationException("Payload is JSON null.");
        // Attribute values come back as JsonElement; turn them into the types connectors use.
        return e with { Attributes = e.Attributes.ToDictionary(kv => kv.Key, kv => FromJson(kv.Value)) };
    }

    private static object FromJson(object value) => value is not JsonElement el ? value : el.ValueKind switch
    {
        JsonValueKind.String => el.GetString()!,
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        JsonValueKind.Number => el.TryGetInt64(out var i) ? i : el.GetDouble(),
        JsonValueKind.Array => el.EnumerateArray().Select(x => x.ToString()).ToArray(),
        _ => el.ToString(),
    };
}
