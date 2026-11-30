using System.Diagnostics;
using Afield.Ingest;
using Npgsql;

namespace Afield.Tests;

[Collection("postgres")]
public class MigrationRunnerTests : PostgresTest
{
    [Fact]
    public async Task Fresh_database_gets_every_migration_in_order_with_checksums()
    {
        var files = MigrationRunner.LoadFiles(MigrationsDir);
        var applied = await Runner.ApplyAsync(MigrationsDir, default);

        Assert.Equal(files.Select(f => f.Version), applied.Select(m => m.Version));
        Assert.True(files.Count >= 4);
        var recorded = await Runner.GetAppliedAsync(default);
        Assert.Equal(files.Select(f => (f.Version, f.Name, f.Checksum)), recorded.Select(r => (r.Version, r.Name, r.Checksum)));
    }

    [Fact]
    public async Task Rerun_is_a_no_op()
    {
        await Runner.ApplyAsync(MigrationsDir, default);
        var before = await Runner.GetAppliedAsync(default);

        Assert.Empty(await Runner.ApplyAsync(MigrationsDir, default));
        Assert.Empty(await Runner.GetPendingAsync(MigrationsDir, default));
        Assert.Equal(before, await Runner.GetAppliedAsync(default));
    }

    [Fact]
    public async Task Dry_run_lists_pending_without_applying()
    {
        var (code, stdout, _) = await CliTests.RunAsync(["migrate", "--dry-run"], ConnectionString);

        Assert.Equal(Cli.Ok, code);
        Assert.Contains("0001_extensions", stdout);
        Assert.Contains("0003_roles", stdout);
        Assert.False(await ScalarAsync<bool>("SELECT to_regclass('public.schema_migrations') IS NOT NULL"));
    }

    [Fact]
    public async Task Status_lists_applied_migrations_and_no_sources()
    {
        await Runner.ApplyAsync(MigrationsDir, default);
        var (code, stdout, _) = await CliTests.RunAsync(["status"], ConnectionString);

        Assert.Equal(Cli.Ok, code);
        Assert.Contains("0002  core_schema", stdout);
        Assert.Contains("Sources: none registered.", stdout);
    }

    [Fact]
    public async Task Changed_applied_migration_is_refused_with_exit_1()
    {
        using var dir = new TempMigrations();
        foreach (var file in Directory.GetFiles(MigrationsDir, "*.sql")) File.Copy(file, Path.Combine(dir.Dir, Path.GetFileName(file)));
        Assert.Equal(Cli.Ok, (await CliTests.RunAsync(["migrate", "--migrations", dir.Dir], ConnectionString)).Code);

        await File.AppendAllTextAsync(Path.Combine(dir.Dir, "0002_core_schema.sql"), "-- edited after apply\n");

        Assert.Equal(Cli.Failure, (await CliTests.RunAsync(["migrate", "--migrations", dir.Dir], ConnectionString)).Code);
        Assert.Equal(Cli.Failure, (await CliTests.RunAsync(["migrate", "--dry-run", "--migrations", dir.Dir], ConnectionString)).Code);
        var e = await Assert.ThrowsAsync<MigrationException>(() => Runner.ApplyAsync(dir.Dir, default));
        Assert.Contains("0002_core_schema changed after it was applied", e.Message);
    }

    [Theory]
    [InlineData("CREATE TABLE partial (id int);\nSELECT 1 / 0;\n")] // fails midway through the file
    [InlineData("CREATE TABLE partial (id int);\nALTER TABLE public.schema_migrations ADD CHECK (version <> 2);\n")] // body ok, recording fails
    public async Task Failed_migration_leaves_nothing_behind_and_reports_what_was_applied(string badSql)
    {
        using var dir = new TempMigrations().Add("0001_ok.sql", "CREATE TABLE ok_table (id int);\n").Add("0002_bad.sql", badSql);

        var (code, stdout, _) = await CliTests.RunAsync(["migrate", "--migrations", dir.Dir], ConnectionString);

        Assert.Equal(Cli.Failure, code);
        Assert.Contains("Failed: 0002_bad. Applied in this run before it: 0001_ok", stdout);
        Assert.True(await ScalarAsync<bool>("SELECT to_regclass('ok_table') IS NOT NULL"));
        Assert.False(await ScalarAsync<bool>("SELECT to_regclass('partial') IS NOT NULL"));
        Assert.Equal(new[] { 1 }, await ScalarAsync<int[]>("SELECT array_agg(version ORDER BY version) FROM schema_migrations"));
    }

    [Fact]
    public async Task Applied_migration_missing_from_disk_is_refused()
    {
        using var dir = new TempMigrations().Add("0001_a.sql", "SELECT 1;\n").Add("0002_b.sql", "SELECT 2;\n");
        await Runner.ApplyAsync(dir.Dir, default);
        File.Delete(Path.Combine(dir.Dir, "0002_b.sql"));

        var e = await Assert.ThrowsAsync<MigrationException>(() => Runner.ApplyAsync(dir.Dir, default));
        Assert.Contains("0002_b is missing from disk", e.Message);
    }

    [Fact]
    public async Task Late_migration_below_the_latest_applied_is_refused()
    {
        using var dir = new TempMigrations().Add("0001_a.sql", "SELECT 1;\n").Add("0003_c.sql", "SELECT 3;\n");
        await Runner.ApplyAsync(dir.Dir, default);
        dir.Add("0002_b.sql", "SELECT 2;\n");

        var e = await Assert.ThrowsAsync<MigrationException>(() => Runner.GetPendingAsync(dir.Dir, default));
        Assert.Contains("0002_b is older than the latest applied (0003)", e.Message);
    }

    [Fact]
    public async Task Runner_gives_up_when_another_run_holds_the_lock()
    {
        await using var holder = new NpgsqlConnection(ConnectionString);
        await holder.OpenAsync();
        await using (var cmd = new NpgsqlCommand($"SELECT pg_advisory_lock({MigrationRunner.LockKey})", holder))
            await cmd.ExecuteNonQueryAsync();

        var clock = Stopwatch.StartNew();
        var e = await Assert.ThrowsAsync<MigrationException>(
            () => CreateRunner(new MigrationOptions(LockTimeoutSeconds: 1)).ApplyAsync(MigrationsDir, default));

        Assert.Contains("holds the lock", e.Message);
        Assert.InRange(clock.Elapsed, TimeSpan.FromSeconds(0.9), TimeSpan.FromSeconds(10));
        Assert.False(await ScalarAsync<bool>("SELECT to_regclass('public.schema_migrations') IS NOT NULL"));
    }

    [Fact]
    public async Task No_transaction_marker_allows_create_index_concurrently()
    {
        using var dir = new TempMigrations()
            .Add("0001_t.sql", "CREATE TABLE t (id int);\n")
            .Add("0002_t_idx.sql", $"{MigrationRunner.NoTransactionMarker}\nCREATE INDEX CONCURRENTLY t_idx ON t (id);\n");

        Assert.Equal([1, 2], (await Runner.ApplyAsync(dir.Dir, default)).Select(m => m.Version));
        Assert.True(await ScalarAsync<bool>("SELECT to_regclass('t_idx') IS NOT NULL"));
    }

    [Fact]
    public async Task Preexisting_group_role_with_login_is_made_nologin()
    {
        await ExecAdminAsync("DO $$ BEGIN CREATE ROLE afield_read; EXCEPTION WHEN duplicate_object THEN NULL; END $$; ALTER ROLE afield_read LOGIN");
        await Runner.ApplyAsync(MigrationsDir, default);
        Assert.False(await ScalarAsync<bool>("SELECT rolcanlogin FROM pg_roles WHERE rolname = 'afield_read'"));
    }

    [Fact]
    public async Task Non_superuser_owner_with_createrole_can_apply_every_migration()
    {
        // Mimics Neon: the owner isn't a superuser, extensions already exist, and it holds ADMIN on
        // the group roles (on Neon because it created them; here they may pre-exist, so grant it).
        var owner = DbName + "_owner";
        var password = Guid.NewGuid().ToString("N");
        await ExecAdminAsync($"CREATE ROLE {owner} LOGIN CREATEROLE PASSWORD '{password}'");
        try
        {
            await ExecAdminAsync($"""
                ALTER DATABASE {DbName} OWNER TO {owner};
                DO $$ BEGIN CREATE ROLE afield_read NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
                DO $$ BEGIN CREATE ROLE afield_write NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
                GRANT afield_read, afield_write TO {owner} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
                """);
            await ExecAsync("CREATE EXTENSION postgis; CREATE EXTENSION pg_trgm;");
            var asOwner = new NpgsqlConnectionStringBuilder(ConnectionString) { Username = owner, Password = password }.ConnectionString;

            Assert.Equal(MigrationRunner.LoadFiles(MigrationsDir).Count, (await CreateRunner(connectionString: asOwner).ApplyAsync(MigrationsDir, default)).Count);
            Assert.True(await ScalarAsync<bool>("SELECT has_table_privilege('afield_write', 'events', 'INSERT')"));
        }
        finally
        {
            // PG16+ records 0003's GRANT afield_read TO afield_write with the owner as grantor.
            await ExecAdminAsync($"DROP DATABASE IF EXISTS {DbName} WITH (FORCE)");
            await ExecAdminAsync($"REVOKE afield_read FROM afield_write GRANTED BY {owner}");
            await ExecAdminAsync($"DROP ROLE IF EXISTS {owner}");
        }
    }
}
