using System.Globalization;
using System.Text.RegularExpressions;
using Afield.Domain;

namespace Afield.Tests.Sources;

/// <summary>An <see cref="ISourceHttp"/> that serves fixture files by URL match and records every request.</summary>
internal sealed class FakeSourceHttp : ISourceHttp
{
    private readonly List<(Func<Uri, bool> Match, Func<Uri, SourceResponse> Respond)> _routes = [];

    public List<(Uri Url, FetchOptions? Options)> Requests { get; } = [];

    /// <summary>Markers "from the last successful run" (input) and the ones this run set (output).</summary>
    public Dictionary<string, string> StoredMarkers { get; } = [];
    public Dictionary<string, string> SetMarkers { get; } = [];

    public string? StoredMarker(string name) => StoredMarkers.GetValueOrDefault(name);
    public void SetMarker(string name, string value) => SetMarkers[name] = value;

    /// <summary>Serves a fake CKAN datastore table (package_show, datastore_search pages, resource_show).</summary>
    public FakeSourceHttp ServeDatastore(FakeDatastore table) =>
        Serve(table.Handles, url => new MemoryStream(System.Text.Encoding.UTF8.GetBytes(table.Respond(url)!)));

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

/// <summary>
/// A CKAN datastore table shaped like the live API (2026-12-01): <c>package_show</c> lists it (plus a
/// non-datastore download resource that must never be used), <c>datastore_search</c> pages it by
/// <c>limit</c>/<c>offset</c>, and <c>resource_show</c> reports its marker. Knobs break one guard each.
/// </summary>
internal sealed class FakeDatastore(string packageId, string name, string id, IReadOnlyList<System.Text.Json.Nodes.JsonObject> rows,
    IReadOnlyList<string> fields)
{
    public const string ApiPrefix = "/api/3/action/";

    public string PackageId { get; } = packageId;
    public string Id { get; } = id;
    public string LastUpdate { get; set; } = "2026-11-26T20:05:03.169022";

    /// <summary>What resource_show reports after the pages; null = <see cref="LastUpdate"/>.</summary>
    public string? LastUpdateAfterRead { get; set; }
    public bool Success { get; set; } = true;
    public bool DatastoreActive { get; set; } = true;
    public long? Total { get; set; }
    public bool TotalEstimated { get; set; }
    public string MetadataModified { get; set; } = "2026-11-26T20:05:03.468143";

    /// <summary>What resource_show reports for metadata_modified after the pages; null = <see cref="MetadataModified"/>.</summary>
    public string? MetadataModifiedAfterRead { get; set; }

    /// <summary>The total each page reports (page index; -1 for the limit=1 boundary checks); null = <see cref="Total"/> or the row count.</summary>
    public Func<int, long>? PageTotal { get; set; }

    /// <summary>The rows the limit=1 boundary checks (sort _id / _id desc) see; null = the same rows as the pages.</summary>
    public IReadOnlyList<System.Text.Json.Nodes.JsonObject>? RowsAfterRead { get; set; }
    public IReadOnlyList<string> Fields { get; set; } = fields;

    /// <summary>Applied to each page's records (to drop or duplicate rows).</summary>
    public Func<int, List<System.Text.Json.Nodes.JsonObject>, List<System.Text.Json.Nodes.JsonObject>> PageFilter { get; set; } = (_, r) => r;

    public string Marker => $"{Id}@{LastUpdate}|{MetadataModified}";

    public static FakeDatastore FromRecords(string packageId, string name, string id, IEnumerable<System.Text.Json.Nodes.JsonObject> rows)
    {
        var list = rows.ToList();
        return new(packageId, name, id, list, list.SelectMany(r => r.Select(kv => kv.Key)).Distinct().ToList());
    }

    /// <summary>A recorded <c>datastore_search</c> response (records and fields).</summary>
    public static FakeDatastore FromRecorded(string packageId, string name, string id, string fixture)
    {
        var result = System.Text.Json.Nodes.JsonNode.Parse(Fixtures.Read(fixture))!["result"]!;
        return new(packageId, name, id,
            result["records"]!.AsArray().Select(r => r!.AsObject()).ToList(),
            result["fields"]!.AsArray().Select(f => (string)f!["id"]!).ToList());
    }

    public bool Handles(Uri url) => Respond(url) is not null;

    public string? Respond(Uri url)
    {
        var query = System.Web.HttpUtility.ParseQueryString(url.Query);
        if (!url.AbsolutePath.StartsWith(ApiPrefix, StringComparison.Ordinal)) return null;
        switch (url.AbsolutePath[ApiPrefix.Length..])
        {
            case "package_show" when query["id"] == PackageId:
                return Json(new
                {
                    success = true,
                    result = new
                    {
                        resources = new object[]
                        {
                            new { id = "download-" + Id, name = name + ".json", format = "JSON", datastore_active = false,
                                  url = $"https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/x/resource/y/download/{name}.json" },
                            new { id = Id, name, format = "CSV", datastore_active = DatastoreActive,
                                  datastore_cache_last_update = LastUpdate, metadata_modified = MetadataModified },
                        },
                    },
                });
            case "resource_show" when query["id"] == Id:
                return Json(new { success = true, result = new { id = Id, datastore_cache_last_update = LastUpdateAfterRead ?? LastUpdate,
                                                                    metadata_modified = MetadataModifiedAfterRead ?? MetadataModified } });
            case "datastore_search" when query["resource_id"] == Id:
                var limit = int.Parse(query["limit"]!, CultureInfo.InvariantCulture);
                var offset = int.Parse(query["offset"]!, CultureInfo.InvariantCulture);
                if (query["sort"] is not ("_id" or "_id desc")) throw new InvalidOperationException("datastore_search must sort by _id");
                // limit=1 is the reader's first/last-row check after the pages (tests never page by 1).
                var boundary = limit == 1;
                List<System.Text.Json.Nodes.JsonObject> page;
                if (boundary)
                {
                    var source = RowsAfterRead ?? rows;
                    var ordered = query["sort"] == "_id desc" ? source.Reverse() : source;
                    page = ordered.Take(1).Select(r => (System.Text.Json.Nodes.JsonObject)r.DeepClone()).ToList();
                }
                else
                {
                    if (query["sort"] != "_id") throw new InvalidOperationException("pages must sort by _id ascending");
                    page = PageFilter(offset / limit, rows.Skip(offset).Take(limit).Select(r => (System.Text.Json.Nodes.JsonObject)r.DeepClone()).ToList());
                }
                var records = new System.Text.Json.Nodes.JsonArray(page.Select(r => (System.Text.Json.Nodes.JsonNode)r).ToArray());
                var result = new System.Text.Json.Nodes.JsonObject
                {
                    ["records"] = records,
                    ["fields"] = new System.Text.Json.Nodes.JsonArray(Fields.Select(f => (System.Text.Json.Nodes.JsonNode)new System.Text.Json.Nodes.JsonObject { ["id"] = f, ["type"] = "text" }).ToArray()),
                    ["total"] = PageTotal?.Invoke(boundary ? -1 : offset / limit) ?? Total ?? (boundary && RowsAfterRead is not null ? RowsAfterRead.Count : rows.Count),
                    ["total_was_estimated"] = TotalEstimated,
                };
                return new System.Text.Json.Nodes.JsonObject { ["success"] = Success, ["result"] = result }.ToJsonString();
            default:
                return null;
        }
    }

    private static string Json(object value) => System.Text.Json.JsonSerializer.Serialize(value);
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
