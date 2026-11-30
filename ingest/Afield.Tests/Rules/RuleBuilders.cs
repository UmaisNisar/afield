using Afield.Domain;
using Afield.Ingest.Rules;

namespace Afield.Tests.Rules;

/// <summary>Small factories so each rule test states only the fields it cares about.</summary>
internal static class RuleBuilders
{
    /// <summary>A fixed "now": Sunday 30 Nov 2026, 17:00 UTC (noon in Toronto).</summary>
    public static readonly DateTimeOffset Now = new(2026, 11, 30, 17, 0, 0, TimeSpan.Zero);

    // Massey Hall, 178 Victoria St.
    public const double MasseyLat = 43.65406, MasseyLng = -79.37929;

    public static SourceEvent Source(
        string title = "Jazz Night",
        DateTimeOffset? start = null,
        DateTimeOffset? end = null,
        double? lat = MasseyLat,
        double? lng = MasseyLng,
        string? venue = "Massey Hall",
        string? description = null) =>
        new()
        {
            SourceEventId = "e1",
            Title = title,
            Occurrences = [new Occurrence(start ?? Now.AddDays(3), end)],
            VenueName = venue,
            Latitude = lat,
            Longitude = lng,
            Description = description,
        };

    public static NormalisedEvent Normalised(SourceEvent? e = null) => Normaliser.Normalise(e ?? Source());

    public static DedupSide Side(
        string title,
        DateTimeOffset start,
        long? venueId = 1,
        double lat = MasseyLat,
        double lng = MasseyLng,
        short sourceId = 1,
        string id = "a",
        string? ticket = null,
        string? description = null) =>
        new(sourceId, id, TextRules.MatchTitle(title), venueId, lat, lng, start,
            TextRules.TicketUrlMatch(TextRules.HttpsOnly(ticket)), description);

    /// <summary>A point <paramref name="metres"/> due north of (lat, lng).</summary>
    public static double North(double lat, double metres) => lat + metres / 111_195.0;
}
