using System.Text.Json;
using Afield.Domain;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Dapper;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest.Reference;

/// <summary>
/// <c>reference neighbourhoods</c>: the City's 158 social-planning neighbourhoods (CKAN
/// <c>neighbourhoods</c>, the EPSG:4326 GeoJSON resource). Properties used, checked against the
/// live file on 2026-11-30: <c>AREA_SHORT_CODE</c> ("174") → <c>city_code</c>, <c>AREA_NAME</c>
/// → <c>name</c>; geometry is MultiPolygon. Colloquial <c>display_name</c> overlays are not loaded here.
/// </summary>
internal sealed class NeighbourhoodsLoader(string connectionString, ISourceHttpFactory http, ILogger log)
{
    public const string SessionKey = "reference-neighbourhoods";
    public static readonly Uri PackageShow =
        new("https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/package_show?id=neighbourhoods");

    public static async Task<bool> IsEmptyAsync(string connectionString, CancellationToken ct)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        return !await conn.ExecuteScalarAsync<bool>(new CommandDefinition("SELECT EXISTS (SELECT 1 FROM neighbourhoods)", cancellationToken: ct));
    }

    /// <returns>The number of neighbourhoods upserted.</returns>
    public async Task<int> LoadAsync(CancellationToken ct)
    {
        var session = http.Open(SessionKey, "open_data", new Dictionary<string, HttpValidators>());
        var resource = await FindGeoJsonAsync(session, ct);

        var rows = new List<(string Code, string Name, string Geometry)>();
        await using (var response = await session.GetAsync(resource, new FetchOptions(Timeout: TimeSpan.FromMinutes(2), Accept: "application/geo+json, application/json"), ct))
        using (var doc = await JsonDocument.ParseAsync(response.Content, cancellationToken: ct))
        {
            foreach (var feature in doc.RootElement.GetProperty("features").EnumerateArray())
            {
                var props = feature.GetProperty("properties");
                var code = props.GetProperty("AREA_SHORT_CODE").ToString().Trim();
                var name = props.GetProperty("AREA_NAME").GetString()?.Trim();
                if (code.Length == 0 || string.IsNullOrEmpty(name))
                    throw new InvalidDataException("A neighbourhood feature has no AREA_SHORT_CODE or AREA_NAME.");
                rows.Add((code, name, feature.GetProperty("geometry").GetRawText()));
            }
        }
        if (rows.Count < 100)
            throw new InvalidDataException($"Expected the City's 158 neighbourhoods, got {rows.Count}; not loading.");

        await using var conn = await Db.OpenAsync(connectionString, ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        foreach (var (code, name, geometry) in rows)
        {
            await conn.ExecuteAsync(new CommandDefinition("""
                INSERT INTO neighbourhoods (city_code, name, geom)
                VALUES (@code, @name, ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(@geometry), 4326)), 3))::geography)
                ON CONFLICT (city_code) DO UPDATE SET name = EXCLUDED.name, geom = EXCLUDED.geom
                """, new { code, name, geometry }, tx, cancellationToken: ct));
        }
        await tx.CommitAsync(ct);
        log.LogInformation("Loaded {Count} neighbourhoods", rows.Count);
        return rows.Count;
    }

    private static async Task<Uri> FindGeoJsonAsync(ISourceHttp session, CancellationToken ct)
    {
        await using var response = await session.GetAsync(PackageShow, ct: ct);
        using var doc = await JsonDocument.ParseAsync(response.Content, cancellationToken: ct);
        foreach (var r in doc.RootElement.GetProperty("result").GetProperty("resources").EnumerateArray())
        {
            var name = r.GetProperty("name").GetString() ?? "";
            var format = r.TryGetProperty("format", out var f) ? f.GetString() : null;
            if (string.Equals(format, "GeoJSON", StringComparison.OrdinalIgnoreCase)
                && name.Contains("4326", StringComparison.Ordinal)
                && !name.Contains("historical", StringComparison.OrdinalIgnoreCase)
                && Uri.TryCreate(r.GetProperty("url").GetString(), UriKind.Absolute, out var url)
                && url.Scheme == Uri.UriSchemeHttps)
                return url;
        }
        throw new InvalidDataException("CKAN package 'neighbourhoods' has no current EPSG:4326 GeoJSON resource.");
    }
}
