namespace Afield.Ingest.Pipeline;

// Rows read with Dapper (snake_case columns map onto these names; see Db). Times come back from
// Npgsql as UTC DateTime and are converted where they're compared with the clock.

internal sealed record SourceRow
{
    public short Id { get; init; }
    public string Key { get; init; } = "";
    public string Name { get; init; } = "";
    public string Kind { get; init; } = "";
    public decimal Reliability { get; init; }
    public bool ImagesAllowed { get; init; }
    public bool Enabled { get; init; }
    public TimeSpan SyncInterval { get; init; }
    public string? HttpState { get; init; }
    public DateTime? LastOkAt { get; init; }
    public DateTime? FirstRunAt { get; init; }
}

internal sealed record ExistingRecord
{
    public long Id { get; init; }
    public string? PayloadHash { get; init; }
    public Guid? EventId { get; init; }
    public string? EventStatus { get; init; }
}

internal sealed record VenueRef
{
    public long Id { get; init; }
    public short? NeighbourhoodId { get; init; }
}

internal sealed record CandidateRow
{
    public Guid EventId { get; init; }
    public long? VenueId { get; init; }
    public double Lat { get; init; }
    public double Lng { get; init; }
    public DateTime CandStart { get; init; }
    public DateTime IncStart { get; init; }
}

internal sealed record CandidateRecordRow
{
    public long Id { get; init; }
    public Guid EventId { get; init; }
    public short SourceId { get; init; }
    public string SourceEventId { get; init; } = "";
    public string Payload { get; init; } = "";
}

internal sealed record LinkedRecordRow
{
    public long Id { get; init; }
    public short SourceId { get; init; }
    public string SourceEventId { get; init; } = "";
    public string? Payload { get; init; }
    public DateTime LastSeenAt { get; init; }
    public short MissedRuns { get; init; }
    public decimal Reliability { get; init; }
    public string Kind { get; init; } = "";
    public bool ImagesAllowed { get; init; }
    public string SourceName { get; init; } = "";
    public TimeSpan SyncInterval { get; init; }
}

internal sealed record OverriddenLink
{
    public long RecordId { get; init; }
    public string SourceKey { get; init; } = "";
    public string? Payload { get; init; }
    public Guid EventId { get; init; }
    public long OtherRecordId { get; init; }
}

internal sealed record LastRunRow
{
    public string Key { get; init; } = "";
    public DateTime StartedAt { get; init; }
    public string? Status { get; init; }
    public int Fetched { get; init; }
    public int Created { get; init; }
    public int Updated { get; init; }
    public int Unchanged { get; init; }
    public int Rejected { get; init; }
}

internal static class Times
{
    public static DateTimeOffset Utc(DateTime value) =>
        new(DateTime.SpecifyKind(value, DateTimeKind.Utc), TimeSpan.Zero);
}
