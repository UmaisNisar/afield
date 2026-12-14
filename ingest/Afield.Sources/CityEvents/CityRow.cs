using System.Text.Json.Serialization;

namespace Afield.Sources.CityEvents;

// Shapes of the City of Toronto Festivals & Events feed, as checked against the real file on
// 2026-11-30 (snake_case keys, one row per occurrence). Only the fields we map are declared.

internal sealed class CityRow
{
    public string? SubmissionId { get; set; }
    public string? EventName { get; set; }
    public string? ShortName { get; set; }
    public string? ShortDescription { get; set; }
    public string? EventDescription { get; set; }

    /// <summary>This occurrence's start, Toronto wall clock with an offset, e.g. <c>2026-11-28T18:00:00-05:00</c>.</summary>
    public string? CalendarDate { get; set; }

    public List<string>? EventCategory { get; set; }
    public List<CityLocation>? EventLocations { get; set; }
    public List<string>? EventFeatures { get; set; }

    public string? FreeEvent { get; set; }
    public string? EventPrice { get; set; }
    public string? EventPriceLow { get; set; }
    public string? EventPriceHigh { get; set; }
    public string? EventPriceAdult { get; set; }
    public string? EventPriceChild { get; set; }
    public string? EventPriceSenior { get; set; }
    public string? EventPriceStudent { get; set; }
    public string? EventPriceYouth { get; set; }
    public string? EventPricePwyc { get; set; }

    public string? EventWebsite { get; set; }
    public string? TicketWebsite { get; set; }
    public string? AccessibleEvent { get; set; }
    public string? ReservationsRequired { get; set; }

    /// <summary>"Yes"/"No": the City's own pick of headline events (11 of ~347 current submissions on 2026-12-13).</summary>
    public string? FeaturedEvent { get; set; }

    /// <summary>"Approved" on every row seen; checked for cancel/postpone markers anyway.</summary>
    public string? EventStatus { get; set; }

    [JsonPropertyName("__Status")]
    public string? RecordStatus { get; set; }
}

internal sealed class CityLocation
{
    public string? LocationName { get; set; }
    public string? LocationAddress { get; set; }

    /// <summary>"Address", "Boundary", "Route" or "City-Wide/Virtual".</summary>
    public string? LocationType { get; set; }

    /// <summary>A JSON <b>string</b>: <c>[{"gps_lat":43.67,"gps_lng":-79.48}]</c>, several points for a boundary or route.</summary>
    public string? LocationGps { get; set; }

    /// <summary>A JSON <b>string</b> holding a list of <see cref="CityDateSpec"/>.</summary>
    public string? LocationDates { get; set; }
}

/// <summary>The organiser's schedule for one location: the slot times live here, not on the row.</summary>
internal sealed class CityDateSpec
{
    public string? Startdate { get; set; }
    public string? Starttime { get; set; }
    public string? Enddate { get; set; }
    public string? Endtime { get; set; }
    public string? AlldayChk { get; set; }
    public string? MidnightChk { get; set; }

    /// <summary>"Single Date", "Daily", "Weekly" or "Multiple".</summary>
    public string? EventFrequency { get; set; }

    /// <summary>Seven entries, Sunday first (checked against 14k real weekly rows).</summary>
    public List<CityWeekday>? RepeatWeekdays { get; set; }

    public List<CityExtraDate>? MultipleDates { get; set; }
}

internal sealed class CityWeekday
{
    public bool? Checked { get; set; }
    public string? Stime { get; set; }
    public string? Etime { get; set; }
}

internal sealed class CityExtraDate
{
    public string? Sdate { get; set; }
    public string? Stime { get; set; }
    public string? Etime { get; set; }
    public string? Midnight { get; set; }
}
