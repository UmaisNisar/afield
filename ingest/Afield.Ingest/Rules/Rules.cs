using Afield.Domain;

namespace Afield.Ingest.Rules;

// Frozen entry points (see Contracts.cs). The rules workstream replaces each body; the pipeline
// workstream calls them. Every function is pure and deterministic.

internal static class EventValidator
{
    /// <summary>
    /// Drops occurrences whose effective end (end, or start + 3 h) is before <paramref name="now"/>,
    /// then rejects per EVENT_DATA_MODEL.md §3: missing title/start, nothing left (AllPast), first
    /// start &gt; 18 months out, no coordinates, outside Toronto's bbox + 2 km, non-public markers
    /// in title/description, online only. First failing check wins, in the enum's order.
    /// </summary>
    public static ValidationResult Validate(SourceEvent e, DateTimeOffset now) =>
        Validation.Validate(e, now);
}

internal static class Normaliser
{
    /// <summary>
    /// Cleans a <b>validated</b> event: title (trim, collapse spaces, de-ALL-CAPS, leading emoji,
    /// " at/@/– {venue}" suffix), slug, match title, HTML → plain text, summary (source summary, else
    /// first ≤ 200 chars of the description at a word boundary, provenance <c>source</c>), category
    /// (source's, else <see cref="CategoryRules"/> with CategoryConfident = false), lower-case kebab
    /// subcategories, kind (1 occurrence ≤ 24 h → single, 1 longer → run, &gt; 1 → series), https-only
    /// URLs, ticket match URL, venue match name, attributes with provenance <c>source</c>.
    /// </summary>
    public static NormalisedEvent Normalise(SourceEvent validated) => Normalisation.Normalise(validated);
}

internal static class CategoryRules
{
    /// <summary>Keyword fallback when the source gives no category. Never returns null: the last resort is CommunityCulture.</summary>
    public static EventCategory Infer(string title, IReadOnlyList<string> subcategories) =>
        CategoryKeywords.Infer(title, subcategories);
}

internal static class DedupScorer
{
    /// <summary>
    /// Weighted score (title 0.45, venue 0.20, time 0.20, ticket URL 0.10, description 0.05) with
    /// §4's measures; ≥ 0.82 merge, 0.62–0.82 possible duplicate, else distinct. Hard vetoes force
    /// Distinct: same source id with different source event ids; same venue (or ≤ 50 m) with starts
    /// &gt; 90 min apart. Title similarity is <see cref="Trigram.Similarity"/> on MatchTitle.
    /// </summary>
    public static DedupResult Score(DedupSide incoming, DedupSide candidate) => Dedup.Score(incoming, candidate);
}

internal static class Trigram
{
    /// <summary>pg_trgm-compatible similarity (same padding and word splitting), 0–1.</summary>
    public static double Similarity(string a, string b) => Dedup.TrigramSimilarity(a, b);
}

internal static class Geo
{
    /// <summary>Great-circle distance in metres (haversine, mean Earth radius).</summary>
    public static double DistanceMetres(double lat1, double lng1, double lat2, double lng2) =>
        Dedup.DistanceMetres(lat1, lng1, lat2, lng2);
}

internal static class QualityScorer
{
    /// <summary>§5 formula, clamped to 0–1 and rounded to 3 decimals (the column is numeric(4,3)).</summary>
    public static QualityResult Score(QualityInput input) => Quality.Score(input);

    /// <summary>
    /// 0–1, rounded to 3 decimals: high for a one-off, lower the more often it recurs in the next
    /// 60 days (a weekly series is low, a run is in between). A series on nearly every day of a span of a
    /// week or more scores as a run (<see cref="Quality.IsContinuousRun"/>).
    /// </summary>
    public static decimal Uniqueness(EventKind kind, IReadOnlyCollection<Occurrence> occurrencesInNext60Days) =>
        Quality.Uniqueness(kind, occurrencesInNext60Days);
}

internal static class CanonicalMerger
{
    /// <summary>
    /// Builds the canonical event from every linked source record (§4.6): each field from the most
    /// reliable contribution that has it (ties: most recently seen), except the ticket URL, which
    /// prefers a ticketing source. Occurrences are the union, de-duplicated on start time. Status:
    /// any source saying cancelled/postponed wins over scheduled.
    /// </summary>
    public static NormalisedEvent Merge(IReadOnlyList<SourceContribution> contributions) =>
        Merging.Merge(contributions);
}
