using System.Net;
using System.Text.RegularExpressions;
using Afield.Domain;

namespace Afield.Ingest.Rules;

/// <summary>The body of <see cref="Normaliser.Normalise"/>.</summary>
internal static class Normalisation
{
    public const int SummaryMax = 200;
    public const int MaxSubcategories = 8;
    private static readonly TimeSpan SingleMaxLength = TimeSpan.FromHours(24);

    public static NormalisedEvent Normalise(SourceEvent e)
    {
        if (e.Latitude is not { } lat || e.Longitude is not { } lng)
            throw new ArgumentException("Normalise needs a validated event (coordinates missing).", nameof(e));
        if (e.Occurrences.Count == 0)
            throw new ArgumentException("Normalise needs a validated event (no occurrences).", nameof(e));

        var venueName = Clean(e.VenueName);
        var title = CleanTitle(e.Title, venueName);
        var description = TextRules.HtmlToText(e.Description);
        var sourceSummary = TextRules.Truncate(TextRules.HtmlToText(e.Summary), SummaryMax);
        var summary = sourceSummary ?? TextRules.Truncate(description, SummaryMax);
        var subcategories = e.Subcategories
            .Select(TextRules.KebabKey).OfType<string>()
            .Distinct(StringComparer.Ordinal).Take(MaxSubcategories).ToList();
        var occurrences = e.Occurrences
            .GroupBy(o => o.StartsAt).Select(g => g.First())
            .OrderBy(o => o.StartsAt).ToList();
        var ticketUrl = TextRules.HttpsOnly(e.TicketUrl);

        return new NormalisedEvent
        {
            Source = e,
            Title = title,
            Slug = TextRules.Slug(title),
            MatchTitle = TextRules.MatchTitle(title),
            Summary = summary,
            SummaryProvenance = summary is null ? null : "source",
            Description = description,
            Category = e.Category ?? CategoryRules.Infer(title, subcategories),
            CategoryConfident = e.Category is not null,
            Subcategories = subcategories,
            Kind = e.Kind ?? InferKind(occurrences),
            Occurrences = occurrences,
            Price = e.Price,
            VenueName = venueName,
            VenueMatchName = TextRules.VenueMatchName(venueName),
            Address = Clean(e.Address),
            Latitude = lat,
            Longitude = lng,
            SourceUrl = TextRules.HttpsOnly(e.SourceUrl),
            TicketUrl = ticketUrl,
            TicketUrlMatch = TextRules.TicketUrlMatch(ticketUrl),
            ImageUrl = TextRules.HttpsOnly(e.ImageUrl),
            Attributes = e.Attributes.ToDictionary(kv => kv.Key, kv => new AttributeValue(kv.Value, "source"), StringComparer.Ordinal),
            Status = e.Status,
        };
    }

    /// <summary>Trim + collapse, entities decoded, leading decoration, venue suffix, de-shouted. Falls back to the plain trimmed title.</summary>
    public static string CleanTitle(string raw, string? venueName)
    {
        var plain = TextRules.CollapseSpaces(WebUtility.HtmlDecode(raw));
        var t = TextRules.StripLeadingDecoration(plain);
        t = TextRules.StripVenueSuffix(t, venueName);
        if (TextRules.IsShouting(t)) t = TextRules.DeShout(t);
        t = TextRules.CollapseSpaces(t);
        return t.Any(char.IsLetterOrDigit) ? t : plain;
    }

    public static EventKind InferKind(IReadOnlyList<Occurrence> occurrences) => occurrences switch
    {
        [var only] when only.EndsAt is { } end && end - only.StartsAt > SingleMaxLength => EventKind.Run,
        [_] => EventKind.Single,
        _ => EventKind.Series,
    };

    private static string? Clean(string? s) => string.IsNullOrWhiteSpace(s) ? null : TextRules.CollapseSpaces(s);
}

/// <summary>The keyword table behind <see cref="CategoryRules.Infer"/>. First matching row wins.</summary>
internal static class CategoryKeywords
{
    // Whole words or phrases, matched on the folded, lower-cased title plus subcategories.
    // A bare "tour" is deliberately absent: "World Tour" is a concert far more often than a walk.
    private static readonly (EventCategory Category, Regex Pattern)[] Table =
    [
        (EventCategory.MusicNightlife, Words("concerts?", "jazz", "djs?", "live music")),
        (EventCategory.ArtsExhibitions, Words("exhibits?", "exhibitions?", "galler(y|ies)")),
        (EventCategory.StageScreen, Words("theatre", "theater", "films?", "comedy")),
        (EventCategory.FoodMarkets, Words("markets?", "food")),
        (EventCategory.OutdoorsActive, Words("walks?", "walking", "hikes?", "hiking", "run", "running", "skate", "skating",
            "walking tours?", "guided tours?", "bike tours?")),
        (EventCategory.LearnMake, Words("workshops?", "class", "classes", "talks?", "lectures?", "book clubs?")),
        (EventCategory.Family, Words("kids", "family", "families", "storytime")),
    ];

    public static EventCategory Infer(string title, IReadOnlyList<string> subcategories)
    {
        var text = string.Join(' ', TextRules.Words(title + " " + string.Join(' ', subcategories)));
        foreach (var (category, pattern) in Table)
            if (pattern.IsMatch(text)) return category;
        return EventCategory.CommunityCulture;
    }

    private static Regex Words(params string[] alternatives) =>
        new(@"\b(" + string.Join('|', alternatives) + @")\b", RegexOptions.CultureInvariant);
}
