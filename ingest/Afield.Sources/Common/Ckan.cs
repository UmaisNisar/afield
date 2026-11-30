using System.Text.Json;
using Afield.Domain;

namespace Afield.Sources.Common;

/// <summary>Resolves Toronto Open Data file URLs through CKAN <c>package_show</c>, so they are never hard-coded.</summary>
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

internal sealed record CkanPackageResponse(bool Success, CkanPackage? Result);

internal sealed record CkanPackage(IReadOnlyList<CkanResource>? Resources);

internal sealed record CkanResource(string? Name, string? Format, string? Url);
