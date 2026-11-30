using System.Text.Json.Serialization;

namespace Afield.Sources.Ticketmaster;

// Discovery API v2 event search response, as documented at
// https://developer.ticketmaster.com/products-and-docs/apis/discovery-api/v2/ . Not yet checked
// against a live response: we have no key (fixtures are hand-written to this shape).

internal sealed record TmSearchPage(
    [property: JsonPropertyName("_embedded")] TmSearchEmbedded? Embedded,
    TmPageInfo? Page);

internal sealed record TmSearchEmbedded(IReadOnlyList<TmEvent>? Events);

internal sealed record TmPageInfo(int Size, int TotalElements, int TotalPages, int Number);

internal sealed record TmEvent(
    string? Id,
    string? Name,
    string? Url,
    string? Description,
    string? Info,
    TmDates? Dates,
    IReadOnlyList<TmPriceRange>? PriceRanges,
    IReadOnlyList<TmClassification>? Classifications,
    IReadOnlyList<TmImage>? Images,
    [property: JsonPropertyName("_embedded")] TmEventEmbedded? Embedded);

internal sealed record TmDates(TmDate? Start, TmDate? End, TmStatus? Status, string? Timezone);

internal sealed record TmDate(string? LocalDate, string? LocalTime, string? DateTime, bool? NoSpecificTime);

internal sealed record TmStatus(string? Code);

internal sealed record TmPriceRange(string? Type, string? Currency, decimal? Min, decimal? Max);

internal sealed record TmClassification(bool? Primary, TmNamed? Segment, TmNamed? Genre, TmNamed? SubGenre);

internal sealed record TmNamed(string? Id, string? Name);

internal sealed record TmImage(string? Ratio, string? Url, int? Width, int? Height);

internal sealed record TmEventEmbedded(IReadOnlyList<TmVenue>? Venues);

internal sealed record TmVenue(string? Name, string? PostalCode, TmLine? Address, TmNamed? City, TmState? State, TmLocation? Location);

internal sealed record TmLine(string? Line1);

internal sealed record TmState(string? StateCode);

/// <summary>Ticketmaster sends coordinates as strings.</summary>
internal sealed record TmLocation(string? Latitude, string? Longitude);
