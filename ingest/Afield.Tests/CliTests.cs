using System.Runtime.CompilerServices;
using Afield.Domain;
using Afield.Ingest;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;

namespace Afield.Tests;

public class CliTests
{
    internal static async Task<(int Code, string Out, string Err)> RunAsync(
        string[] args, string? dbUrl = null, IReadOnlyList<IEventSource>? sources = null, Dictionary<string, string>? env = null)
    {
        var (stdout, stderr) = (new StringWriter(), new StringWriter());
        string? Config(string key) => key == Cli.DbUrlVariable ? dbUrl : env?.GetValueOrDefault(key);
        var code = await Cli.RunAsync(args, Config, sources ?? [], NullLoggerFactory.Instance, stdout, stderr, CancellationToken.None);
        return (code, stdout.ToString(), stderr.ToString());
    }

    [Fact]
    public void Parses_each_command()
    {
        Assert.Equal(new CliCommand("migrate"), Cli.Parse(["migrate"]));
        Assert.Equal(new CliCommand("migrate", true, "x"), Cli.Parse(["migrate", "--dry-run", "--migrations", "x"]));
        Assert.Equal(new CliCommand("status"), Cli.Parse(["status"]));
        Assert.Equal(new CliCommand("ingest"), Cli.Parse(["ingest", "--all"]));
        Assert.Equal(new CliCommand("ingest", Force: true), Cli.Parse(["ingest", "--all", "--force"]));
        Assert.Equal(new CliCommand("ingest", SourceKey: "tpl-events", Force: true), Cli.Parse(["ingest", "--source", "tpl-events", "--force"]));
        Assert.Equal(new CliCommand("reference", Reference: "neighbourhoods"), Cli.Parse(["reference", "neighbourhoods"]));
        Assert.Equal(new CliCommand("reference", Reference: "parking"), Cli.Parse(["reference", "parking"]));
        Assert.Equal(new CliCommand("reference", Reference: "transit"), Cli.Parse(["reference", "transit"]));
        Assert.Equal(new CliCommand("health"), Cli.Parse(["health"]));
        Assert.Equal(new CliCommand("enrich"), Cli.Parse(["enrich"]));
        Assert.Equal(new CliCommand("enrich", DryRun: true), Cli.Parse(["enrich", "--dry-run"]));
        Assert.Equal(new CliCommand("enrich", ReapplyOnly: true), Cli.Parse(["enrich", "--reapply-only"]));
        Assert.Equal(new CliCommand("enrich", RetryRejected: true), Cli.Parse(["enrich", "--retry-rejected"]));
        Assert.Equal(new CliCommand("enrich", Subcommand: "sample", SampleSize: 40, OutFile: "s.json"), Cli.Parse(["enrich", "sample", "--n", "40", "--out", "s.json"]));
        Assert.Equal(new CliCommand("enrich", Subcommand: "sample", OutFile: "s.json"), Cli.Parse(["enrich", "sample", "--out", "s.json"]));
        Assert.Equal(new CliCommand("enrich", Subcommand: "adjacency", OutFile: "a.json"), Cli.Parse(["enrich", "adjacency", "--out", "a.json"]));
    }

    [Theory]
    [InlineData]
    [InlineData("deploy")]
    [InlineData("ingest")]
    [InlineData("migrate", "--all")]
    [InlineData("migrate", "--migrations")]
    [InlineData("status", "--dry-run")]
    [InlineData("ingest", "--all", "--source", "x")]
    [InlineData("ingest", "--source")]
    [InlineData("ingest", "--force")]
    [InlineData("reference")]
    [InlineData("reference", "buses")]
    [InlineData("reference", "parking", "transit")]
    [InlineData("health", "--all")]
    [InlineData("enrich", "--all")]
    [InlineData("enrich", "sample")]
    [InlineData("enrich", "sample", "--n", "0", "--out", "x")]
    [InlineData("enrich", "sample", "--n", "many", "--out", "x")]
    [InlineData("enrich", "sample", "--dry-run", "--out", "x")]
    [InlineData("enrich", "adjacency", "--n", "5", "--out", "x")]
    [InlineData("enrich", "--dry-run", "sample", "--out", "x")]
    [InlineData("enrich", "--out", "x")]
    [InlineData("enrich", "--reapply-only", "--dry-run")]
    [InlineData("enrich", "--reapply-only", "--retry-rejected")]
    [InlineData("enrich", "sample", "--reapply-only", "--out", "x")]
    public async Task Bad_arguments_exit_2_with_usage(params string[] args)
    {
        var (code, _, err) = await RunAsync(args);
        Assert.Equal(Cli.BadArgs, code);
        Assert.Contains("Usage:", err);
    }

    [Fact]
    public async Task Help_exits_0() => Assert.Equal(Cli.Ok, (await RunAsync(["--help"])).Code);

    [Fact]
    public async Task Migrate_without_a_connection_string_exits_1() =>
        Assert.Equal(Cli.Failure, (await RunAsync(["migrate"], dbUrl: null)).Code);

    [Theory]
    [InlineData(Cli.TimeoutVariable, "0")]
    [InlineData(Cli.LockTimeoutVariable, "soon")]
    public async Task Migrate_rejects_a_bad_timeout_setting(string name, string value) =>
        Assert.Equal(Cli.Failure, (await RunAsync(["migrate"], "Host=localhost", env: new() { [name] = value })).Code);

    [Fact]
    public async Task Ingest_with_no_sources_exits_0() => Assert.Equal(Cli.Ok, (await RunAsync(["ingest", "--all"])).Code);

    [Fact]
    public async Task Ingest_an_unregistered_source_exits_2() =>
        Assert.Equal(Cli.BadArgs, (await RunAsync(["ingest", "--source", "nope"], sources: [new FakeSource("good", 1)])).Code);

    internal sealed class FakeSource(string key, int count) : IEventSource
    {
        public string Key => key;
        public int Yielded { get; private set; }

        public async IAsyncEnumerable<SourceEvent> FetchAsync(SourceContext ctx, [EnumeratorCancellation] CancellationToken ct)
        {
            await Task.Yield();
            if (count < 0) throw new InvalidOperationException("source down");
            for (var i = 0; i < count; i++)
            {
                Yielded++;
                yield return new SourceEvent { SourceEventId = $"{i}", Title = "t", Occurrences = [new Occurrence(ctx.Clock.UtcNow)] };
            }
        }
    }
}

/// <summary>CLI commands that need a migrated database (ingest, health, status).</summary>
[Collection("postgres")]
public class CliDatabaseTests : Pipeline.PipelineTest
{
    private Task<(int Code, string Out, string Err)> CliAsync(string[] args, IReadOnlyList<IEventSource> sources) =>
        CliRunAsync(args, sources);

    private async Task<(int Code, string Out, string Err)> CliRunAsync(string[] args, IReadOnlyList<IEventSource> sources)
    {
        var (stdout, stderr) = (new StringWriter(), new StringWriter());
        string? Config(string key) => key == Cli.DbUrlVariable ? ConnectionString : null;
        var code = await Cli.RunAsync(args, Config, sources, NullLoggerFactory.Instance, stdout, stderr, CancellationToken.None, Http, Clock);
        return (code, stdout.ToString(), stderr.ToString());
    }

    [Fact]
    public async Task Ingest_isolates_a_failing_source_and_exits_1()
    {
        await AddSourceAsync("broken");
        await AddSourceAsync("good");
        var good = new CliTests.FakeSource("good", count: 2);
        var (code, _, _) = await CliAsync(["ingest", "--all"], [new CliTests.FakeSource("broken", count: -1), good]);
        Assert.Equal(Cli.Failure, code);
        Assert.Equal(2, good.Yielded);
        Assert.Equal("ok", await ScalarAsync<string>("SELECT r.status::text FROM source_runs r JOIN sources s ON s.id = r.source_id WHERE s.key = 'good'"));
    }

    [Fact]
    public async Task Health_exit_codes_follow_the_last_ok_run()
    {
        await AddSourceAsync("six", interval: "6 hours");
        await AddSourceAsync("off", enabled: false);
        IEventSource[] registered = [new CliTests.FakeSource("six", 0), new CliTests.FakeSource("off", 0)];
        Task Run(string status, double hoursAgo) => ExecAsync($"""
            INSERT INTO source_runs (source_id, started_at, finished_at, status)
            SELECT id, ts, ts, '{status}' FROM sources, (SELECT timestamptz '{Clock.UtcNow.AddHours(-hoursAgo):O}' AS ts) t WHERE key = 'six'
            """);

        var (code, output, _) = await CliAsync(["health"], registered);
        Assert.Equal(Cli.Ok, code); // never run yet
        Assert.Contains("never run", output);
        Assert.Contains("disabled", output);

        await Run("failed", 7); // first run 7 h ago, no ok run: past its first interval
        Assert.Equal(Cli.Failure, (await CliAsync(["health"], registered)).Code);

        await Run("ok", 11); // within 2 x 6 h
        Assert.Equal(Cli.Ok, (await CliAsync(["health"], registered)).Code);

        Clock.Advance(TimeSpan.FromHours(2)); // now 13 h since the ok run
        (code, output, _) = await CliAsync(["health"], registered);
        Assert.Equal(Cli.Failure, code);
        Assert.Contains("FAIL  six", output);
    }

    [Fact]
    public async Task Health_ignores_unregistered_sources()
    {
        // The seeded ticketmaster row is enabled but never ran; unregistered (no API key) means not checked.
        await ExecAsync("INSERT INTO source_runs (source_id, started_at) SELECT id, now() - interval '30 days' FROM sources WHERE key = 'ticketmaster'");
        Assert.Equal(Cli.Ok, (await CliAsync(["health"], [])).Code);
    }

    [Fact]
    public async Task Status_prints_the_last_run_per_source()
    {
        await AddSourceAsync("good");
        await CliAsync(["ingest", "--source", "good"], [new CliTests.FakeSource("good", 0)]);
        var (code, output, _) = await CliAsync(["status"], [new CliTests.FakeSource("good", 0)]);
        Assert.Equal(Cli.Ok, code);
        Assert.Matches(@"good\s+\d{4}-\d\d-\d\d \d\d:\d\d:\d\dZ\s+ok\s+fetched 0, created 0", output);
    }
}

public class ConnectionStringTests
{
    [Fact]
    public void Converts_a_neon_style_uri()
    {
        var b = new NpgsqlConnectionStringBuilder(ConnectionStrings.ToNpgsql(
            "postgresql://app%40x:p%3Ass@ep-cool.ca-central-1.aws.neon.tech/afield?sslmode=require&channel_binding=require"));
        Assert.Equal(("ep-cool.ca-central-1.aws.neon.tech", 5432, "afield", "app@x", "p:ss"), (b.Host, b.Port, b.Database, b.Username, b.Password));
        Assert.Equal((SslMode.Require, ChannelBinding.Require), (b.SslMode, b.ChannelBinding));
        Assert.Equal("afield-ingest", b.ApplicationName);
    }

    [Fact]
    public void Passes_keyword_form_through() =>
        Assert.Equal(54320, new NpgsqlConnectionStringBuilder(ConnectionStrings.ToNpgsql("Host=localhost;Port=54320;Username=u;Password=pw")).Port);

    [Theory]
    [InlineData("postgres://u:hunter2@h/db?sslmode=verify-everything")]
    [InlineData("postgres://u:hunter2@h/db?unknown=1")]
    [InlineData("Host=h;Password=hunter2;Port=notaport")]
    [InlineData("   ")]
    public void Errors_never_echo_the_password(string raw)
    {
        var e = Assert.Throws<InvalidOperationException>(() => ConnectionStrings.ToNpgsql(raw));
        Assert.DoesNotContain("hunter2", e.ToString());
    }
}

public class MigrationFileTests
{
    [Fact]
    public void Crlf_and_bom_do_not_change_the_checksum()
    {
        var (lf, crlf) = (Directory.CreateTempSubdirectory("afield-lf-"), Directory.CreateTempSubdirectory("afield-crlf-"));
        try
        {
            File.WriteAllText(Path.Combine(lf.FullName, "0001_a.sql"), "CREATE TABLE a (id int);\nSELECT 1;\n");
            File.WriteAllText(Path.Combine(crlf.FullName, "0001_a.sql"), "\uFEFFCREATE TABLE a (id int);\r\nSELECT 1;\r\n");
            var (a, b) = (MigrationRunner.LoadFiles(lf.FullName).Single(), MigrationRunner.LoadFiles(crlf.FullName).Single());
            Assert.Equal(a.Checksum, b.Checksum);
            Assert.Equal(a.Sql, b.Sql);
        }
        finally
        {
            lf.Delete(recursive: true);
            crlf.Delete(recursive: true);
        }
    }

    [Fact]
    public async Task Neon_pooler_host_is_refused_before_connecting()
    {
        var runner = new MigrationRunner("Host=ep-cool-123-pooler.ca-central-1.aws.neon.tech;Username=u;Password=p", NullLogger.Instance);
        var e = await Assert.ThrowsAsync<MigrationException>(() => runner.ApplyAsync(MigrationRunner.FindMigrationsDir(null), default));
        Assert.Contains("-pooler", e.Message);
    }
}
