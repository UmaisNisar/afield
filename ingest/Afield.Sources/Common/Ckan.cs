using System.Text.Json;
using Afield.Domain;

namespace Afield.Sources.Common;

/// <summary>
/// Resolves Toronto Open Data file URLs through CKAN <c>package_show</c>, so they are never hard-coded.
/// Only for files with no datastore copy (City events): robots.txt disallows the portal's
/// <c>/download/</c> paths, so datastore tables go through <see cref="CkanDatastore"/> instead.
/// </summary>
internal static class Ckan
{
    public static readonly Uri ApiBase = new("https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/");

    public static Uri PackageShowUrl(string packageId) => new(ApiBase, "package_show?id=" + Uri.EscapeDataString(packageId));

    /// <summary>The URL of the first resource in <paramref name="packageId"/> that <paramref name="pick"/> accepts.</summary>
    public static async Task<Uri> ResolveResourceAsync(
        ISourceHttp http, string packageId, Func<CkanResource, bool> pick, CancellationToken ct)
    {
        CkanPackageResponse? package;
        await using (var response = await http.GetAsync(PackageShowUrl(packageId), null, ct).ConfigureAwait(false))
        {
            package = await JsonSerializer.DeserializeAsync<CkanPackageResponse>(response.Content, Json.Web, ct).ConfigureAwait(false);
        }

        if (package is not { Success: true, Result.Resources: { } resources })
            throw new InvalidDataException($"CKAN package_show for '{packageId}' did not succeed.");

        var resource = resources.FirstOrDefault(pick)
            ?? throw new InvalidDataException($"CKAN package '{packageId}' has no matching resource.");
        if (!Uri.TryCreate(resource.Url, UriKind.Absolute, out var url) || url.Scheme != Uri.UriSchemeHttps)
            throw new InvalidDataException($"CKAN package '{packageId}' resource '{resource.Name}' has no https URL.");
        return url;
    }

    public static bool IsFormat(CkanResource r, string format) =>
        string.Equals(r.Format?.Trim(), format, StringComparison.OrdinalIgnoreCase);
}

/// <summary>
/// Reads a CKAN DataStore table through <c>/api/3/action/datastore_search</c>. The portal's robots.txt
/// disallows <c>/dataset/*/resource/*/download/*</c> for every agent and allows <c>/api/</c>, so a
/// dataset with a datastore copy is read here, never from its download URL. A partial read is never
/// returned (it throws <see cref="InvalidDataException"/>): the pipeline marks records missing from a
/// successful run as gone, so a short read would unlist real events.
/// </summary>
public static class CkanDatastore
{
    public const int DefaultPageSize = 5000;
    public const int DefaultMaxPages = 20;
    private static readonly FetchOptions PageOptions = new(Timeout: TimeSpan.FromMinutes(2));

    /// <summary>The datastore-active resource named <paramref name="resourceName"/> (exact, case-insensitive) in <paramref name="packageId"/>.</summary>
    public static async Task<CkanDatastoreResource> ResolveAsync(ISourceHttp http, string packageId, string resourceName, CancellationToken ct)
    {
        using var doc = await GetJsonAsync(http, Ckan.PackageShowUrl(packageId), ct).ConfigureAwait(false);
        var root = doc.RootElement;
        if (!Succeeded(root) || !root.TryGetProperty("result", out var result)
            || !result.TryGetProperty("resources", out var resources) || resources.ValueKind != JsonValueKind.Array)
            throw new InvalidDataException($"CKAN package_show for '{packageId}' did not succeed.");

        foreach (var r in resources.EnumerateArray())
        {
            if (!string.Equals(Str(r, "name")?.Trim(), resourceName, StringComparison.OrdinalIgnoreCase)) continue;
            if (!(r.TryGetProperty("datastore_active", out var active) && active.ValueKind == JsonValueKind.True))
                throw new InvalidDataException($"CKAN resource '{packageId}/{resourceName}' is not datastore-active.");
            var id = Str(r, "id") ?? throw new InvalidDataException($"CKAN resource '{packageId}/{resourceName}' has no id.");
            return new CkanDatastoreResource(packageId, id, resourceName, Marker(r, id));
        }
        throw new InvalidDataException($"CKAN package '{packageId}' has no resource named '{resourceName}'.");
    }

    /// <summary>
    /// Every row, paged by <c>_id</c>. Throws unless each page succeeded, carries every
    /// <paramref name="requiredFields"/> and an exact (not estimated) total, the rows add up to that
    /// total with no duplicate <c>_id</c>, the loop stayed under <paramref name="maxPages"/>, and the
    /// resource's marker is the same after the last page as when it was resolved (not refreshed mid-read).
    /// </summary>
    public static async Task<IReadOnlyList<JsonElement>> ReadAllAsync(ISourceHttp http, CkanDatastoreResource resource,
        IReadOnlyCollection<string> requiredFields, CancellationToken ct, int pageSize = DefaultPageSize, int maxPages = DefaultMaxPages)
    {
        var what = $"CKAN datastore '{resource.PackageId}/{resource.Name}'";
        var rows = new List<JsonElement>();
        var ids = new HashSet<long>();
        long? total = null;
        for (var page = 0; total is null || rows.Count < total; page++)
        {
            if (page >= maxPages)
                throw new InvalidDataException($"{what} still unfinished after {maxPages} pages ({rows.Count} of {total} rows); not using a partial read.");
            var url = new Uri(Ckan.ApiBase,
                $"datastore_search?resource_id={Uri.EscapeDataString(resource.Id)}&limit={pageSize}&offset={rows.Count}&sort=_id");
            using var doc = await GetJsonAsync(http, url, ct, PageOptions).ConfigureAwait(false);
            var (records, pageTotal) = ReadPage(doc.RootElement, requiredFields, what);
            if (total is not null && pageTotal != total)
                throw new InvalidDataException($"{what} total changed from {total} to {pageTotal} during the read.");
            if (total is null && pageTotal > (long)pageSize * maxPages)
                throw new InvalidDataException($"{what} has {pageTotal} rows, more than {maxPages} pages of {pageSize}.");
            total = pageTotal;

            foreach (var record in records.EnumerateArray())
            {
                if (!record.TryGetProperty("_id", out var idValue) || idValue.ValueKind != JsonValueKind.Number || !idValue.TryGetInt64(out var id))
                    throw new InvalidDataException($"{what} has a row without an integer _id.");
                if (!ids.Add(id)) throw new InvalidDataException($"{what} returned _id {id} twice.");
                rows.Add(record.Clone());
            }
            if (records.GetArrayLength() == 0 && rows.Count < total)
                throw new InvalidDataException($"{what} returned an empty page at offset {rows.Count} of {total}.");
        }
        if (rows.Count != total)
            throw new InvalidDataException($"{what} returned {rows.Count} rows but reported a total of {total}.");

        // A reload between pages can leave the total and the _ids looking whole, so check two more ways
        // before trusting the rows: the resource's refresh stamps, and the table's first and last rows.
        using (var after = await GetJsonAsync(http, new Uri(Ckan.ApiBase, "resource_show?id=" + Uri.EscapeDataString(resource.Id)), ct).ConfigureAwait(false))
        {
            if (!Succeeded(after.RootElement) || !after.RootElement.TryGetProperty("result", out var r))
                throw new InvalidDataException($"{what} resource_show did not succeed.");
            if (Marker(r, resource.Id) != resource.Marker)
                throw new InvalidDataException($"{what} was refreshed during the read ({resource.Marker} -> {Marker(r, resource.Id)}); not using it.");
        }
        if (rows.Count > 0)
        {
            await CheckBoundaryAsync(http, resource, "_id", rows[0], total!.Value, requiredFields, what, ct).ConfigureAwait(false);
            await CheckBoundaryAsync(http, resource, "_id desc", rows[^1], total.Value, requiredFields, what, ct).ConfigureAwait(false);
        }
        return rows;
    }

    /// <summary>The table's first (or last) row now must be the one the pages returned, with the same total.</summary>
    private static async Task CheckBoundaryAsync(ISourceHttp http, CkanDatastoreResource resource, string sort, JsonElement expected,
        long total, IReadOnlyCollection<string> requiredFields, string what, CancellationToken ct)
    {
        var url = new Uri(Ckan.ApiBase,
            $"datastore_search?resource_id={Uri.EscapeDataString(resource.Id)}&limit=1&offset=0&sort={Uri.EscapeDataString(sort)}");
        using var doc = await GetJsonAsync(http, url, ct, PageOptions).ConfigureAwait(false);
        var (records, nowTotal) = ReadPage(doc.RootElement, requiredFields, what);
        if (nowTotal != total || records.GetArrayLength() != 1 || !JsonElement.DeepEquals(records[0], expected))
            throw new InvalidDataException($"{what} changed during the read (its {(sort == "_id" ? "first" : "last")} row or total differs); not using it.");
    }

    private static (JsonElement Records, long Total) ReadPage(JsonElement root, IReadOnlyCollection<string> requiredFields, string what)
    {
        if (!Succeeded(root) || !root.TryGetProperty("result", out var result) || result.ValueKind != JsonValueKind.Object)
            throw new InvalidDataException($"{what} datastore_search did not succeed.");
        if (!result.TryGetProperty("total", out var t) || !t.TryGetInt64(out var total) || total < 0)
            throw new InvalidDataException($"{what} page has no total.");
        if (result.TryGetProperty("total_was_estimated", out var estimated) && estimated.ValueKind == JsonValueKind.True)
            throw new InvalidDataException($"{what} total was estimated, so completeness can't be checked.");
        if (!result.TryGetProperty("fields", out var fields) || fields.ValueKind != JsonValueKind.Array)
            throw new InvalidDataException($"{what} page has no fields.");
        var names = fields.EnumerateArray().Select(f => Str(f, "id")).ToHashSet(StringComparer.Ordinal);
        var missing = requiredFields.Append("_id").Where(f => !names.Contains(f)).ToList();
        if (missing.Count > 0)
            throw new InvalidDataException($"{what} is missing field(s) {string.Join(", ", missing)}.");
        if (!result.TryGetProperty("records", out var records) || records.ValueKind != JsonValueKind.Array)
            throw new InvalidDataException($"{what} page has no records.");
        return (records, total);
    }

    /// <summary>
    /// <c>&lt;id&gt;@&lt;datastore_cache_last_update&gt;|&lt;metadata_modified&gt;</c> (the datastore sends no ETag).
    /// Both stamps, so a refresh that moves either one counts; at least one must be present.
    /// </summary>
    private static string Marker(JsonElement resource, string id)
    {
        var cache = Str(resource, "datastore_cache_last_update");
        var modified = Str(resource, "metadata_modified");
        if (cache is null && modified is null)
            throw new InvalidDataException($"CKAN resource {id} has no datastore_cache_last_update or metadata_modified.");
        return $"{id}@{cache}|{modified}";
    }

    private static bool Succeeded(JsonElement root) =>
        root.ValueKind == JsonValueKind.Object && root.TryGetProperty("success", out var s) && s.ValueKind == JsonValueKind.True;

    private static string? Str(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(v.GetString()) ? v.GetString() : null;

    private static async Task<JsonDocument> GetJsonAsync(ISourceHttp http, Uri url, CancellationToken ct, FetchOptions? options = null)
    {
        await using var response = await http.GetAsync(url, options, ct).ConfigureAwait(false);
        return await JsonDocument.ParseAsync(response.Content, default, ct).ConfigureAwait(false);
    }
}

/// <param name="Marker">Changes whenever the datastore is refreshed (see <see cref="CkanDatastore"/>).</param>
public sealed record CkanDatastoreResource(string PackageId, string Id, string Name, string Marker);

internal sealed record CkanPackageResponse(bool Success, CkanPackage? Result);

internal sealed record CkanPackage(IReadOnlyList<CkanResource>? Resources);

internal sealed record CkanResource(string? Name, string? Format, string? Url);
