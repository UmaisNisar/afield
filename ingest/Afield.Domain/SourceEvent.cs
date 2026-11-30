namespace Afield.Domain;

/// <summary>
/// One event as a connector mapped it, before validation, geocoding, normalisation or dedup.
/// Connectors fill only what the source actually says; anything unknown stays null.
/// </summary>
public sealed record SourceEvent
{
    /// <summary>The source's own id, or a hash of (url, start, title) when it has none.</summary>
    public required string SourceEventId { get; init; }
    public required string Title { get; init; }
    public required IReadOnlyList<Occurrence> Occurrences { get; init; }

    /// <summary>The source's own short description, if it has one (stored with provenance <c>source</c>).</summary>
    public string? Summary { get; init; }

    /// <summary>Raw text or HTML as the source gives it. The pipeline sanitises it to plain text.</summary>
    public string? Description { get; init; }
    public EventCategory? Category { get; init; }
    public IReadOnlyList<string> Subcategories { get; init; } = [];
    public EventKind? Kind { get; init; }
    public EventStatus Status { get; init; } = EventStatus.Scheduled;
    public PriceInfo Price { get; init; } = PriceInfo.Unknown;

    public string? VenueName { get; init; }
    public string? Address { get; init; }
    public double? Latitude { get; init; }
    public double? Longitude { get; init; }

    /// <summary>True when the source says the event is online only (validation rejects it). Hybrid = false.</summary>
    public bool OnlineOnly { get; init; }

    /// <summary>
    /// Facts the source states, stored with provenance <c>source</c> (EVENT_DATA_MODEL.md §2).
    /// Keys: <c>age</c> (string, e.g. "19+"), <c>accessibility</c> (string[] of snake_case features),
    /// <c>booking</c> ("required" | "recommended" | "none"), <c>setting</c> ("indoor" | "outdoor" |
    /// "mixed"), <c>audience</c> (string[]), <c>language</c> (string[]), <c>on_sale</c> (string).
    /// Values must be string, bool, number or string[]. Never put guesses here.
    /// </summary>
    public IReadOnlyDictionary<string, object> Attributes { get; init; } = new Dictionary<string, object>();

    public string? SourceUrl { get; init; }
    public string? TicketUrl { get; init; }
    public string? ImageUrl { get; init; }
}
