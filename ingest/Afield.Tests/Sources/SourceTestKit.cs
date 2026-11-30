using System.Globalization;
using System.Text.RegularExpressions;
using Afield.Domain;

namespace Afield.Tests.Sources;

/// <summary>An <see cref="ISourceHttp"/> that serves fixture files by URL match and records every request.</summary>
internal sealed class FakeSourceHttp : ISourceHttp
{
    private readonly List<(Func<Uri, bool> Match, Func<Uri, SourceResponse> Respond)> _routes = [];

    public List<(Uri Url, FetchOptions? Options)> Requests { get; } = [];

    public FakeSourceHttp Serve(Func<Uri, bool> match, Func<Uri, Stream> body)
    {
        _routes.Add((match, url => new SourceResponse(false, body(url), "application/json", url)));
        return this;
    }

    public FakeSourceHttp ServeFile(Func<Uri, bool> match, string fixture) => Serve(match, _ => Fixtures.Open(fixture));

    public FakeSourceHttp NotModified(Func<Uri, bool> match)
    {
        _routes.Add((match, url => new SourceResponse(true, Stream.Null, null, url)));
        return this;
    }

    public FakeSourceHttp Throw(Func<Uri, bool> match, Func<Uri, Exception> error)
    {
        _routes.Add((match, url => throw error(url)));
        return this;
    }

    public Task<SourceResponse> GetAsync(Uri url, FetchOptions? options = null, CancellationToken ct = default)
    {
        Requests.Add((url, options));
        foreach (var (match, respond) in _routes)
        {
            if (match(url)) return Task.FromResult(respond(url));
        }
        throw new SourceHttpException($"No fake route for {url}", 404);
    }

    /// <summary>A CKAN package_show answer with the given resources.</summary>
    public FakeSourceHttp ServePackage(string packageId, params (string Name, string Format, string Url)[] resources)
    {
        var json = System.Text.Json.JsonSerializer.Serialize(new
        {
            success = true,
            result = new { resources = resources.Select(r => new { name = r.Name, format = r.Format, url = r.Url }) },
        });
        return Serve(u => u.AbsolutePath.EndsWith("/package_show", StringComparison.Ordinal) && u.Query == "?id=" + packageId,
            _ => new MemoryStream(System.Text.Encoding.UTF8.GetBytes(json)));
    }
}

internal sealed class FixedClock(DateTimeOffset utcNow) : IClock
{
    public DateTimeOffset UtcNow { get; } = utcNow;
}

internal sealed partial class ListLog : ISourceLog
{
    public List<string> Lines { get; } = [];

    public void Info(string template, params object?[] args) => Lines.Add("INFO " + Format(template, args));
    public void Warn(string template, params object?[] args) => Lines.Add("WARN " + Format(template, args));
    public void Error(Exception? exception, string template, params object?[] args) =>
        Lines.Add("ERROR " + Format(template, args) + " " + exception);

    private static string Format(string template, object?[] args)
    {
        var i = 0;
        return Hole().Replace(template, _ => i < args.Length ? Convert.ToString(args[i++], CultureInfo.InvariantCulture) ?? "" : "");
    }

    [GeneratedRegex(@"\{[A-Za-z]+\}")]
    private static partial Regex Hole();
}

internal static class Fixtures
{
    /// <summary>The fixture folder, found by walking up from the test binaries (they may live under .artifacts).</summary>
    public static string Dir { get; } = Find();

    public static Stream Open(string name) => File.OpenRead(Path.Combine(Dir, name));

    public static string Read(string name) => File.ReadAllText(Path.Combine(Dir, name));

    public static SourceContext Context(ISourceHttp http, DateTimeOffset now, ListLog? log = null, string key = "test") =>
        new(key, http, log ?? new ListLog(), new FixedClock(now), CancellationToken.None);

    public static async Task<List<SourceEvent>> CollectAsync(IEventSource source, SourceContext ctx)
    {
        var list = new List<SourceEvent>();
        await foreach (var e in source.FetchAsync(ctx, CancellationToken.None)) list.Add(e);
        return list;
    }

    private static string Find()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, "Afield.Tests", "Sources", "Fixtures");
            if (Directory.Exists(candidate)) return candidate;
        }
        throw new DirectoryNotFoundException("Afield.Tests/Sources/Fixtures not found above " + AppContext.BaseDirectory);
    }
}
