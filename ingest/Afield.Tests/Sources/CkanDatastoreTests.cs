using System.Text.Json.Nodes;
using Afield.Sources.Common;

namespace Afield.Tests.Sources;

/// <summary>The shared datastore reader: paging and every guard that stops a partial read being used.</summary>
public class CkanDatastoreTests
{
    private const string Package = "some-package";
    private const string Name = "some-table";
    private static readonly string[] Required = ["Name", "Value"];

    private static FakeDatastore Table(int rows = 23) => FakeDatastore.FromRecords(Package, Name, "res-1",
        Enumerable.Range(1, rows).Select(i => new JsonObject { ["_id"] = i, ["Name"] = $"row {i}", ["Value"] = i % 2 == 0 ? null : "x" }));

    private static async Task<(IReadOnlyList<System.Text.Json.JsonElement> Rows, FakeSourceHttp Http)> ReadAsync(
        FakeDatastore table, int pageSize = 5, int maxPages = 20)
    {
        var http = new FakeSourceHttp().ServeDatastore(table);
        var resource = await CkanDatastore.ResolveAsync(http, Package, Name, default);
        return (await CkanDatastore.ReadAllAsync(http, resource, Required, default, pageSize, maxPages), http);
    }

    private static async Task<string> FailsAsync(FakeDatastore table, int pageSize = 5, int maxPages = 20) =>
        (await Assert.ThrowsAsync<InvalidDataException>(() => ReadAsync(table, pageSize, maxPages))).Message;

    [Fact]
    public async Task Pages_by_id_until_the_total_and_checks_the_marker_after()
    {
        var (rows, http) = await ReadAsync(Table(23));

        Assert.Equal(Enumerable.Range(1, 23), rows.Select(r => r.GetProperty("_id").GetInt32()));
        var searches = http.Requests.Where(r => r.Url.AbsolutePath.EndsWith("/datastore_search", StringComparison.Ordinal))
            .Select(r => System.Web.HttpUtility.ParseQueryString(r.Url.Query)).ToList();
        var pages = searches.Where(q => q["limit"] == "5").ToList();
        Assert.Equal(["0", "5", "10", "15", "20"], pages.Select(q => q["offset"]));
        Assert.All(pages, q => Assert.Equal("_id", q["sort"]));
        // Then the refresh stamps, then the table's first and last rows.
        Assert.EndsWith("/resource_show", http.Requests[^3].Url.AbsolutePath, StringComparison.Ordinal);
        Assert.Equal(["_id", "_id desc"], searches.Where(q => q["limit"] == "1").Select(q => q["sort"]));
        Assert.DoesNotContain(http.Requests, r => r.Url.ToString().Contains("/download/", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Resolves_only_the_exactly_named_datastore_resource_with_its_marker()
    {
        var http = new FakeSourceHttp().ServeDatastore(Table());

        var resource = await CkanDatastore.ResolveAsync(http, Package, "SOME-TABLE", default);
        Assert.Equal(("res-1", "res-1@2026-11-26T20:05:03.169022|2026-11-26T20:05:03.468143"), (resource.Id, resource.Marker));
        await Assert.ThrowsAsync<InvalidDataException>(() => CkanDatastore.ResolveAsync(http, Package, "some", default));
    }

    [Fact]
    public async Task A_resource_that_is_not_datastore_active_is_refused()
    {
        var table = Table();
        table.DatastoreActive = false;
        Assert.Contains("not datastore-active", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Fewer_rows_than_the_total_throw()
    {
        var table = Table(23);
        table.Total = 25;
        Assert.Contains("offset 23 of 25", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task More_rows_than_the_total_throw()
    {
        var table = Table(10);
        table.Total = 8;
        Assert.Contains("reported a total of 8", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_empty_page_before_the_total_throws()
    {
        var table = Table();
        table.PageFilter = (page, rows) => page == 1 ? [] : rows;
        Assert.Contains("empty page", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_missing_field_throws()
    {
        var table = Table();
        table.Fields = ["_id", "Name"];
        Assert.Contains("missing field(s) Value", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Success_false_throws()
    {
        var table = Table();
        table.Success = false;
        Assert.Contains("did not succeed", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_estimated_total_throws()
    {
        var table = Table();
        table.TotalEstimated = true;
        Assert.Contains("estimated", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Duplicate_ids_throw()
    {
        var table = Table(10);
        table.PageFilter = (page, rows) =>
        {
            if (page == 1) rows[0]["_id"] = 1; // repeats row 1 from page 0
            return rows;
        };
        Assert.Contains("_id 1 twice", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_page_loop_is_capped()
    {
        var table = Table(23);
        table.Total = 23;
        table.PageFilter = (_, rows) => rows.Take(1).ToList(); // one row a page: would need 23 pages
        Assert.Contains("still unfinished after 4 pages", await FailsAsync(table, pageSize: 7, maxPages: 4), StringComparison.Ordinal);
        Assert.Contains("more than 2 pages", await FailsAsync(Table(23), pageSize: 5, maxPages: 2), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_refresh_between_resolve_and_the_last_page_throws()
    {
        var table = Table();
        table.LastUpdateAfterRead = "2026-12-01T00:00:00.000000";
        Assert.Contains("refreshed during the read", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_total_that_changes_between_pages_throws()
    {
        var table = Table(23);
        table.PageTotal = page => page == 0 ? 23 : 24;
        Assert.Contains("total changed", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_row_without_an_integer_id_throws()
    {
        var table = Table(7);
        table.PageFilter = (page, rows) =>
        {
            if (page == 1) rows[0]["_id"] = "x";
            return rows;
        };
        Assert.Contains("without an integer _id", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_refresh_that_moves_only_metadata_modified_throws()
    {
        var table = Table(12);
        table.MetadataModifiedAfterRead = "2026-12-01T20:05:03.000000";
        Assert.Contains("refreshed during the read", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_reload_between_pages_that_leaves_the_stamps_alone_is_caught_by_the_last_row()
    {
        // Same count, same _ids, stamps not moved yet: only the content tells.
        var table = Table(12);
        var reloaded = Enumerable.Range(1, 12).Select(i => new JsonObject { ["_id"] = i, ["Name"] = $"row {i}", ["Value"] = i == 12 ? "new" : (i % 2 == 0 ? null : "x") }).ToList();
        table.RowsAfterRead = reloaded;
        Assert.Contains("last row", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_reload_that_changes_the_first_row_is_caught()
    {
        var table = Table(12);
        table.RowsAfterRead = Enumerable.Range(1, 12).Select(i => new JsonObject { ["_id"] = i, ["Name"] = i == 1 ? "renamed" : $"row {i}", ["Value"] = i % 2 == 0 ? null : "x" }).ToList();
        Assert.Contains("first row", await FailsAsync(table), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_reload_with_new_ids_is_caught()
    {
        // A truncate-and-reload whose serial carries on: ids 13..24 instead of 1..12.
        var table = Table(12);
        table.RowsAfterRead = Enumerable.Range(13, 12).Select(i => new JsonObject { ["_id"] = i, ["Name"] = $"row {i - 12}", ["Value"] = (i - 12) % 2 == 0 ? null : "x" }).ToList();
        await FailsAsync(table);
    }
}
