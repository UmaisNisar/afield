using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using Afield.Domain;
using Afield.Sources.Common;

namespace Afield.Sources.Ticketmaster;

/// <summary>
/// Ticketmaster Discovery API v2: events within 30 km of downtown for the next 60 days. Only
/// registered when a key exists. The key travels in the query string, so it must never reach a log
/// line or an exception message: every failure is rethrown with the URL redacted and no inner exception.
/// </summary>
public sealed partial class TicketmasterSource : IEventSource
{
    public static readonly Uri BaseUrl = new("https://app.ticketmaster.com/discovery/v2/events.json");
    public const int PageSize = 200;

    /// <summary>Discovery API rejects deep pages: size × page must stay below 1,000.</summary>
    public const int DeepPagingLimit = 1000;

    public static readonly TimeSpan Window = TimeSpan.FromDays(60);

    /// <summary>The smallest window the splitter will cut a crowded range down to.</summary>
    public static readonly TimeSpan MinimumWindow = TimeSpan.FromDays(1);

    private readonly string _apiKey;
    private readonly TimeSpan _requestGap;

    public TicketmasterSource(string apiKey) : this(apiKey, TimeSpan.FromMilliseconds(500)) { }

    /// <param name="requestGap">Pause between requests: 500 ms keeps us at ≤ 2 requests per second.</param>
    internal TicketmasterSource(string apiKey, TimeSpan requestGap)
    {
        if (string.IsNullOrWhiteSpace(apiKey)) throw new ArgumentException("A Ticketmaster API key is required.", nameof(apiKey));
        _apiKey = apiKey;
        _requestGap = requestGap;
    }

    public string Key => "ticketmaster";

    public async IAsyncEnumerable<SourceEvent> FetchAsync(SourceContext ctx, [EnumeratorCancellation] CancellationToken ct)
    {
        var start = TorontoTime.StartOfTodayUtc(ctx.Clock);
        var run = new Run(ctx);
        await foreach (var e in FetchWindowAsync(run, start, start + Window, ct).ConfigureAwait(false))
            yield return e;
        ctx.Log.Info("Ticketmaster: {Requests} requests, {Events} events, {Skipped} without a usable start",
            run.Requests, run.Seen.Count, run.Skipped);
    }

    private async IAsyncEnumerable<SourceEvent> FetchWindowAsync(Run run, DateTimeOffset from, DateTimeOffset to, [EnumeratorCancellation] CancellationToken ct)
    {
        var first = await GetPageAsync(run, from, to, 0, ct).ConfigureAwait(false);
        var total = first.Page?.TotalElements ?? 0;

        if (total > DeepPagingLimit && to - from > MinimumWindow)
        {
            // Too many to page through: split the window in two by date and search each half.
            var mid = from + TimeSpan.FromSeconds(Math.Floor((to - from).TotalSeconds / 2));
            await foreach (var e in FetchWindowAsync(run, from, mid, ct).ConfigureAwait(false)) yield return e;
            await foreach (var e in FetchWindowAsync(run, mid, to, ct).ConfigureAwait(false)) yield return e;
            yield break;
        }
        if (total > DeepPagingLimit)
            run.Ctx.Log.Warn("Ticketmaster: {Total} events in one {Hours} h window; only the first {Limit} are reachable",
                total, (to - from).TotalHours, DeepPagingLimit);

        foreach (var e in MapPage(run, first)) yield return e;

        var pages = first.Page?.TotalPages ?? 1;
        for (var page = 1; page < pages && page * PageSize < DeepPagingLimit; page++)
        {
            var next = await GetPageAsync(run, from, to, page, ct).ConfigureAwait(false);
            foreach (var e in MapPage(run, next)) yield return e;
        }
    }

    private static IEnumerable<SourceEvent> MapPage(Run run, TmSearchPage page)
    {
        foreach (var e in page.Embedded?.Events ?? [])
        {
            if (string.IsNullOrWhiteSpace(e.Id) || !run.Seen.Add(e.Id)) continue;
            if (Map(e) is { } mapped) yield return mapped;
            else run.Skipped++;
        }
    }

    internal static SourceEvent? Map(TmEvent e)
    {
        if (TicketmasterMapping.MapOccurrence(e.Dates) is not { } occurrence) return null;

        var (status, onSale) = TicketmasterMapping.MapStatus(e.Dates?.Status?.Code);
        var (category, subcategories) = TicketmasterMapping.MapClassification(e.Classifications);
        var venue = e.Embedded?.Venues?.FirstOrDefault();
        var attributes = new Dictionary<string, object>();
        if (onSale is not null) attributes["on_sale"] = onSale;

        return new SourceEvent
        {
            SourceEventId = e.Id!,
            Title = e.Name?.Trim() ?? "",
            Occurrences = [occurrence],
            Description = string.IsNullOrWhiteSpace(e.Description) ? NullIfBlank(e.Info) : e.Description,
            Category = category,
            Subcategories = subcategories,
            Status = status,
            Price = TicketmasterMapping.MapPrice(e.PriceRanges),
            VenueName = NullIfBlank(venue?.Name),
            Address = TicketmasterMapping.JoinAddress(venue),
            Latitude = TicketmasterMapping.ParseCoordinate(venue?.Location?.Latitude),
            Longitude = TicketmasterMapping.ParseCoordinate(venue?.Location?.Longitude),
            Attributes = attributes,
            SourceUrl = NullIfBlank(e.Url),
            TicketUrl = NullIfBlank(e.Url),
            ImageUrl = TicketmasterMapping.PickImage(e.Images),
        };
    }

    private async Task<TmSearchPage> GetPageAsync(Run run, DateTimeOffset from, DateTimeOffset to, int page, CancellationToken ct)
    {
        if (run.Requests++ > 0) await Task.Delay(_requestGap, ct).ConfigureAwait(false);
        try
        {
            await using var response = await run.Ctx.Http.GetAsync(PageUrl(from, to, page), null, ct).ConfigureAwait(false);
            return await JsonSerializer.DeserializeAsync<TmSearchPage>(response.Content, Json.Web, ct).ConfigureAwait(false)
                ?? throw new InvalidDataException("Ticketmaster returned an empty page.");
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception e)
        {
            // Rebuild the exception: the original message, its inner exceptions or its ToString() may carry the URL.
            var message = $"Ticketmaster page {page} failed ({e.GetType().Name}): {Redact(e.Message)}";
            throw e switch
            {
                SourceHttpException http => new SourceHttpException(message, http.StatusCode),
                HttpRequestException http => new SourceHttpException(message, (int?)http.StatusCode),
                _ => new InvalidDataException(message),
            };
        }
    }

    internal Uri PageUrl(DateTimeOffset from, DateTimeOffset to, int page) => new(
        $"{BaseUrl}?apikey={Uri.EscapeDataString(_apiKey)}&latlong=43.6532,-79.3832&radius=30&unit=km&countryCode=CA" +
        $"&size={PageSize}&sort=date,asc&startDateTime={Iso(from)}&endDateTime={Iso(to)}&page={page}");

    private static string Iso(DateTimeOffset t) => t.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

    /// <summary>Removes the key, raw or URL-encoded, and any <c>apikey=</c> value.</summary>
    internal string Redact(string text) =>
        ApiKeyParameter().Replace(
            text.Replace(_apiKey, "***", StringComparison.Ordinal).Replace(Uri.EscapeDataString(_apiKey), "***", StringComparison.Ordinal),
            "$1***");

    private static string? NullIfBlank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();

    [GeneratedRegex(@"(apikey=)[^&\s""']+", RegexOptions.IgnoreCase)]
    private static partial Regex ApiKeyParameter();

    private sealed class Run(SourceContext ctx)
    {
        public SourceContext Ctx { get; } = ctx;
        public HashSet<string> Seen { get; } = new(StringComparer.Ordinal);
        public int Requests { get; set; }
        public int Skipped { get; set; }
    }
}
