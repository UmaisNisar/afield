using Afield.Ingest;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Console;

// Logs are JSON on stderr (GitHub Actions captures both); stdout carries command output only.
using var loggers = LoggerFactory.Create(b =>
{
    b.SetMinimumLevel(LogLevel.Information);
    b.AddJsonConsole(o =>
    {
        o.IncludeScopes = true;
        o.UseUtcTimestamp = true;
        o.TimestampFormat = "yyyy-MM-ddTHH:mm:ss.fffZ";
    });
    b.Services.Configure<ConsoleLoggerOptions>(o => o.LogToStandardErrorThreshold = LogLevel.Trace);
});

using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };

// The environment wins; user-secrets is the local-dev fallback. Values are never logged.
var userSecrets = new Lazy<IConfiguration>(() =>
    new ConfigurationBuilder().AddUserSecrets(typeof(Cli).Assembly, optional: true).Build());
string? Config(string key) =>
    Environment.GetEnvironmentVariable(key) is { Length: > 0 } fromEnv ? fromEnv : userSecrets.Value[key];

return await Cli.RunAsync(args, Config, SourceRegistry.Create(Config), loggers, Console.Out, Console.Error, cts.Token);
