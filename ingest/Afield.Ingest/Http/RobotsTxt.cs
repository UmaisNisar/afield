using System.Text.RegularExpressions;

namespace Afield.Ingest.Http;

/// <summary>
/// A minimal robots.txt reader (RFC 9309): the group for our product token <c>afield</c>, else
/// <c>*</c>; Allow/Disallow with <c>*</c> and <c>$</c>; the longest match wins, Allow on a tie.
/// Used only for page-based sources (<c>jsonld_page</c>, <c>ics</c>).
/// </summary>
internal sealed class RobotsTxt
{
    public const string ProductToken = "afield";

    public static RobotsTxt AllowAll { get; } = new([]);
    public static RobotsTxt DisallowAll { get; } = new([new Rule(false, "/", MatchAll())]);

    private readonly IReadOnlyList<Rule> _rules;

    private RobotsTxt(IReadOnlyList<Rule> rules) => _rules = rules;

    private sealed record Rule(bool Allow, string Pattern, Regex Regex);

    public static RobotsTxt Parse(string text)
    {
        // Groups: one or more user-agent lines followed by rules.
        var groups = new List<(List<string> Agents, List<Rule> Rules)>();
        (List<string> Agents, List<Rule> Rules)? current = null;
        var lastWasAgent = false;
        foreach (var rawLine in text.Split('\n'))
        {
            var line = rawLine.Split('#', 2)[0].Trim();
            var colon = line.IndexOf(':', StringComparison.Ordinal);
            if (colon <= 0) continue;
            var field = line[..colon].Trim().ToLowerInvariant();
            var value = line[(colon + 1)..].Trim();

            if (field == "user-agent")
            {
                if (current is null || !lastWasAgent)
                {
                    current = ([], []);
                    groups.Add(current.Value);
                }
                current.Value.Agents.Add(value.ToLowerInvariant());
                lastWasAgent = true;
                continue;
            }

            lastWasAgent = false;
            if (current is null || field is not ("allow" or "disallow")) continue;
            if (value.Length == 0) continue; // "Disallow:" with no path allows everything
            current.Value.Rules.Add(new Rule(field == "allow", value, ToRegex(value)));
        }

        var mine = groups.Where(g => g.Agents.Any(a => a == ProductToken)).ToList();
        if (mine.Count == 0) mine = [.. groups.Where(g => g.Agents.Contains("*"))];
        return new RobotsTxt([.. mine.SelectMany(g => g.Rules)]);
    }

    public bool IsAllowed(Uri url)
    {
        var path = url.PathAndQuery;
        Rule? best = null;
        foreach (var rule in _rules)
        {
            if (!rule.Regex.IsMatch(path)) continue;
            if (best is null || rule.Pattern.Length > best.Pattern.Length
                || (rule.Pattern.Length == best.Pattern.Length && rule.Allow))
                best = rule;
        }
        return best?.Allow ?? true;
    }

    private static Regex ToRegex(string pattern)
    {
        var anchored = pattern.EndsWith('$');
        var body = anchored ? pattern[..^1] : pattern;
        var regex = "^" + string.Join(".*", body.Split('*').Select(Regex.Escape)) + (anchored ? "$" : "");
        return new Regex(regex, RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
    }

    private static Regex MatchAll() => new("^", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
}
