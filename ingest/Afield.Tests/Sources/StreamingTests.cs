using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Afield.Domain;
using Afield.Sources.CityEvents;
using Afield.Sources.Common;

namespace Afield.Tests.Sources;

public class StreamingTests
{
    [Fact]
    public async Task City_connector_parses_a_large_feed_with_bounded_memory()
    {
        const int rows = 50_000;
        const string fileUrl = "https://example.test/file.json";
        using var feed = new SyntheticCityFeed(rows);
        var http = new FakeSourceHttp()
            .ServePackage(CityEventsSource.PackageId, ("feed", "JSON", fileUrl))
            .Serve(u => u.ToString() == fileUrl, _ => feed);
        var now = new DateTimeOffset(2026, 11, 30, 15, 0, 0, TimeSpan.Zero);
        var clock = Stopwatch.StartNew();

        var events = await Fixtures.CollectAsync(new CityEventsSource(), Fixtures.Context(http, now));

        clock.Stop();
        Assert.Equal(SyntheticCityFeed.Submissions, events.Count);
        Assert.All(events, e => Assert.Equal(rows / SyntheticCityFeed.FutureEvery / SyntheticCityFeed.Submissions, e.Occurrences.Count));
        Assert.True(feed.BytesServed > 150_000_000, $"Feed was only {feed.BytesServed:N0} bytes");
        // Live heap, sampled with a full collection every 8 MB served. Buffering the feed would cost > 150 MB.
        var growth = feed.PeakLiveBytes - feed.BaselineLiveBytes;
        Assert.True(growth < 100_000_000, $"Live heap grew by {growth:N0} bytes");
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(10), $"Took {clock.Elapsed}");
    }

    [Theory]
    [InlineData(16, 7)]       // tiny buffer that must grow, trickling reads
    [InlineData(65_536, 4096)]
    public async Task Array_reader_gives_the_same_rows_whatever_the_chunking(int bufferSize, int maxRead)
    {
        await using var stream = new TrickleStream(Fixtures.Open("city-events.json"), maxRead);
        var ids = new List<string?>();
        await foreach (var row in Json.ReadArrayPropertyAsync<CityRow>(stream, "value", Json.SnakeCase, CancellationToken.None, bufferSize))
            ids.Add(row.SubmissionId);

        using var doc = JsonDocument.Parse(Fixtures.Read("city-events.json"));
        Assert.Equal(doc.RootElement.GetProperty("value").EnumerateArray().Select(r => r.GetProperty("submission_id").GetString()), ids);
    }

    [Fact]
    public async Task Array_reader_finds_the_property_after_other_nested_values_and_skips_a_bom()
    {
        var json = "﻿{\"meta\":{\"value\":[9],\"x\":[{\"value\":[]}]},\"value\":[{\"submission_id\":\"a\"},{\"submission_id\":\"b\"}],\"after\":1}";
        var ids = new List<string?>();
        await foreach (var row in Json.ReadArrayPropertyAsync<CityRow>(new MemoryStream(Encoding.UTF8.GetBytes(json)), "value", Json.SnakeCase, CancellationToken.None, 8))
            ids.Add(row.SubmissionId);
        Assert.Equal(["a", "b"], ids);
    }

    [Theory]
    [InlineData("""{"other":[]}""")]
    [InlineData("""{"value":[{"submission_id":"a"},{"submission""")]
    [InlineData("""{"value":{}}""")]
    public async Task Array_reader_rejects_missing_truncated_or_wrong_shapes(string json) =>
        await Assert.ThrowsAnyAsync<JsonException>(async () =>
        {
            await foreach (var _ in Json.ReadArrayPropertyAsync<CityRow>(new MemoryStream(Encoding.UTF8.GetBytes(json)), "value", Json.SnakeCase, CancellationToken.None)) { }
        });

    [Theory]
    [InlineData("2026-10-31T12:00:00", "2026-10-31T16:00:00Z")] // EDT
    [InlineData("2026-11-02T12:00:00", "2026-11-02T17:00:00Z")] // EST
    [InlineData("2026-11-01T01:30:00", "2026-11-01T06:30:00Z")] // ambiguous fall-back hour reads as EST
    [InlineData("2027-03-14T02:30:00", "2027-03-14T07:30:00Z")] // spring-forward gap moves to 03:30 EDT
    public void Toronto_wall_clock_converts_to_utc(string local, string utc)
    {
        var result = TorontoTime.ToUtc(DateTime.Parse(local, System.Globalization.CultureInfo.InvariantCulture));
        Assert.Equal(DateTimeOffset.Parse(utc, System.Globalization.CultureInfo.InvariantCulture), result);
        Assert.Equal(TimeSpan.Zero, result.Offset);
    }

    [Fact]
    public void Start_of_today_is_toronto_midnight() =>
        Assert.Equal(new DateTimeOffset(2026, 11, 30, 5, 0, 0, TimeSpan.Zero),
            TorontoTime.StartOfTodayUtc(new FixedClock(new DateTimeOffset(2026, 12, 1, 4, 59, 0, TimeSpan.Zero))));

    /// <summary>Generates <c>{"value":[...]}</c> on the fly; one row in <see cref="FutureEvery"/> is upcoming.</summary>
    private sealed class SyntheticCityFeed(int rows) : Stream
    {
        public const int FutureEvery = 50;
        public const int Submissions = 100;
        private const long SampleEvery = 8 * 1024 * 1024;
        private static readonly string Description = new('x', 3000);

        private readonly MemoryStream _pending = new();
        private int _next = -1;
        private long _nextSample;

        public long BytesServed { get; private set; }
        public long BaselineLiveBytes { get; private set; }
        public long PeakLiveBytes { get; private set; }

        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

        public override int Read(Span<byte> buffer)
        {
            if (_next == -1)
            {
                BaselineLiveBytes = PeakLiveBytes = GC.GetTotalMemory(forceFullCollection: true);
                Append("{\"value\":[");
                _next = 0;
            }
            while (_pending.Position == _pending.Length && _next <= rows) Refill();

            var n = _pending.Read(buffer);
            BytesServed += n;
            if (BytesServed >= _nextSample)
            {
                _nextSample += SampleEvery;
                PeakLiveBytes = Math.Max(PeakLiveBytes, GC.GetTotalMemory(forceFullCollection: true));
            }
            return n;
        }

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(Read(buffer.Span));

        private void Refill()
        {
            _pending.SetLength(0);
            for (var i = 0; i < 64 && _next < rows; i++, _next++)
            {
                var future = _next % FutureEvery == 0;
                var date = future ? $"2026-12-{1 + (_next / FutureEvery / Submissions % 28):00}T10:00:00-05:00" : "2025-06-01T10:00:00-04:00";
                Append((_next == 0 ? "" : ",") +
                    $"{{\"submission_id\":\"sub-{_next / FutureEvery % Submissions}\",\"event_name\":\"Synthetic {_next}\"," +
                    $"\"calendar_date\":\"{date}\",\"event_category\":[\"Music\"],\"free_event\":\"Yes\"," +
                    $"\"event_description\":\"{Description}\",\"event_locations\":[{{\"location_name\":\"Hall\"," +
                    "\"location_gps\":\"[{\\\"gps_lat\\\":43.65,\\\"gps_lng\\\":-79.38}]\",\"location_dates\":\"[]\"}]}");
            }
            if (_next == rows)
            {
                Append("]}");
                _next++;
            }
            _pending.Position = 0;
        }

        private void Append(string s)
        {
            var position = _pending.Position;
            _pending.Seek(0, SeekOrigin.End);
            _pending.Write(Encoding.UTF8.GetBytes(s));
            _pending.Position = position;
        }

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    /// <summary>Returns at most <paramref name="maxRead"/> bytes per read, so tokens straddle chunk edges.</summary>
    private sealed class TrickleStream(Stream inner, int maxRead) : Stream
    {
        public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, Math.Min(count, maxRead));
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            inner.ReadAsync(buffer[..Math.Min(buffer.Length, maxRead)], cancellationToken);
        protected override void Dispose(bool disposing)
        {
            if (disposing) inner.Dispose();
            base.Dispose(disposing);
        }
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
