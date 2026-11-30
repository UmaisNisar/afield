using System.Text.Json;
using System.Text.Json.Serialization;

namespace Afield.Ingest.Http;

/// <summary>The cache validators a server sent for one URL, replayed as If-None-Match / If-Modified-Since.</summary>
internal sealed record HttpValidators(
    [property: JsonPropertyName("etag")] string? ETag,
    [property: JsonPropertyName("last_modified")] string? LastModified);

/// <summary>
/// <c>sources.http_state</c>: <c>{"&lt;url&gt;": {"etag", "last_modified"}}</c>. Keys are
/// <see cref="Redaction.StateKey"/> of the URL, so a credential in a query string never reaches the DB.
/// </summary>
internal static class HttpState
{
    public static IReadOnlyDictionary<string, HttpValidators> Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return new Dictionary<string, HttpValidators>();
        return JsonSerializer.Deserialize<Dictionary<string, HttpValidators>>(json) ?? [];
    }

    public static string Serialize(IReadOnlyDictionary<string, HttpValidators> state) =>
        JsonSerializer.Serialize(state.OrderBy(kv => kv.Key, StringComparer.Ordinal).ToDictionary());
}

/// <summary>URL handling for logs and stored state. Query strings can carry API keys.</summary>
internal static class Redaction
{
    private static readonly HashSet<string> SecretParams = new(StringComparer.OrdinalIgnoreCase)
    {
        "apikey", "api_key", "key", "token", "access_token", "client_secret", "secret", "signature", "sig",
    };

    /// <summary>For logs and exception messages: scheme, host and path only.</summary>
    public static string ForLog(Uri url) => url.GetLeftPart(UriPartial.Path);

    /// <summary>The <c>http_state</c> key: the URL with credential-like query parameters removed.</summary>
    public static string StateKey(Uri url)
    {
        if (url.Query.Length <= 1) return url.GetLeftPart(UriPartial.Path);
        var kept = url.Query[1..].Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Where(p => !SecretParams.Contains(Uri.UnescapeDataString(p.Split('=', 2)[0])));
        var query = string.Join('&', kept);
        return query.Length == 0 ? url.GetLeftPart(UriPartial.Path) : $"{url.GetLeftPart(UriPartial.Path)}?{query}";
    }
}
