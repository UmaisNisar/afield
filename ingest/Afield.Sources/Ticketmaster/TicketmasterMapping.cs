using System.Globalization;
using Afield.Domain;
using Afield.Sources.Common;

namespace Afield.Sources.Ticketmaster;

internal static class TicketmasterMapping
{
    /// <summary>Segment → family. Sports (pro games) and Miscellaneous deliberately get no family.</summary>
    public static IReadOnlyDictionary<string, EventCategory?> SegmentTable { get; } =
        new Dictionary<string, EventCategory?>(StringComparer.OrdinalIgnoreCase)
        {
            ["Music"] = EventCategory.MusicNightlife,
            ["Arts & Theatre"] = EventCategory.StageScreen,
            ["Film"] = EventCategory.StageScreen,
            ["Sports"] = null,
            ["Miscellaneous"] = null,
        };

    /// <summary>Genre overrides inside a non-Sports segment.</summary>
    public static IReadOnlyDictionary<string, EventCategory> GenreTable { get; } =
        new Dictionary<string, EventCategory>(StringComparer.OrdinalIgnoreCase)
        {
            ["Fine Art"] = EventCategory.ArtsExhibitions,
            ["Family"] = EventCategory.Family,
            ["Children's Theatre"] = EventCategory.Family,
        };

    public static (EventCategory? Category, IReadOnlyList<string> Subcategories) MapClassification(IReadOnlyList<TmClassification>? classifications)
    {
        var c = classifications?.FirstOrDefault(x => x.Primary == true) ?? classifications?.FirstOrDefault();
        if (c is null) return (null, []);

        var names = new[] { c.Segment?.Name, c.Genre?.Name, c.SubGenre?.Name }
            .Where(n => !string.IsNullOrWhiteSpace(n) && !n.Equals("Undefined", StringComparison.OrdinalIgnoreCase))
            .Select(n => n!.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

        var segment = c.Segment?.Name?.Trim() ?? "";
        if (segment.Equals("Sports", StringComparison.OrdinalIgnoreCase)) return (null, names);
        if (c.Genre?.Name is { } genre && GenreTable.TryGetValue(genre.Trim(), out var byGenre)) return (byGenre, names);
        return (SegmentTable.GetValueOrDefault(segment), names);
    }

    /// <summary>cancelled/postponed → Status; onsale/offsale → <c>on_sale</c>; rescheduled keeps the new dates as Scheduled.</summary>
    public static (EventStatus Status, string? OnSale) MapStatus(string? code) => code?.Trim().ToLowerInvariant() switch
    {
        "cancelled" or "canceled" => (EventStatus.Cancelled, null),
        "postponed" => (EventStatus.Postponed, null),
        "onsale" => (EventStatus.Scheduled, "onsale"),
        "offsale" => (EventStatus.Scheduled, "offsale"),
        _ => (EventStatus.Scheduled, null),
    };

    public static PriceInfo MapPrice(IReadOnlyList<TmPriceRange>? ranges)
    {
        var currency = ranges?.Select(r => r.Currency?.Trim().ToUpperInvariant()).FirstOrDefault(c => c is not null);
        if (currency is not { Length: 3 } || !currency.All(char.IsAsciiLetterUpper)) return PriceInfo.Unknown;

        var amounts = ranges!.Where(r => string.Equals(r.Currency?.Trim(), currency, StringComparison.OrdinalIgnoreCase))
            .SelectMany(r => new[] { r.Min, r.Max }).OfType<decimal>().Where(a => a >= 0).ToList();
        return amounts.Count == 0
            ? PriceInfo.Unknown
            : new PriceInfo(PriceStatus.Paid, amounts.Min(), amounts.Max(), currency);
    }

    /// <summary>The widest 16:9 image at least 1024 px wide, else null (cards reserve a 16:9 box).</summary>
    public static string? PickImage(IReadOnlyList<TmImage>? images) =>
        images?.Where(i => i.Ratio == "16_9" && i.Width >= 1024 && !string.IsNullOrWhiteSpace(i.Url))
            .OrderByDescending(i => i.Width).FirstOrDefault()?.Url;

    /// <summary>
    /// <c>dateTime</c> is UTC when present. Otherwise local date and time are Toronto wall clock (the
    /// search radius stays inside the zone). A date with no time is an all-day occurrence.
    /// </summary>
    public static Occurrence? MapOccurrence(TmDates? dates)
    {
        if (ToUtc(dates?.Start) is not { } start) return null;
        var allDay = dates!.Start!.DateTime is null && ParseTime(dates.Start.LocalTime) is null;
        if (allDay && ParseDate(dates.Start.LocalDate) is { } first)
        {
            // Ends at Toronto midnight after the last day: dates.end.localDate for a multi-day span.
            var last = ParseDate(dates.End?.LocalDate) is { } e && e >= first ? e : first;
            return new Occurrence(start, TorontoTime.MidnightAfterUtc(last), allDay: true);
        }
        var end = ToUtc(dates.End);
        return new Occurrence(start, end >= start ? end : null);
    }

    private static DateTimeOffset? ToUtc(TmDate? d)
    {
        if (d is null) return null;
        if (DateTimeOffset.TryParse(d.DateTime, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var instant))
            return instant.ToUniversalTime();
        return ParseDate(d.LocalDate) is { } date ? TorontoTime.ToUtc(date.ToDateTime(ParseTime(d.LocalTime) ?? TimeOnly.MinValue)) : null;
    }

    private static DateOnly? ParseDate(string? value) =>
        DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d : null;

    private static TimeOnly? ParseTime(string? value) =>
        TimeOnly.TryParseExact(value, "HH:mm:ss", CultureInfo.InvariantCulture, DateTimeStyles.None, out var t) ? t : null;

    public static string? JoinAddress(TmVenue? v)
    {
        if (v is null) return null;
        var parts = new[] { v.Address?.Line1, v.City?.Name, v.State?.StateCode, v.PostalCode }
            .Where(p => !string.IsNullOrWhiteSpace(p)).Select(p => p!.Trim()).ToList();
        return parts.Count == 0 ? null : string.Join(", ", parts);
    }

    public static double? ParseCoordinate(string? value) =>
        double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : null;
}
