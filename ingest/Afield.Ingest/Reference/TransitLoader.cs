using System.Diagnostics;
using System.IO.Compression;
using System.Text.Json;
using Afield.Domain;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Dapper;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest.Reference;

/// <summary>
/// <c>reference transit</c> (plan D2): TTC subway, LRT and streetcar stops from CKAN
/// <c>merged-gtfs-ttc-routes-and-schedules</c> (<c>completegtfs.zip</c>, ~68 MB). The zip goes to a
/// temp file (deleted on close) and is read entry by entry; a 304 on it skips the load.
/// </summary>
internal sealed class TransitLoader(string connectionString, ISourceHttpFactory http, IClock clock, ILogger log) : IReferenceLoader
{
    public const string Agency = "ttc";

    /// <summary>The whole download, body included. One attempt: a slow CDN must not eat the job's time.</summary>
    public static readonly TimeSpan DownloadTimeout = TimeSpan.FromMinutes(3);

    public string Key => "transit-ttc";

    public async Task<ReferenceOutcome> RunAsync(ReferenceLoadRow? state, CancellationToken ct)
    {
        var meta = http.Open("reference-transit", "open_data", new Dictionary<string, HttpValidators>());
        var zip = await ReferenceLoads.FindCkanResourceAsync(meta, "merged-gtfs-ttc-routes-and-schedules",
            r => r.Format.Equals("ZIP", StringComparison.OrdinalIgnoreCase)
                 && r.Url?.AbsolutePath.EndsWith("/completegtfs.zip", StringComparison.OrdinalIgnoreCase) == true, ct);
        var zipUrl = zip.Url!;

        var session = http.Open("reference-transit", "open_data", ReferenceLoads.StoredFor(state, zipUrl));
        var watch = Stopwatch.StartNew();
        await using var file = new FileStream(Path.GetTempFileName(), FileMode.Create, FileAccess.ReadWrite, FileShare.None,
            1 << 16, FileOptions.DeleteOnClose | FileOptions.Asynchronous);
        await using (var response = await session.GetAsync(zipUrl,
            new FetchOptions(Conditional: true, Timeout: DownloadTimeout, Accept: "application/zip, */*", MaxAttempts: 1), ct))
        {
            if (response.NotModified)
            {
                log.LogInformation("TTC GTFS unchanged since {Version}; not reloading", state?.Version);
                return ReferenceOutcome.Unchanged;
            }
            await response.Content.CopyToAsync(file, ct);
        }
        var downloaded = watch.Elapsed;
        file.Position = 0;

        GtfsRailResult result;
        using (var archive = new ZipArchive(file, ZipArchiveMode.Read, leaveOpen: true))
            result = GtfsRail.Read(archive);
        log.LogInformation(
            "TTC GTFS {Version}: {Bytes} bytes in {DownloadMs} ms, parsed in {ParseMs} ms; {StopTimes} stop_times rows, {RailTrips} rail trips; " +
            "{Subway} subway, {Lrt} lrt, {Streetcar} streetcar; dropped {OutOfBounds} outside Toronto, {NoCoordinates} without coordinates; " +
            "{Orphans} un-parented platforms attached by name",
            result.Version, file.Length, (int)downloaded.TotalMilliseconds, (int)(watch.Elapsed - downloaded).TotalMilliseconds,
            result.StopTimeRows, result.RailTrips, result.Count("subway"), result.Count("lrt"), result.Count("streetcar"),
            result.OutOfBounds, result.NoCoordinates, result.OrphanPlatforms);
        await using var conn = await Db.OpenAsync(connectionString, ct);
        var previousLrt = await conn.ExecuteScalarAsync<int>(new CommandDefinition(
            "SELECT count(*)::int FROM transit_stations WHERE agency = @Agency AND mode = 'lrt'", new { Agency }, cancellationToken: ct));
        GtfsRail.CheckGuards(result, state?.LoadedAt is null ? null : state.RowCount, previousLrt);

        var rows = JsonSerializer.Serialize(result.Stops.Select(s => new
        {
            stop_id = s.StopId, name = s.Name, mode = s.Mode, lat = s.Lat, lng = s.Lng, routes = s.Routes,
        }));
        var now = clock.UtcNow;
        await using var tx = await conn.BeginTransactionAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition("DELETE FROM transit_stations WHERE agency = @Agency",
            new { Agency }, tx, cancellationToken: ct));
        await conn.ExecuteAsync(new CommandDefinition("""
            INSERT INTO transit_stations (agency, stop_id, name, mode, geom, routes)
            SELECT @Agency, r.stop_id, r.name, r.mode::transit_mode, ST_SetSRID(ST_MakePoint(r.lng, r.lat), 4326)::geography,
                   ARRAY(SELECT jsonb_array_elements_text(r.routes))
            FROM jsonb_to_recordset(CAST(@rows AS jsonb)) AS r(stop_id text, name text, mode text, lat float8, lng float8, routes jsonb)
            """, new { Agency, rows }, tx, cancellationToken: ct));
        await ReferenceLoads.MarkLoadedAsync(conn, tx, Key, session.StateToSave.GetValueOrDefault(Redaction.StateKey(zipUrl)),
            result.Version, result.Stops.Count, now, ct);
        await tx.CommitAsync(ct);

        var counts = $"{result.Count("subway")} subway, {result.Count("lrt")} lrt, {result.Count("streetcar")} streetcar";
        log.LogInformation("Loaded {Count} TTC stations and stops ({Counts}) in {Ms} ms", result.Stops.Count, counts, (int)watch.Elapsed.TotalMilliseconds);
        return new ReferenceOutcome("loaded", result.Stops.Count, result.Version, counts);
    }
}
