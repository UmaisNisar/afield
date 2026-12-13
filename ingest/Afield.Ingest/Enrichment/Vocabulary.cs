using Afield.Domain;

namespace Afield.Ingest.Enrichment;

/// <summary>
/// The one place the AI label vocabulary is defined (M7 plan decision 1, EVENT_DATA_MODEL.md §2).
/// <para><b>topics</b>: 1–3 per event from the 31 values below, grouped under the 8 families of
/// <c>web/src/lib/contracts.ts</c> CATEGORIES. A topic may sit outside the event's own family (a
/// library chess club is <c>learn-make</c> with topic <c>games-hobbies</c>). Nothing sensitive
/// (PRIVACY.md §2): no faith, ethnicity, health, sexuality, politics or money topics, because topics
/// feed the device profile and must never describe a trait of a person.</para>
/// <para><b>setting</b>: indoor | outdoor | mixed. <b>social</b>: solo-friendly | social. The model may
/// answer <c>unknown</c> for either, and nothing is stored then (hard rule 1: no guess forced).</para>
/// Changing anything here changes the prompt: bump <see cref="Prompts.ClassifyVersion"/>.
/// </summary>
internal static class Vocabulary
{
    public static readonly IReadOnlyList<(EventCategory Family, string[] Topics)> TopicsByFamily =
    [
        (EventCategory.MusicNightlife,   ["live-music", "classical-music", "dj-dance-party", "music-making"]),
        (EventCategory.ArtsExhibitions,  ["visual-art", "museums-history", "design-architecture"]),
        (EventCategory.StageScreen,      ["theatre", "comedy", "film", "dance-performance"]),
        (EventCategory.FoodMarkets,      ["food-drink", "markets-fairs", "cooking"]),
        (EventCategory.OutdoorsActive,   ["nature-parks", "sports-fitness", "walks-tours", "gardening"]),
        (EventCategory.LearnMake,        ["books-reading", "writing", "technology", "crafts-making", "talks-lectures", "languages", "science"]),
        (EventCategory.CommunityCulture, ["festivals-celebrations", "social-meetups", "games-hobbies"]),
        (EventCategory.Family,           ["kids-activities", "storytime", "teens"]),
    ];

    public static readonly IReadOnlySet<string> Topics =
        TopicsByFamily.SelectMany(f => f.Topics).ToHashSet(StringComparer.Ordinal);

    public static readonly IReadOnlyList<string> Families = [.. Enum.GetValues<EventCategory>().Select(c => c.Key())];

    public const string Unknown = "unknown";
    public static readonly string[] Settings = ["indoor", "outdoor", "mixed"];
    public static readonly string[] SocialModes = ["solo-friendly", "social"];

    /// <summary>The attribute keys AI may write into <c>events.attributes</c>.</summary>
    public const string TopicsKey = "topics", SettingKey = "setting", SocialKey = "social";
    public static readonly string[] AttributeKeys = [TopicsKey, SettingKey, SocialKey];

    /// <summary>Display labels of the families (DESIGN_SYSTEM.md §1), so a summary may restate them.</summary>
    public static string FamilyLabel(string key) => key switch
    {
        "music-nightlife" => "Music & nightlife",
        "arts-exhibitions" => "Arts & exhibitions",
        "stage-screen" => "Stage & screen",
        "food-markets" => "Food & markets",
        "outdoors-active" => "Outdoors & active",
        "learn-make" => "Learn & make",
        "community-culture" => "Community & culture",
        "family" => "Family",
        _ => key,
    };
}
