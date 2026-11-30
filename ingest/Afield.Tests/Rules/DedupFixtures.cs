using System.Globalization;
using Afield.Ingest.Rules;
using Xunit.Abstractions;

namespace Afield.Tests.Rules;

/// <summary>
/// Realistic Toronto candidate pairs, as blocking would hand them to the scorer (EVENT_DATA_MODEL.md
/// §4). The label is the ground truth (is this the same real-world event?), not what the scorer
/// is expected to say. Titles and descriptions are modelled on how each source styles its listings;
/// times are Toronto local (EST, UTC−5).
/// Sources: 1 = City of Toronto events, 2 = Ticketmaster, 3 = Toronto Public Library, 4 = a venue's own calendar.
/// </summary>
internal static class DedupFixtures
{
    public enum Label { Merge, PossibleDuplicate, Distinct }

    public sealed record Listing(short Source, string Id, string Title, string? Venue, long? VenueId, double Lat, double Lng,
        string Local, string? Ticket = null, string? Description = null);

    public sealed record Pair(string Name, Label Label, Listing A, Listing B);

    // Venue coordinates.
    private const double MasseyLat = 43.65406, MasseyLng = -79.37929;
    private const double RthLat = 43.64660, RthLng = -79.38634;
    private const double RexLat = 43.65043, RexLng = -79.38854;
    private const double HfcLat = 43.63891, HfcLng = -79.38122;
    private const double ArenaLat = 43.64347, ArenaLng = -79.37909;
    private const double NpsLat = 43.65266, NpsLng = -79.38368;
    private const double DanforthLat = 43.67657, DanforthLng = -79.35710;
    private const double LeesLat = 43.66485, LeesLng = -79.41108;
    private const double DistilleryLat = 43.65031, DistilleryLng = -79.35958;
    private const double AgoLat = 43.65360, AgoLng = -79.39251;
    private const double LhsLat = 43.65673, LhsLng = -79.39824;      // Lillian H. Smith branch
    private const double ReferenceLat = 43.67186, ReferenceLng = -79.38694;
    private const double RogersLat = 43.64144, RogersLng = -79.38917;
    private const double FourSeasonsLat = 43.65045, FourSeasonsLng = -79.38589;
    private const double MeridianLat = 43.64675, MeridianLng = -79.37583;
    private const double YoungCentreLat = 43.65049, YoungCentreLng = -79.35770;

    public static readonly Pair[] All =
    [
        // ---- Same real-world event -------------------------------------------------------------
        new("City vs Ticketmaster, shouted title with venue suffix", Label.Merge,
            new(1, "c-101", "HERBIE HANCOCK AT MASSEY HALL", "Massey Hall", 101, MasseyLat, MasseyLng, "2026-12-05 20:00",
                "https://www.ticketmaster.ca/event/10006123ABC?utm_source=toronto.ca", "Jazz legend Herbie Hancock returns to Massey Hall."),
            new(2, "tm-9001", "Herbie Hancock", "Massey Hall", 101, MasseyLat, MasseyLng, "2026-12-05 20:00",
                "https://ticketmaster.ca/event/10006123ABC", "Herbie Hancock live. All ages.")),

        new("City lists doors, Ticketmaster lists show time", Label.Merge,
            new(1, "c-102", "Diana Krall – Massey Hall", "Massey Hall", 101, MasseyLat, MasseyLng, "2026-12-09 19:30"),
            new(2, "tm-9002", "Diana Krall: Live In Concert", "Massey Hall", 101, MasseyLat, MasseyLng, "2026-12-09 20:00")),

        new("Ticketmaster vs venue calendar with year and tour name", Label.Merge,
            new(2, "tm-9003", "The Weeknd – After Hours til Dawn Tour 2026", "Rogers Centre", 120, RogersLat, RogersLng, "2026-12-12 19:00",
                "https://www.ticketmaster.ca/event/2000AA"),
            new(4, "rc-55", "The Weeknd: After Hours til Dawn", "Rogers Centre", 120, RogersLat, RogersLng, "2026-12-12 19:00")),

        new("City vs second civic listing, year in one title", Label.Merge,
            new(1, "c-103", "Cavalcade of Lights 2026", "Nathan Phillips Square", 107, NpsLat, NpsLng, "2026-11-28 18:00",
                Description: "Tree lighting, fireworks and skating at Nathan Phillips Square."),
            new(4, "nps-7", "Cavalcade of Lights", "Nathan Phillips Square", 107, NpsLat, NpsLng, "2026-11-28 18:00",
                Description: "The official lighting of Toronto's Christmas tree with fireworks and skating.")),

        new("TPL program also listed by the City", Label.Merge,
            new(3, "tpl-4411", "Holiday Storytime", "Lillian H. Smith", 117, LhsLat, LhsLng, "2026-12-13 10:30"),
            new(1, "c-104", "Holiday Storytime", "Lillian H. Smith Library", 117, LhsLat, LhsLng, "2026-12-13 10:30",
                Description: "Stories, songs and rhymes for children ages 0 to 5 and their caregivers.")),

        new("Venue id missing on one side, geocode 30 m off, same ticket link", Label.Merge,
            new(1, "c-105", "Jazz on the Square", null, null, NpsLat + 0.00027, NpsLng, "2026-12-20 13:00", "https://www.ticketmaster.ca/event/30BB"),
            new(2, "tm-9005", "Jazz On The Square", "Nathan Phillips Square", 107, NpsLat, NpsLng, "2026-12-20 13:00", "https://ticketmaster.ca/event/30BB")),

        new("Symphony: full name vs abbreviation", Label.Merge,
            new(1, "c-106", "Toronto Symphony Orchestra: Holiday Pops", "Roy Thomson Hall", 102, RthLat, RthLng, "2026-12-17 20:00"),
            new(2, "tm-9006", "TSO Holiday Pops", "Roy Thomson Hall", 102, RthLat, RthLng, "2026-12-17 20:00",
                "https://www.ticketmaster.ca/event/40CC")),

        new("NBA game: different title styling", Label.Merge,
            new(2, "tm-9007", "Toronto Raptors vs. Boston Celtics", "Scotiabank Arena", 105, ArenaLat, ArenaLng, "2026-12-08 19:30",
                "https://www.ticketmaster.ca/event/50DD"),
            new(4, "sa-31", "Raptors vs Celtics", "Scotiabank Arena", 105, ArenaLat, ArenaLng, "2026-12-08 19:30")),

        new("Doors vs show time with a tour subtitle", Label.Merge,
            new(2, "tm-9008", "Arkells", "Danforth Music Hall", 108, DanforthLat, DanforthLng, "2026-12-11 20:00",
                "https://www.ticketmaster.ca/event/60EE"),
            new(4, "dmh-12", "ARKELLS - RALLY CRY TOUR", "Danforth Music Hall", 108, DanforthLat, DanforthLng, "2026-12-11 19:00")),

        new("Support act in one title", Label.Merge,
            new(4, "lees-88", "Shame (UK) w/ Guests", "Lee's Palace", 111, LeesLat, LeesLng, "2026-12-03 21:00"),
            new(2, "tm-9009", "Shame", "Lee's Palace", 111, LeesLat, LeesLng, "2026-12-03 21:00", "https://www.ticketmaster.ca/event/70FF")),

        new("Seasonal market under two names", Label.Merge,
            new(1, "c-107", "Toronto Christmas Market", "Distillery District", 113, DistilleryLat, DistilleryLng, "2026-12-06 11:00"),
            new(4, "dd-3", "Distillery Winter Village", "Distillery District", 113, DistilleryLat, DistilleryLng, "2026-12-06 11:00")),

        new("Presents prefix and Tickets suffix", Label.Merge,
            new(2, "tm-9010", "Live Nation Presents: Mother Mother Tickets", "Massey Hall", 101, MasseyLat, MasseyLng, "2026-12-18 19:30",
                "https://www.ticketmaster.ca/event/80GG"),
            new(4, "mh-501", "Mother Mother", "Massey Hall", 101, MasseyLat, MasseyLng, "2026-12-18 19:30", "https://www.ticketmaster.ca/event/80GG/")),

        // ---- Related but ambiguous -------------------------------------------------------------
        new("Same performance sold through two Ticketmaster listings (package vs seat)", Label.PossibleDuplicate,
            new(2, "tm-9011", "The Nutcracker", "Four Seasons Centre", 121, FourSeasonsLat, FourSeasonsLng, "2026-12-19 14:00"),
            new(2, "tm-9012", "The Nutcracker – Family Package", "Four Seasons Centre", 121, FourSeasonsLat, FourSeasonsLng, "2026-12-19 14:00")),

        new("Harbourfront weekend program vs one activity within it", Label.PossibleDuplicate,
            new(1, "c-108", "Winter Weekends: Kids Craft Zone", "Harbourfront Centre", 104, HfcLat, HfcLng, "2026-12-12 11:00"),
            new(4, "hfc-20", "Kids Craft Zone", "Harbourfront Centre", 104, HfcLat, HfcLng, "2026-12-12 12:00")),

        // ---- Different events ------------------------------------------------------------------
        new("Early and late sets at The Rex", Label.Distinct,
            new(4, "rex-1", "Mike Downes Quartet", "The Rex", 103, RexLat, RexLng, "2026-12-04 18:30"),
            new(1, "c-109", "Mike Downes Quartet", "The Rex Hotel Jazz & Blues Bar", 103, RexLat, RexLng, "2026-12-04 21:30")),

        new("Two shows 90 minutes apart at Massey Hall", Label.Distinct,
            new(2, "tm-9013", "Russell Peters", "Massey Hall", 101, MasseyLat, MasseyLng, "2026-12-31 19:00", "https://www.ticketmaster.ca/event/90HH"),
            new(4, "mh-502", "Russell Peters", "Massey Hall", 101, MasseyLat, MasseyLng, "2026-12-31 20:30", "https://www.ticketmaster.ca/event/90HJ")),

        new("Two shows two hours apart, City vs Ticketmaster", Label.Distinct,
            new(1, "c-110", "Second City Holiday Revue", "Meridian Hall", 115, MeridianLat, MeridianLng, "2026-12-27 17:00"),
            new(2, "tm-9014", "Second City Holiday Revue", "Meridian Hall", 115, MeridianLat, MeridianLng, "2026-12-27 19:00")),

        new("Different events at Harbourfront the same night", Label.Distinct,
            new(1, "c-111", "DJ Skate Night", "Harbourfront Centre", 104, HfcLat, HfcLng, "2026-12-12 19:00"),
            new(4, "hfc-21", "The Nutcracker Remix", "Harbourfront Centre", 104, HfcLat, HfcLng, "2026-12-12 19:30")),

        new("Two skating events at the Harbourfront rink an hour apart", Label.Distinct,
            new(4, "hfc-22", "Learn to Skate", "Harbourfront Centre", 104, HfcLat, HfcLng, "2026-12-13 18:00"),
            new(1, "c-112", "DJ Skate Night", "Harbourfront Centre", 104, HfcLat, HfcLng, "2026-12-13 19:00")),

        new("Festival vs one act within it", Label.Distinct,
            new(1, "c-113", "Toronto Christmas Market", "Distillery District", 113, DistilleryLat, DistilleryLng, "2026-12-06 11:00",
                Description: "Holiday market with vendors, carollers, lights and food in the Distillery District."),
            new(4, "dd-4", "Choir Performance at the Christmas Market", "Distillery District", 113, DistilleryLat, DistilleryLng, "2026-12-06 12:00",
                Description: "The Toronto Mendelssohn Youth Choir sings carols at the Christmas Market stage.")),

        new("Winter festival vs a demo inside it", Label.Distinct,
            new(1, "c-114", "Winterfest Toronto", "Nathan Phillips Square", 107, NpsLat, NpsLng, "2027-02-13 12:00"),
            new(4, "nps-8", "Winterfest: Ice Sculpture Demo", "Nathan Phillips Square", 107, NpsLat, NpsLng, "2027-02-13 12:30")),

        new("Lunar New Year: celebration vs lion dance", Label.Distinct,
            new(1, "c-115", "Lunar New Year Celebration", "Nathan Phillips Square", 107, NpsLat, NpsLng, "2027-02-06 12:00"),
            new(4, "nps-9", "Lunar New Year Lion Dance", "Nathan Phillips Square", 107, NpsLat, NpsLng, "2027-02-06 13:00")),

        new("Same play, two theatres, same night", Label.Distinct,
            new(4, "sp-1", "A Christmas Carol", "Young Centre", 118, YoungCentreLat, YoungCentreLng, "2026-12-15 19:30"),
            new(2, "tm-9015", "A Christmas Carol", "Meridian Hall", 115, MeridianLat, MeridianLng, "2026-12-15 19:30")),

        new("TPL drop-in at two branches", Label.Distinct,
            new(3, "tpl-5001", "Tech Help Drop-in", "Toronto Reference Library", 106, ReferenceLat, ReferenceLng, "2026-12-10 14:00"),
            new(1, "c-116", "Tech Help Drop-in", "Lillian H. Smith Library", 117, LhsLat, LhsLng, "2026-12-10 14:00")),

        new("AGO evening vs its afterparty", Label.Distinct,
            new(1, "c-117", "AGO First Thursdays", "Art Gallery of Ontario", 110, AgoLat, AgoLng, "2026-12-03 19:00"),
            new(4, "ago-2", "First Thursdays Afterparty", "Art Gallery of Ontario", 110, AgoLat, AgoLng, "2026-12-03 20:30")),
    ];

    /// <summary>The listing as the pipeline would hand it to the scorer: cleaned title, match title, normalised ticket URL.</summary>
    public static DedupSide ToSide(Listing l)
    {
        var local = DateTime.ParseExact(l.Local, "yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture);
        var utc = new DateTimeOffset(local, TimeSpan.FromHours(-5)).ToUniversalTime();
        var title = Normalisation.CleanTitle(l.Title, l.Venue);
        return new DedupSide(l.Source, l.Id, TextRules.MatchTitle(title), l.VenueId, l.Lat, l.Lng, utc,
            TextRules.TicketUrlMatch(TextRules.HttpsOnly(l.Ticket)), TextRules.HtmlToText(l.Description));
    }
}

public class DedupFixtureTests(ITestOutputHelper output)
{
    [Fact]
    public void Has_at_least_20_labelled_pairs_of_every_kind()
    {
        Assert.True(DedupFixtures.All.Length >= 20);
        Assert.All(Enum.GetValues<DedupFixtures.Label>(), l => Assert.Contains(DedupFixtures.All, p => p.Label == l));
    }

    [Fact]
    public void Merge_precision_is_100_percent()
    {
        var results = DedupFixtures.All
            .Select(p => (Pair: p, Result: DedupScorer.Score(DedupFixtures.ToSide(p.A), DedupFixtures.ToSide(p.B))))
            .ToList();

        foreach (var (p, r) in results)
            output.WriteLine($"{p.Label,-17} -> {r.Decision,-17} {r.Score:0.000}  t={r.Features.Title:0.00} v={r.Features.Venue:0.0} " +
                             $"h={r.Features.Time:0.00} u={r.Features.TicketUrl:0} d={r.Features.Description:0.00} {r.Veto}  {p.Name}");

        var predictedMerge = results.Where(x => x.Result.Decision == DedupDecision.Merge).ToList();
        var falseMerges = predictedMerge.Where(x => x.Pair.Label != DedupFixtures.Label.Merge).Select(x => x.Pair.Name).ToList();
        var labelledMerge = results.Count(x => x.Pair.Label == DedupFixtures.Label.Merge);
        var truePositives = predictedMerge.Count - falseMerges.Count;
        var recall = (double)truePositives / labelledMerge;
        output.WriteLine($"Merge precision {truePositives}/{predictedMerge.Count}; recall {truePositives}/{labelledMerge} = {recall:P0}");

        Assert.Empty(falseMerges);
        // Recall floor: misses are acceptable, but a rule change that silently stops merging the easy cases is not.
        Assert.True(recall >= 0.5, $"Merge recall fell to {recall:P0}");
    }
}
