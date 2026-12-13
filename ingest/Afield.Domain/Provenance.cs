namespace Afield.Domain;

public enum ProvenanceKind { Source, Venue, Rule, Ai }

/// <summary>
/// Where a value came from (EVENT_DATA_MODEL.md §2): <c>source</c>, <c>venue</c>,
/// <c>rule:&lt;name&gt;</c> or <c>ai:&lt;model&gt;@&lt;yyyy-mm&gt;</c> (M7; older notes say <c>ai:&lt;model-date&gt;</c>).
/// Only source and venue values may be
/// shown as facts; rule and AI values feed ranking only (CLAUDE.md hard rule 5).
/// </summary>
public sealed record Provenance
{
    public static Provenance Source { get; } = new(ProvenanceKind.Source, null);
    public static Provenance Venue { get; } = new(ProvenanceKind.Venue, null);
    public static Provenance Rule(string name) => new(ProvenanceKind.Rule, RequireDetail(name, nameof(name), allowAt: false));
    public static Provenance Ai(string modelDate) => new(ProvenanceKind.Ai, RequireDetail(modelDate, nameof(modelDate), allowAt: true));

    private Provenance(ProvenanceKind kind, string? detail) => (Kind, Detail) = (kind, detail);

    public ProvenanceKind Kind { get; }

    /// <summary>The rule name or AI model-date (e.g. <c>gemini-2.5-flash-lite@2026-12</c>); null for source and venue.</summary>
    public string? Detail { get; }

    /// <summary>True when the value may be displayed as a claim.</summary>
    public bool IsFact => Kind is ProvenanceKind.Source or ProvenanceKind.Venue;

    public static Provenance Parse(string text) => text switch
    {
        "source" => Source,
        "venue" => Venue,
        _ when text.StartsWith("rule:", StringComparison.Ordinal) => Rule(text[5..]),
        _ when text.StartsWith("ai:", StringComparison.Ordinal) => Ai(text[3..]),
        _ => throw new FormatException($"Unknown provenance '{text}'."),
    };

    public override string ToString() => Kind switch
    {
        ProvenanceKind.Source => "source",
        ProvenanceKind.Venue => "venue",
        ProvenanceKind.Rule => $"rule:{Detail}",
        _ => $"ai:{Detail}",
    };

    private static string RequireDetail(string detail, string paramName, bool allowAt)
    {
        if (detail.Length == 0 || !detail.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.' || (allowAt && c == '@')))
            throw new ArgumentException($"Provenance detail must be non-empty [A-Za-z0-9._-{(allowAt ? "@" : "")}], got '{detail}'.", paramName);
        return detail;
    }
}

/// <summary>A value plus where it came from. Serialised as <c>{"v": ..., "p": "..."}</c>.</summary>
public sealed record ProvenancedValue<T>(T Value, Provenance Provenance);
