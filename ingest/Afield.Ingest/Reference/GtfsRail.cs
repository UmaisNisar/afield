using System.Globalization;
using System.IO.Compression;

namespace Afield.Ingest.Reference;

/// <summary>One <c>transit_stations</c> row: a subway/LRT station or a streetcar stop, with the routes that serve it.</summary>
internal sealed record TransitStop(string StopId, string Name, string Mode, double Lat, double Lng, IReadOnlyList<string> Routes);

/// <param name="OutOfBounds">Rows dropped because their point is outside Toronto.</param>
/// <param name="NoCoordinates">Rows dropped because the stop has no usable stop_lat/stop_lon.</param>
/// <param name="OrphanPlatforms">Subway/LRT platforms with no parent_station, attached to the parent of the same name.</param>
/// <param name="FeedEnd">feed_info.txt <c>feed_end_date</c>, when present and valid.</param>
internal sealed record GtfsRailResult(
    IReadOnlyList<TransitStop> Stops, string? FeedVersion, int RailTrips, long StopTimeRows,
    int OutOfBounds, int NoCoordinates, int OrphanPlatforms, DateOnly? FeedEnd = null)
{
    public int Count(string mode) => Stops.Count(s => s.Mode == mode);

    /// <summary>What <c>reference_loads.version</c> stores: "S1000544 until 2026-12-19" (health reads the date back).</summary>
    public string? Version => FeedEnd is { } end ? $"{FeedVersion ?? "unknown"} until {end:yyyy-MM-dd}" : FeedVersion;
}

/// <summary>
/// Plan D2, from a GTFS feed (TTC's merged feed): only route_type 1 (subway) and 0 (tram) routes count.
/// A parent station (<c>location_type</c> 1) whose platforms a subway route serves is one <c>subway</c>
/// row; stops or parent stations served by routes 5 or 6 (Eglinton, Finch West) are <c>lrt</c>; any
/// other stop served by a route_type 0 route is one <c>streetcar</c> row per stop_id. Buses never appear.
/// An LRT route is route_type 0 with short name 5 or 6, or a long name naming Eglinton or Finch West.
/// <c>stop_times.txt</c> (285 MB in the real feed) is streamed one record at a time.
/// </summary>
internal static class GtfsRail
{
    public const int MinSubway = 50, MinStreetcar = 300;

    /// <summary>A load below this share of the previous one is refused.</summary>
    public const int MinPercentOfPrevious = 85;

    public static readonly IReadOnlySet<string> LrtRoutes = new HashSet<string>(StringComparer.Ordinal) { "5", "6" };
    private static readonly string[] LrtLongNames = ["Eglinton", "Finch West"];

    public static bool IsLrt(int routeType, string shortName, string longName) =>
        routeType == 0 && (LrtRoutes.Contains(shortName) || LrtLongNames.Any(n => longName.Contains(n, StringComparison.OrdinalIgnoreCase)));

    private sealed record Route(string Id, string Name, int Type, bool Rapid, int Order);

    private sealed record Stop(string Id, string Name, string LocationType, string Parent, string Lat, string Lng);

    public static GtfsRailResult Read(ZipArchive zip) => Read(name =>
        zip.Entries.FirstOrDefault(e => string.Equals(e.Name, name, StringComparison.OrdinalIgnoreCase))?.Open());

    /// <param name="open">Opens a feed file by name, or returns null when the feed has none.</param>
    public static GtfsRailResult Read(Func<string, Stream?> open)
    {
        var routes = new Dictionary<string, Route>(StringComparer.Ordinal);
        foreach (var r in Rows(open, "routes.txt", "route_id", "route_short_name", "route_long_name", "route_type"))
        {
            if (!int.TryParse(r[3], NumberStyles.None, CultureInfo.InvariantCulture, out var type) || type is not (0 or 1)) continue;
            var isRapid = type == 1 || IsLrt(type, r[1], r[2]);
            routes[r[0]] = new Route(r[0], RouteName(r[1], r[2], isRapid), type, isRapid,
                int.TryParse(r[1], NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : int.MaxValue);
        }

        var trips = new Dictionary<string, Route>(StringComparer.Ordinal);
        foreach (var t in Rows(open, "trips.txt", "trip_id", "route_id"))
            if (routes.TryGetValue(t[1], out var route)) trips[t[0]] = route;

        // stop_id -> the rail routes that stop there. Only trips of rail routes are looked at.
        var served = new Dictionary<string, HashSet<Route>>(StringComparer.Ordinal);
        long stopTimes = 0;
        foreach (var st in Rows(open, "stop_times.txt", "trip_id", "stop_id"))
        {
            stopTimes++;
            if (!trips.TryGetValue(st[0], out var route)) continue;
            if (!served.TryGetValue(st[1], out var set)) served[st[1]] = set = [];
            set.Add(route);
        }

        var stops = new Dictionary<string, Stop>(StringComparer.Ordinal);
        foreach (var s in Rows(open, "stops.txt", "stop_id", "stop_name", "location_type", "parent_station", "stop_lat", "stop_lon"))
            stops[s[0]] = new Stop(s[0], s[1], s[2], s[3], s[4], s[5]);
        var parentsByName = stops.Values.Where(s => s.LocationType == "1")
            .GroupBy(s => s.Name, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        // Rapid (subway/LRT) routes group under the parent station; streetcar routes stay per stop.
        var rapid = new Dictionary<string, HashSet<Route>>(StringComparer.Ordinal);
        var streetcar = new Dictionary<string, HashSet<Route>>(StringComparer.Ordinal);
        var orphans = 0;
        foreach (var (stopId, set) in served)
        {
            if (!stops.TryGetValue(stopId, out var stop)) continue;
            if (set.Any(r => r.Rapid))
            {
                var key = stop.Parent.Length > 0 && stops.TryGetValue(stop.Parent, out var parent) && parent.LocationType == "1"
                    ? parent.Id
                    : OrphanParent(stop, parentsByName) is { } named ? named.Id : stopId;
                if (key != stopId && stop.Parent.Length == 0) orphans++;
                Add(rapid, key, set.Where(r => r.Rapid));
            }
            if (set.Any(r => !r.Rapid)) Add(streetcar, stopId, set.Where(r => !r.Rapid));
        }

        var rows = new List<TransitStop>();
        int outOfBounds = 0, noCoordinates = 0;
        void Emit(string stopId, string mode, IEnumerable<Route> set)
        {
            var stop = stops[stopId];
            if (!TryCoordinate(stop.Lat, out var lat) || !TryCoordinate(stop.Lng, out var lng)) { noCoordinates++; return; }
            if (!TorontoBounds.Contains(lat, lng)) { outOfBounds++; return; }
            var names = set.Distinct().OrderBy(r => r.Type == 1 ? 0 : r.Rapid ? 1 : 2).ThenBy(r => r.Order).ThenBy(r => r.Name, StringComparer.Ordinal)
                .Select(r => r.Name).ToList();
            rows.Add(new TransitStop(stopId, stop.Name.Trim(), mode, lat, lng, names));
        }
        foreach (var (stopId, set) in rapid.OrderBy(kv => kv.Key, StringComparer.Ordinal))
        {
            // A stop that is both an un-parented LRT stop and a streetcar stop keeps one row with every route.
            var all = streetcar.Remove(stopId, out var extra) ? set.Concat(extra) : set;
            Emit(stopId, set.Any(r => r.Type == 1) ? "subway" : "lrt", all);
        }
        foreach (var (stopId, set) in streetcar.OrderBy(kv => kv.Key, StringComparer.Ordinal))
            Emit(stopId, "streetcar", set);

        var (version, endText) = FeedInfo(open);
        DateOnly? end = DateOnly.TryParseExact(endText, "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d : null;
        return new GtfsRailResult(rows, version, trips.Count, stopTimes, outOfBounds, noCoordinates, orphans, end);
    }

    /// <summary>feed_info.txt's first <c>feed_version</c> and <c>feed_end_date</c>; the file and both columns are optional.</summary>
    private static (string? Version, string? End) FeedInfo(Func<string, Stream?> open)
    {
        using var stream = open("feed_info.txt");
        if (stream is null) return (null, null);
        using var reader = new StreamReader(stream);
        var records = Csv.Read(reader).Take(2).ToList();
        if (records.Count < 2) return (null, null);
        string? Field(string name) =>
            Array.FindIndex(records[0], h => h.Trim().Equals(name, StringComparison.OrdinalIgnoreCase)) is var i and >= 0
            && Csv.At(records[1], i) is { Length: > 0 } v ? v : null;
        return (Field("feed_version"), Field("feed_end_date"));
    }

    /// <param name="previousRows">The last successful load's row count, if any.</param>
    /// <param name="previousLrt">LRT rows in the table now (the last load's).</param>
    /// <exception cref="InvalidDataException">Too few subway stations or streetcar stops, a big drop from the last load, or LRT gone.</exception>
    public static void CheckGuards(GtfsRailResult result, int? previousRows = null, int previousLrt = 0)
    {
        var (subway, streetcar, lrt, total) = (result.Count("subway"), result.Count("streetcar"), result.Count("lrt"), result.Stops.Count);
        if (subway < MinSubway || streetcar < MinStreetcar)
            throw new InvalidDataException(
                $"GTFS gave {subway} subway stations and {streetcar} streetcar stops; expected at least {MinSubway} and {MinStreetcar}. Not loading.");
        if (previousRows is > 0 and var previous && total * 100 < previous * MinPercentOfPrevious)
            throw new InvalidDataException($"GTFS gave {total} stations and stops, below {MinPercentOfPrevious} % of the last load's {previous}. Not loading.");
        if (previousLrt > 0 && lrt == 0)
            throw new InvalidDataException($"GTFS gave no LRT stations; the last load had {previousLrt}. Not loading.");
    }

    /// <summary>Subway and LRT: "Line 2 Bloor-Danforth" (from "2" + "Bloor-Danforth Line"). Streetcar: "510 Spadina".</summary>
    public static string RouteName(string shortName, string longName, bool rapid)
    {
        var (s, l) = (shortName.Trim(), longName.Trim());
        if (rapid && l.EndsWith(" Line", StringComparison.OrdinalIgnoreCase)) l = l[..^5].TrimEnd();
        var name = string.Join(' ', new[] { s, l }.Where(p => p.Length > 0));
        return rapid && s.Length > 0 ? $"Line {name}" : name;
    }

    /// <summary>
    /// A rapid-transit platform with no parent_station (TTC: Spadina's Line 1 platforms) belongs to the
    /// parent station named like it: "Spadina Station - Northbound Platform" → "Spadina".
    /// </summary>
    private static Stop? OrphanParent(Stop stop, Dictionary<string, Stop> parentsByName)
    {
        var cut = stop.Name.IndexOf(" Station", StringComparison.OrdinalIgnoreCase);
        return cut > 0 && parentsByName.TryGetValue(stop.Name[..cut].Trim(), out var parent) ? parent : null;
    }

    private static void Add(Dictionary<string, HashSet<Route>> map, string key, IEnumerable<Route> routes)
    {
        if (!map.TryGetValue(key, out var set)) map[key] = set = [];
        set.UnionWith(routes);
    }

    /// <summary>The named columns of every record in <paramref name="file"/>, streamed.</summary>
    private static IEnumerable<string[]> Rows(Func<string, Stream?> open, string file, params string[] columns)
    {
        using var stream = open(file) ?? throw new InvalidDataException($"GTFS feed has no {file}.");
        using var reader = new StreamReader(stream);
        using var records = Csv.Read(reader).GetEnumerator();
        if (!records.MoveNext()) yield break;
        var idx = Csv.Columns(records.Current, file, columns);
        while (records.MoveNext())
        {
            var row = new string[idx.Length];
            for (var i = 0; i < idx.Length; i++) row[i] = Csv.At(records.Current, idx[i]);
            yield return row;
        }
    }

    private static bool TryCoordinate(string raw, out double value) =>
        double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out value) && double.IsFinite(value) && value != 0;
}
