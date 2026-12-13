using System.Globalization;
using Afield.Domain;
using Afield.Ingest.Enrichment;
using Afield.Ingest.Http;
using Afield.Ingest.Pipeline;
using Afield.Ingest.Reference;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest;

/// <param name="SourceKey">For <c>ingest --source</c>; null with <c>ingest --all</c>.</param>
/// <param name="Reference">For <c>reference</c>: which data set (<c>neighbourhoods</c>, <c>parking</c>, <c>transit</c>).</param>
/// <param name="Subcommand">For <c>enrich</c>: null (a run), <c>sample</c> or <c>adjacency</c>.</param>
/// <param name="SampleSize">For <c>enrich sample --n</c>.</param>
/// <param name="OutFile">For <c>enrich sample|adjacency --out</c>.</param>
internal sealed record CliCommand(
    string Name, bool DryRun = false, string? MigrationsDir = null, string? SourceKey = null, bool Force = false, string? Reference = null,
    string? Subcommand = null, int SampleSize = 100, string? OutFile = null, bool ReapplyOnly = false, bool RetryRejected = false);

internal sealed class UsageException(string message) : Exception(message);

internal static class Cli
{
    public const int Ok = 0, Failure = 1, BadArgs = 2;
    public const string DbUrlVariable = "AFIELD_DB_URL";
    public const string TimeoutVariable = "AFIELD_MIGRATE_TIMEOUT_SECONDS";
    public const string LockTimeoutVariable = "AFIELD_MIGRATE_LOCK_TIMEOUT_SECONDS";

    public const string Usage = """
        Usage: Afield.Ingest <command> [options]

          migrate [--dry-run] [--migrations <dir>]   Apply (or list) pending db/migrations
          status                                     Applied migrations, registered sources, last run per source
          ingest --all [--force]                     Run every registered, enabled source that is due
          ingest --source <key> [--force]            Run one source (--force ignores sync_interval)
          reference neighbourhoods                   Load the City's 158 neighbourhoods (ingest does this when empty)
          reference parking                          Check Green P lots x parking occupancy now; load if the file changed
          reference transit                          Check the TTC GTFS now; load subway/LRT/streetcar stops if it changed
          health                                     Exit 1 if an enabled source has no ok run within 2x its interval
          enrich [--dry-run] [--retry-rejected]      AI labels for new or changed live events (--dry-run: counts and
                                                     estimated tokens; sends and writes nothing; --retry-rejected:
                                                     also send events parked after 2 rejected answers)
          enrich --reapply-only                      Put cached labels back after an ingest rebuild; no key, no request
          enrich sample [--n 100] --out <file>       Stratified sample of AI-labelled events, as JSON for a human review
          enrich adjacency --out <file>              Ask the model for topic/family adjacency edges; review file only

        Connection: AFIELD_DB_URL (Postgres URI or keyword form), or user-secrets for local use.
        Ticketmaster runs only when TICKETMASTER_API_KEY is set.
        enrich: the key comes from the environment variable GEMINI_API_KEY only. Settings (environment or
        user-secrets): AI_MODEL (allowlisted, no preview), AI_MAX_REQUESTS_PER_RUN (15), AI_MAX_REQUESTS_PER_DAY (60),
        AI_BATCH_SIZE (25-40, default 30), AI_SUMMARIES_ENABLED (false), AI_PRICE_IN_PER_MTOK / AI_PRICE_OUT_PER_MTOK
        (list prices for the cost log), AI_FREE_TIER (true). A 429 stops the run; it exits 0 unless the run failed.
        ingest --all also checks parking and transit after the sources, when unchecked for 24 h or never loaded
        (--force: now). A reference failure is reported but does not change the exit code.
        Timeouts (seconds): AFIELD_MIGRATE_TIMEOUT_SECONDS (300), AFIELD_MIGRATE_LOCK_TIMEOUT_SECONDS (60).
        Exit codes: 0 ok, 1 failure, 2 bad arguments.
        """;

    public static CliCommand Parse(string[] args)
    {
        if (args.Length == 0) throw new UsageException("No command given.");
        var command = args[0];
        if (command is "-h" or "--help" or "help") return new CliCommand("help");
        if (command is not ("migrate" or "status" or "ingest" or "reference" or "health" or "enrich"))
            throw new UsageException($"Unknown command '{command}'.");

        bool dryRun = false, all = false, force = false, reapplyOnly = false, retryRejected = false;
        string? migrationsDir = null, sourceKey = null, reference = null, sub = null, outFile = null;
        var sampleSize = 100;
        for (var i = 1; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--dry-run" when command == "migrate" || (command == "enrich" && sub is null): dryRun = true; break;
                case "sample" or "adjacency" when command == "enrich" && i == 1: sub = args[i]; break;
                case "--reapply-only" when command == "enrich" && sub is null: reapplyOnly = true; break;
                case "--retry-rejected" when command == "enrich" && sub is null: retryRejected = true; break;
                case "--n" when sub == "sample":
                    sampleSize = i + 1 < args.Length && int.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out var n) && n is > 0 and <= 1000
                        ? n : throw new UsageException("--n needs a whole number from 1 to 1000.");
                    break;
                case "--out" when sub is not null:
                    outFile = i + 1 < args.Length ? args[++i] : throw new UsageException("--out needs a file path.");
                    break;
                case "--migrations" when command == "migrate":
                    migrationsDir = i + 1 < args.Length ? args[++i] : throw new UsageException("--migrations needs a directory.");
                    break;
                case "--all" when command == "ingest": all = true; break;
                case "--force" when command == "ingest": force = true; break;
                case "--source" when command == "ingest":
                    sourceKey = i + 1 < args.Length ? args[++i] : throw new UsageException("--source needs a source key.");
                    break;
                case "neighbourhoods" or "parking" or "transit" when command == "reference" && reference is null: reference = args[i]; break;
                default: throw new UsageException($"Unknown option '{args[i]}' for '{command}'.");
            }
        }
        if (command == "ingest" && all == (sourceKey is not null)) throw new UsageException("ingest needs exactly one of --all or --source <key>.");
        if (command == "reference" && reference is null) throw new UsageException("reference needs a data set: neighbourhoods, parking or transit.");
        if (sub is not null && outFile is null) throw new UsageException($"enrich {sub} needs --out <file>.");
        if (reapplyOnly && (dryRun || retryRejected)) throw new UsageException("--reapply-only can't be combined with --dry-run or --retry-rejected.");
        return new CliCommand(command, dryRun, migrationsDir, sourceKey, force, reference, sub, sampleSize, outFile, reapplyOnly, retryRejected);
    }

    /// <summary>
    /// How long <c>ingest</c> may run before reference checks stop: the 20 min the workflow gives
    /// ingestion (its 30 min job timeout less 7 for Enrich and headroom for Health) minus about 3 min for setup and build.
    /// </summary>
    public static readonly TimeSpan RunBudget = TimeSpan.FromMinutes(17);

    /// <param name="http">The shared HTTP layer; null builds the real one (tests pass a fake).</param>
    /// <param name="clock">Null = the system clock.</param>
    /// <param name="runBudget">Null = <see cref="RunBudget"/>.</param>
    /// <param name="environment">Reads <see cref="AiOptions.ApiKeyVariable"/>; null = the process environment (never user-secrets).</param>
    /// <param name="aiModel">For tests: builds the model for a request cap instead of the real Gemini client.</param>
    public static async Task<int> RunAsync(
        string[] args, Func<string, string?> config, IReadOnlyList<IEventSource> sources,
        ILoggerFactory loggers, TextWriter stdout, TextWriter stderr, CancellationToken ct,
        ISourceHttpFactory? http = null, IClock? clock = null, TimeSpan? runBudget = null,
        Func<string, string?>? environment = null, Func<int, IAiModel>? aiModel = null)
    {
        CliCommand cmd;
        try { cmd = Parse(args); }
        catch (UsageException e)
        {
            await stderr.WriteLineAsync($"{e.Message}\n\n{Usage}");
            return BadArgs;
        }

        var log = loggers.CreateLogger("Afield.Ingest");
        using var scope = log.BeginScope("{command}", cmd.Name);
        try
        {
            switch (cmd.Name)
            {
                case "help":
                    await stdout.WriteLineAsync(Usage);
                    return Ok;

                case "migrate":
                {
                    var runner = new MigrationRunner(ConnectionStrings.ToNpgsql(config(DbUrlVariable)), log, new MigrationOptions(
                        Seconds(config, TimeoutVariable, 300), Seconds(config, LockTimeoutVariable, 60)));
                    var dir = MigrationRunner.FindMigrationsDir(cmd.MigrationsDir);
                    var list = cmd.DryRun ? await runner.GetPendingAsync(dir, ct) : await runner.ApplyAsync(dir, ct);
                    var verb = cmd.DryRun ? "Pending" : "Applied";
                    await stdout.WriteLineAsync(list.Count == 0 ? "Nothing pending." : $"{verb}: {list.Count}");
                    foreach (var m in list) await stdout.WriteLineAsync($"  {m.Id}");
                    return Ok;
                }

                case "status":
                {
                    var runner = new MigrationRunner(ConnectionStrings.ToNpgsql(config(DbUrlVariable)), log);
                    var applied = await runner.GetAppliedAsync(ct);
                    await stdout.WriteLineAsync(applied.Count == 0 ? "No migrations applied." : "Applied migrations:");
                    foreach (var m in applied)
                        await stdout.WriteLineAsync($"  {m.Version:D4}  {m.Name,-24} {m.AppliedAt.UtcDateTime:yyyy-MM-dd HH:mm:ss}Z");
                    await stdout.WriteLineAsync(sources.Count == 0
                        ? "Sources: none registered."
                        : $"Sources: {string.Join(", ", sources.Select(s => s.Key))}");
                    if (applied.Any(m => m.Version >= 4)) await WriteLastRunsAsync(config, stdout, ct);
                    return Ok;
                }

                case "health":
                    return await Health.CheckAsync(ConnectionStrings.ToNpgsql(config(DbUrlVariable)), sources,
                        clock ?? new SystemClock(), stdout, ct) ? Ok : Failure;

                case "enrich":
                {
                    var connection = ConnectionStrings.ToNpgsql(config(DbUrlVariable));
                    var systemClock = clock ?? new SystemClock();
                    if (cmd.Subcommand == "sample")
                    {
                        await EnrichTools.SampleAsync(connection, cmd.SampleSize, cmd.OutFile!, systemClock, stdout, ct);
                        return Ok;
                    }
                    // A bad AI_* setting falls back to defaults so cached labels can still be re-applied;
                    // a run then logs it as failed and sends nothing. The other modes refuse it.
                    var (options, configError) = AiOptions.Parse(config);
                    var enricher = new Enricher(connection, options, log, systemClock, stdout);
                    if (cmd.ReapplyOnly)
                    {
                        if (configError is not null) await stderr.WriteLineAsync(configError);
                        return await enricher.ReapplyOnlyAsync(ct, clearSummaries: configError is null) == 0 ? Ok : Failure;
                    }
                    if (configError is not null && (cmd.DryRun || cmd.Subcommand == "adjacency")) throw new InvalidOperationException(configError);
                    var key = (environment ?? Environment.GetEnvironmentVariable)(AiOptions.ApiKeyVariable);
                    GeminiClient? owned = null;
                    var create = configError is not null ? null : aiModel ?? (string.IsNullOrWhiteSpace(key) ? null
                        : cap => owned = new GeminiClient(key, options with { MaxRequestsPerRun = cap }, log));
                    try
                    {
                        if (cmd.Subcommand == "adjacency")
                            return await EnrichTools.AdjacencyAsync(connection, options, create, cmd.OutFile!, systemClock, log, stdout, ct) == "failed" ? Failure : Ok;
                        if (!cmd.DryRun) return await enricher.RunAsync(create, ct, configError, cmd.RetryRejected) == "failed" ? Failure : Ok;
                        await enricher.DryRunAsync(ct, cmd.RetryRejected);
                        return Ok;
                    }
                    finally { owned?.Dispose(); }
                }

                case "reference":
                {
                    var connection = ConnectionStrings.ToNpgsql(config(DbUrlVariable));
                    using var owned = http is null ? new SharedHttp(log) : null;
                    if (cmd.Reference == "neighbourhoods")
                    {
                        await new NeighbourhoodsLoader(connection, http ?? owned!, log).LoadAsync(ct);
                        return Ok;
                    }
                    var loaders = ReferenceLoaders(connection, http ?? owned!, clock ?? new SystemClock(), log).Where(l => l.Key.StartsWith(cmd.Reference!, StringComparison.Ordinal));
                    return await new ReferenceRefresh(connection, clock ?? new SystemClock(), log, stdout).RunAsync(loaders, force: true, ct) ? Ok : Failure;
                }

                default: // ingest
                {
                    if (cmd.SourceKey is { } key && sources.All(s => s.Key != key))
                    {
                        await stderr.WriteLineAsync($"Unknown or unregistered source '{key}'. Registered: {string.Join(", ", sources.Select(s => s.Key))}");
                        return BadArgs;
                    }
                    if (sources.Count == 0)
                    {
                        log.LogInformation("No sources registered; nothing to ingest");
                        return Ok;
                    }

                    var started = System.Diagnostics.Stopwatch.StartNew();
                    var connection = ConnectionStrings.ToNpgsql(config(DbUrlVariable));
                    using var owned = http is null ? new SharedHttp(log) : null;
                    var layer = http ?? owned!;
                    var ok = true;
                    if (await NeighbourhoodsLoader.IsEmptyAsync(connection, ct))
                    {
                        try { await new NeighbourhoodsLoader(connection, layer, log).LoadAsync(ct); }
                        catch (Exception e) when (e is not OperationCanceledException)
                        {
                            ok = false; // events still ingest, just without a neighbourhood
                            log.LogError(e, "Neighbourhoods load failed: {Reason}", e.Message);
                        }
                    }
                    ok &= await new IngestPipeline(connection, sources, layer, log, clock ?? new SystemClock())
                        .RunAsync(cmd.SourceKey, cmd.Force, ct);

                    // Reference data after the events, when due, cancelled when the run's time is up.
                    // Failures (a cancellation included) are reported and never change the exit code.
                    if (cmd.SourceKey is null)
                    {
                        using var deadline = new CancellationTokenSource();
                        var left = (runBudget ?? RunBudget) - started.Elapsed;
                        if (left > TimeSpan.Zero) deadline.CancelAfter(left);
                        else deadline.Cancel();
                        await new ReferenceRefresh(connection, clock ?? new SystemClock(), log, stdout)
                            .RunAsync(ReferenceLoaders(connection, layer, clock ?? new SystemClock(), log), cmd.Force, ct, deadline.Token);
                    }
                    return ok ? Ok : Failure;
                }
            }
        }
        catch (MigrationApplyException e)
        {
            var before = e.AppliedThisRun.Count == 0 ? "none" : string.Join(", ", e.AppliedThisRun.Select(m => m.Id));
            log.LogError(e, "Migration {Migration} failed; applied earlier in this run: {AppliedThisRun}", e.Failed.Id, before);
            await stdout.WriteLineAsync($"Failed: {e.Failed.Id}. Applied in this run before it: {before}");
            return Failure;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            log.LogWarning("Cancelled");
            return Failure;
        }
        catch (Exception e)
        {
            log.LogError(e, "Command {Command} failed: {Reason}", cmd.Name, e.Message);
            return Failure;
        }
    }

    private static IReferenceLoader[] ReferenceLoaders(string connection, ISourceHttpFactory http, IClock clock, ILogger log) =>
        [new ParkingLoader(connection, http, clock, log), new TransitLoader(connection, http, clock, log)];

    private static async Task WriteLastRunsAsync(Func<string, string?> config, TextWriter stdout, CancellationToken ct)
    {
        await using var conn = await Db.OpenAsync(ConnectionStrings.ToNpgsql(config(DbUrlVariable)), ct);
        var runs = await new IngestStore(conn, ct).LastRunsAsync();
        await stdout.WriteLineAsync(runs.Count == 0 ? "Last runs: none." : "Last runs:");
        foreach (var r in runs)
            await stdout.WriteLineAsync(
                $"  {r.Key,-26} {Times.Utc(r.StartedAt):yyyy-MM-dd HH:mm:ss}Z  {r.Status ?? "running",-8} " +
                $"fetched {r.Fetched}, created {r.Created}, updated {r.Updated}, unchanged {r.Unchanged}, rejected {r.Rejected}");
    }

    private static int Seconds(Func<string, string?> config, string name, int fallback) =>
        config(name) is not { Length: > 0 } raw ? fallback
        : int.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var seconds) && seconds > 0 ? seconds
        : throw new InvalidOperationException($"{name} must be a positive whole number of seconds.");
}
