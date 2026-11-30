using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Afield.Domain;
using Afield.Sources.Common;

namespace Afield.Sources.TplEvents;

/// <summary>
/// Toronto Public Library programs (CKAN <c>library-branch-programs-and-events-feed</c>, OGL-Toronto),
/// joined to <c>library-branch-general-information</c> for coordinates and addresses
/// (DATA_SOURCE_RESEARCH.md §2.2). The feed has no descriptions, prices or usable images: only
/// generic category icons, so no ImageUrl, and price stays Unknown.
/// </summary>
public sealed class TplEventsSource : IEventSource
{
    public const string ProgramsPackageId = "library-branch-programs-and-events-feed";
    public const string BranchesPackageId = "library-branch-general-information";

    /// <summary>Recurring programs are capped to this window so a weekly club is not 100 occurrences.</summary>
    public static readonly TimeSpan RecurringWindow = TimeSpan.FromDays(60);

    public string Key => "tpl-events";

    public async IAsyncEnumerable<SourceEvent> FetchAsync(SourceContext ctx, [EnumeratorCancellation] CancellationToken ct)
    {
        var programsUrl = await Ckan.ResolveResourceAsync(ctx.Http, ProgramsPackageId, r => Ckan.IsFormat(r, "JSON"), ct).ConfigureAwait(false);

        List<TplRow> rows;
        await using (var response = await ctx.Http.GetAsync(programsUrl, new FetchOptions(Conditional: true), ct).ConfigureAwait(false))
        {
            if (response.NotModified) throw new SourceUnchangedException();
            // About 4 MB, so one deserialise is fine (the 247 MB City file is the one that streams).
            rows = await JsonSerializer.DeserializeAsync<List<TplRow>>(response.Content, Json.Exact, ct).ConfigureAwait(false) ?? [];
        }

        var branches = await LoadBranchesAsync(ctx.Http, ct).ConfigureAwait(false);
        var events = Build(rows, branches, ctx.Clock, out var stats);

        ctx.Log.Info("TPL feed: {Rows} rows, {Duplicates} duplicate listings, {Passed} passed the audience filter, {Events} events",
            stats.Rows, stats.Duplicates, stats.PassedAudience, events.Count);
        if (stats.UnmatchedBranches.Count > 0)
            ctx.Log.Warn("TPL branch join: {Count} location names unmatched: {Names}",
                stats.UnmatchedBranches.Count, string.Join(" | ", stats.UnmatchedBranches.Order(StringComparer.Ordinal)));

        foreach (var e in events)
        {
            ct.ThrowIfCancellationRequested();
            yield return e;
        }
    }

    internal sealed class Stats
    {
        public int Rows { get; set; }
        public int Duplicates { get; set; }
        public int PassedAudience { get; set; }
        public HashSet<string> UnmatchedBranches { get; } = new(StringComparer.Ordinal);
    }

    internal static List<SourceEvent> Build(IReadOnlyList<TplRow> rows, IReadOnlyDictionary<string, TplBranch> branches, IClock clock, out Stats stats)
    {
        stats = new Stats { Rows = rows.Count };
        var cutoff = TorontoTime.StartOfTodayUtc(clock);
        var recurringEnd = cutoff + RecurringWindow;

        // The feed lists some programs twice, once under "<Branch> - Closed": keep the open listing.
        var unique = rows.Where(r => !string.IsNullOrWhiteSpace(r.EventId) && !string.IsNullOrWhiteSpace(r.Title))
            .OrderBy(r => TplMapping.IsClosedListing(r.LocationName))
            .DistinctBy(r => r.EventId)
            .ToList();
        stats.Duplicates = rows.Count - unique.Count;

        var singles = new List<(TplRow Row, Occurrence Occurrence)>();
        var series = new Dictionary<(string, string), List<(TplRow Row, Occurrence Occurrence)>>();
        foreach (var row in unique)
        {
            if (!TplMapping.PassesAudience(row.Audiences)) continue;
            stats.PassedAudience++;

            if (ToOccurrence(row) is not { } occurrence || (occurrence.EndsAt ?? occurrence.StartsAt) < cutoff) continue;

            if (string.Equals(row.IsRecurring, "true", StringComparison.OrdinalIgnoreCase))
            {
                if (occurrence.StartsAt >= recurringEnd) continue;
                var key = (TplMapping.TitleKey(row.Title!), TplMapping.HasLocation(row.LocationName) ? TplMapping.BranchKey(row.LocationName!) : "");
                if (!series.TryGetValue(key, out var list)) series[key] = list = [];
                list.Add((row, occurrence));
            }
            else
            {
                singles.Add((row, occurrence));
            }
        }

        var events = new List<SourceEvent>(singles.Count + series.Count);
        foreach (var (row, occurrence) in singles)
            events.Add(Map(row.EventId!, row, [occurrence], branches, stats));
        foreach (var ((title, branch), list) in series)
        {
            var ordered = list.OrderBy(x => x.Occurrence.StartsAt).ToList();
            var occurrences = ordered.Select(x => x.Occurrence).DistinctBy(o => o.StartsAt).ToList();
            events.Add(Map(SeriesId(title, branch), ordered[0].Row, occurrences, branches, stats));
        }
        return events;
    }

    private static SourceEvent Map(string id, TplRow first, IReadOnlyList<Occurrence> occurrences,
        IReadOnlyDictionary<string, TplBranch> branches, Stats stats)
    {
        TplBranch? branch = null;
        if (TplMapping.HasLocation(first.LocationName) && !branches.TryGetValue(TplMapping.BranchKey(first.LocationName!), out branch))
            stats.UnmatchedBranches.Add(first.LocationName!.Trim());

        var types = TplMapping.Split(first.EventTypes);
        var languages = TplMapping.Split(first.Languages);
        var attributes = new Dictionary<string, object>();
        if (languages.Count > 0) attributes["language"] = languages.ToArray();
        return new SourceEvent
        {
            SourceEventId = id,
            Title = first.Title!.Trim(),
            Occurrences = occurrences,
            Category = TplMapping.MapCategory(types),
            Subcategories = types,
            Status = TplMapping.MapStatus(first.Status),
            VenueName = TplMapping.HasLocation(first.LocationName) ? TplMapping.VenueName(first.LocationName!) : null,
            Address = branch?.Address,
            Latitude = branch?.Latitude,
            Longitude = branch?.Longitude,
            Attributes = attributes,
            SourceUrl = $"https://tpl.bibliocommons.com/events/{Uri.EscapeDataString(first.EventId!)}",
        };
    }

    private static Occurrence? ToOccurrence(TplRow row)
    {
        if (TplMapping.ParseLocal(row.StartTime) is not { } start) return null;
        var startUtc = TorontoTime.ToUtc(start);
        var endUtc = TplMapping.ParseLocal(row.EndTime) is { } end ? TorontoTime.ToUtc(end) : (DateTimeOffset?)null;
        return new Occurrence(startUtc, endUtc >= startUtc ? endUtc : null);
    }

    /// <summary>Stable across runs: the same program at the same branch keeps its id.</summary>
    internal static string SeriesId(string titleKey, string branchKey) =>
        "series-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(titleKey + "\n" + branchKey)))[..24];

    private static async Task<IReadOnlyDictionary<string, TplBranch>> LoadBranchesAsync(ISourceHttp http, CancellationToken ct)
    {
        var url = await Ckan.ResolveResourceAsync(http, BranchesPackageId,
            r => Ckan.IsFormat(r, "GeoJSON") && (r.Name?.Contains("4326", StringComparison.Ordinal) ?? false), ct).ConfigureAwait(false);
        await using var response = await http.GetAsync(url, null, ct).ConfigureAwait(false);
        using var doc = await JsonDocument.ParseAsync(response.Content, default, ct).ConfigureAwait(false);
        return ParseBranches(doc.RootElement);
    }

    /// <summary>Branches keyed by <see cref="TplMapping.BranchKey"/>. Point geometry is EPSG:4326 [lng, lat].</summary>
    internal static Dictionary<string, TplBranch> ParseBranches(JsonElement geoJson)
    {
        var result = new Dictionary<string, TplBranch>(StringComparer.Ordinal);
        if (!geoJson.TryGetProperty("features", out var features) || features.ValueKind != JsonValueKind.Array) return result;

        foreach (var feature in features.EnumerateArray())
        {
            if (!feature.TryGetProperty("properties", out var p) || p.ValueKind != JsonValueKind.Object) continue;
            if (Text(p, "BranchName") is not { } name) continue;

            var point = FirstPoint(feature);
            var branch = new TplBranch(name, Text(p, "Address"), point?.Lat, point?.Lng);
            result.TryAdd(TplMapping.BranchKey(name), branch);
        }
        return result;
    }

    private static (double Lat, double Lng)? FirstPoint(JsonElement feature)
    {
        if (!feature.TryGetProperty("geometry", out var g) || g.ValueKind != JsonValueKind.Object
            || !g.TryGetProperty("coordinates", out var c) || c.ValueKind != JsonValueKind.Array) return null;
        // Point: [lng, lat]; MultiPoint: [[lng, lat], ...]
        var pair = c.GetArrayLength() > 0 && c[0].ValueKind == JsonValueKind.Array ? c[0] : c;
        if (pair.GetArrayLength() < 2 || pair[0].ValueKind != JsonValueKind.Number || pair[1].ValueKind != JsonValueKind.Number) return null;
        return (pair[1].GetDouble(), pair[0].GetDouble());
    }

    private static string? Text(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(v.GetString())
            ? v.GetString()!.Trim()
            : null;
}
