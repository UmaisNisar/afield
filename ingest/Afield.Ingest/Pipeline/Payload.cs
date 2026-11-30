using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Afield.Domain;

namespace Afield.Ingest.Pipeline;

/// <summary>
/// <c>source_records.payload</c>: the <see cref="SourceEvent"/> exactly as the connector mapped it
/// (before validation drops past occurrences), so the hash only changes when the source does.
/// </summary>
internal static class Payload
{
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Converters = { new JsonStringEnumConverter() },
    };

    public static string Serialize(SourceEvent e) => JsonSerializer.Serialize(e, Options);

    public static string Hash(string json) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(json)));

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
