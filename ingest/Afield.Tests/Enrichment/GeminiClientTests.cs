using System.Net;
using System.Text.Json.Nodes;
using Afield.Ingest.Enrichment;
using Afield.Tests.Pipeline;
using Afield.Tests.Sources;

namespace Afield.Tests.Enrichment;

/// <summary>
/// The Gemini client against a fake handler serving response bodies in Gemini's documented shape
/// (hand-written fixtures; no real API call is ever made: no key exists and the budget is $0).
/// </summary>
public class GeminiClientTests
{
    private const string Key = "test-key-never-logged-5d0c";
    private readonly CapturingLogger _log = new();

    private static readonly AiPrompt Prompt = Prompts.Classify(
    [
        ("e1", new EnrichInput(Guid.Empty, "Chess Club", null, "learn-make", ["games"], "Weston Library", false)),
        ("e2", new EnrichInput(Guid.Empty, "Ravine Walk", "A guided walk.", "outdoors-active", [], null, false)),
    ]);

    private static HttpResponseMessage Body(HttpStatusCode status, string fixture) =>
        new(status) { Content = new StringContent(Fixtures.Read(fixture), System.Text.Encoding.UTF8, "application/json") };

    private (GeminiClient Client, FakeHandler Handler) Client((HttpStatusCode, string)[] answers, int cap = 15)
    {
        var handler = new FakeHandler((_, n) => Task.FromResult(Body(answers[Math.Min(n, answers.Length - 1)].Item1, answers[Math.Min(n, answers.Length - 1)].Item2)));
        var options = new AiOptions { MaxRequestsPerRun = cap, RetryDelay = TimeSpan.FromMilliseconds(1) };
        return (new GeminiClient(Key, options, _log, handler), handler);
    }

    [Fact]
    public async Task Sends_a_structured_output_request_with_the_key_in_a_header_only()
    {
        string? sent = null;
        var handler = new FakeHandler(async (r, _) =>
        {
            sent = await r.Content!.ReadAsStringAsync(); // the client disposes the request after sending
            return Body(HttpStatusCode.OK, "gemini-classify-ok.json");
        });
        using var client = new GeminiClient(Key, new AiOptions(), _log, handler);
        var result = await client.GenerateAsync(Prompt, CancellationToken.None);

        var request = Assert.Single(handler.Requests);
        Assert.Equal(HttpMethod.Post, request.Method);
        Assert.Equal(GeminiClient.BaseUrl + "gemini-2.5-flash-lite:generateContent", request.RequestUri!.ToString());
        Assert.DoesNotContain(Key, request.RequestUri.ToString(), StringComparison.Ordinal);
        Assert.Equal(Key, Assert.Single(request.Headers.GetValues("x-goog-api-key")));

        var body = JsonNode.Parse(sent!)!;
        Assert.Equal("application/json", (string?)body["generationConfig"]!["responseMimeType"]);
        Assert.Equal("OBJECT", (string?)body["generationConfig"]!["responseSchema"]!["type"]);
        Assert.Contains("Chess Club", (string?)body["contents"]![0]!["parts"]![0]!["text"], StringComparison.Ordinal);

        Assert.True(result.Complete);
        Assert.StartsWith("{\"items\"", result.Json, StringComparison.Ordinal);
        Assert.Equal((1210, 70), (result.TokensIn, result.TokensOut)); // thinking tokens count as output
        Assert.Equal((1, 1210, 70), (client.Requests, client.TokensIn, client.TokensOut));
    }

    [Theory]
    [InlineData(HttpStatusCode.TooManyRequests)]
    [InlineData(HttpStatusCode.Forbidden)] // RESOURCE_EXHAUSTED in the body, whatever the status code
    public async Task The_first_quota_error_throws_and_is_never_retried(HttpStatusCode status)
    {
        var (client, handler) = Client([(status, "gemini-429.json"), (HttpStatusCode.OK, "gemini-classify-ok.json")]);
        await Assert.ThrowsAsync<AiQuotaException>(() => client.GenerateAsync(Prompt, CancellationToken.None));
        Assert.Single(handler.Requests);
        Assert.Equal(1, client.Requests);
    }

    [Fact]
    public async Task A_5xx_is_retried_once()
    {
        var (client, handler) = Client([(HttpStatusCode.InternalServerError, "gemini-500.json"), (HttpStatusCode.OK, "gemini-classify-ok.json")]);
        Assert.True((await client.GenerateAsync(Prompt, CancellationToken.None)).Complete);
        Assert.Equal(2, handler.Requests.Count);

        (client, handler) = Client([(HttpStatusCode.ServiceUnavailable, "gemini-500.json")]);
        var e = await Assert.ThrowsAsync<AiCallException>(() => client.GenerateAsync(Prompt, CancellationToken.None));
        Assert.Equal((503, 2), (e.StatusCode, handler.Requests.Count));
    }

    [Fact]
    public async Task A_4xx_is_not_retried_and_the_key_never_reaches_messages_or_logs()
    {
        var (client, handler) = Client([(HttpStatusCode.BadRequest, "gemini-400-key.json")]);
        var e = await Assert.ThrowsAsync<AiCallException>(() => client.GenerateAsync(Prompt, CancellationToken.None));
        Assert.Single(handler.Requests);
        Assert.DoesNotContain(Key, e.ToString(), StringComparison.Ordinal);
        Assert.NotEmpty(_log.Lines);
        Assert.All(_log.Lines, l => Assert.DoesNotContain(Key, l, StringComparison.Ordinal));
    }

    [Fact]
    public async Task The_request_cap_counts_retries_and_stops_before_sending()
    {
        var (client, handler) = Client([(HttpStatusCode.InternalServerError, "gemini-500.json")], cap: 1);
        await Assert.ThrowsAsync<AiCallException>(() => client.GenerateAsync(Prompt, CancellationToken.None)); // no room to retry
        await Assert.ThrowsAsync<AiCapException>(() => client.GenerateAsync(Prompt, CancellationToken.None));
        Assert.Single(handler.Requests);
    }

    [Fact]
    public async Task A_truncated_answer_is_marked_incomplete()
    {
        var (client, _) = Client([(HttpStatusCode.OK, "gemini-max-tokens.json")]);
        var result = await client.GenerateAsync(Prompt, CancellationToken.None);
        Assert.False(result.Complete);
        Assert.All(ResponseValidator.Validate(result, ["e1", "e2"], new HashSet<string>(), out _).Values,
            o => Assert.Equal("incomplete_response", o.Rejected));
    }

    [Fact]
    public async Task A_timeout_is_not_retried()
    {
        var handler = new FakeHandler(async (_, _, ct) => { await Task.Delay(Timeout.Infinite, ct); return new HttpResponseMessage(); });
        using var client = new GeminiClient(Key, new AiOptions { RequestTimeout = TimeSpan.FromMilliseconds(50) }, _log, handler);
        await Assert.ThrowsAsync<AiCallException>(() => client.GenerateAsync(Prompt, CancellationToken.None));
        Assert.Single(handler.Requests);
    }

    [Fact]
    public void Refuses_a_model_off_the_allowlist() =>
        Assert.Throws<InvalidOperationException>(() => new GeminiClient(Key, new AiOptions { Model = "gemini-2.5-pro-preview" }, _log));
}
