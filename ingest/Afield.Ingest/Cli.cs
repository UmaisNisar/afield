using System.Globalization;
using Afield.Domain;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest;

internal sealed record CliCommand(string Name, bool DryRun = false, string? MigrationsDir = null);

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
          status                                     List applied migrations and registered sources
          ingest --all                               Run the pipeline over every registered source

        Connection: AFIELD_DB_URL (Postgres URI or keyword form), or user-secrets for local use.
        Timeouts (seconds): AFIELD_MIGRATE_TIMEOUT_SECONDS (300), AFIELD_MIGRATE_LOCK_TIMEOUT_SECONDS (60).
        Exit codes: 0 ok, 1 failure, 2 bad arguments.
        """;

    public static CliCommand Parse(string[] args)
    {
        if (args.Length == 0) throw new UsageException("No command given.");
        var command = args[0];
        if (command is "-h" or "--help" or "help") return new CliCommand("help");
        if (command is not ("migrate" or "status" or "ingest")) throw new UsageException($"Unknown command '{command}'.");

        bool dryRun = false, all = false;
        string? migrationsDir = null;
        for (var i = 1; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--dry-run" when command == "migrate": dryRun = true; break;
                case "--migrations" when command == "migrate":
                    migrationsDir = i + 1 < args.Length ? args[++i] : throw new UsageException("--migrations needs a directory.");
                    break;
                case "--all" when command == "ingest": all = true; break;
                default: throw new UsageException($"Unknown option '{args[i]}' for '{command}'.");
            }
        }
        if (command == "ingest" && !all) throw new UsageException("ingest needs --all (single-source runs come later).");
        return new CliCommand(command, dryRun, migrationsDir);
    }

    public static async Task<int> RunAsync(
        string[] args, Func<string, string?> config, IReadOnlyList<IEventSource> sources,
        ILoggerFactory loggers, TextWriter stdout, TextWriter stderr, CancellationToken ct)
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
                    return Ok;
                }

                default: // ingest --all
                    return await new IngestPipeline(sources, log, new SystemClock()).RunAllAsync(ct) ? Ok : Failure;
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

    private static int Seconds(Func<string, string?> config, string name, int fallback) =>
        config(name) is not { Length: > 0 } raw ? fallback
        : int.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var seconds) && seconds > 0 ? seconds
        : throw new InvalidOperationException($"{name} must be a positive whole number of seconds.");
}
