using System.Runtime.CompilerServices;
using Afield.Domain;
using Afield.Sources.Common;

namespace Afield.Sources.CityEvents;

/// <summary>
/// City of Toronto Festivals &amp; Events (CKAN <c>festivals-events</c>, OGL-Toronto). The JSON file is
/// ~247 MB with one row per occurrence back to 2025, so it is stream-parsed and only rows that end
/// today or later are kept, grouped by <c>submission_id</c> (DATA_SOURCE_RESEARCH.md §2.1).
/// Images are not mapped: their URL pattern is unverified and OGL excludes third-party rights
/// (TECHNICAL_ARCHITECTURE.md §7).
/// </summary>
public sealed class CityEventsSource : IEventSource
{
    public const string PackageId = "festivals-events";

    public string Key => "toronto-open-data-events";

    public async IAsyncEnumerable<SourceEvent> FetchAsync(SourceContext ctx, [EnumeratorCancellation] CancellationToken ct)
    {
        var fileUrl = await Ckan.ResolveResourceAsync(ctx.Http, PackageId, r => Ckan.IsFormat(r, "JSON"), ct).ConfigureAwait(false);
        var cutoff = TorontoTime.StartOfTodayUtc(ctx.Clock);

        var groups = new Dictionary<string, Group>(StringComparer.Ordinal);
        int rows = 0, kept = 0, past = 0, unreadable = 0;

        await using (var response = await ctx.Http.GetAsync(fileUrl, new FetchOptions(Conditional: true, Timeout: TimeSpan.FromMinutes(10)), ct).ConfigureAwait(false))
        {
            if (response.NotModified) throw new SourceUnchangedException();

            await foreach (var row in Json.ReadArrayPropertyAsync<CityRow>(response.Content, "value", Json.SnakeCase, ct).ConfigureAwait(false))
            {
                rows++;
                var locationKeys = new HashSet<string>(StringComparer.Ordinal);
                if (string.IsNullOrWhiteSpace(row.SubmissionId) || CityMapping.ToOccurrence(row, locationKeys) is not { } occurrence)
                {
                    unreadable++;
                    continue;
                }
                if ((occurrence.EndsAt ?? occurrence.StartsAt) < cutoff)
                {
                    past++;
                    continue;
                }

                kept++;
                if (!groups.TryGetValue(row.SubmissionId, out var group))
                    groups[row.SubmissionId] = group = new Group(row);
                group.Occurrences.Add((occurrence, locationKeys));
            }
        }

        ctx.Log.Info("City feed: {Rows} rows, {Past} past, {Unreadable} unreadable or phantom, {Kept} kept as {Events} submissions",
            rows, past, unreadable, kept, groups.Count);

        foreach (var (id, group) in groups)
        {
            foreach (var e in Map(id, group))
            {
                ct.ThrowIfCancellationRequested();
                yield return e;
            }
        }
    }

    /// <summary>
    /// One event per submission, or one per distinct located venue when it has several, with id
    /// <c>{submission_id}#{suffix}</c> taken from the venue's identity so it survives venues gaining GPS. A venue gets the occurrences whose slot names
    /// it, and every occurrence whose row doesn't name one of the located venues.
    /// </summary>
    internal static IEnumerable<SourceEvent> Map(string submissionId, Group group)
    {
        var located = (group.First.EventLocations ?? [])
            .Select(l => (Location: l, Gps: CityMapping.ParseGps(l.LocationGps), Key: CityMapping.LocationKey(l)))
            .Where(x => x.Gps is not null).DistinctBy(x => x.Key).ToList();
        if (located.Count <= 1)
        {
            yield return Map(submissionId, group, group.Occurrences.Select(o => o.Occurrence), located.FirstOrDefault().Location);
            yield break;
        }

        var locatedKeys = located.Select(x => x.Key).ToHashSet(StringComparer.Ordinal);
        for (var n = 0; n < located.Count; n++)
        {
            var key = located[n].Key;
            var occurrences = group.Occurrences
                .Where(o => o.LocationKeys.Contains(key) || !o.LocationKeys.Overlaps(locatedKeys))
                .Select(o => o.Occurrence).ToList();
            if (occurrences.Count > 0) yield return Map($"{submissionId}#{CityMapping.LocationSuffix(located[n].Location)}", group, occurrences, located[n].Location);
        }
    }

    private static SourceEvent Map(string id, Group group, IEnumerable<Occurrence> occurrences, CityLocation? locatedVenue)
    {
        var r = group.First;
        var categories = (r.EventCategory ?? []).Select(c => c.Trim()).Where(c => c.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var venue = locatedVenue ?? r.EventLocations?.FirstOrDefault(l => !string.IsNullOrWhiteSpace(l.LocationName));
        var gps = CityMapping.ParseGps(locatedVenue?.LocationGps);

        return new SourceEvent
        {
            SourceEventId = id,
            Title = NullIfBlank(r.EventName) ?? NullIfBlank(r.ShortName) ?? "",
            Occurrences = occurrences.DistinctBy(o => o.StartsAt).OrderBy(o => o.StartsAt).ToList(),
            Summary = NullIfBlank(r.ShortDescription),
            Description = NullIfBlank(r.EventDescription),
            Category = CityMapping.MapCategory(categories),
            Subcategories = categories,
            Status = CityMapping.MapStatus(r.EventStatus, r.RecordStatus),
            Price = CityMapping.MapPrice(r),
            VenueName = NullIfBlank(venue?.LocationName),
            Address = NullIfBlank(venue?.LocationAddress),
            Latitude = gps?.Lat,
            Longitude = gps?.Lng,
            OnlineOnly = gps is null
                && categories.Contains(CityMapping.OnlineCategory, StringComparer.OrdinalIgnoreCase),
            Attributes = CityMapping.MapAttributes(r),
            SourceUrl = NullIfBlank(r.EventWebsite),
            TicketUrl = NullIfBlank(r.TicketWebsite),
        };
    }

    private static string? NullIfBlank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();

    /// <summary>One submission: event-level fields from its first kept row, plus every kept occurrence and the locations its row named.</summary>
    internal sealed class Group(CityRow first)
    {
        public CityRow First { get; } = first;
        public List<(Occurrence Occurrence, HashSet<string> LocationKeys)> Occurrences { get; } = [];
    }
}
