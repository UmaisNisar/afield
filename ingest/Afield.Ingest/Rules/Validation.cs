using System.Text.RegularExpressions;
using Afield.Domain;

namespace Afield.Ingest.Rules;

/// <summary>The checks behind <see cref="EventValidator.Validate"/> (EVENT_DATA_MODEL.md §3).</summary>
internal static partial class Validation
{
    // Toronto's bounding box, grown by 2 km on every side. This is a rectangle, so it is an
    // approximation: it admits bits of Mississauga, Vaughan, Markham and Pickering and the lake.
    // The database's neighbourhood polygons refine it later (point-in-polygon at ingestion).
    private const double MinLat = 43.581, MaxLat = 43.856, MinLng = -79.639, MaxLng = -79.116;
    private const double BufferKm = 2.0;
    private const double KmPerDegreeLat = 111.195;   // mean Earth radius × π / 180
    private static readonly double BufferLat = BufferKm / KmPerDegreeLat;
    // Longitude degrees shrink with latitude; use the northern edge, where the buffer is widest in degrees.
    private static readonly double BufferLng = BufferKm / (KmPerDegreeLat * Math.Cos(MaxLat * Math.PI / 180));

    private static readonly TimeSpan UnknownEndAllowance = TimeSpan.FromHours(3);
    private static readonly TimeSpan AllDayAllowance = TimeSpan.FromHours(24);

    public static ValidationResult Validate(SourceEvent e, DateTimeOffset now)
    {
        if (string.IsNullOrWhiteSpace(e.Title) || !e.Title.Any(char.IsLetterOrDigit))
            return Reject(RejectReason.MissingTitle);
        if (e.Occurrences is not { Count: > 0 })
            return Reject(RejectReason.MissingStart);

        // Mirrors the DB's effective_ends_at (0004): an all-day slot with no end lasts the day.
        var upcoming = e.Occurrences
            .Where(o => (o.EndsAt ?? o.StartsAt + (o.AllDay ? AllDayAllowance : UnknownEndAllowance)) >= now).ToList();
        if (upcoming.Count == 0)
            return Reject(RejectReason.AllPast);
        if (upcoming.Min(o => o.StartsAt) > now.AddMonths(18))
            return Reject(RejectReason.TooFarAhead);

        if (e.Latitude is not { } lat || e.Longitude is not { } lng || !double.IsFinite(lat) || !double.IsFinite(lng))
            return Reject(RejectReason.NoLocation);
        if (!InTorontoBox(lat, lng))
            return Reject(RejectReason.OutsideToronto);

        if (HasNonPublicMarker(e.Title) || HasNonPublicMarker(e.Description))
            return Reject(RejectReason.NonPublic);
        if (e.OnlineOnly)
            return Reject(RejectReason.OnlineOnly);

        return new ValidationResult(e with { Occurrences = upcoming }, null);
    }

    public static bool InTorontoBox(double lat, double lng) =>
        lat >= MinLat - BufferLat && lat <= MaxLat + BufferLat && lng >= MinLng - BufferLng && lng <= MaxLng + BufferLng;

    /// <summary>
    /// Case-insensitive, whole-phrase markers. "private event" does not match "private events", so a
    /// venue's boilerplate ("we also host private events") doesn't sink a public listing.
    /// </summary>
    public static bool HasNonPublicMarker(string? text) => text is not null && NonPublicRegex().IsMatch(text);

    private static ValidationResult Reject(RejectReason reason) => new(null, reason);

    [GeneratedRegex(
        @"\b(private (event|party|function|booking)|members[- ]only|staff only|employees only|" +
        @"(by )?invitation[- ]only|invite[- ]only|closed (event|to the public)|not open to the public)\b",
        RegexOptions.IgnoreCase)]
    private static partial Regex NonPublicRegex();
}
