using System.Globalization;
using System.Text.Json.Nodes;

namespace Afield.Ingest.Enrichment;

/// <summary>One structured-output request: instructions, the user content and the JSON response schema.</summary>
internal sealed record AiPrompt(string System, string User, JsonObject ResponseSchema);

/// <param name="Json">The model's JSON text, not yet validated.</param>
/// <param name="Complete">False when the model stopped early (token limit, safety): the JSON can't be trusted.</param>
internal sealed record AiResult(string Json, int TokensIn, int TokensOut, bool Complete = true);

/// <summary>
/// A batch model behind the enricher. Implementations count every HTTP request (retries included)
/// against <see cref="AiOptions.MaxRequestsPerRun"/> and expose the running totals.
/// </summary>
internal interface IAiModel
{
    string ModelId { get; }

    /// <summary>Requests sent so far (each HTTP attempt counts), and tokens reported by the API.</summary>
    int Requests { get; }
    int TokensIn { get; }
    int TokensOut { get; }

    /// <summary>Called with the new request count before each HTTP attempt (retries included) is sent.</summary>
    Func<int, Task>? BeforeSend { get; set; }

    /// <exception cref="AiQuotaException">429 or RESOURCE_EXHAUSTED: stop the whole run, never retry.</exception>
    /// <exception cref="AiCapException">The per-run request cap is spent; nothing was sent.</exception>
    /// <exception cref="AiCallException">Any other failure, after at most one retry on a 5xx.</exception>
    Task<AiResult> GenerateAsync(AiPrompt prompt, CancellationToken ct);
}

internal class AiException(string message, Exception? inner = null) : Exception(message, inner);
internal sealed class AiQuotaException(string message) : AiException(message);
internal sealed class AiCapException(int cap) : AiException($"Request cap of {cap} per run reached.");
internal sealed class AiCallException(string message, int? status = null, Exception? inner = null) : AiException(message, inner)
{
    public int? StatusCode { get; } = status;
}

/// <summary>
/// Enrichment settings. Everything but the key comes from configuration (environment or user-secrets);
/// the key comes from the environment variable <see cref="ApiKeyVariable"/> only and is never logged.
/// </summary>
internal sealed record AiOptions
{
    public const string ApiKeyVariable = "GEMINI_API_KEY";
    public const string ModelVariable = "AI_MODEL";
    public const string MaxRequestsVariable = "AI_MAX_REQUESTS_PER_RUN";
    public const string MaxRequestsPerDayVariable = "AI_MAX_REQUESTS_PER_DAY";
    public const string BatchSizeVariable = "AI_BATCH_SIZE";
    public const string SummariesVariable = "AI_SUMMARIES_ENABLED";
    public const string PriceInVariable = "AI_PRICE_IN_PER_MTOK";
    public const string PriceOutVariable = "AI_PRICE_OUT_PER_MTOK";
    public const string FreeTierVariable = "AI_FREE_TIER";

    /// <summary>
    /// PLACEHOLDER, NOT VERIFIED: the owner confirms the model id (non-preview, free tier) at gate G1,
    /// against the current Gemini model list, before the first real run.
    /// </summary>
    public const string DefaultModel = "gemini-2.5-flash-lite";

    /// <summary>
    /// Non-preview models the client may call. Anything else is refused, and so is any id containing
    /// "preview", "exp" or "latest" (an alias can point at a preview). Adding one is a code change.
    /// Lite models only: the request sends no <c>thinkingConfig</c>, so a thinking model would bill its
    /// thinking as output and could truncate the JSON. Whether Flash-Lite thinks by default is for the
    /// owner's G1 check (thinking tokens are already counted as output in the log).
    /// </summary>
    public static readonly IReadOnlySet<string> AllowedModels = new HashSet<string>(StringComparer.Ordinal)
    {
        "gemini-2.5-flash-lite", "gemini-2.0-flash-lite",
    };

    /// <summary>
    /// PLACEHOLDER list prices in USD per 1M tokens (Gemini 2.5 Flash-Lite paid tier, text, as last
    /// known; unverified). Used only to log what a paid run would cost: the free tier bills $0.
    /// </summary>
    public const decimal DefaultPriceIn = 0.10m, DefaultPriceOut = 0.40m;

    public string Model { get; init; } = DefaultModel;
    public int MaxRequestsPerRun { get; init; } = 15;
    public int MaxRequestsPerDay { get; init; } = 60;
    public int BatchSize { get; init; } = 30;
    public bool SummariesEnabled { get; init; }
    public decimal PriceInPerMTok { get; init; } = DefaultPriceIn;
    public decimal PriceOutPerMTok { get; init; } = DefaultPriceOut;
    public bool FreeTier { get; init; } = true;
    /// <summary>With the 5 min run budget and one 5xx retry, a run ends within about 7 min (the step's timeout).</summary>
    public TimeSpan RequestTimeout { get; init; } = TimeSpan.FromSeconds(45);
    public TimeSpan RetryDelay { get; init; } = TimeSpan.FromSeconds(3);

    /// <summary>The enrich run stops starting requests after this (inside the workflow step's timeout).</summary>
    public TimeSpan RunBudget { get; init; } = TimeSpan.FromMinutes(5);

    /// <exception cref="InvalidOperationException">Any setting is invalid (all problems in one message).</exception>
    public static AiOptions FromConfig(Func<string, string?> config) =>
        Parse(config) is (var o, null) ? o : throw new InvalidOperationException(Parse(config).Error);

    /// <summary>
    /// Every setting, each falling back to its default when invalid, plus one message naming the bad
    /// ones (null when all are fine). Lets <c>enrich</c> still re-apply cached labels and log the failure.
    /// </summary>
    public static (AiOptions Options, string? Error) Parse(Func<string, string?> config)
    {
        var errors = new List<string>();
        T Try<T>(Func<T> read, T fallback)
        {
            try { return read(); }
            catch (InvalidOperationException e) { errors.Add(e.Message); return fallback; }
        }
        var model = config(ModelVariable) is { Length: > 0 } m ? m.Trim() : DefaultModel;
        var o = new AiOptions
        {
            Model = Try(() => { CheckModel(model); return model; }, DefaultModel),
            MaxRequestsPerRun = Try(() => Int(config, MaxRequestsVariable, 15, 1, 100), 15),
            MaxRequestsPerDay = Try(() => Int(config, MaxRequestsPerDayVariable, 60, 1, 1000), 60),
            BatchSize = Try(() => Int(config, BatchSizeVariable, 30, 25, 40), 30),
            SummariesEnabled = Try(() => Bool(config, SummariesVariable, false), false),
            PriceInPerMTok = Try(() => Price(config, PriceInVariable, DefaultPriceIn), DefaultPriceIn),
            PriceOutPerMTok = Try(() => Price(config, PriceOutVariable, DefaultPriceOut), DefaultPriceOut),
            FreeTier = Try(() => Bool(config, FreeTierVariable, true), true),
        };
        return (o, errors.Count == 0 ? null : "Invalid AI settings: " + string.Join(" ", errors));
    }

    /// <exception cref="InvalidOperationException">The model id isn't on the allowlist, or looks like a preview.</exception>
    public static void CheckModel(string model)
    {
        // Echo the value only if it looks like a model id, so a key pasted into AI_MODEL is never printed.
        var shown = model.Length <= 60 && model.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c) || c is '-' or '.') ? model : "(value hidden)";
        var lower = model.ToLowerInvariant();
        if (lower.Contains("preview", StringComparison.Ordinal) || lower.Contains("exp", StringComparison.Ordinal)
            || lower.Contains("latest", StringComparison.Ordinal))
            throw new InvalidOperationException($"{ModelVariable} '{shown}' is a preview, experimental or alias model; refused.");
        if (!AllowedModels.Contains(model))
            throw new InvalidOperationException(
                $"{ModelVariable} '{shown}' is not on the allowlist ({string.Join(", ", AllowedModels.Order(StringComparer.Ordinal))}).");
    }

    public decimal CostUsd(int tokensIn, int tokensOut) =>
        Math.Round((tokensIn * PriceInPerMTok + tokensOut * PriceOutPerMTok) / 1_000_000m, 6);

    private static int Int(Func<string, string?> config, string name, int fallback, int min, int max) =>
        config(name) is not { Length: > 0 } raw ? fallback
        : int.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var v) && v >= min && v <= max ? v
        : throw new InvalidOperationException($"{name} must be a whole number from {min} to {max}.");

    private static bool Bool(Func<string, string?> config, string name, bool fallback) =>
        config(name) is not { Length: > 0 } raw ? fallback
        : raw.Trim().ToLowerInvariant() switch
        {
            "true" or "1" => true,
            "false" or "0" => false,
            _ => throw new InvalidOperationException($"{name} must be true or false."),
        };

    private static decimal Price(Func<string, string?> config, string name, decimal fallback) =>
        config(name) is not { Length: > 0 } raw ? fallback
        : decimal.TryParse(raw, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var v) && v <= 1000 ? v
        : throw new InvalidOperationException($"{name} must be a USD price per 1M tokens, e.g. 0.10.");
}
