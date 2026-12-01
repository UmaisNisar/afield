using System.Text.Json;
using Afield.Domain;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Dapper;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest.Reference;

/// <summary>
/// <c>reference parking</c> (plan D1): Green P lots from CKAN <c>green-p-parking</c> (resource
/// "green-p-parking-2019", frozen) joined to the latest quarter of <c>parking-occupancy</c>, read
/// through <c>datastore_search</c> (under <c>/api/</c>, which the portal's robots.txt allows; its
/// <c>/download/</c> URLs are disallowed). The datastore sends no ETag, so a change is detected from
/// the resource's modified time in <c>package_show</c>, stored in <c>reference_loads.last_modified</c>.
/// </summary>
internal sealed class ParkingLoader(string connectionString, ISourceHttpFactory http, IClock clock, ILogger log) : IReferenceLoader
{
    public const string Operator = "Toronto Parking Authority";
    public const int PageSize = 5000;
    public string Key => "parking";

    public async Task<ReferenceOutcome> RunAsync(ReferenceLoadRow? state, CancellationToken ct)
    {
        var session = http.Open("reference-parking", "open_data", new Dictionary<string, HttpValidators>());
        var occupancy = await ReferenceLoads.FindCkanResourceAsync(session, "parking-occupancy", r => r.DatastoreActive && r.Id.Length > 0, ct);
        if (state?.LoadedAt is not null && occupancy.Modified is not null && occupancy.Modified == state.LastModified)
        {
            log.LogInformation("Parking occupancy unchanged since {Modified} ({Version}); not reloading", occupancy.Modified, state.Version);
            return ReferenceOutcome.Unchanged;
        }
        var greenP2019 = await ReferenceLoads.FindCkanResourceAsync(session, "green-p-parking",
            r => r.Name.Equals("green-p-parking-2019", StringComparison.OrdinalIgnoreCase) && r.Url is not null, ct);

        var options = new FetchOptions(Timeout: TimeSpan.FromMinutes(2));
        var records = new List<OccupancyRecord>();
        for (var page = 0; ; page++)
        {
            var url = new Uri(ReferenceLoads.CkanApi, $"datastore_search?resource_id={Uri.EscapeDataString(occupancy.Id)}&limit={PageSize}&offset={records.Count}");
            await using var response = await session.GetAsync(url, options, ct);
            using var doc = await JsonDocument.ParseAsync(response.Content, cancellationToken: ct);
            var (batch, total) = ParkingJoin.ReadDatastorePage(doc.RootElement);
            records.AddRange(batch);
            if (batch.Count == 0 || records.Count >= total) break;
            if (page >= 20) throw new InvalidDataException($"Parking occupancy datastore still unfinished after {records.Count} rows. Not loading.");
        }

        Dictionary<int, ParkingJoin.GreenPLot> greenP;
        await using (var response = await session.GetAsync(greenP2019.Url!, options, ct))
            greenP = await ParkingJoin.ReadGreenPAsync(response.Content, ct);

        var result = ParkingJoin.Join(greenP, records);
        log.LogInformation(
            "Parking {Period}: {Quarter} occupancy rows, {Joined} joined, {Unjoined} unjoined, {Unplaceable} without coordinates or type, " +
            "{NullCapacity} null capacity, {NullPeak} null peak, {NoRate} without rate, {Bad} unreadable rows, {Mismatches} name mismatches",
            result.Period, result.QuarterRows, result.Lots.Count, result.Unjoined, result.Unplaceable,
            result.NullCapacity, result.NullPeak, result.NoRate, result.BadRows, result.NameMismatches.Count);
        foreach (var m in result.NameMismatches)
            log.LogWarning("Green P {Number}: 2026 location '{Location}' shares no street word with 2019 address '{Address}'; kept",
                m.Number, m.Location, m.Address2019);
        ParkingJoin.CheckGuards(result, state?.LoadedAt is null ? null : state.RowCount);

        var now = clock.UtcNow;
        var rows = JsonSerializer.Serialize(result.Lots.Select(l => new
        {
            number = l.Number, name = l.Name, kind = l.Kind, lat = l.Lat, lng = l.Lng, capacity = l.Capacity,
            peak = l.PeakPct, period = l.Period,
            rates = l.RateText is { } text ? new Dictionary<string, string> { ["text"] = text, ["as_of"] = "2019" }
                                           : new Dictionary<string, string> { ["as_of"] = "2019" },
        }));

        await using var conn = await Db.OpenAsync(connectionString, ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        await conn.ExecuteAsync(new CommandDefinition("""
            INSERT INTO parking_facilities (operator, external_id, name, kind, geom, capacity, peak_occupancy_pct, occupancy_period, rates, verified_at)
            SELECT @op, r.number, r.name, r.kind::parking_kind, ST_SetSRID(ST_MakePoint(r.lng, r.lat), 4326)::geography,
                   r.capacity, r.peak, r.period, r.rates, @now
            FROM jsonb_to_recordset(CAST(@rows AS jsonb))
                 AS r(number text, name text, kind text, lat float8, lng float8, capacity int, peak smallint, period text, rates jsonb)
            ON CONFLICT (operator, external_id) DO UPDATE SET
                name = EXCLUDED.name, kind = EXCLUDED.kind, geom = EXCLUDED.geom, capacity = EXCLUDED.capacity,
                peak_occupancy_pct = EXCLUDED.peak_occupancy_pct, occupancy_period = EXCLUDED.occupancy_period,
                rates = EXCLUDED.rates, verified_at = EXCLUDED.verified_at
            """, new { op = Operator, rows, now }, tx, cancellationToken: ct));
        var removed = await conn.ExecuteAsync(new CommandDefinition("""
            DELETE FROM parking_facilities
            WHERE operator = @op AND (external_id IS NULL OR NOT (external_id = ANY (@numbers)))
            """, new { op = Operator, numbers = result.Lots.Select(l => l.Number).ToArray() }, tx, cancellationToken: ct));
        await ReferenceLoads.MarkLoadedAsync(conn, tx, Key, new HttpValidators(null, occupancy.Modified),
            result.Period, result.Lots.Count, now, ct);
        await tx.CommitAsync(ct);

        log.LogInformation("Loaded {Count} Green P lots ({Period}); removed {Removed}", result.Lots.Count, result.Period, removed);
        return new ReferenceOutcome("loaded", result.Lots.Count, result.Period,
            $"{result.Unjoined} unjoined, {result.Unplaceable} unplaceable, {result.NameMismatches.Count} name mismatches, {removed} removed");
    }
}
