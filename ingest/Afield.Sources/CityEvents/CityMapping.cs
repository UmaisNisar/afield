using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Afield.Domain;
using Afield.Sources.Common;

namespace Afield.Sources.CityEvents;

/// <summary>Pure mapping from City feed rows to SourceEvent fields. No I/O.</summary>
internal static partial class CityMapping
{
    /// <summary>
    /// Every <c>event_category</c> value in the feed on 2026-11-30 (31 on future rows, 39 counting the
    /// past), mapped to our eight families. <b>Order is priority</b>: an event tagged
    /// ["Family/Children", "Museum"] takes the first family listed here. Null = deliberately no family.
    /// </summary>
    public static IReadOnlyList<(string Value, EventCategory? Category)> CategoryTable { get; } =
    [
        ("Farmers' Market", EventCategory.FoodMarkets),
        ("Farmers Market", EventCategory.FoodMarkets),
        ("Food/Culinary", EventCategory.FoodMarkets),
        ("Music", EventCategory.MusicNightlife),
        ("Nightlife", EventCategory.MusicNightlife),
        ("Comedy", EventCategory.StageScreen),
        ("Theatre", EventCategory.StageScreen),
        ("Dance", EventCategory.StageScreen),
        ("Film", EventCategory.StageScreen),
        ("Museum", EventCategory.ArtsExhibitions),
        ("Arts/Exhibits", EventCategory.ArtsExhibitions),
        ("Live Performances", EventCategory.StageScreen),
        ("Artisan", EventCategory.FoodMarkets),          // artisan and holiday markets
        ("History", EventCategory.ArtsExhibitions),      // City museums and historic sites
        ("Seminars/Workshops", EventCategory.LearnMake),
        ("Talks", EventCategory.LearnMake),
        ("Literary", EventCategory.LearnMake),
        ("Run/Walk", EventCategory.OutdoorsActive),
        ("Cycling", EventCategory.OutdoorsActive),
        ("Sports", EventCategory.OutdoorsActive),        // skating, community sport
        ("Environmental", EventCategory.OutdoorsActive), // nature programs, ravine days
        ("Street Festival", EventCategory.CommunityCulture),
        ("Parade", EventCategory.CommunityCulture),
        ("Celebrations", EventCategory.CommunityCulture),
        ("Cultural", EventCategory.CommunityCulture),
        ("World Culture", EventCategory.CommunityCulture),
        ("Indigenous", EventCategory.CommunityCulture),
        ("2SLGBTQ+", EventCategory.CommunityCulture),
        ("LGBTQ2S+", EventCategory.CommunityCulture),
        ("Public Square", EventCategory.CommunityCulture),
        ("Charity/Cause", EventCategory.CommunityCulture),
        ("Trivia", EventCategory.CommunityCulture),
        ("Family/Children", EventCategory.Family),
        ("Camp", EventCategory.Family),
        ("Tour", null),                       // walking, food and gallery tours alike
        ("Consumer Show/Convention", null),
        ("Senior", null),
        ("Other", null),
        ("Virtual/Online Event", null),
    ];

    public const string OnlineCategory = "Virtual/Online Event";

    public static EventCategory? MapCategory(IReadOnlyCollection<string> categories)
    {
        foreach (var (value, category) in CategoryTable)
        {
            if (category is not null && categories.Contains(value, StringComparer.OrdinalIgnoreCase))
                return category;
        }
        return null;
    }

    public static EventStatus MapStatus(string? eventStatus, string? recordStatus)
    {
        var text = $"{eventStatus} {recordStatus}";
        if (text.Contains("cancel", StringComparison.OrdinalIgnoreCase)) return EventStatus.Cancelled;
        if (text.Contains("postpone", StringComparison.OrdinalIgnoreCase)) return EventStatus.Postponed;
        return EventStatus.Scheduled;
    }

    /// <summary>
    /// <c>free_event</c> Yes → Free. A <c>event_price_pwyc</c> value → Pwyc (amount not kept: the feed
    /// doesn't say whether it is a minimum or a suggestion). Any other amount → Paid min..max.
    /// <c>free_event</c> No with no amount → Paid, amounts unknown. Nothing stated → Unknown.
    /// </summary>
    public static PriceInfo MapPrice(CityRow r)
    {
        if (IsYes(r.FreeEvent)) return new PriceInfo(PriceStatus.Free);
        if (Amount(r.EventPricePwyc) is not null) return new PriceInfo(PriceStatus.Pwyc);

        var amounts = new[]
            {
                r.EventPrice, r.EventPriceLow, r.EventPriceHigh, r.EventPriceAdult, r.EventPriceChild,
                r.EventPriceSenior, r.EventPriceStudent, r.EventPriceYouth,
            }
            .Select(Amount).OfType<decimal>().ToList();
        if (amounts.Count > 0) return new PriceInfo(PriceStatus.Paid, amounts.Min(), amounts.Max());
        return IsNo(r.FreeEvent) ? new PriceInfo(PriceStatus.Paid) : PriceInfo.Unknown;
    }

    /// <summary>Only what the organiser ticked; "No" adds nothing (absence is not a claim).</summary>
    public static IReadOnlyList<string> MapAccessibility(CityRow r)
    {
        var features = new List<string>();
        if (IsYes(r.AccessibleEvent)) features.Add("accessible_event");
        foreach (var f in r.EventFeatures ?? [])
        {
            var key = f.Trim() switch
            {
                "Accessible Washroom(s)" => "accessible_washroom",
                "Accessible Parking" => "accessible_parking",
                _ => null,
            };
            if (key is not null && !features.Contains(key)) features.Add(key);
        }
        return features;
    }

    /// <summary>
    /// Parses <c>location_gps</c>, a JSON string of points. One point is the venue; several (a boundary or
    /// route) give their mean. Null when absent or unreadable.
    /// </summary>
    public static (double Lat, double Lng)? ParseGps(string? gps)
    {
        if (string.IsNullOrWhiteSpace(gps)) return null;
        try
        {
            using var doc = JsonDocument.Parse(gps);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return null;
            double lat = 0, lng = 0;
            var n = 0;
            foreach (var p in doc.RootElement.EnumerateArray())
            {
                if (p.ValueKind == JsonValueKind.Object
                    && Number(p, "gps_lat") is { } a && Number(p, "gps_lng") is { } b)
                {
                    lat += a;
                    lng += b;
                    n++;
                }
            }
            return n == 0 ? null : (lat / n, lng / n);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// The occurrence a row stands for. Start comes from <c>calendar_date</c>; the end and all-day flag
    /// come from the organiser's slot in <c>location_dates</c> whose start time matches. Returns null for
    /// a row with no readable start, and for the phantom row the feed adds on the end date of a
    /// single-date event that runs past midnight (6 PM–2 AM on the 28th also lists 6 PM on the 29th).
    /// <paramref name="locationKeys"/> receives the <see cref="LocationKey"/> of every location whose
    /// slot matches; it stays empty when the row doesn't say which location it belongs to.
    /// </summary>
    public static Occurrence? ToOccurrence(CityRow row, ICollection<string>? locationKeys = null)
    {
        if (!TryLocalDateTime(row.CalendarDate, out var start)) return null;
        var date = DateOnly.FromDateTime(start);
        var time = TimeOnly.FromDateTime(start);
        Occurrence? result = null;
        var phantom = false;

        foreach (var (location, spec) in DateSpecs(row))
        {
            if (IsPhantomMidnightRow(spec, date, time))
            {
                phantom = true;
                continue;
            }

            Occurrence? match = null;
            if (IsYes(spec.AlldayChk))
            {
                if (time == TimeOnly.MinValue) // each all-day row is one day of the span
                    match = new Occurrence(TorontoTime.ToUtc(start), TorontoTime.MidnightAfterUtc(date), allDay: true);
            }
            else if (SlotFor(spec, date) is { } s && ParseTime(s.Start) == time)
            {
                if (ParseTime(s.End) is { } endTime)
                {
                    var end = date.ToDateTime(endTime);
                    if (IsYes(s.Midnight) || end <= start) end = end.AddDays(1);
                    match = new Occurrence(TorontoTime.ToUtc(start), TorontoTime.ToUtc(end));
                }
                else
                {
                    match = new Occurrence(TorontoTime.ToUtc(start));
                }
            }
            if (match is null) continue;

            result ??= match;
            locationKeys?.Add(LocationKey(location));
        }

        if (result is null && phantom) return null;
        return result ?? new Occurrence(TorontoTime.ToUtc(start));
    }

    /// <summary>
    /// A venue's identity within a submission: its normalised name, else its address, else its GPS text.
    /// Gaining or losing coordinates doesn't change it.
    /// </summary>
    public static string LocationKey(CityLocation l) =>
        Normalise(l.LocationName) is { Length: > 0 } name ? name
        : Normalise(l.LocationAddress) is { Length: > 0 } address ? address
        : l.LocationGps?.Trim() ?? "";

    /// <summary>The id suffix for a split multi-venue event: first 8 hex chars of SHA-256 of <see cref="LocationKey"/>.</summary>
    public static string LocationSuffix(CityLocation l) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(LocationKey(l))))[..8];

    private static string Normalise(string? s) => WhiteSpace().Replace(s?.Trim() ?? "", " ").ToLowerInvariant();

    [GeneratedRegex(@"\s+")]
    private static partial Regex WhiteSpace();

    /// <summary>
    /// Stated facts only: accessibility, <c>booking</c> from <c>reservations_required</c> (Yes → required,
    /// No → none, anything else unset), <c>age</c> from an "Ages 19+" feature, and <c>featured</c> = true
    /// when the City marks a headline event (<c>featured_event</c> Yes; No or missing → no key).
    /// </summary>
    public static Dictionary<string, object> MapAttributes(CityRow r)
    {
        var attributes = new Dictionary<string, object>();
        var accessibility = MapAccessibility(r);
        if (accessibility.Count > 0) attributes["accessibility"] = accessibility.ToArray();
        if (IsYes(r.ReservationsRequired)) attributes["booking"] = "required";
        else if (IsNo(r.ReservationsRequired)) attributes["booking"] = "none";
        if (IsYes(r.FeaturedEvent)) attributes["featured"] = true;
        foreach (var f in r.EventFeatures ?? [])
        {
            if (AgeFeature().Match(f) is { Success: true } m)
            {
                attributes["age"] = m.Groups[1].Value + "+";
                break;
            }
        }
        return attributes;
    }

    [GeneratedRegex(@"^\s*Ages?\s+(\d{1,2})\s*\+\s*$", RegexOptions.IgnoreCase)]
    private static partial Regex AgeFeature();

    private static bool IsPhantomMidnightRow(CityDateSpec spec, DateOnly date, TimeOnly time) =>
        IsYes(spec.MidnightChk)
        && string.Equals(spec.EventFrequency, "Single Date", StringComparison.OrdinalIgnoreCase)
        && ParseDate(spec.Startdate) is { } first && ParseDate(spec.Enddate) is { } last
        && last > first && date == last && ParseTime(spec.Starttime) == time;

    private static (string? Start, string? End, string? Midnight)? SlotFor(CityDateSpec spec, DateOnly date)
    {
        switch (spec.EventFrequency)
        {
            case "Weekly":
                if (spec.RepeatWeekdays is { Count: 7 } days && days[(int)date.DayOfWeek] is { Checked: true } day)
                    return (day.Stime, day.Etime, spec.MidnightChk);
                return null;
            case "Multiple":
                if (ParseDate(spec.Startdate) == date) return (spec.Starttime, spec.Endtime, spec.MidnightChk);
                var extra = spec.MultipleDates?.FirstOrDefault(d => ParseDate(d.Sdate) == date);
                return extra is null ? null : (extra.Stime, extra.Etime, extra.Midnight);
            default: // Single Date, Daily
                return (spec.Starttime, spec.Endtime, spec.MidnightChk);
        }
    }

    private static IEnumerable<(CityLocation Location, CityDateSpec Spec)> DateSpecs(CityRow row)
    {
        foreach (var location in row.EventLocations ?? [])
        {
            if (string.IsNullOrWhiteSpace(location.LocationDates)) continue;
            List<CityDateSpec>? specs;
            try
            {
                specs = JsonSerializer.Deserialize<List<CityDateSpec>>(location.LocationDates, Json.SnakeCase);
            }
            catch (JsonException)
            {
                continue; // an unreadable schedule only costs us the end time
            }
            foreach (var spec in specs ?? []) yield return (location, spec);
        }
    }

    /// <summary>The wall-clock part of <c>2026-11-28T18:00:00-05:00</c>; the offset is re-derived from the zone.</summary>
    public static bool TryLocalDateTime(string? value, out DateTime local) =>
        DateTime.TryParseExact(value is { Length: >= 19 } ? value[..19] : value, "yyyy-MM-dd'T'HH:mm:ss",
            CultureInfo.InvariantCulture, DateTimeStyles.None, out local);

    private static DateOnly? ParseDate(string? value) =>
        DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d : null;

    private static readonly string[] TimeFormats = ["hh:mm tt", "h:mm tt"];

    private static TimeOnly? ParseTime(string? value) =>
        TimeOnly.TryParseExact(value?.Trim(), TimeFormats, CultureInfo.InvariantCulture, DateTimeStyles.None, out var t) ? t : null;

    private static decimal? Amount(string? value) =>
        decimal.TryParse(value, NumberStyles.Number, CultureInfo.InvariantCulture, out var d) && d >= 0 ? d : null;

    /// <summary>A JSON number, or a number written as a string (some rows quote their GPS); else null.</summary>
    private static double? Number(JsonElement obj, string name)
    {
        if (!obj.TryGetProperty(name, out var v)) return null;
        double d = 0;
        var ok = v.ValueKind == JsonValueKind.Number ? v.TryGetDouble(out d)
            : v.ValueKind == JsonValueKind.String
              && double.TryParse(v.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out d);
        return ok && double.IsFinite(d) ? d : null;
    }

    public static bool IsYes(string? value) => string.Equals(value?.Trim(), "Yes", StringComparison.OrdinalIgnoreCase);

    private static bool IsNo(string? value) => string.Equals(value?.Trim(), "No", StringComparison.OrdinalIgnoreCase);
}
