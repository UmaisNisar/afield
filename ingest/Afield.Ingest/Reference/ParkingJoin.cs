using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Afield.Ingest.Reference;

/// <summary>The sanity box every reference coordinate must fall in (City of Toronto, generously).</summary>
internal static class TorontoBounds
{
    public const double MinLat = 43.5, MaxLat = 43.9, MinLng = -79.7, MaxLng = -79.1;

    public static bool Contains(double lat, double lng) => lat is >= MinLat and <= MaxLat && lng is >= MinLng and <= MaxLng;
}

/// <summary>One Green P lot as loaded: the 2019 file's place and rate, the latest occupancy quarter's facts.</summary>
internal sealed record ParkingLot(
    string Number, string Name, string Kind, double Lat, double Lng, int? Capacity, short? PeakPct, string Period, string? RateText);

/// <summary>One parking-occupancy record, as the CKAN datastore returns it (all text).</summary>
internal sealed record OccupancyRecord(string Number, string Location, string Spaces, string Peak, string Year, string Quarter);

/// <summary>A joined lot whose current location text shares no street word with its 2019 address (kept, but logged).</summary>
internal sealed record NameMismatch(string Number, string Location, string Address2019);

/// <param name="Unjoined">Latest-quarter rows with no 2019 lot of that number (dropped).</param>
/// <param name="Unplaceable">Joined rows whose 2019 lot has no usable coordinates or type (dropped).</param>
/// <param name="NullCapacity">Loaded with a null capacity (unparseable "Total Available Spaces").</param>
/// <param name="NullPeak">Loaded with a null peak % (unparseable "Average Daily Peak Occupancy %").</param>
/// <param name="NoRate">Loaded without rate text (empty 2019 rate).</param>
internal sealed record ParkingJoinResult(
    IReadOnlyList<ParkingLot> Lots, string Period, int QuarterRows, int Unjoined, int Unplaceable,
    int NullCapacity, int NullPeak, int NoRate, int BadRows, IReadOnlyList<NameMismatch> NameMismatches);

/// <summary>
/// Plan D1: Green P 2019 (<c>{"carparks": [{"id": "1", "address", "lat", "lng", "rate", "carpark_type"}]}</c>)
/// joined to the latest quarter of <c>parking-occupancy</c> (datastore fields <c>Car Park Number</c> "CP1",
/// <c>Car Park Location</c>, <c>Total Available Spaces</c>, <c>Average Daily Peak Occupancy %</c> "23%",
/// <c>Year</c>, <c>Quarter</c> "Q3") on the car-park number. Only lots in both are kept.
/// Pure: no I/O beyond the streams and records it is given.
/// </summary>
internal static partial class ParkingJoin
{
    public const int MinLots = 50;

    /// <summary>A load below this share of the previous one is refused.</summary>
    public const int MinPercentOfPrevious = 85;

    public static readonly string[] OccupancyFields =
        ["Car Park Number", "Car Park Location", "Total Available Spaces", "Average Daily Peak Occupancy %", "Year", "Quarter"];

    internal sealed record GreenPLot(string Id, string? Address, string? Lat, string? Lng, string? Type, string? Rate);

    private sealed record Row(int Number, string Code, string Location, string Spaces, string Peak);

    public static async Task<Dictionary<int, GreenPLot>> ReadGreenPAsync(Stream json, CancellationToken ct)
    {
        using var doc = await JsonDocument.ParseAsync(json, cancellationToken: ct);
        if (!doc.RootElement.TryGetProperty("carparks", out var carparks) || carparks.ValueKind != JsonValueKind.Array)
            throw new InvalidDataException("Green P file has no 'carparks' array.");

        var lots = new Dictionary<int, GreenPLot>();
        foreach (var c in carparks.EnumerateArray())
        {
            var id = Text(c, "id");
            if (int.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out var n))
                lots.TryAdd(n, new GreenPLot(id!, Text(c, "address"), Text(c, "lat"), Text(c, "lng"), Text(c, "carpark_type"), Text(c, "rate")));
        }
        return lots;
    }

    /// <summary>One CKAN <c>datastore_search</c> response: its records and the datastore's total row count.</summary>
    /// <exception cref="InvalidDataException">The call failed or a field the join needs is missing.</exception>
    public static (List<OccupancyRecord> Records, int Total) ReadDatastorePage(JsonElement root)
    {
        if (!root.TryGetProperty("success", out var ok) || ok.ValueKind != JsonValueKind.True || !root.TryGetProperty("result", out var result))
            throw new InvalidDataException("CKAN datastore_search for parking occupancy did not succeed.");
        var fields = result.GetProperty("fields").EnumerateArray().Select(f => Text(f, "id")).ToHashSet(StringComparer.Ordinal);
        if (OccupancyFields.FirstOrDefault(f => !fields.Contains(f)) is { } missing)
            throw new InvalidDataException($"Parking occupancy datastore has no '{missing}' field.");

        var records = result.GetProperty("records").EnumerateArray().Select(r =>
        {
            var v = OccupancyFields.Select(f => (Text(r, f) ?? "").Trim()).ToArray();
            return new OccupancyRecord(v[0], v[1], v[2], v[3], v[4], v[5]);
        }).ToList();
        return (records, result.TryGetProperty("total", out var t) && t.TryGetInt32(out var total) ? total : records.Count);
    }

    public static ParkingJoinResult Join(IReadOnlyDictionary<int, GreenPLot> greenP, IEnumerable<OccupancyRecord> occupancy)
    {
        // Keep only the rows of the latest (year, quarter) seen so far.
        var latest = (Year: 0, Quarter: 0);
        var rows = new List<Row>();
        var bad = 0;
        foreach (var r in occupancy)
        {
            var code = r.Number.Trim().ToUpperInvariant();
            var number = CarParkNumber().Match(code);
            if (!int.TryParse(r.Year.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var year)
                || QuarterNumber(r.Quarter.Trim()) is not { } quarter || !number.Success)
            {
                bad++;
                continue;
            }
            if ((year, quarter).CompareTo(latest) > 0)
            {
                latest = (year, quarter);
                rows.Clear();
            }
            if ((year, quarter) == latest)
                rows.Add(new Row(int.Parse(number.Groups[1].Value, CultureInfo.InvariantCulture), code,
                    r.Location.Trim(), r.Spaces.Trim(), r.Peak.Trim()));
        }
        if (rows.Count == 0) throw new InvalidDataException("Parking occupancy has no usable rows.");

        var period = $"{latest.Year} Q{latest.Quarter}";
        var lots = new List<ParkingLot>();
        var mismatches = new List<NameMismatch>();
        int unjoined = 0, unplaceable = 0, nullCapacity = 0, nullPeak = 0, noRate = 0;
        foreach (var row in rows.DistinctBy(r => r.Number))
        {
            if (!greenP.TryGetValue(row.Number, out var lot)) { unjoined++; continue; }
            if (!TryCoordinate(lot.Lat, out var lat) || !TryCoordinate(lot.Lng, out var lng)
                || lot.Type?.Trim().ToLowerInvariant() is not ("garage" or "surface") || Name(row.Location, lot.Address) is not { } name)
            {
                unplaceable++;
                continue;
            }

            int? capacity = int.TryParse(row.Spaces, NumberStyles.AllowThousands, CultureInfo.InvariantCulture, out var spaces) && spaces >= 0
                ? spaces : null;
            var peak = ParsePercent(row.Peak);
            var rate = string.IsNullOrWhiteSpace(lot.Rate) ? null : lot.Rate.Trim();
            nullCapacity += capacity is null ? 1 : 0;
            nullPeak += peak is null ? 1 : 0;
            noRate += rate is null ? 1 : 0;
            if (!SharesStreetWord(row.Location, lot.Address)) mismatches.Add(new NameMismatch(row.Code, row.Location, lot.Address ?? ""));
            lots.Add(new ParkingLot(row.Code, name, lot.Type!.Trim().ToLowerInvariant(), lat, lng, capacity, peak, period, rate));
        }
        return new ParkingJoinResult(lots, period, rows.Count, unjoined, unplaceable, nullCapacity, nullPeak, noRate, bad, mismatches);
    }

    /// <param name="previousRows">The last successful load's row count, if any.</param>
    /// <exception cref="InvalidDataException">Too few lots joined, a big drop from the last load, or a coordinate outside Toronto.</exception>
    public static void CheckGuards(ParkingJoinResult result, int? previousRows = null)
    {
        var count = result.Lots.Count;
        if (count < MinLots)
            throw new InvalidDataException($"Only {count} Green P lots joined ({result.Period}); expected at least {MinLots}. Not loading.");
        if (previousRows is > 0 and var previous && count * 100 < previous * MinPercentOfPrevious)
            throw new InvalidDataException($"Only {count} Green P lots joined ({result.Period}), below {MinPercentOfPrevious} % of the last load's {previous}. Not loading.");
        if (result.Lots.FirstOrDefault(l => !TorontoBounds.Contains(l.Lat, l.Lng)) is { } stray)
            throw new InvalidDataException($"Green P lot {stray.Number} is outside Toronto ({stray.Lat}, {stray.Lng}). Not loading.");
    }

    /// <summary>"23%" → 23; "23.6 %" → 24; anything else or outside 0..100 → null.</summary>
    public static short? ParsePercent(string? raw)
    {
        var text = raw?.Trim().TrimEnd('%').Trim();
        return decimal.TryParse(text, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var pct) && pct is >= 0 and <= 100
            ? (short)Math.Round(pct, MidpointRounding.AwayFromZero)
            : null;
    }

    /// <summary>The occupancy location, tidied to the 2019 address's casing when the two differ only in case or spacing.</summary>
    public static string? Name(string? location, string? address2019)
    {
        var given = Collapse(location);
        var old = Collapse(address2019);
        if (given.Length == 0) return old.Length == 0 ? null : old;
        return string.Equals(given, old, StringComparison.OrdinalIgnoreCase) ? old : given;
    }

    /// <summary>
    /// True when the two addresses share a street word: letters only, street types and directions removed
    /// (unless nothing else is left, so "Avenue Rd" still matches "Avenue Road"); house numbers ignored.
    /// </summary>
    public static bool SharesStreetWord(string? a, string? b) => StreetWords(a).Overlaps(StreetWords(b));

    private static readonly HashSet<string> StreetTypes = new(StringComparer.Ordinal)
    {
        "st", "street", "ave", "avenue", "rd", "road", "dr", "drive", "blvd", "boulevard", "cres", "crescent", "ct", "court",
        "pl", "place", "sq", "square", "ln", "lane", "way", "ter", "terrace", "pkwy", "parkway", "hwy", "highway",
        "e", "east", "w", "west", "n", "north", "s", "south",
    };

    private static HashSet<string> StreetWords(string? address)
    {
        var words = Letters().Matches((address ?? "").ToLowerInvariant().Replace("'", "", StringComparison.Ordinal)).Select(m => m.Value).ToHashSet(StringComparer.Ordinal);
        var named = words.Where(w => !StreetTypes.Contains(w)).ToHashSet(StringComparer.Ordinal);
        return named.Count > 0 ? named : words;
    }

    private static string Collapse(string? s) => string.Join(' ', (s ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries));

    private static int? QuarterNumber(string q) =>
        q.Length == 2 && (q[0] is 'Q' or 'q') && q[1] is >= '1' and <= '4' ? q[1] - '0' : null;

    private static bool TryCoordinate(string? raw, out double value) =>
        double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out value) && double.IsFinite(value) && value != 0;

    private static string? Text(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) ? v.ValueKind switch
        {
            JsonValueKind.String => v.GetString(),
            JsonValueKind.Number => v.GetRawText(),
            _ => null,
        } : null;

    [GeneratedRegex(@"^CP(\d{1,6})$", RegexOptions.CultureInvariant)]
    private static partial Regex CarParkNumber();

    [GeneratedRegex("[a-z]+", RegexOptions.CultureInvariant)]
    private static partial Regex Letters();
}
