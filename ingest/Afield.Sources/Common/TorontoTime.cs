using Afield.Domain;

namespace Afield.Sources.Common;

/// <summary>
/// Converts Toronto wall-clock times to UTC at the connector boundary (Occurrence only takes UTC).
/// </summary>
internal static class TorontoTime
{
    public static TimeZoneInfo Zone { get; } = TimeZoneInfo.FindSystemTimeZoneById("America/Toronto");

    /// <summary>
    /// Toronto wall-clock time to UTC. A time inside the spring-forward gap (02:00–03:00) does not
    /// exist, so it moves forward by an hour. An ambiguous fall-back time (01:00–02:00) reads as
    /// standard time, which is what <see cref="TimeZoneInfo.ConvertTimeToUtc(DateTime, TimeZoneInfo)"/> does.
    /// </summary>
    public static DateTimeOffset ToUtc(DateTime local)
    {
        local = DateTime.SpecifyKind(local, DateTimeKind.Unspecified);
        if (Zone.IsInvalidTime(local)) local = local.AddHours(1);
        return new DateTimeOffset(TimeZoneInfo.ConvertTimeToUtc(local, Zone), TimeSpan.Zero);
    }

    public static DateTime LocalNow(IClock clock) => TimeZoneInfo.ConvertTime(clock.UtcNow, Zone).DateTime;

    /// <summary>
    /// End of an all-day span: Toronto midnight after <paramref name="lastDay"/>, as UTC. Converting the
    /// local midnight (not adding 24 h) keeps 23 h and 25 h DST days right.
    /// </summary>
    public static DateTimeOffset MidnightAfterUtc(DateOnly lastDay) => ToUtc(lastDay.AddDays(1).ToDateTime(TimeOnly.MinValue));

    /// <summary>Midnight today in Toronto, as UTC.</summary>
    public static DateTimeOffset StartOfTodayUtc(IClock clock) => ToUtc(LocalNow(clock).Date);
}
