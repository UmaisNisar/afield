namespace Afield.Domain;

/// <summary>
/// One time slot of an event. Times must be UTC (offset zero): convert from America/Toronto at
/// the connector boundary, never later. Properties are get-only so <c>with</c> can't skip the checks.
/// </summary>
public sealed record Occurrence
{
    public Occurrence(DateTimeOffset startsAt, DateTimeOffset? endsAt = null, bool allDay = false, string? hours = null)
    {
        RequireUtc(startsAt, nameof(startsAt));
        if (endsAt is { } end)
        {
            RequireUtc(end, nameof(endsAt));
            if (end < startsAt)
                throw new ArgumentException($"End ({end:O}) is before start ({startsAt:O}).", nameof(endsAt));
        }

        StartsAt = startsAt;
        EndsAt = endsAt;
        AllDay = allDay;
        Hours = hours;
    }

    public DateTimeOffset StartsAt { get; }

    /// <summary>Null when the source gives no end time.</summary>
    public DateTimeOffset? EndsAt { get; }

    public bool AllDay { get; }

    /// <summary>Opening-hours text for a run (e.g. an exhibition), as the source states it.</summary>
    public string? Hours { get; }

    private static void RequireUtc(DateTimeOffset value, string paramName)
    {
        if (value.Offset != TimeSpan.Zero)
            throw new ArgumentException($"Time must be UTC (offset 00:00), got offset {value.Offset}.", paramName);
    }
}
