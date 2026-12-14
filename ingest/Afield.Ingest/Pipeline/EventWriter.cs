using System.Text.Json;
using Afield.Domain;
using Afield.Ingest.Rules;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest.Pipeline;

internal enum WriteOutcome { Created, Updated, Unchanged }

/// <summary>
/// One validated event → source record → venue → dedup → canonical rebuild → scores
/// (EVENT_DATA_MODEL.md §3–§5). Runs inside the caller's per-event transaction.
/// </summary>
internal sealed class EventWriter(IngestStore store, SourceRow source, ILogger log)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
    };

    public async Task<WriteOutcome> WriteAsync(SourceEvent raw, SourceEvent validated, DateTimeOffset now)
    {
        var payload = Payload.Serialize(raw);
        var hash = Payload.Hash(payload);
        var existing = await store.FindRecordAsync(source.Id, raw.SourceEventId);

        if (existing is { EventId: { } unchangedEvent } && existing.PayloadHash == hash)
        {
            await store.TouchRecordAsync(existing.Id, unchangedEvent, now);
            if (existing.EventStatus != EventStatus.Unlisted.Key()) return WriteOutcome.Unchanged;
            await RebuildAsync(unchangedEvent, now); // it came back: restore from the sources' status
            return WriteOutcome.Updated;
        }

        var normalised = Normaliser.Normalise(validated);
        var recordId = await store.UpsertRecordAsync(source.Id, raw.SourceEventId, payload, hash,
            normalised.SourceUrl, normalised.TicketUrl, now);

        if (existing?.EventId is { } linked)
        {
            if (await StillMatchesAsync(linked, recordId, normalised, now))
            {
                await RebuildAsync(linked, now);
                return WriteOutcome.Updated;
            }
            // Changed so much it no longer merges with the event's other sources: split it off.
            await store.UnlinkRecordAsync(recordId);
            log.LogWarning("Record {RecordId} ({SourceEventId}) no longer matches event {EventId}; unlinked",
                recordId, raw.SourceEventId, linked);
            await RebuildAsync(linked, now);
        }

        return await LinkAsNewAsync(recordId, normalised, now) ? WriteOutcome.Created : WriteOutcome.Updated;
    }

    /// <summary>A <c>never_merge</c> pair sharing an event: unlink side b and place it as if it were new.</summary>
    public async Task RelinkOverriddenAsync(OverriddenLink link, DateTimeOffset now)
    {
        await store.UnlinkRecordAsync(link.RecordId);
        log.LogWarning("never_merge: record {RecordId} unlinked from event {EventId} (paired with record {OtherRecordId})",
            link.RecordId, link.EventId, link.OtherRecordId);
        await RebuildAsync(link.EventId, now);
        if (link.Payload is not null && TryNormalise(link.Payload, now) is { } normalised)
            await LinkAsNewAsync(link.RecordId, normalised, now);
    }

    /// <returns>True when a new event was created, false when the record merged into one.</returns>
    private async Task<bool> LinkAsNewAsync(long recordId, NormalisedEvent normalised, DateTimeOffset now)
    {
        var venue = await store.ResolveVenueAsync(normalised, now);
        var (eventId, created) = await DedupAsync(recordId, normalised, venue?.Id, now);
        await RebuildAsync(eventId, now);
        return created;
    }

    /// <summary>
    /// A linked record whose payload changed still belongs if it scores Merge against at least one
    /// live record from another source on its event (or there is none to compare with).
    /// </summary>
    private async Task<bool> StillMatchesAsync(Guid eventId, long recordId, NormalisedEvent incoming, DateTimeOffset now)
    {
        var others = (await store.LoadLinkedRecordsAsync(eventId))
            .Where(r => r.Id != recordId && r.SourceId != source.Id && r.MissedRuns < 2 && r.Payload is not null).ToList();
        if (others.Count == 0) return true;

        var venue = await store.ResolveVenueAsync(incoming, now);
        var compared = false;
        foreach (var r in others)
        {
            if (TryNormalise(r.Payload!, now) is not { } other) continue;
            compared = true;
            var otherVenue = await store.ResolveVenueAsync(other, now);
            var (a, b) = incoming.Occurrences.SelectMany(x => other.Occurrences.Select(y => (x.StartsAt, y.StartsAt)))
                .MinBy(p => (p.Item1 - p.Item2).Duration());
            var result = DedupScorer.Score(Side(incoming, source.Id, venue?.Id, a), Side(other, r.SourceId, otherVenue?.Id, b));
            if (result.Decision == DedupDecision.Merge) return true;
        }
        return !compared;
    }

    /// <summary>§4: link to the best-scoring candidate, or create a new event (logging possible duplicates).</summary>
    private async Task<(Guid EventId, bool Created)> DedupAsync(long recordId, NormalisedEvent incoming, long? venueId, DateTimeOffset now)
    {
        var candidates = await store.LoadCandidatesAsync(source.Id, source.Key, incoming.Source.SourceEventId, venueId,
            incoming.Latitude, incoming.Longitude, [.. incoming.Occurrences.Select(o => o.StartsAt)]);

        var scored = new List<(Guid EventId, DedupResult Result, long CandidateRecordId)>();
        if (candidates.Count > 0)
        {
            var records = await store.LoadCandidateRecordsAsync([.. candidates.Select(c => c.EventId)]);
            foreach (var c in candidates)
            {
                var incomingSide = Side(incoming, source.Id, venueId, Times.Utc(c.IncStart));
                foreach (var r in records.Where(r => r.EventId == c.EventId))
                {
                    if (TryNormalise(r.Payload, now) is not { } other) continue;
                    var result = DedupScorer.Score(incomingSide, Side(other, r.SourceId, c.VenueId, Times.Utc(c.CandStart)) with
                    {
                        Latitude = c.Lat,
                        Longitude = c.Lng,
                    });
                    scored.Add((c.EventId, result, r.Id));
                }
            }
        }

        var best = scored
            .OrderByDescending(s => s.Result.Decision).ThenByDescending(s => s.Result.Score)
            .GroupBy(s => s.EventId).Select(g => g.First()).ToList();

        if (best.FirstOrDefault() is { Result.Decision: DedupDecision.Merge } merge)
        {
            await store.LinkRecordAsync(recordId, merge.EventId);
            await store.LogMergeAsync(merge.EventId, null, recordId, "merge", merge.Result.Score, Features(merge.Result, merge.CandidateRecordId));
            return (merge.EventId, false);
        }

        var eventId = await store.CreateEventAsync(incoming, now);
        await store.LinkRecordAsync(recordId, eventId);
        foreach (var dup in best.Where(s => s.Result.Decision == DedupDecision.PossibleDuplicate))
            await store.LogMergeAsync(eventId, dup.EventId, recordId, "possible_duplicate", dup.Result.Score, Features(dup.Result, dup.CandidateRecordId));
        return (eventId, true);
    }

    /// <summary>
    /// §4.6: rebuild the canonical event from its linked records that are still listed (missed
    /// fewer than 2 runs), then score it (§5).
    /// </summary>
    public async Task RebuildAsync(Guid eventId, DateTimeOffset now)
    {
        var linked = await store.LoadLinkedRecordsAsync(eventId);
        var contributions = new List<(SourceContribution C, LinkedRecordRow Row)>();
        foreach (var row in linked)
        {
            if (row.MissedRuns >= 2 || row.Payload is null || TryNormalise(row.Payload, now) is not { } n) continue;
            contributions.Add((new SourceContribution(n, row.Reliability, row.Kind == "api", Times.Utc(row.LastSeenAt)), row));
        }
        if (contributions.Count == 0) return; // nothing current to build from; leave the event as it is

        var merged = CanonicalMerger.Merge([.. contributions.Select(x => x.C)]);
        var venue = await store.ResolveVenueAsync(merged, now);
        var neighbourhoodId = venue is null ? await store.NeighbourhoodAtAsync(merged.Latitude, merged.Longitude) : venue.NeighbourhoodId;

        // Images need rights (hard rule 3): only from a source with images_allowed, credited to it.
        var imageFrom = contributions
            .Where(x => x.Row.ImagesAllowed && x.C.Event.ImageUrl is not null)
            .OrderByDescending(x => x.C.Reliability).ThenByDescending(x => x.C.LastSeenAt)
            .Select(x => (x.C.Event.ImageUrl, x.Row.SourceName)).FirstOrDefault();
        string? image = imageFrom.ImageUrl is null ? null
            : JsonSerializer.Serialize(new { url = imageFrom.ImageUrl, status = "ok", credit = imageFrom.SourceName });

        var lastVerified = Times.Utc(linked.Max(r => r.LastSeenAt));
        var interval = linked.Min(r => r.SyncInterval);
        var intervalsSinceSeen = interval > TimeSpan.Zero ? Math.Max(0, (int)((now - lastVerified) / interval)) : 0;
        var quality = QualityScorer.Score(new QualityInput(
            contributions.Max(x => x.C.Reliability), merged, venue is not null, intervalsSinceSeen,
            image is not null, await store.HasPossibleDuplicateAsync(eventId)));
        var upcoming = merged.Occurrences.Where(o =>
            o.StartsAt < now.AddDays(60) && (o.EndsAt ?? o.StartsAt.AddHours(3)) >= now).ToList();
        var status = linked.All(r => r.MissedRuns >= 2) ? EventStatus.Unlisted : merged.Status;

        await store.WriteEventAsync(new CanonicalRow(
            eventId, merged.Title, merged.Slug, merged.Summary, merged.SummaryProvenance, merged.Description,
            merged.Category.Key(), [.. merged.Subcategories], merged.Kind.Key(), venue?.Id, merged.VenueName,
            merged.Latitude, merged.Longitude, neighbourhoodId, merged.Price.Min, merged.Price.Max, merged.Price.Currency,
            merged.Price.Status.Key(), image, merged.SourceUrl, merged.TicketUrl, status.Key(),
            JsonSerializer.Serialize(merged.Attributes.ToDictionary(kv => kv.Key, kv => new { v = kv.Value.Value, p = kv.Value.Provenance })),
            quality.Score, JsonSerializer.Serialize(quality.Components),
            QualityScorer.Uniqueness(merged.Kind, upcoming), lastVerified, now));
        await store.ReplaceOccurrencesAsync(eventId, merged.Occurrences, now);
    }

    /// <summary>A stored payload as the rules see it now (past occurrences dropped), or null if it no longer validates.</summary>
    private static NormalisedEvent? TryNormalise(string payload, DateTimeOffset now)
    {
        var validation = EventValidator.Validate(Payload.Deserialize(payload), now);
        return validation.IsValid ? Normaliser.Normalise(validation.Event!) : null;
    }

    private static DedupSide Side(NormalisedEvent e, short sourceId, long? venueId, DateTimeOffset start) => new(
        sourceId, e.Source.SourceEventId, e.MatchTitle, venueId, e.Latitude, e.Longitude, start, e.TicketUrlMatch, e.Description);

    private static string Features(DedupResult r, long candidateRecordId) => JsonSerializer.Serialize(new
    {
        r.Features.Title, r.Features.Venue, r.Features.Time, r.Features.TicketUrl, r.Features.Description,
        r.Veto, CandidateRecordId = candidateRecordId,
    }, Json);
}
