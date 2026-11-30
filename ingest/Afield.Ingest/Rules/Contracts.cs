using Afield.Domain;

namespace Afield.Ingest.Rules;

// The pure, DB-free rules of the pipeline (EVENT_DATA_MODEL.md §3–§5). The coordinator froze these
// signatures at the start of M2 so the pipeline (DB plumbing) and the rules (logic) can be built in
// parallel. Change a signature only with the coordinator. Bodies live in the other files of this
// folder; nothing here touches the network, the database or the clock (time is a parameter).

// ---- Validation (§3) ---------------------------------------------------------------------------

internal enum RejectReason
{
    MissingTitle, MissingStart, AllPast, TooFarAhead, NoLocation, OutsideToronto, NonPublic, OnlineOnly,
}

/// <param name="Event">The event with past occurrences removed (null when rejected).</param>
internal sealed record ValidationResult(SourceEvent? Event, RejectReason? Reason)
{
    public bool IsValid => Reason is null;
}

// ---- Normalisation -----------------------------------------------------------------------------

/// <summary>
/// A validated event made ready to store. Field names follow the <c>events</c> columns.
/// <see cref="Attributes"/> already carries provenance: <c>{"name": {"v": ..., "p": "source"}}</c>.
/// </summary>
internal sealed record NormalisedEvent
{
    public required SourceEvent Source { get; init; }
    public required string Title { get; init; }
    public required string Slug { get; init; }
    /// <summary>Lower-cased, stop-words and "presents / live at / tickets" removed; for title similarity.</summary>
    public required string MatchTitle { get; init; }
    public string? Summary { get; init; }
    /// <summary>NULL, <c>source</c>, or <c>rule:…</c>. Never AI in M2.</summary>
    public string? SummaryProvenance { get; init; }
    public string? Description { get; init; }
    public required EventCategory Category { get; init; }
    /// <summary>False when the category was inferred by a rule rather than given by the source.</summary>
    public required bool CategoryConfident { get; init; }
    public required IReadOnlyList<string> Subcategories { get; init; }
    public required EventKind Kind { get; init; }
    public required IReadOnlyList<Occurrence> Occurrences { get; init; }
    public required PriceInfo Price { get; init; }
    public string? VenueName { get; init; }
    /// <summary>For venue matching: lower-case, punctuation and "the" removed.</summary>
    public string? VenueMatchName { get; init; }
    public string? Address { get; init; }
    public required double Latitude { get; init; }
    public required double Longitude { get; init; }
    /// <summary>https only; anything else becomes null.</summary>
    public string? SourceUrl { get; init; }
    public string? TicketUrl { get; init; }
    /// <summary>Scheme, host lower-case, tracking params (utm_*, fbclid, …) and trailing slash removed.</summary>
    public string? TicketUrlMatch { get; init; }
    public string? ImageUrl { get; init; }
    public required IReadOnlyDictionary<string, AttributeValue> Attributes { get; init; }
    public required EventStatus Status { get; init; }
}

/// <summary>An attribute value plus its provenance string (<c>source</c>, <c>venue</c>, <c>rule:…</c>).</summary>
internal sealed record AttributeValue(object Value, string Provenance);

// ---- Dedup (§4) --------------------------------------------------------------------------------

internal enum DedupDecision { Distinct, PossibleDuplicate, Merge }

/// <summary>One side of a candidate pair, as the pipeline loads it.</summary>
internal sealed record DedupSide(
    short SourceId,
    string SourceEventId,
    string MatchTitle,
    long? VenueId,
    double Latitude,
    double Longitude,
    DateTimeOffset StartsAt,
    string? TicketUrlMatch,
    string? Description);

/// <summary>Each feature in 0–1, before weighting.</summary>
internal sealed record DedupFeatures(double Title, double Venue, double Time, double TicketUrl, double Description);

/// <param name="Veto">Why a hard veto applied (score is still reported), or null.</param>
internal sealed record DedupResult(DedupDecision Decision, decimal Score, DedupFeatures Features, string? Veto);

// ---- Quality and uniqueness (§5) ---------------------------------------------------------------

internal sealed record QualityInput(
    decimal SourceReliability,
    NormalisedEvent Event,
    bool HasVenue,
    int IntervalsSinceSeen,  // whole sync intervals since last seen in any source (0 = this run)
    bool ImageOk,
    bool PossibleDuplicate);

/// <param name="Components">Named parts (reliability, completeness, freshness, content, image, penalties) for explainability.</param>
internal sealed record QualityResult(decimal Score, IReadOnlyDictionary<string, decimal> Components);

// ---- Merge precedence (§4.6) -------------------------------------------------------------------

/// <summary>One linked source record's normalised view, with its source's standing.</summary>
internal sealed record SourceContribution(NormalisedEvent Event, decimal Reliability, bool IsTicketing, DateTimeOffset LastSeenAt);
