using System.Globalization;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace Afield.Ingest.Rules;

/// <summary>Pure text helpers behind <see cref="Normaliser"/>, <see cref="DedupScorer"/> and <see cref="QualityScorer"/>.</summary>
internal static partial class TextRules
{
    /// <summary>Short acronyms that stay upper-case when a shouted title is de-capitalised.</summary>
    private static readonly HashSet<string> Acronyms = new(StringComparer.OrdinalIgnoreCase)
    {
        "ROM", "AGO", "TIFF", "DJ", "DJS", "TTC", "TSO", "COC", "CN", "CNE", "NBA", "NHL", "MLS", "WNBA", "CFL",
        "NYE", "TMU", "OCAD", "CBC", "EDM", "MC", "VIP", "LGBTQ", "LGBTQ2S", "BIPOC", "UK", "USA", "II", "III", "IV",
    };

    private static readonly HashSet<string> SmallWords = new(StringComparer.Ordinal)
    {
        "a", "an", "the", "and", "or", "of", "in", "on", "at", "to", "for", "with", "by", "vs",
    };

    private static readonly HashSet<string> MatchStopWords = new(StringComparer.Ordinal)
    {
        "presents", "tickets", "the", "a", "an", "tour",
    };

    private static readonly HashSet<string> BareHeads = new(StringComparer.OrdinalIgnoreCase)
    {
        "live", "event", "events", "concert", "show", "tickets",
    };

    private static readonly string[] VenueSeparators = [" at ", " @ ", " – ", " — ", " - ", " | "];

    // ---- Whitespace and case ---------------------------------------------------------------------

    public static string CollapseSpaces(string s) => SpacesRegex().Replace(s, " ").Trim();

    /// <summary>
    /// True when the title is shouted: at least 4 letters outside known acronyms, and 80 % or more
    /// of those letters upper-case. "TIFF" or "ROM Friday Nights" are not shouting.
    /// </summary>
    public static bool IsShouting(string title)
    {
        int letters = 0, upper = 0;
        foreach (Match word in LetterRunRegex().Matches(title))
        {
            if (Acronyms.Contains(word.Value)) continue;
            foreach (var c in word.Value)
            {
                letters++;
                if (char.IsUpper(c)) upper++;
            }
        }
        return letters >= 4 && upper >= letters * 0.8;
    }

    /// <summary>Title-cases a shouted title, keeping acronyms upper-case and small words lower.</summary>
    public static string DeShout(string title)
    {
        var words = title.Split(' ');
        for (var i = 0; i < words.Length; i++)
        {
            var w = words[i];
            var core = LetterRunRegex().Match(w).Value;
            if (core.Length > 0 && Acronyms.Contains(core) && core.Length == w.Count(char.IsLetter))
                continue;
            var lower = w.ToLowerInvariant();
            if (i > 0 && SmallWords.Contains(lower))
            {
                words[i] = lower;
                continue;
            }
            // Capitalise the first letter of each hyphen-separated part: "HIP-HOP" -> "Hip-Hop", "90S" -> "90s".
            words[i] = string.Join('-', lower.Split('-').Select(CapitaliseLeadingLetter));
        }
        return string.Join(' ', words);
    }

    private static string CapitaliseLeadingLetter(string part)
    {
        for (var i = 0; i < part.Length; i++)
        {
            if (char.IsLetter(part[i]))
                return part[..i] + char.ToUpperInvariant(part[i]) + part[(i + 1)..];
            if (char.IsDigit(part[i])) return part;
        }
        return part;
    }

    // ---- Titles ----------------------------------------------------------------------------------

    /// <summary>Removes leading emoji, symbols, joiners and decorative punctuation ("★ ", "🎉🎉 ", "~~ ").</summary>
    public static string StripLeadingDecoration(string s)
    {
        var i = 0;
        while (i < s.Length)
        {
            if (!Rune.TryGetRuneAt(s, i, out var rune)) { i++; continue; }   // lone surrogate
            if (!IsDecoration(rune)) break;
            i += rune.Utf16SequenceLength;
        }
        return s[i..];
    }

    private static bool IsDecoration(Rune r)
    {
        if (Rune.IsWhiteSpace(r)) return true;
        if (r.IsAscii) return "*~•|>-=_+".Contains((char)r.Value, StringComparison.Ordinal);
        return Rune.GetUnicodeCategory(r) switch
        {
            UnicodeCategory.OtherSymbol or UnicodeCategory.ModifierSymbol or UnicodeCategory.MathSymbol
                or UnicodeCategory.Format or UnicodeCategory.NonSpacingMark or UnicodeCategory.EnclosingMark
                or UnicodeCategory.PrivateUse or UnicodeCategory.DashPunctuation => true,
            _ => r.Value is 0x2022 or 0x00B7,   // bullets
        };
    }

    /// <summary>
    /// Drops " at {venue}", " @ {venue}", " – {venue}" when the suffix is the event's own venue
    /// (compared via <see cref="VenueMatchName"/>). Anything else is left alone.
    /// </summary>
    public static string StripVenueSuffix(string title, string? venueName)
    {
        var venue = VenueMatchName(venueName);
        if (venue is null) return title;
        foreach (var sep in VenueSeparators)
        {
            for (var idx = title.IndexOf(sep, StringComparison.OrdinalIgnoreCase); idx > 0;
                 idx = title.IndexOf(sep, idx + 1, StringComparison.OrdinalIgnoreCase))
            {
                var head = title[..idx].TrimEnd();
                if (VenueMatchName(title[(idx + sep.Length)..]) != venue) continue;
                head = head.TrimEnd(' ', '-', '–', '—', '|', ':', ',');
                // Keep "Live at Massey Hall": a bare "Live" or "Concert" is not a better title.
                return head.Count(char.IsLetterOrDigit) >= 3 && !BareHeads.Contains(head) ? head : title;
            }
        }
        return title;
    }

    /// <summary>Lower-case, diacritics folded, "&amp;" as "and", punctuation and the word "the" removed.</summary>
    public static string? VenueMatchName(string? venue)
    {
        if (string.IsNullOrWhiteSpace(venue)) return null;
        var words = Words(venue).Where(w => w != "the");
        var joined = string.Join(' ', words);
        return joined.Length == 0 ? null : joined;
    }

    /// <summary>
    /// The title for similarity: folded, lower-case, punctuation gone, and the stop phrases
    /// ("presents", "live at", "live in concert", "tickets", articles, "tour", years) removed.
    /// Falls back to all words when nothing else is left.
    /// </summary>
    public static string MatchTitle(string title)
    {
        var words = Words(title);
        var kept = new List<string>(words.Count);
        // "Live Nation Presents: X" -> "X": what comes before "presents" is the promoter, not the event.
        var presents = words.IndexOf("presents");
        for (var i = presents >= 0 && presents < words.Count - 1 ? presents + 1 : 0; i < words.Count; i++)
        {
            if (words[i] == "live" && i + 2 < words.Count && words[i + 1] == "in" && words[i + 2] == "concert") { i += 2; continue; }
            if (words[i] == "live" && i + 1 < words.Count && words[i + 1] == "at") { i++; continue; }
            if (MatchStopWords.Contains(words[i]) || YearRegex().IsMatch(words[i])) continue;
            kept.Add(words[i]);
        }
        return string.Join(' ', kept.Count > 0 ? kept : words);
    }

    /// <summary>ASCII kebab-case, diacritics folded, at most 80 chars (cut at a hyphen when possible).</summary>
    public static string Slug(string title)
    {
        var slug = string.Join('-', Words(title).Select(AsciiOnly).Where(w => w.Length > 0));
        if (slug.Length > 80)
        {
            var cut = slug.LastIndexOf('-', 80);
            slug = (cut > 40 ? slug[..cut] : slug[..80]).TrimEnd('-');
        }
        return slug.Length == 0 ? "event" : slug;
    }

    /// <summary>Lower-case kebab key for a subcategory ("Night Market" -> "night-market"), or null when nothing is left.</summary>
    public static string? KebabKey(string value)
    {
        var key = string.Join('-', Words(value).Select(AsciiOnly).Where(w => w.Length > 0));
        return key.Length == 0 ? null : key;
    }

    /// <summary>Lower-case, folded, alphanumeric words, with "&amp;" read as "and" and apostrophes joined ("Don't" -> "dont").</summary>
    public static List<string> Words(string text)
    {
        var folded = Fold(text).ToLowerInvariant().Replace("&", " and ", StringComparison.Ordinal);
        folded = ApostropheRegex().Replace(folded, "");
        return [.. NonWordRegex().Split(folded).Where(w => w.Length > 0)];
    }

    /// <summary>Strips diacritics and expands the letters NFD can't split (ß, æ, ø, ł…).</summary>
    public static string Fold(string text)
    {
        var sb = new StringBuilder(text.Length);
        foreach (var c in text.Normalize(NormalizationForm.FormD))
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) == UnicodeCategory.NonSpacingMark) continue;
            sb.Append(c switch
            {
                'ß' => "ss", 'æ' => "ae", 'Æ' => "AE", 'œ' => "oe", 'Œ' => "OE", 'ø' => "o", 'Ø' => "O",
                'ł' => "l", 'Ł' => "L", 'đ' => "d", 'Đ' => "D", 'þ' => "th", 'Þ' => "TH",
                _ => c.ToString(),
            });
        }
        return sb.ToString().Normalize(NormalizationForm.FormC);
    }

    private static string AsciiOnly(string word) => new([.. word.Where(char.IsAsciiLetterOrDigit)]);

    // ---- HTML -> plain text -----------------------------------------------------------------------

    /// <summary>
    /// Sanitises source HTML or text to plain text: scripts/styles/comments dropped, block tags to
    /// line breaks, every other tag stripped, entities decoded, spaces collapsed, at most one blank
    /// line in a row. Null when nothing is left.
    /// </summary>
    public static string? HtmlToText(string? html)
    {
        if (string.IsNullOrWhiteSpace(html)) return null;
        var s = DropBlocksRegex().Replace(html, "");
        s = BreakRegex().Replace(s, "\n");
        s = ParagraphRegex().Replace(s, "\n\n");
        s = ListItemRegex().Replace(s, "\n");
        s = TagRegex().Replace(s, "");
        // Decode, then strip again: double-escaped sources ("&lt;b&gt;") would otherwise leak tags as text.
        s = TagRegex().Replace(WebUtility.HtmlDecode(s), "");
        s = s.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
        s = HorizontalSpaceRegex().Replace(s, " ");
        s = SpaceAroundNewlineRegex().Replace(s, "\n");
        s = ManyNewlinesRegex().Replace(s, "\n\n").Trim();
        return s.Length == 0 ? null : s;
    }

    /// <summary>One paragraph of at most <paramref name="max"/> chars, cut at a word boundary with "…".</summary>
    public static string? Truncate(string? text, int max)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        var s = CollapseSpaces(text.Replace('\n', ' '));
        if (s.Length <= max) return s;
        var cut = s.LastIndexOf(' ', max - 1);
        var head = (cut > max / 2 ? s[..cut] : s[..(max - 1)]).TrimEnd(' ', ',', ';', ':', '-', '–');
        return head + "…";
    }

    // ---- URLs -------------------------------------------------------------------------------------

    /// <summary>The URL when it is an absolute https URL with a host, else null. http is never upgraded.</summary>
    public static string? HttpsOnly(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return null;
        var trimmed = url.Trim();
        return Uri.TryCreate(trimmed, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps && uri.Host.Length > 0
            ? trimmed : null;
    }

    /// <summary>
    /// Comparable ticket URL: no scheme, lower-case host without "www.", no tracking params
    /// (utm_*, fbclid, gclid, ref), no fragment, no trailing slash. Path case is kept.
    /// </summary>
    public static string? TicketUrlMatch(string? httpsUrl)
    {
        if (httpsUrl is null || !Uri.TryCreate(httpsUrl, UriKind.Absolute, out var uri)) return null;
        var host = uri.Host.ToLowerInvariant();
        if (host.StartsWith("www.", StringComparison.Ordinal)) host = host[4..];
        if (!uri.IsDefaultPort) host += ":" + uri.Port.ToString(CultureInfo.InvariantCulture);
        var path = uri.AbsolutePath.TrimEnd('/');
        var kept = uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries).Where(p =>
        {
            var key = p.Split('=', 2)[0].ToLowerInvariant();
            return !key.StartsWith("utm_", StringComparison.Ordinal) && key is not ("fbclid" or "gclid" or "ref");
        }).ToList();
        return host + path + (kept.Count > 0 ? "?" + string.Join('&', kept) : "");
    }

    // ---- Tokens -----------------------------------------------------------------------------------

    /// <summary>Token Jaccard on the first 300 chars of each side; 0 when either is missing or empty.</summary>
    public static double DescriptionJaccard(string? a, string? b)
    {
        if (string.IsNullOrWhiteSpace(a) || string.IsNullOrWhiteSpace(b)) return 0;
        var ta = Words(a.Length > 300 ? a[..300] : a).ToHashSet(StringComparer.Ordinal);
        var tb = Words(b.Length > 300 ? b[..300] : b).ToHashSet(StringComparer.Ordinal);
        if (ta.Count == 0 || tb.Count == 0) return 0;
        var common = ta.Count(tb.Contains);
        return (double)common / (ta.Count + tb.Count - common);
    }

    [GeneratedRegex(@"\s+")] private static partial Regex SpacesRegex();
    [GeneratedRegex(@"\p{L}+")] private static partial Regex LetterRunRegex();
    [GeneratedRegex(@"[^\p{L}\p{Nd}]+")] private static partial Regex NonWordRegex();
    [GeneratedRegex(@"['’‘`]")] private static partial Regex ApostropheRegex();
    [GeneratedRegex(@"^(19|20)\d\d$")] private static partial Regex YearRegex();
    [GeneratedRegex(@"<(script|style)\b[^>]*>.*?</\1\s*>|<!--.*?-->", RegexOptions.IgnoreCase | RegexOptions.Singleline)]
    private static partial Regex DropBlocksRegex();
    [GeneratedRegex(@"<br\s*/?>", RegexOptions.IgnoreCase)] private static partial Regex BreakRegex();
    [GeneratedRegex(@"</?(p|div|h[1-6]|blockquote|section|article|table|tr)\b[^>]*>", RegexOptions.IgnoreCase)]
    private static partial Regex ParagraphRegex();
    // An opening li/ul/ol or a closing ul/ol starts a new line; a closing li adds nothing.
    [GeneratedRegex(@"<(li|ul|ol)\b[^>]*>|</(ul|ol)\s*>", RegexOptions.IgnoreCase)] private static partial Regex ListItemRegex();
    [GeneratedRegex(@"</?[a-zA-Z!][^>]*>")] private static partial Regex TagRegex();
    [GeneratedRegex(@"[^\S\n]+")] private static partial Regex HorizontalSpaceRegex();
    [GeneratedRegex(@" ?\n ?")] private static partial Regex SpaceAroundNewlineRegex();
    [GeneratedRegex(@"\n{3,}")] private static partial Regex ManyNewlinesRegex();
}
