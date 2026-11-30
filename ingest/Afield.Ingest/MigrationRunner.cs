// Migration runner for db/migrations/NNNN_name.sql (see db/migrations/README.md).
// - Files apply in version order. Each runs in its own transaction together with its
//   schema_migrations row, so a file is either fully applied and recorded, or neither.
// - Opt-out: a file whose first line is exactly `-- afield:no-transaction` runs without an explicit
//   transaction (for CREATE INDEX CONCURRENTLY). Postgres still runs a multi-statement command as
//   one implicit transaction, so such a file must hold ONE statement. It's recorded after it succeeds.
// - Checksums are SHA-256 of the text after stripping a UTF-8 BOM and turning CRLF into LF, so
//   Windows and Linux checkouts agree. A changed applied file, an applied file missing from disk,
//   or a new file numbered below the latest applied one: each is refused.
// - A session-level advisory lock serialises runners. It needs a DIRECT connection: Neon's
//   -pooler host (PgBouncer, transaction mode) would drop it, so that host is refused.
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace Afield.Ingest;

internal sealed record MigrationFile(int Version, string Name, string Checksum, string Sql, bool InTransaction)
{
    public string Id => $"{Version:D4}_{Name}";
}

internal sealed record AppliedMigration(int Version, string Name, string Checksum, DateTimeOffset AppliedAt);

/// <param name="CommandTimeoutSeconds">Per statement (AFIELD_MIGRATE_TIMEOUT_SECONDS).</param>
/// <param name="LockTimeoutSeconds">Wait for another runner's lock (AFIELD_MIGRATE_LOCK_TIMEOUT_SECONDS).</param>
internal sealed record MigrationOptions(int CommandTimeoutSeconds = 300, int LockTimeoutSeconds = 60);

internal class MigrationException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>A migration failed; carries what this run applied before it.</summary>
internal sealed class MigrationApplyException(MigrationFile failed, IReadOnlyList<MigrationFile> appliedThisRun, Exception inner)
    : MigrationException($"Migration {failed.Id} failed: {inner.Message}", inner)
{
    public MigrationFile Failed { get; } = failed;
    public IReadOnlyList<MigrationFile> AppliedThisRun { get; } = appliedThisRun;
}

internal sealed partial class MigrationRunner(string connectionString, ILogger log, MigrationOptions? options = null)
{
    internal const long LockKey = 0x_AF1E_1D_0001; // any constant shared by every runner
    internal const string NoTransactionMarker = "-- afield:no-transaction";
    private readonly MigrationOptions _options = options ?? new();

    private const string CreateTableSql = """
        CREATE TABLE IF NOT EXISTS public.schema_migrations (
            version    integer PRIMARY KEY,
            name       text        NOT NULL,
            checksum   text        NOT NULL,
            applied_at timestamptz NOT NULL DEFAULT now())
        """;

    [GeneratedRegex(@"^(\d{4})_([a-z0-9_]+)\.sql$")]
    private static partial Regex FileNamePattern();

    public static string FindMigrationsDir(string? explicitDir)
    {
        if (explicitDir is not null)
            return Directory.Exists(explicitDir) ? Path.GetFullPath(explicitDir)
                : throw new MigrationException($"Migrations directory not found: {explicitDir}");

        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, "db", "migrations");
            if (Directory.Exists(candidate)) return candidate;
        }
        throw new MigrationException("Could not find db/migrations above the executable. Pass --migrations <dir>.");
    }

    public static IReadOnlyList<MigrationFile> LoadFiles(string dir)
    {
        var files = new List<MigrationFile>();
        foreach (var path in Directory.EnumerateFiles(dir, "*.sql"))
        {
            var match = FileNamePattern().Match(Path.GetFileName(path));
            if (!match.Success)
                throw new MigrationException($"Migration file names look like 0001_name.sql: {Path.GetFileName(path)}");

            var sql = Encoding.UTF8.GetString(File.ReadAllBytes(path)).TrimStart('﻿').Replace("\r\n", "\n");
            files.Add(new MigrationFile(
                int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture),
                match.Groups[2].Value,
                Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(sql))),
                sql,
                InTransaction: sql.Split('\n', 2)[0].TrimEnd() != NoTransactionMarker));
        }

        if (files.GroupBy(f => f.Version).FirstOrDefault(g => g.Count() > 1) is { } dup)
            throw new MigrationException($"Two migrations share version {dup.Key:D4}.");
        return [.. files.OrderBy(f => f.Version)];
    }

    public async Task<IReadOnlyList<AppliedMigration>> GetAppliedAsync(CancellationToken ct)
    {
        await using var conn = await OpenAsync(ct);
        return await ReadAppliedAsync(conn, ct);
    }

    /// <summary>Lists what <see cref="ApplyAsync"/> would apply, without changing anything.</summary>
    public async Task<IReadOnlyList<MigrationFile>> GetPendingAsync(string dir, CancellationToken ct)
    {
        var files = LoadFiles(dir);
        await using var conn = await OpenAsync(ct);
        return Pending(files, await ReadAppliedAsync(conn, ct));
    }

    public async Task<IReadOnlyList<MigrationFile>> ApplyAsync(string dir, CancellationToken ct)
    {
        if (new NpgsqlConnectionStringBuilder(connectionString).Host?.Contains("-pooler", StringComparison.OrdinalIgnoreCase) == true)
            throw new MigrationException(
                "Migrations need a direct connection, not Neon's -pooler host: the advisory lock is session-level. Use the host without -pooler.");

        var files = LoadFiles(dir);
        // Unpooled, so closing the connection ends the session and releases the lock.
        await using var conn = await OpenAsync(ct);
        await AcquireLockAsync(conn, ct);
        await ExecAsync(conn, null, CreateTableSql, ct);

        var applied = new List<MigrationFile>();
        foreach (var migration in Pending(files, await ReadAppliedAsync(conn, ct)))
        {
            log.LogInformation("Applying migration {Migration}", migration.Id);
            try
            {
                await using var tx = migration.InTransaction ? await conn.BeginTransactionAsync(ct) : null;
                await ExecAsync(conn, tx, migration.Sql, ct);
                await using (var record = new NpgsqlCommand(
                    "INSERT INTO public.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", conn, tx))
                {
                    record.Parameters.Add(new() { Value = migration.Version });
                    record.Parameters.Add(new() { Value = migration.Name });
                    record.Parameters.Add(new() { Value = migration.Checksum });
                    await record.ExecuteNonQueryAsync(ct);
                }
                if (tx is not null) await tx.CommitAsync(ct);
            }
            catch (NpgsqlException e)
            {
                throw new MigrationApplyException(migration, applied, e);
            }
            applied.Add(migration);
        }
        log.LogInformation("Applied {Count} migration(s)", applied.Count);
        return applied;
    }

    private async Task AcquireLockAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        // lock_timeout bounds only this wait; it's reset so migrations themselves aren't limited by it.
        await ExecAsync(conn, null, $"SET lock_timeout = '{_options.LockTimeoutSeconds}s'", ct);
        try
        {
            await ExecAsync(conn, null, $"SELECT pg_advisory_lock({LockKey})", ct);
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.LockNotAvailable)
        {
            throw new MigrationException($"Another migration run holds the lock; gave up after {_options.LockTimeoutSeconds}s.", e);
        }
        await ExecAsync(conn, null, "RESET lock_timeout", ct);
    }

    private static List<MigrationFile> Pending(IReadOnlyList<MigrationFile> files, IReadOnlyList<AppliedMigration> applied)
    {
        var onDisk = files.ToDictionary(f => f.Version);
        foreach (var a in applied)
        {
            if (!onDisk.TryGetValue(a.Version, out var file))
                throw new MigrationException($"Applied migration {a.Version:D4}_{a.Name} is missing from disk.");
            if (file.Checksum != a.Checksum)
                throw new MigrationException(
                    $"Migration {file.Id} changed after it was applied (checksum {a.Checksum[..12]} is now {file.Checksum[..12]}). " +
                    "Add a new migration instead of editing an applied one.");
        }

        var latest = applied.Count == 0 ? 0 : applied.Max(a => a.Version);
        var pending = files.Where(f => applied.All(a => a.Version != f.Version)).ToList();
        if (pending.FirstOrDefault(f => f.Version < latest) is { } late)
            throw new MigrationException($"Migration {late.Id} is older than the latest applied ({latest:D4}). Renumber it.");
        return pending;
    }

    private static async Task<IReadOnlyList<AppliedMigration>> ReadAppliedAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        await using (var exists = new NpgsqlCommand("SELECT to_regclass('public.schema_migrations') IS NOT NULL", conn))
            if (!(bool)(await exists.ExecuteScalarAsync(ct))!) return [];

        var applied = new List<AppliedMigration>();
        await using var cmd = new NpgsqlCommand(
            "SELECT version, name, checksum, applied_at FROM public.schema_migrations ORDER BY version", conn);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            applied.Add(new AppliedMigration(reader.GetInt32(0), reader.GetString(1), reader.GetString(2),
                reader.GetFieldValue<DateTimeOffset>(3)));
        return applied;
    }

    private static async Task ExecAsync(NpgsqlConnection conn, NpgsqlTransaction? tx, string sql, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(sql, conn, tx);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken ct)
    {
        var conn = new NpgsqlConnection(new NpgsqlConnectionStringBuilder(connectionString)
        {
            Pooling = false,
            CommandTimeout = _options.CommandTimeoutSeconds,
        }.ConnectionString);
        await conn.OpenAsync(ct);
        return conn;
    }
}
