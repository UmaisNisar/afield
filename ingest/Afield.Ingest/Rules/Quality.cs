using Afield.Domain;

namespace Afield.Ingest.Rules;

/// <summary>The bodies of <see cref="QualityScorer"/> (EVENT_DATA_MODEL.md §5).</summary>
internal static class Quality
{
    public const int DescriptionComplete = 140;
    private static readonly HashSet<string> GenericTitles = new(StringComparer.OrdinalIgnoreCase)
    {
        "event", "events", "ticket", "tickets", "untitled",
    };

    public static QualityResult Score(QualityInput input)
    {
        var e = input.Event;
        var reliability = Math.Clamp(input.SourceReliability, 0m, 1m);

        bool[] complete =
        [
            e.Occurrences.Any(o => o.EndsAt is not null),
            input.HasVenue,
            e.Price.Status != PriceStatus.Unknown,
            (e.Description?.Length ?? 0) >= DescriptionComplete,
            e.CategoryConfident,
        ];
        var completeness = complete.Count(b => b) / (decimal)complete.Length;

        var freshness = Math.Clamp(1m - input.IntervalsSinceSeen / 3m, 0m, 1m);

        var content = 1.0m;
        if (IsGenericTitle(e.Title)) content -= 0.5m;
        if (TextRules.IsShouting(e.Source.Title)) content -= 0.3m;
        if (string.IsNullOrWhiteSpace(e.Description)) content -= 0.3m;
        content = Math.Max(0m, content);

        var image = input.ImageOk ? 1m : 0m;
        var penalties = input.PossibleDuplicate ? 0.1m : 0m;

        var raw = reliability * 0.25m + completeness * 0.35m + freshness * 0.15m + content * 0.15m + image * 0.10m - penalties;
        var components = new Dictionary<string, decimal>(StringComparer.Ordinal)
        {
            ["reliability"] = Round(reliability),
            ["completeness"] = Round(completeness),
            ["freshness"] = Round(freshness),
            ["content"] = Round(content),
            ["image"] = image,
            ["penalties"] = penalties,
        };
        return new QualityResult(Round(Math.Clamp(raw, 0m, 1m)), components);
    }

    /// <summary>"Event", "Tickets", "Untitled" (and plurals), or fewer than 3 letters.</summary>
    public static bool IsGenericTitle(string title) =>
        GenericTitles.Contains(title.Trim()) || title.Count(char.IsLetter) < 3;

    /// <summary>A continuous run's occurrences fall on at least this share of the calendar days of its span...</summary>
    public const decimal ContinuousRunMinDayShare = 0.85m;

    /// <summary>...and its span is at least this many days (first to last occurrence date, inclusive).</summary>
    public const int ContinuousRunMinSpanDays = 7;

    private static readonly TimeZoneInfo Toronto = TimeZoneInfo.FindSystemTimeZoneById("America/Toronto");

    /// <summary>
    /// <see cref="Uniqueness(EventKind, int)"/> for the <paramref name="upcoming"/> occurrences, except that a
    /// series which is a continuous run (a seasonal market or a nightly light show listed once per day) scores
    /// as a <see cref="EventKind.Run"/>. The kind itself stays <c>series</c>.
    /// </summary>
    public static decimal Uniqueness(EventKind kind, IReadOnlyCollection<Occurrence> upcoming) =>
        kind == EventKind.Series && IsContinuousRun(upcoming) ? Uniqueness(EventKind.Run, 0) : Uniqueness(kind, upcoming.Count);

    /// <summary>
    /// The occurrences start on ≥ <see cref="ContinuousRunMinDayShare"/> of the Toronto calendar days of a
    /// span of ≥ <see cref="ContinuousRunMinSpanDays"/> days. Weekly and occasional series never are.
    /// </summary>
    public static bool IsContinuousRun(IReadOnlyCollection<Occurrence> occurrences)
    {
        if (occurrences.Count == 0) return false;
        var days = occurrences.Select(o => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(o.StartsAt, Toronto).DateTime)).ToHashSet();
        var span = days.Max().DayNumber - days.Min().DayNumber + 1;
        return span >= ContinuousRunMinSpanDays && days.Count >= ContinuousRunMinDayShare * span;
    }

    public static decimal Uniqueness(EventKind kind, int occurrencesInNext60Days) => kind switch
    {
        EventKind.Single => 0.9m,
        EventKind.Run => 0.6m,
        _ => Round(Math.Max(0.1m, 0.8m - 0.05m * Math.Max(0, occurrencesInNext60Days))),
    };

    private static decimal Round(decimal d) => Math.Round(d, 3, MidpointRounding.AwayFromZero);
}
