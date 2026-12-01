using System.Text.Json;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Afield.Sources.Common;
using Dapper;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest.Reference;

/// <summary>
/// <c>reference neighbourhoods</c>: the City's 158 social-planning neighbourhoods (CKAN
/// <c>neighbourhoods</c>, datastore resource <c>Neighbourhoods</c>, not "Neighbourhoods - historical
/// 140"), read through <c>/api/3/action/datastore_search</c> because the portal's robots.txt disallows
/// its <c>/download/</c> URLs and allows <c>/api/</c>. Fields used, checked against the live datastore on
/// 2026-12-01: <c>AREA_SHORT_CODE</c> ("174") → <c>city_code</c>, <c>AREA_NAME</c> → <c>name</c>,
/// <c>geometry</c> (GeoJSON text, Polygon or MultiPolygon, EPSG:4326) → <c>geom</c>. Colloquial
/// <c>display_name</c> overlays are not loaded here.
/// </summary>
internal sealed class NeighbourhoodsLoader(string connectionString, ISourceHttpFactory http, ILogger log)
{
    public const string SessionKey = "reference-neighbourhoods";
    public const string PackageId = "neighbourhoods";
    public const string ResourceName = "Neighbourhoods";
    private static readonly string[] Fields = ["AREA_SHORT_CODE", "AREA_NAME", "geometry"];

    public static async Task<bool> IsEmptyAsync(string connectionString, CancellationToken ct)
    {
        await using var conn = await Db.OpenAsync(connectionString, ct);
        return !await conn.ExecuteScalarAsync<bool>(new CommandDefinition("SELECT EXISTS (SELECT 1 FROM neighbourhoods)", cancellationToken: ct));
    }

    /// <returns>The number of neighbourhoods upserted.</returns>
    public async Task<int> LoadAsync(CancellationToken ct)
    {
        var session = http.Open(SessionKey, "open_data", new Dictionary<string, HttpValidators>());
        var resource = await CkanDatastore.ResolveAsync(session, PackageId, ResourceName, ct);

        var rows = new List<(string Code, string Name, string Geometry)>();
        foreach (var record in await CkanDatastore.ReadAllAsync(session, resource, Fields, ct))
        {
            var code = Text(record, "AREA_SHORT_CODE");
            var name = Text(record, "AREA_NAME");
            if (code is null || name is null)
                throw new InvalidDataException("A neighbourhood row has no AREA_SHORT_CODE or AREA_NAME.");
            if (Text(record, "geometry") is not { } geometry || !geometry.StartsWith('{'))
                throw new InvalidDataException($"Neighbourhood {code} has no GeoJSON geometry.");
            rows.Add((code, name, geometry));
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

    /// <summary>A string, or a number's raw text (a code that turns numeric must not fail the load), trimmed; null when empty.</summary>
    private static string? Text(JsonElement record, string name) =>
        record.TryGetProperty(name, out var v) && v.ValueKind is JsonValueKind.String or JsonValueKind.Number
            && v.ToString().Trim() is { Length: > 0 } text ? text : null;
}
