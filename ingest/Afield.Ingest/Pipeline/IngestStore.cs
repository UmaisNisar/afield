using Afield.Ingest.Rules;
using Dapper;
using Npgsql;

namespace Afield.Ingest.Pipeline;

internal static class Db
{
    static Db() => DefaultTypeMap.MatchNamesWithUnderscores = true;

    public static async Task<NpgsqlConnection> OpenAsync(string connectionString, CancellationToken ct)
    {
        var conn = new NpgsqlConnection(connectionString);
        await conn.OpenAsync(ct);
        return conn;
    }
}

/// <summary>
/// Every SQL statement the pipeline runs, against one connection. <see cref="Tx"/> is the current
/// per-event transaction (null between events). Times are parameters from the pipeline's clock,
/// never <c>now()</c>, so a run is consistent and tests can pin time.
/// </summary>
internal sealed class IngestStore(NpgsqlConnection conn, CancellationToken ct)
{
    private const string Point = "ST_SetSRID(ST_MakePoint(@Lng, @Lat), 4326)::geography";

    public NpgsqlTransaction? Tx { get; set; }

    private Task<int> Exec(string sql, object? args = null) =>
        conn.ExecuteAsync(new CommandDefinition(sql, args, Tx, cancellationToken: ct));

    private Task<T> Scalar<T>(string sql, object? args = null) =>
        conn.ExecuteScalarAsync<T>(new CommandDefinition(sql, args, Tx, cancellationToken: ct))!;

    private async Task<List<T>> Query<T>(string sql, object? args = null) =>
        [.. await conn.QueryAsync<T>(new CommandDefinition(sql, args, Tx, cancellationToken: ct))];

    private Task<T?> One<T>(string sql, object? args = null) =>
        conn.QueryFirstOrDefaultAsync<T>(new CommandDefinition(sql, args, Tx, cancellationToken: ct));

    // ---- Sources and runs ----------------------------------------------------------------------

    public Task<List<SourceRow>> LoadSourcesAsync() => Query<SourceRow>("""
        SELECT s.id, s.key, s.name, s.kind::text AS kind, s.reliability, s.images_allowed, s.enabled,
               s.sync_interval, s.http_state::text AS http_state,
               (SELECT max(r.started_at) FROM source_runs r WHERE r.source_id = s.id AND r.status = 'ok') AS last_ok_at,
               (SELECT min(r.started_at) FROM source_runs r WHERE r.source_id = s.id) AS first_run_at
        FROM sources s ORDER BY s.id
        """);

    public Task<long> StartRunAsync(short sourceId, DateTimeOffset now) =>
        Scalar<long>("INSERT INTO source_runs (source_id, started_at) VALUES (@sourceId, @now) RETURNING id", new { sourceId, now });

    public Task FinishRunAsync(long runId, string status, RunCounts c, string errorSummary, DateTimeOffset now) => Exec("""
        UPDATE source_runs SET finished_at = greatest(@now, started_at), status = CAST(@status AS source_run_status),
               fetched = @Fetched, created = @Created, updated = @Updated, unchanged = @Unchanged, rejected = @Rejected,
               error_summary = CAST(@errorSummary AS jsonb)
        WHERE id = @runId
        """, new { runId, status, now, errorSummary, c.Fetched, c.Created, c.Updated, c.Unchanged, c.Rejected });

    public Task SaveHttpStateAsync(short sourceId, string state) =>
        Exec("UPDATE sources SET http_state = CAST(@state AS jsonb) WHERE id = @sourceId", new { sourceId, state });

    public Task<List<LastRunRow>> LastRunsAsync() => Query<LastRunRow>("""
        SELECT DISTINCT ON (s.id) s.key, r.started_at, r.status::text AS status, r.fetched, r.created, r.updated, r.unchanged, r.rejected
        FROM sources s JOIN source_runs r ON r.source_id = s.id
        ORDER BY s.id, r.started_at DESC, r.id DESC
        """);

    // ---- Source records ------------------------------------------------------------------------

    public Task<ExistingRecord?> FindRecordAsync(short sourceId, string sourceEventId) => One<ExistingRecord>("""
        SELECT sr.id, sr.payload_hash, sr.event_id, e.status::text AS event_status
        FROM source_records sr LEFT JOIN events e ON e.id = sr.event_id
        WHERE sr.source_id = @sourceId AND sr.source_event_id = @sourceEventId
        FOR UPDATE OF sr
        """, new { sourceId, sourceEventId });

    public Task<long> UpsertRecordAsync(short sourceId, string sourceEventId, string payload, string hash,
        string? sourceUrl, string? ticketUrl, DateTimeOffset now) => Scalar<long>("""
        INSERT INTO source_records (source_id, source_event_id, payload, payload_hash, source_url, ticket_url,
                                    first_seen_at, last_seen_at, missed_runs)
        VALUES (@sourceId, @sourceEventId, CAST(@payload AS jsonb), @hash, @sourceUrl, @ticketUrl, @now, @now, 0)
        ON CONFLICT (source_id, source_event_id) DO UPDATE
            SET payload = EXCLUDED.payload, payload_hash = EXCLUDED.payload_hash, source_url = EXCLUDED.source_url,
                ticket_url = EXCLUDED.ticket_url, missed_runs = 0,
                last_seen_at = greatest(EXCLUDED.last_seen_at, source_records.first_seen_at)
        RETURNING id
        """, new { sourceId, sourceEventId, payload, hash, sourceUrl, ticketUrl, now });

    /// <summary>Seen again with the same payload: refresh it and its event's verification time.</summary>
    public async Task TouchRecordAsync(long recordId, Guid eventId, DateTimeOffset now)
    {
        await Exec("UPDATE source_records SET last_seen_at = greatest(@now, first_seen_at), missed_runs = 0 WHERE id = @recordId",
            new { recordId, now });
        await Exec("UPDATE events SET last_verified_at = greatest(last_verified_at, @now) WHERE id = @eventId", new { eventId, now });
    }

    /// <summary>After an event failed, still count its record as seen, so a pipeline bug can't unlist it.</summary>
    public Task MarkSeenAsync(short sourceId, string sourceEventId, DateTimeOffset now) => Exec("""
        UPDATE source_records SET last_seen_at = greatest(@now, first_seen_at), missed_runs = 0
        WHERE source_id = @sourceId AND source_event_id = @sourceEventId
        """, new { sourceId, sourceEventId, now });

    public Task LinkRecordAsync(long recordId, Guid eventId) =>
        Exec("UPDATE source_records SET event_id = @eventId WHERE id = @recordId", new { recordId, eventId });

    /// <summary>304 path: the feed is what it was at the last ok run; refresh the records live then.</summary>
    public Task<int> RefreshUnchangedSourceAsync(short sourceId, DateTimeOffset now) => Scalar<int>("""
        WITH touched AS (
            UPDATE source_records sr SET last_seen_at = greatest(@now, sr.first_seen_at)
            WHERE sr.source_id = @sourceId AND sr.missed_runs = 0 AND sr.event_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM event_occurrences o WHERE o.event_id = sr.event_id AND o.effective_ends_at > @now)
            RETURNING sr.event_id),
        verified AS (
            UPDATE events e SET last_verified_at = greatest(e.last_verified_at, @now)
            WHERE e.id IN (SELECT event_id FROM touched) RETURNING 1)
        SELECT count(*)::int FROM touched
        """, new { sourceId, now });

    private const string LiveEvent =
        "EXISTS (SELECT 1 FROM event_occurrences o WHERE o.event_id = {0} AND o.effective_ends_at > @now)";

    /// <summary>
    /// End of an ok/partial run: records of events that haven't ended, not seen since
    /// <paramref name="runStarted"/>, miss a run; events whose every record missed ≥ 2 runs become
    /// unlisted (EVENT_DATA_MODEL.md §6). Ended events are left alone: connectors drop past rows.
    /// </summary>
    /// <returns>How many were unlisted, and the still-listed events that just lost a source (to rebuild).</returns>
    public async Task<(int Unlisted, List<Guid> LostASource)> MarkMissedAndUnlistAsync(short sourceId, DateTimeOffset runStarted, DateTimeOffset now)
    {
        var args = new { sourceId, runStarted, now };
        await Exec($"""
            UPDATE source_records r SET missed_runs = least(r.missed_runs + 1, 1000)
            WHERE r.source_id = @sourceId AND r.last_seen_at < @runStarted AND {string.Format(null, LiveEvent, "r.event_id")}
            """, args);
        var unlisted = await Exec($"""
            UPDATE events e SET status = 'unlisted', updated_at = @now
            WHERE e.status <> 'unlisted' AND {string.Format(null, LiveEvent, "e.id")}
              AND EXISTS (SELECT 1 FROM source_records r WHERE r.event_id = e.id AND r.source_id = @sourceId AND r.missed_runs >= 2)
              AND NOT EXISTS (SELECT 1 FROM source_records r WHERE r.event_id = e.id AND r.missed_runs < 2)
            """, args);
        var lost = await Query<Guid>("""
            SELECT DISTINCT r.event_id FROM source_records r JOIN events e ON e.id = r.event_id
            WHERE r.source_id = @sourceId AND r.missed_runs = 2 AND r.last_seen_at < @runStarted AND e.status <> 'unlisted'
            """, args);
        return (unlisted, lost);
    }

    /// <summary>Shrink guard: records seen this run vs. the source's live ones (not missed, event not ended).</summary>
    public async Task<(int Seen, int Live)> SeenAndLiveAsync(short sourceId, DateTimeOffset runStarted, DateTimeOffset now)
    {
        var row = await One<(int, int)>($"""
            SELECT count(*) FILTER (WHERE r.last_seen_at >= @runStarted)::int,
                   count(*) FILTER (WHERE r.missed_runs = 0 AND {string.Format(null, LiveEvent, "r.event_id")})::int
            FROM source_records r WHERE r.source_id = @sourceId
            """, new { sourceId, runStarted, now });
        return row;
    }

    /// <summary>Runs still open an hour after they started died with their process.</summary>
    public Task<int> CloseAbandonedRunsAsync(DateTimeOffset now) => Exec("""
        UPDATE source_runs SET status = 'failed', finished_at = greatest(@now, started_at),
               error_summary = error_summary || '{"reason": "abandoned"}'
        WHERE status IS NULL AND started_at < @cutoff
        """, new { now, cutoff = now.AddHours(-1) });

    public Task UnlinkRecordAsync(long recordId) =>
        Exec("UPDATE source_records SET event_id = NULL WHERE id = @recordId", new { recordId });

    /// <summary><c>never_merge</c> pairs whose two records ended up on the same event: side b, to re-link.</summary>
    public Task<List<OverriddenLink>> OverriddenLinksAsync() => Query<OverriddenLink>("""
        SELECT rb.id AS record_id, sb.key AS source_key, rb.payload::text AS payload, rb.event_id, ra.id AS other_record_id
        FROM dedup_overrides d
        JOIN sources sa ON sa.key = d.source_key_a
        JOIN source_records ra ON ra.source_id = sa.id AND ra.source_event_id = d.source_event_id_a
        JOIN sources sb ON sb.key = d.source_key_b
        JOIN source_records rb ON rb.source_id = sb.id AND rb.source_event_id = d.source_event_id_b
        WHERE d.decision = 'never_merge' AND ra.event_id IS NOT NULL AND ra.event_id = rb.event_id
        """);

    // ---- Venues and neighbourhoods -------------------------------------------------------------

    /// <summary>Same match name (or trigram-similar) within 75 m, else a new venue.</summary>
    public async Task<VenueRef?> ResolveVenueAsync(NormalisedEvent e, DateTimeOffset now)
    {
        if (e.VenueName is not { Length: > 0 } name || e.VenueMatchName is not { Length: > 0 } match) return null;
        var args = new { Lat = e.Latitude, Lng = e.Longitude, match, name, address = e.Address, now };
        var found = await One<VenueRef>($"""
            SELECT id, neighbourhood_id FROM venues
            WHERE ST_DWithin(geom, {Point}, 75) AND (match_name = @match OR similarity(match_name, @match) >= 0.7)
            ORDER BY (match_name = @match) DESC, ST_Distance(geom, {Point})
            LIMIT 1
            """, args);
        if (found is { NeighbourhoodId: null })
        {
            var nid = await Scalar<short?>($"""
                UPDATE venues SET neighbourhood_id = (SELECT n.id FROM neighbourhoods n WHERE ST_Covers(n.geom, venues.geom) ORDER BY n.id LIMIT 1)
                WHERE id = @id RETURNING neighbourhood_id
                """, new { id = found.Id });
            return found with { NeighbourhoodId = nid };
        }
        return found ?? await One<VenueRef>($"""
            INSERT INTO venues (name, address, geom, match_name, neighbourhood_id, created_at, updated_at)
            VALUES (@name, @address, {Point}, @match,
                    (SELECT n.id FROM neighbourhoods n WHERE ST_Covers(n.geom, {Point}) ORDER BY n.id LIMIT 1), @now, @now)
            RETURNING id, neighbourhood_id
            """, args);
    }

    public Task<short?> NeighbourhoodAtAsync(double lat, double lng) => Scalar<short?>(
        $"SELECT n.id FROM neighbourhoods n WHERE ST_Covers(n.geom, {Point}) ORDER BY n.id LIMIT 1", new { Lat = lat, Lng = lng });

    // ---- Dedup ---------------------------------------------------------------------------------

    /// <summary>
    /// Blocking (§4.2): events with an occurrence within ±3 h of an incoming start and at the same
    /// venue or ≤ 150 m away; not archived, not already holding a record from this source, and
    /// not paired with this record in <c>dedup_overrides</c>. One row per event: its closest start.
    /// </summary>
    public Task<List<CandidateRow>> LoadCandidatesAsync(short sourceId, string sourceKey, string sourceEventId,
        long? venueId, double lat, double lng, DateTimeOffset[] starts) => Query<CandidateRow>($"""
        SELECT event_id, venue_id, lat, lng, cand_start, inc_start FROM (
        SELECT DISTINCT ON (e.id) e.id AS event_id, e.venue_id, ST_Y(e.geom::geometry) AS lat, ST_X(e.geom::geometry) AS lng,
               o.starts_at AS cand_start, inc.starts_at AS inc_start, ST_Distance(e.geom, {Point}) AS metres,
               abs(extract(epoch FROM o.starts_at - inc.starts_at)) AS seconds
        FROM unnest(@starts) AS inc(starts_at)
        JOIN event_occurrences o ON o.starts_at BETWEEN inc.starts_at - interval '3 hours' AND inc.starts_at + interval '3 hours'
        JOIN events e ON e.id = o.event_id
        WHERE e.archived_at IS NULL
          AND ((@venueId::bigint IS NOT NULL AND e.venue_id = @venueId) OR ST_DWithin(e.geom, {Point}, 150))
          AND NOT EXISTS (SELECT 1 FROM source_records r WHERE r.event_id = e.id AND r.source_id = @sourceId)
          AND NOT EXISTS (
              SELECT 1 FROM source_records r JOIN sources s ON s.id = r.source_id
              JOIN dedup_overrides d ON d.decision = 'never_merge' AND (
                   (d.source_key_a = @sourceKey AND d.source_event_id_a = @sourceEventId AND d.source_key_b = s.key AND d.source_event_id_b = r.source_event_id)
                OR (d.source_key_b = @sourceKey AND d.source_event_id_b = @sourceEventId AND d.source_key_a = s.key AND d.source_event_id_a = r.source_event_id))
              WHERE r.event_id = e.id)
        ORDER BY e.id, abs(extract(epoch FROM o.starts_at - inc.starts_at))) c
        ORDER BY metres, seconds, event_id
        LIMIT 50
        """, new { sourceId, sourceKey, sourceEventId, venueId, Lat = lat, Lng = lng, starts });

    public Task<List<CandidateRecordRow>> LoadCandidateRecordsAsync(Guid[] eventIds) => Query<CandidateRecordRow>("""
        SELECT id, event_id, source_id, source_event_id, payload::text AS payload
        FROM source_records WHERE event_id = ANY(@eventIds) AND payload IS NOT NULL
        """, new { eventIds });

    public Task LogMergeAsync(Guid eventId, Guid? candidateEventId, long recordId, string decision, decimal score, string features) => Exec("""
        INSERT INTO event_merge_log (event_id, candidate_event_id, source_record_id, decision, score, features)
        VALUES (@eventId, @candidateEventId, @recordId, CAST(@decision AS merge_decision), @score, CAST(@features AS jsonb))
        """, new { eventId, candidateEventId, recordId, decision, score, features });

    // ---- Canonical events ----------------------------------------------------------------------

    public Task<Guid> CreateEventAsync(NormalisedEvent e, DateTimeOffset now) => Scalar<Guid>("""
        INSERT INTO events (title, slug, category, first_seen_at, updated_at)
        VALUES (@Title, @Slug, CAST(@category AS event_category), @now, @now) RETURNING id
        """, new { e.Title, e.Slug, category = Domain.EnumKeys.Key(e.Category), now });

    public Task<List<LinkedRecordRow>> LoadLinkedRecordsAsync(Guid eventId) => Query<LinkedRecordRow>("""
        SELECT r.id, r.source_id, r.source_event_id, r.payload::text AS payload, r.last_seen_at, r.missed_runs,
               s.reliability, s.kind::text AS kind,
               s.images_allowed, s.name AS source_name, s.sync_interval
        FROM source_records r JOIN sources s ON s.id = r.source_id
        WHERE r.event_id = @eventId ORDER BY r.id
        """, new { eventId });

    public Task<bool> HasPossibleDuplicateAsync(Guid eventId) => Scalar<bool>(
        "SELECT EXISTS (SELECT 1 FROM event_merge_log WHERE event_id = @eventId AND decision = 'possible_duplicate')", new { eventId });

    public Task WriteEventAsync(CanonicalRow row) => Exec($"""
        UPDATE events SET
            title = @Title, slug = @Slug, summary = @Summary, summary_provenance = @SummaryProvenance,
            description = @Description, category = CAST(@Category AS event_category), subcategories = @Subcategories,
            kind = CAST(@Kind AS event_kind), venue_id = @VenueId, venue_name = @VenueName, geom = {Point},
            neighbourhood_id = @NeighbourhoodId,
            neighbourhood_name = (SELECT n.name FROM neighbourhoods n WHERE n.id = @NeighbourhoodId),
            price_min = @PriceMin, price_max = @PriceMax, currency = @Currency,
            price_status = CAST(@PriceStatus AS price_status), image = CAST(@Image AS jsonb),
            primary_url = @PrimaryUrl, ticket_url = @TicketUrl, status = CAST(@Status AS event_status),
            attributes = CAST(@Attributes AS jsonb), quality = @Quality, quality_detail = CAST(@QualityDetail AS jsonb),
            uniqueness = @Uniqueness, last_verified_at = @LastVerifiedAt, updated_at = @Now, archived_at = NULL
        WHERE id = @Id
        """, row);

    /// <summary>Upsert on (event_id, starts_at); drop the not-yet-ended ones the sources no longer list.</summary>
    public async Task ReplaceOccurrencesAsync(Guid eventId, IReadOnlyList<Domain.Occurrence> occurrences, DateTimeOffset now)
    {
        var starts = occurrences.Select(o => o.StartsAt).ToArray();
        await Exec("""
            INSERT INTO event_occurrences (event_id, starts_at, ends_at, all_day, hours)
            SELECT @eventId, t.s, t.e, t.a, t.h FROM unnest(@starts, @ends, @allDay, @hours) AS t(s, e, a, h)
            ON CONFLICT (event_id, starts_at) DO UPDATE
                SET ends_at = EXCLUDED.ends_at, all_day = EXCLUDED.all_day, hours = EXCLUDED.hours
            """, new
        {
            eventId,
            starts,
            ends = occurrences.Select(o => o.EndsAt).ToArray(),
            allDay = occurrences.Select(o => o.AllDay).ToArray(),
            hours = occurrences.Select(o => o.Hours).ToArray(),
        });
        await Exec("""
            DELETE FROM event_occurrences
            WHERE event_id = @eventId AND effective_ends_at > @now AND NOT (starts_at = ANY(@starts))
            """, new { eventId, now, starts });
    }

    // ---- Cleanup (EVENT_DATA_MODEL.md §6) ------------------------------------------------------

    /// <summary>
    /// Archives events whose last occurrence ended &gt; 180 days ago, deletes occurrences that
    /// ended &gt; 30 days ago (keeping each event's latest, which the archive rule needs), and trims
    /// payloads of records whose event ended &gt; 30 days ago.
    /// </summary>
    public async Task<(int Archived, int Deleted, int Trimmed)> CleanupAsync(DateTimeOffset now)
    {
        var args = new { now, monthAgo = now.AddDays(-30), halfYearAgo = now.AddDays(-180) };
        var archived = await Exec("""
            UPDATE events e SET archived_at = @now
            WHERE e.archived_at IS NULL
              AND (SELECT max(o.effective_ends_at) FROM event_occurrences o WHERE o.event_id = e.id) < @halfYearAgo
            """, args);
        var deleted = await Exec("""
            DELETE FROM event_occurrences o
            WHERE o.effective_ends_at < @monthAgo
              AND EXISTS (SELECT 1 FROM event_occurrences later
                          WHERE later.event_id = o.event_id AND later.effective_ends_at > o.effective_ends_at)
            """, args);
        var trimmed = await Exec("""
            UPDATE source_records r SET payload = NULL
            WHERE r.payload IS NOT NULL AND r.event_id IS NOT NULL
              AND (SELECT max(o.effective_ends_at) FROM event_occurrences o WHERE o.event_id = r.event_id) < @monthAgo
            """, args);
        return (archived, deleted, trimmed);
    }
}

/// <summary>The parameters of one <c>events</c> row write.</summary>
internal sealed record CanonicalRow(
    Guid Id, string Title, string Slug, string? Summary, string? SummaryProvenance, string? Description,
    string Category, string[] Subcategories, string Kind, long? VenueId, string? VenueName, double Lat, double Lng,
    short? NeighbourhoodId, decimal? PriceMin, decimal? PriceMax, string Currency, string PriceStatus, string? Image,
    string? PrimaryUrl, string? TicketUrl, string Status, string Attributes, decimal Quality, string QualityDetail,
    decimal Uniqueness, DateTimeOffset LastVerifiedAt, DateTimeOffset Now);
