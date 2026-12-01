using System.Globalization;
using System.Text;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Afield.Domain;

namespace Afield.Sources.TplEvents;

/// <summary>One row of the TPL programs datastore table (one occurrence). Field names checked on 2026-12-01.</summary>
internal sealed class TplRow
{
    [JsonPropertyName("EventID")] public string? EventId { get; set; }
    public string? Title { get; set; }

    /// <summary>Toronto wall clock without an offset, e.g. <c>2026-12-12T14:00:00</c>.</summary>
    public string? StartTime { get; set; }
    public string? EndTime { get; set; }

    /// <summary>A branch name, sometimes with " - Closed", or the literal "None".</summary>
    public string? LocationName { get; set; }

    public string? Audiences { get; set; }

    /// <summary>"English", "French" or "English, French".</summary>
    public string? Languages { get; set; }
    public string? EventTypes { get; set; }
    public string? IsRecurring { get; set; }

    /// <summary>ACTIVE, UPCOMING or ENDED on 2026-11-30 (no cancel value seen).</summary>
    public string? Status { get; set; }
}

internal sealed record TplBranch(string Name, string? Address, double? Latitude, double? Longitude);

internal static partial class TplMapping
{
    /// <summary>
    /// Audience rule. The real distinct values (2026-11-30, 6,293 rows) are "Adults (18+)", "Older Adults",
    /// "Younger Adults (18-24)", "Teens (13-17)", "School Age Children (6-12)" and "Preschool Children
    /// (0-5)"; no all-ages or family value exists yet. A row is kept when any of its comma-separated
    /// audiences mentions adult, teen, all ages or family, so children-only rows are dropped and a
    /// future "All Ages" or "Families" value passes without a code change.
    /// </summary>
    public static bool PassesAudience(string? audiences) =>
        Split(audiences).Any(a =>
            a.Contains("adult", StringComparison.OrdinalIgnoreCase)
            || a.Contains("teen", StringComparison.OrdinalIgnoreCase)
            || a.Contains("all ages", StringComparison.OrdinalIgnoreCase)
            || a.Contains("famil", StringComparison.OrdinalIgnoreCase));

    /// <summary>
    /// Every <c>EventTypes</c> value seen (29), in priority order: the first one an event carries wins.
    /// "Arts &amp; Entertainment" and "Culture" are tagged loosely (chess clubs, conversation circles),
    /// so they come last. Library programming is mostly Learn &amp; make (DESIGN_SYSTEM.md §1).
    /// </summary>
    public static IReadOnlyList<(string Value, EventCategory? Category)> CategoryTable { get; } =
    [
        ("Exhibits", EventCategory.ArtsExhibitions),
        ("Reading Programs & Storytimes", EventCategory.Family),
        ("Author Talks & Lectures", EventCategory.LearnMake),
        ("Book Clubs", EventCategory.LearnMake),
        ("Book Clubs & Writers Groups", EventCategory.LearnMake),
        ("Writing Groups", EventCategory.LearnMake),
        ("Crafts & Hobbies", EventCategory.LearnMake),
        ("3D Printing", EventCategory.LearnMake),
        ("Fabrication Studio", EventCategory.LearnMake),
        ("Coding & Robotics", EventCategory.LearnMake),
        ("Science & Engineering", EventCategory.LearnMake),
        ("Artificial Intelligence", EventCategory.LearnMake),
        ("Audio & Visual", EventCategory.LearnMake),
        ("Computer Basics & Office Software", EventCategory.LearnMake),
        ("Digital Safety", EventCategory.LearnMake),
        ("Language Learning", EventCategory.LearnMake),
        ("Conversation Circles", EventCategory.LearnMake),
        ("Personal Development", EventCategory.LearnMake),
        ("Personal Finance", EventCategory.LearnMake),
        ("Career & Job Search", EventCategory.LearnMake),
        ("Small Business & Entrepreneurship", EventCategory.LearnMake),
        ("Health & Wellness", EventCategory.LearnMake),
        ("History & Genealogy", EventCategory.LearnMake),
        ("Nature & the Environment", EventCategory.LearnMake),
        ("Library Visits & Tours", EventCategory.LearnMake),
        ("Games & Sports", EventCategory.CommunityCulture),
        ("Civic & Community Engagement", EventCategory.CommunityCulture),
        ("Arts & Entertainment", EventCategory.CommunityCulture),
        ("Culture", EventCategory.CommunityCulture),
    ];

    public static EventCategory? MapCategory(IReadOnlyCollection<string> types)
    {
        foreach (var (value, category) in CategoryTable)
        {
            if (category is not null && types.Contains(value, StringComparer.OrdinalIgnoreCase)) return category;
        }
        return null;
    }

    /// <summary>No cancel value is in the feed yet; ENDED shows up on future dates and its meaning is unverified, so it stays Scheduled.</summary>
    public static EventStatus MapStatus(string? status)
    {
        if (status?.Contains("cancel", StringComparison.OrdinalIgnoreCase) == true) return EventStatus.Cancelled;
        if (status?.Contains("postpone", StringComparison.OrdinalIgnoreCase) == true) return EventStatus.Postponed;
        return EventStatus.Scheduled;
    }

    /// <summary>Comma-separated list, trimmed, with the zero-width spaces the feed carries removed.</summary>
    public static IReadOnlyList<string> Split(string? list) =>
        (list ?? "").Split(',').Select(s => s.Replace("​", "", StringComparison.Ordinal).Trim())
            .Where(s => s.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    /// <summary>
    /// Branch join key. Event rows say "Dufferin/St.Clair", "Cedarbrae - Closed", "Daniel G. Hill"; the
    /// branch file says "Dufferin/St. Clair", "Cedarbrae", "Daniel G. Hill (formely Jane/Dundas)". Drop a
    /// " - Closed" suffix and any "(…)", then keep letters and digits only, lower-cased.
    /// </summary>
    public static string BranchKey(string name)
    {
        var s = ClosedSuffix().Replace(Parenthetical().Replace(name, ""), "");
        var sb = new StringBuilder(s.Length);
        foreach (var c in s.Normalize(NormalizationForm.FormD))
        {
            if (char.IsLetterOrDigit(c)) sb.Append(char.ToLowerInvariant(c));
        }
        return sb.ToString();
    }

    public static bool IsClosedListing(string? location) => location is not null && ClosedSuffix().IsMatch(location);

    /// <summary>"None" is how the feed writes "no branch".</summary>
    public static bool HasLocation(string? location) =>
        !string.IsNullOrWhiteSpace(location) && !string.Equals(location.Trim(), "None", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The feed names branches bare ("Weston", "City Hall"), which reads as a neighbourhood or a
    /// building on a card. Add "Library" unless the name already says it ("Toronto Reference Library").
    /// </summary>
    public static string VenueName(string location)
    {
        var name = location.Trim();
        return name.Contains("Library", StringComparison.OrdinalIgnoreCase) ? name : $"{name} Library";
    }

    public static string TitleKey(string title) => WhiteSpace().Replace(title.Trim(), " ").ToLowerInvariant();

    public static DateTime? ParseLocal(string? value) =>
        DateTime.TryParseExact(value, "yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d : null;

    [GeneratedRegex(@"\s*-\s*closed\s*$", RegexOptions.IgnoreCase)]
    private static partial Regex ClosedSuffix();

    [GeneratedRegex(@"\([^)]*\)")]
    private static partial Regex Parenthetical();

    [GeneratedRegex(@"\s+")]
    private static partial Regex WhiteSpace();
}
