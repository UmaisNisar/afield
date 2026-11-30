using System.Text;

namespace Afield.Domain;

/// <summary>The eight category families (DESIGN_SYSTEM.md §1). Keys are kebab-case.</summary>
public enum EventCategory
{
    MusicNightlife,
    ArtsExhibitions,
    StageScreen,
    FoodMarkets,
    OutdoorsActive,
    LearnMake,
    CommunityCulture,
    Family,
}

/// <summary>Lifecycle of a canonical event. <see cref="Unlisted"/> = gone from every source.</summary>
public enum EventStatus { Scheduled, Cancelled, Postponed, SoldOut, MovedOnline, Unlisted }

/// <summary>Single = one occurrence, Run = spans a date range, Series = recurring.</summary>
public enum EventKind { Single, Run, Series }

/// <summary>Pwyc = pay what you can. Unknown is a real state, never guessed away.</summary>
public enum PriceStatus { Free, Paid, Pwyc, Unknown }

/// <summary>
/// Stable string keys for the enums. These are the Postgres enum labels in
/// db/migrations/0002_core_schema.sql, and an integration test keeps the two in step.
/// </summary>
public static class EnumKeys
{
    public static string Key(this EventCategory value) => FromPascal(value.ToString(), '-');
    public static string Key(this EventStatus value) => FromPascal(value.ToString(), '_');
    public static string Key(this EventKind value) => FromPascal(value.ToString(), '_');
    public static string Key(this PriceStatus value) => FromPascal(value.ToString(), '_');

    private static string FromPascal(string pascal, char separator)
    {
        var sb = new StringBuilder(pascal.Length + 4);
        for (var i = 0; i < pascal.Length; i++)
        {
            if (i > 0 && char.IsUpper(pascal[i])) sb.Append(separator);
            sb.Append(char.ToLowerInvariant(pascal[i]));
        }
        return sb.ToString();
    }
}
