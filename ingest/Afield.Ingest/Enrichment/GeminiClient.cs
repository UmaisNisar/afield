using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Afield.Ingest.Http;
using Microsoft.Extensions.Logging;

namespace Afield.Ingest.Enrichment;

/// <summary>
/// Gemini REST <c>models/{model}:generateContent</c> with structured JSON output. Its own HttpClient:
/// <see cref="SharedHttp"/> is GET-only and retries up to 3 times, while this needs POST, an API-key
/// header and a stricter policy:
/// <list type="bullet">
/// <item>the first 429 / RESOURCE_EXHAUSTED throws <see cref="AiQuotaException"/> and is never retried;</item>
/// <item>a 5xx is retried at most once after a short delay; any other failure (4xx, timeout, network) is not;</item>
/// <item>every attempt counts against the per-run request cap, checked before sending.</item>
/// </list>
/// The key travels in the <c>x-goog-api-key</c> header (never the URL) and is never logged or put in a message.
/// </summary>
internal sealed class GeminiClient : IAiModel, IDisposable
{
    public const string BaseUrl = "https://generativelanguage.googleapis.com/v1beta/models/";

    private readonly HttpClient _client;
    private readonly AiOptions _options;
    private readonly ILogger _log;
    private readonly string _apiKey;

    public GeminiClient(string apiKey, AiOptions options, ILogger log, HttpMessageHandler? handler = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(apiKey);
        AiOptions.CheckModel(options.Model);
        (_apiKey, _options, _log) = (apiKey, options, log);
        _client = new HttpClient(handler ?? new SocketsHttpHandler { ConnectTimeout = TimeSpan.FromSeconds(15) })
        {
            Timeout = Timeout.InfiniteTimeSpan, // per request below
        };
        _client.DefaultRequestHeaders.UserAgent.ParseAdd(SharedHttp.UserAgent);
    }

    public string ModelId => _options.Model;
    public int Requests { get; private set; }
    public int TokensIn { get; private set; }
    public int TokensOut { get; private set; }
    public Func<int, Task>? BeforeSend { get; set; }

    public async Task<AiResult> GenerateAsync(AiPrompt prompt, CancellationToken ct)
    {
        var body = Body(prompt).ToJsonString();
        var url = new Uri(BaseUrl + Uri.EscapeDataString(_options.Model) + ":generateContent");
        for (var attempt = 1; ; attempt++)
        {
            if (Requests >= _options.MaxRequestsPerRun) throw new AiCapException(_options.MaxRequestsPerRun);
            Requests++;
            if (BeforeSend is not null) await BeforeSend(Requests);

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(_options.RequestTimeout);
            using var request = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json"),
            };
            request.Headers.TryAddWithoutValidation("x-goog-api-key", _apiKey);

            HttpResponseMessage resp;
            try { resp = await _client.SendAsync(request, timeout.Token); }
            catch (OperationCanceledException e) when (!ct.IsCancellationRequested)
            {
                // Not retried: the model may have done (and counted) the work.
                throw new AiCallException($"Gemini request timed out after {_options.RequestTimeout.TotalSeconds:0} s.", null, e);
            }
            catch (HttpRequestException e)
            {
                throw new AiCallException($"Gemini request failed: network error ({e.HttpRequestError}).", null, e);
            }

            using (resp)
            {
                var text = await resp.Content.ReadAsStringAsync(timeout.Token);
                var code = (int)resp.StatusCode;
                if (resp.IsSuccessStatusCode) return Parse(text);

                var (status, message) = ErrorOf(text);
                if (resp.StatusCode == HttpStatusCode.TooManyRequests || status == "RESOURCE_EXHAUSTED")
                {
                    _log.LogWarning("Gemini quota reached ({Status} {ApiStatus}); stopping the enrichment run, not retried", code, status);
                    throw new AiQuotaException($"Gemini returned {code} {status}: quota or rate limit reached. Not retried.");
                }
                if (code >= 500 && attempt == 1 && Requests < _options.MaxRequestsPerRun)
                {
                    _log.LogWarning("Gemini returned {Status}; retrying once in {DelayMs} ms", code, (int)_options.RetryDelay.TotalMilliseconds);
                    await Task.Delay(_options.RetryDelay, ct);
                    continue;
                }
                _log.LogWarning("Gemini returned {Status} {ApiStatus}; not retried", code, status);
                throw new AiCallException($"Gemini returned {code} {status}: {Short(message)}", code);
            }
        }
    }

    private JsonObject Body(AiPrompt prompt) => new()
    {
        ["systemInstruction"] = new JsonObject { ["parts"] = new JsonArray(new JsonObject { ["text"] = prompt.System }) },
        ["contents"] = new JsonArray(new JsonObject
        {
            ["role"] = "user",
            ["parts"] = new JsonArray(new JsonObject { ["text"] = prompt.User }),
        }),
        ["generationConfig"] = new JsonObject
        {
            ["temperature"] = 0,
            ["maxOutputTokens"] = 8192,
            ["responseMimeType"] = "application/json",
            ["responseSchema"] = prompt.ResponseSchema.DeepClone(),
        },
    };

    /// <summary>The text of the first candidate, and the token counts (thinking tokens bill as output).</summary>
    private AiResult Parse(string text)
    {
        GeminiResponse? r;
        try { r = JsonSerializer.Deserialize<GeminiResponse>(text, JsonOptions); }
        catch (JsonException e) { throw new AiCallException("Gemini returned a body that is not JSON.", null, e); }

        var usage = r?.UsageMetadata;
        var tokensIn = usage?.PromptTokenCount ?? 0;
        var tokensOut = (usage?.CandidatesTokenCount ?? 0) + (usage?.ThoughtsTokenCount ?? 0);
        TokensIn += tokensIn;
        TokensOut += tokensOut;

        var candidate = r?.Candidates?.FirstOrDefault();
        var json = string.Concat(candidate?.Content?.Parts?.Select(p => p.Text) ?? []);
        var complete = candidate is not null && candidate.FinishReason is null or "STOP" && r?.PromptFeedback?.BlockReason is null;
        if (!complete)
            _log.LogWarning("Gemini answer incomplete (finish {FinishReason}, block {BlockReason})",
                candidate?.FinishReason ?? "none", r?.PromptFeedback?.BlockReason ?? "none");
        return new AiResult(json, tokensIn, tokensOut, complete);
    }

    private static (string? Status, string? Message) ErrorOf(string body)
    {
        try
        {
            var e = JsonSerializer.Deserialize<GeminiErrorBody>(body, JsonOptions)?.Error;
            return (e?.Status, e?.Message);
        }
        catch (JsonException) { return (null, null); }
    }

    private static string Short(string? message) =>
        message is null ? "no details" : message.Length > 200 ? message[..200] : message;

    public void Dispose() => _client.Dispose();

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private sealed record GeminiResponse(List<Candidate>? Candidates, Usage? UsageMetadata, Feedback? PromptFeedback);
    private sealed record Candidate(Content? Content, string? FinishReason);
    private sealed record Content(List<Part>? Parts);
    private sealed record Part(string? Text);
    private sealed record Usage(int? PromptTokenCount, int? CandidatesTokenCount, int? ThoughtsTokenCount);
    private sealed record Feedback(string? BlockReason);
    private sealed record GeminiErrorBody(GeminiError? Error);
    private sealed record GeminiError(int? Code, string? Message, string? Status);
}
