using Afield.Domain;

namespace Afield.Ingest.Rules;

/// <summary>The body of <see cref="CanonicalMerger.Merge"/> (EVENT_DATA_MODEL.md §4.6).</summary>
internal static class Merging
{
    public static NormalisedEvent Merge(IReadOnlyList<SourceContribution> contributions)
    {
        ArgumentNullException.ThrowIfNull(contributions);
        if (contributions.Count == 0)
            throw new ArgumentException("A canonical event needs at least one contribution.", nameof(contributions));

        // Most reliable first; ties go to the most recently seen, then the source event id for determinism.
        var ranked = contributions
            .OrderByDescending(c => c.Reliability)
            .ThenByDescending(c => c.LastSeenAt)
            .ThenBy(c => c.Event.Source.SourceEventId, StringComparer.Ordinal)
            .Select(c => c.Event).ToList();
        var best = ranked[0];

        NormalisedEvent? First(Func<NormalisedEvent, bool> has) => ranked.FirstOrDefault(has);
        var summaryFrom = First(e => e.Summary is not null);
        var venueFrom = First(e => e.VenueName is not null);
        var ticketFrom = contributions
            .Where(c => c.IsTicketing && c.Event.TicketUrl is not null)
            .OrderByDescending(c => c.Reliability).ThenByDescending(c => c.LastSeenAt)
            .ThenBy(c => c.Event.Source.SourceEventId, StringComparer.Ordinal)
            .Select(c => c.Event).FirstOrDefault() ?? First(e => e.TicketUrl is not null);
        var categoryFrom = First(e => e.CategoryConfident) ?? best;

        var attributes = new Dictionary<string, AttributeValue>(StringComparer.Ordinal);
        foreach (var e in ranked)
            foreach (var (key, value) in e.Attributes)
                attributes.TryAdd(key, value);

        var statuses = ranked.Select(e => e.Status).ToList();
        // Any source's non-scheduled status is real news (a ticketing "sold out" must survive a
        // civic listing that still says scheduled); the most severe wins.
        var status = StatusPrecedence.FirstOrDefault(statuses.Contains, best.Status);

        return best with
        {
            Summary = summaryFrom?.Summary,
            SummaryProvenance = summaryFrom?.SummaryProvenance,
            Description = First(e => e.Description is not null)?.Description,
            Category = categoryFrom.Category,
            CategoryConfident = categoryFrom.CategoryConfident,
            Subcategories = First(e => e.Subcategories.Count > 0)?.Subcategories ?? [],
            Occurrences = UnionOccurrences(ranked),
            Price = First(e => e.Price.Status != PriceStatus.Unknown)?.Price ?? best.Price,
            VenueName = venueFrom?.VenueName,
            VenueMatchName = venueFrom?.VenueMatchName,
            Address = First(e => e.Address is not null)?.Address,
            SourceUrl = First(e => e.SourceUrl is not null)?.SourceUrl,
            TicketUrl = ticketFrom?.TicketUrl,
            TicketUrlMatch = ticketFrom?.TicketUrlMatch,
            ImageUrl = First(e => e.ImageUrl is not null)?.ImageUrl,
            Attributes = attributes,
            Status = status,
        };
    }

    private static readonly EventStatus[] StatusPrecedence =
        [EventStatus.Cancelled, EventStatus.Postponed, EventStatus.MovedOnline, EventStatus.SoldOut];

    /// <summary>
    /// Same-source occurrences are kept as given. A less reliable source's occurrence is added only
    /// when no kept occurrence starts within 90 min of it, so "doors 19:30" (civic) and "show 20:00"
    /// (ticketing) become one slot, the more reliable source's. 90 min mirrors the dedup veto.
    /// </summary>
    private static List<Occurrence> UnionOccurrences(IReadOnlyList<NormalisedEvent> ranked)
    {
        var window = TimeSpan.FromMinutes(90);
        var kept = new List<Occurrence>(ranked[0].Occurrences.DistinctBy(o => o.StartsAt));
        foreach (var e in ranked.Skip(1))
        {
            var fromThis = new List<Occurrence>();
            foreach (var o in e.Occurrences)
                if (!kept.Any(k => (k.StartsAt - o.StartsAt).Duration() <= window) && fromThis.All(f => f.StartsAt != o.StartsAt))
                    fromThis.Add(o);
            kept.AddRange(fromThis);
        }
        return kept.OrderBy(o => o.StartsAt).ToList();
    }
}
