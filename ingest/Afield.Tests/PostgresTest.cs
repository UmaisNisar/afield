using Afield.Ingest;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;

namespace Afield.Tests;

/// <summary>Integration tests share one collection: roles are server-wide, so runs must not overlap.</summary>
[CollectionDefinition("postgres")]
public sealed class PostgresCollection;

/// <summary>
/// Gives each test a throwaway database <c>afield_test_&lt;random&gt;</c> on the server in
/// AFIELD_TEST_DB_ADMIN_URL (default: the local server on 54320), dropped afterwards.
/// An unreachable server FAILS the test; it never skips.
/// </summary>
public abstract class PostgresTest : IAsyncLifetime
{
    public const string AdminUrlVariable = "AFIELD_TEST_DB_ADMIN_URL";
    private const string DefaultAdminUrl = "Host=localhost;Port=54320;Username=afield;Password=afield_dev;Database=postgres";

    private string _adminConnection = "";
    protected string DbName { get; } = "afield_test_" + Guid.NewGuid().ToString("N")[..12];
    protected string ConnectionString { get; private set; } = "";
    protected static string MigrationsDir => MigrationRunner.FindMigrationsDir(null);
    internal MigrationRunner Runner => CreateRunner();
    internal MigrationRunner CreateRunner(MigrationOptions? options = null, string? connectionString = null) =>
        new(connectionString ?? ConnectionString, NullLogger.Instance, options);

    /// <summary>Per-test setup after the database exists, e.g. applying migrations.</summary>
    protected virtual Task SetUpAsync() => Task.CompletedTask;

    public async Task InitializeAsync()
    {
        var raw = Environment.GetEnvironmentVariable(AdminUrlVariable) is { Length: > 0 } v ? v : DefaultAdminUrl;
        _adminConnection = new NpgsqlConnectionStringBuilder(ConnectionStrings.ToNpgsql(raw)) { Pooling = false, Timeout = 5 }.ConnectionString;
        try
        {
            await ExecAsync(_adminConnection, $"CREATE DATABASE {DbName}");
        }
        catch (Exception e) when (e is NpgsqlException or TimeoutException)
        {
            throw new InvalidOperationException(
                $"Integration tests need a reachable Postgres 18 + PostGIS server ({AdminUrlVariable}, default localhost:54320, " +
                $"e.g. `docker compose up -d db`). Could not create a test database: {e.Message}", e);
        }
        ConnectionString = new NpgsqlConnectionStringBuilder(_adminConnection) { Database = DbName }.ConnectionString;

        // xUnit skips DisposeAsync when InitializeAsync throws, so drop the database here.
        try { await SetUpAsync(); }
        catch { await DisposeAsync(); throw; }
    }

    public async Task DisposeAsync()
    {
        if (ConnectionString.Length > 0) await ExecAdminAsync($"DROP DATABASE IF EXISTS {DbName} WITH (FORCE)");
    }

    protected Task ExecAdminAsync(string sql) => ExecAsync(_adminConnection, sql);

    protected Task ExecAsync(string sql) => ExecAsync(ConnectionString, sql);

    protected async Task<T> ScalarAsync<T>(string sql)
    {
        await using var conn = new NpgsqlConnection(ConnectionString);
        await conn.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, conn);
        return (T)(await cmd.ExecuteScalarAsync())!;
    }

    private static async Task ExecAsync(string connectionString, string sql)
    {
        await using var conn = new NpgsqlConnection(connectionString);
        await conn.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, conn);
        await cmd.ExecuteNonQueryAsync();
    }
}

/// <summary>A temp folder of migration files, deleted on dispose.</summary>
internal sealed class TempMigrations : IDisposable
{
    public string Dir { get; } = Directory.CreateTempSubdirectory("afield-migrations-").FullName;

    public TempMigrations Add(string fileName, string sql)
    {
        File.WriteAllText(Path.Combine(Dir, fileName), sql);
        return this;
    }

    public void Dispose() => Directory.Delete(Dir, recursive: true);
}
