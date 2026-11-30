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
    }

    [Theory]
    [InlineData]
    [InlineData("deploy")]
    [InlineData("ingest")]
    [InlineData("migrate", "--all")]
    [InlineData("migrate", "--migrations")]
    [InlineData("status", "--dry-run")]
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
    public async Task Ingest_isolates_a_failing_source_and_exits_1()
    {
        var good = new FakeSource("good", count: 2);
        var (code, _, _) = await RunAsync(["ingest", "--all"], sources: [new FakeSource("broken", count: -1), good]);
        Assert.Equal(Cli.Failure, code);
        Assert.Equal(2, good.Yielded);
    }

    private sealed class FakeSource(string key, int count) : IEventSource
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
