using System.Globalization;
using System.Text;

namespace Afield.Ingest.Enrichment;

/// <summary>
/// Grounding check for an AI summary of a title-only event (plan decision 3, hard rule 1). It is
/// deliberately conservative: a summary passes only if EVERY word is either in the input (title,
/// venue, category label, source tags) or in a short list of neutral connecting words, so a claim
/// that isn't in the listing has no words to be written with. On top of that it rejects outright:
/// any digit (times, dates, ages, prices), currency and other symbols, URLs and e-mail, number
/// words, price and requirement words even when the title has them ("free", "registration"),
/// a capitalised word the input doesn't have (a name), more than one sentence, and over
/// <see cref="MaxLength"/> characters. A rejected summary is dropped, never repaired.
/// </summary>
internal static class SummaryValidator
{
    public const int MaxLength = 140;
    public const int MinLength = 12;

    /// <summary>
    /// Neutral words a restatement needs. No word here can state a fact about the event, and none says
    /// who may come or who it is for ("anyone", "all", "you", "join", "people", "beginners", "families"
    /// are deliberately absent: an audience word must come from the input).
    /// </summary>
    private static readonly HashSet<string> Connectives = new(StringComparer.Ordinal)
    {
        "a", "an", "the", "and", "or", "of", "at", "in", "on", "for", "with", "about", "to", "from", "by", "into",
        "this", "that", "its", "their", "it", "is", "are", "be",
        "event", "session", "program", "programme", "gathering", "activity", "activities",
        "explore", "discover", "focused", "featuring", "themed", "around", "things",
        "hosted", "held", "offered", "part", "listing", "related",
    };

    /// <summary>Rejected even when the input contains them: prices, requirements, numbers, schedule words.</summary>
    private static readonly HashSet<string> Forbidden = new(StringComparer.Ordinal)
    {
        "free", "price", "prices", "priced", "cost", "costs", "fee", "fees", "paid", "pay", "pwyc", "donation", "ticket",
        "tickets", "admission", "cheap", "discount", "registration", "register", "registered", "required", "require",
        "requires", "rsvp", "booking", "reserve", "reservation", "signup", "mandatory", "limited", "space",
        "spaces", "seats", "bring", "materials", "provided", "included", "ages", "aged", "age",
        "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "dozen",
        "hundred", "thousand", "first", "second", "third", "half", "once", "twice",
        "today", "tonight", "tomorrow", "daily", "weekly", "monthly", "am", "pm", "noon", "midnight",
        "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
        "best", "popular", "famous", "award", "renowned", "sold", "everyone", "anyone", "guaranteed", "welcome", "welcomes",
    };

    /// <returns>Null when the summary passes; otherwise the reason it was rejected.</returns>
    public static string? Check(string? summary, EnrichInput input)
    {
        if (summary is null) return "empty";
        var s = summary.Trim();
        if (s.Length < MinLength) return "too_short";
        if (s.Length > MaxLength) return "too_long";

        var lower = s.ToLowerInvariant();
        if (lower.Contains("http", StringComparison.Ordinal) || lower.Contains("www", StringComparison.Ordinal)
            || lower.Contains('@', StringComparison.Ordinal) || lower.Contains(".com", StringComparison.Ordinal)
            || lower.Contains(".ca", StringComparison.Ordinal) || lower.Contains(".org", StringComparison.Ordinal))
            return "url_or_email";
        foreach (var c in s)
        {
            if (char.IsDigit(c) || CharUnicodeInfo.GetUnicodeCategory(c) is UnicodeCategory.OtherNumber or UnicodeCategory.LetterNumber)
                return "digit";
            if (char.IsLetter(c) || c is ' ' or ',' or '.' or '\'' or '’' or '-' or '&') continue;
            return c is '$' or '€' or '£' or '¢' or '¥' ? "currency" : "symbol";
        }
        var body = s.TrimEnd('.');
        if (body.Contains('.', StringComparison.Ordinal)) return "more_than_one_sentence";

        var inputWords = Words(string.Join(' ', [input.Title, input.VenueName ?? "", Vocabulary.FamilyLabel(input.Category),
            input.Category, .. input.Tags])).ToList();
        var inputLower = inputWords.Select(Stem).ToHashSet(StringComparer.Ordinal);
        var inputExact = inputWords.ToHashSet(StringComparer.Ordinal);

        var words = Words(body).ToList();
        for (var i = 0; i < words.Count; i++)
        {
            var w = words[i];
            var key = Stem(w);
            if (Forbidden.Contains(w.ToLowerInvariant()) || Forbidden.Contains(key)) return "forbidden_word:" + w.ToLowerInvariant();
            // A capitalised word after the first is a name unless the input has it written that way.
            if (i > 0 && char.IsUpper(w[0]) && !inputExact.Contains(w)) return "proper_noun:" + w;
            if (!inputLower.Contains(key) && !Connectives.Contains(key)) return "not_in_input:" + w.ToLowerInvariant();
        }
        return words.Count == 0 ? "empty" : null;
    }

    /// <summary>Words split on anything that isn't a letter, apostrophe or hyphen-inside-a-word; hyphenated tags split too.</summary>
    private static IEnumerable<string> Words(string text)
    {
        var sb = new StringBuilder();
        foreach (var c in text.Replace('’', '\''))
        {
            if (char.IsLetter(c) || c == '\'') sb.Append(c);
            else if (sb.Length > 0) { yield return sb.ToString().Trim('\''); sb.Clear(); }
        }
        if (sb.Length > 0) yield return sb.ToString().Trim('\'');
    }

    /// <summary>Lower case, diacritics kept, possessive and plural "s"/"es" removed: "Books" = "book", "club's" = "club".</summary>
    private static string Stem(string word)
    {
        var w = word.ToLowerInvariant();
        if (w.EndsWith("'s", StringComparison.Ordinal)) w = w[..^2];
        if (w.Length > 4 && w.EndsWith("ies", StringComparison.Ordinal)) return w[..^3] + "y";
        if (w.Length > 4 && (w.EndsWith("ches", StringComparison.Ordinal) || w.EndsWith("shes", StringComparison.Ordinal)
            || w.EndsWith("sses", StringComparison.Ordinal) || w.EndsWith("xes", StringComparison.Ordinal))) return w[..^2];
        if (w.Length > 3 && w.EndsWith('s') && !w.EndsWith("ss", StringComparison.Ordinal)) return w[..^1];
        return w;
    }
}
