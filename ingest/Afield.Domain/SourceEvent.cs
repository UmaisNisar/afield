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

    public string? SourceUrl { get; init; }
    public string? TicketUrl { get; init; }
    public string? ImageUrl { get; init; }
}
