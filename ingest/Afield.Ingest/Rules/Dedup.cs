namespace Afield.Ingest.Rules;

/// <summary>The bodies of <see cref="DedupScorer"/>, <see cref="Trigram"/> and <see cref="Geo"/> (EVENT_DATA_MODEL.md §4).</summary>
internal static class Dedup
{
    public const decimal MergeAt = 0.82m, PossibleAt = 0.62m;
    public const double SameSpotMetres = 50;
    public const string VetoSameSource = "same-source-different-id";
    public const string VetoSameVenueTimeGap = "same-venue-starts-over-90-min-apart";
    private const double FullTimeMinutes = 15, ZeroTimeMinutes = 180, VetoMinutes = 90;

    public static DedupResult Score(DedupSide a, DedupSide b)
    {
        var metres = Geo.DistanceMetres(a.Latitude, a.Longitude, b.Latitude, b.Longitude);
        var sameVenueId = a.VenueId is { } va && b.VenueId is { } vb && va == vb;
        var minutes = Math.Abs((a.StartsAt - b.StartsAt).TotalMinutes);

        var features = new DedupFeatures(
            Title: Trigram.Similarity(a.MatchTitle, b.MatchTitle),
            Venue: sameVenueId ? 1 : metres <= SameSpotMetres ? 0.5 : 0,
            Time: TimeCloseness(minutes),
            TicketUrl: a.TicketUrlMatch is { Length: > 0 } ta && ta == b.TicketUrlMatch ? 1 : 0,
            Description: TextRules.DescriptionJaccard(a.Description, b.Description));

        var raw = 0.45m * (decimal)features.Title + 0.20m * (decimal)features.Venue + 0.20m * (decimal)features.Time
                + 0.10m * (decimal)features.TicketUrl + 0.05m * (decimal)features.Description;
        var score = Math.Round(raw, 3, MidpointRounding.AwayFromZero);

        string? veto = null;
        if (a.SourceId == b.SourceId && a.SourceEventId != b.SourceEventId)
            veto = VetoSameSource;
        else if ((sameVenueId || metres <= SameSpotMetres) && minutes > VetoMinutes)
            veto = VetoSameVenueTimeGap;

        return new DedupResult(veto is null ? Decide(score) : DedupDecision.Distinct, score, features, veto);
    }

    /// <summary>≥ 0.82 merge, 0.62 up to 0.82 possible duplicate, else distinct.</summary>
    public static DedupDecision Decide(decimal score) =>
        score >= MergeAt ? DedupDecision.Merge
        : score >= PossibleAt ? DedupDecision.PossibleDuplicate
        : DedupDecision.Distinct;

    /// <summary>1 within 15 minutes, falling linearly to 0 at 3 hours.</summary>
    public static double TimeCloseness(double minutes) =>
        minutes <= FullTimeMinutes ? 1
        : minutes >= ZeroTimeMinutes ? 0
        : (ZeroTimeMinutes - minutes) / (ZeroTimeMinutes - FullTimeMinutes);

    /// <summary>
    /// pg_trgm's similarity(): lower-case; words are runs of letters and digits; each word is padded
    /// with two spaces in front and one behind; the distinct trigrams of every padded word form the
    /// set; similarity = |A ∩ B| / |A ∪ B|, and 0 when either set is empty.
    /// </summary>
    public static double TrigramSimilarity(string a, string b)
    {
        var ta = Trigrams(a);
        var tb = Trigrams(b);
        if (ta.Count == 0 || tb.Count == 0) return 0;
        var common = ta.Count(tb.Contains);
        return (double)common / (ta.Count + tb.Count - common);
    }

    public static HashSet<string> Trigrams(string text)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        var lower = text.ToLowerInvariant();
        var i = 0;
        while (i < lower.Length)
        {
            while (i < lower.Length && !char.IsLetterOrDigit(lower[i])) i++;
            var start = i;
            while (i < lower.Length && char.IsLetterOrDigit(lower[i])) i++;
            if (i == start) continue;
            var padded = "  " + lower[start..i] + " ";
            for (var k = 0; k + 3 <= padded.Length; k++) set.Add(padded.Substring(k, 3));
        }
        return set;
    }

    private const double EarthRadiusMetres = 6_371_008.8;   // IUGG mean radius

    public static double DistanceMetres(double lat1, double lng1, double lat2, double lng2)
    {
        static double Rad(double deg) => deg * Math.PI / 180;
        var dLat = Rad(lat2 - lat1);
        var dLng = Rad(lng2 - lng1);
        var h = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
              + Math.Cos(Rad(lat1)) * Math.Cos(Rad(lat2)) * Math.Sin(dLng / 2) * Math.Sin(dLng / 2);
        return 2 * EarthRadiusMetres * Math.Asin(Math.Min(1, Math.Sqrt(h)));
    }
}
