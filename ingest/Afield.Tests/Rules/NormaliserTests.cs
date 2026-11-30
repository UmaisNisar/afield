using Afield.Domain;
using Afield.Ingest.Rules;
using static Afield.Tests.Rules.RuleBuilders;

namespace Afield.Tests.Rules;

public class NormaliserTitleTests
{
    [Theory]
    [InlineData("  Jazz   Night  ", null, "Jazz Night")]
    [InlineData("JAZZ AT THE REX", null, "Jazz at the Rex")]
    [InlineData("ROM AFTER DARK: HIP-HOP EDITION", null, "ROM After Dark: Hip-Hop Edition")]
    [InlineData("AGO FIRST THURSDAYS", null, "AGO First Thursdays")]
    [InlineData("TIFF", null, "TIFF")]                                   // an acronym alone is not shouting
    [InlineData("DJ NIGHT WITH THE TTC CREW", null, "DJ Night with the TTC Crew")]
    [InlineData("ROM Friday Night Live", null, "ROM Friday Night Live")]  // mixed case is left alone
    [InlineData("90S DANCE PARTY", null, "90s Dance Party")]
    [InlineData("🎉🎄 Holiday Market", null, "Holiday Market")]
    [InlineData("★ ~ Winter Skate ~", null, "Winter Skate ~")]
    [InlineData("❤️ Valentine's Jazz", null, "Valentine's Jazz")]
    [InlineData("Hamlet &amp; Friends", null, "Hamlet & Friends")]
    [InlineData("\"Quoted\" Title", null, "\"Quoted\" Title")]
    [InlineData("Herbie Hancock at Massey Hall", "Massey Hall", "Herbie Hancock")]
    [InlineData("Late Set @ The Rex", "The Rex", "Late Set")]
    [InlineData("Late Set @ Rex", "The Rex", "Late Set")]                // "the" is ignored when matching the venue
    [InlineData("Winter Lights – Harbourfront Centre", "Harbourfront Centre", "Winter Lights")]
    [InlineData("Herbie Hancock at Roy Thomson Hall", "Massey Hall", "Herbie Hancock at Roy Thomson Hall")]
    [InlineData("Live at Massey Hall", "Massey Hall", "Live at Massey Hall")]    // too little left to strip
    [InlineData("Hamlet at Jane Mallett Theatre at the St. Lawrence Centre", "Jane Mallett Theatre at the St. Lawrence Centre", "Hamlet")]
    [InlineData("🎉🎉", null, "🎉🎉")]                                     // nothing left: keep the original
    public void Cleans_titles(string raw, string? venue, string expected) =>
        Assert.Equal(expected, Normalisation.CleanTitle(raw, venue));

    [Theory]
    [InlineData("Nuit Blanche 2026", "nuit-blanche-2026")]
    [InlineData("Café Müller — Pina Bausch", "cafe-muller-pina-bausch")]
    [InlineData("Straße & Smørrebrød", "strasse-and-smorrebrod")]
    [InlineData("Don't Stop!!", "dont-stop")]
    [InlineData("音乐会", "event")]
    public void Slugs_are_ascii_kebab(string title, string slug) => Assert.Equal(slug, TextRules.Slug(title));

    [Fact]
    public void Slugs_are_at_most_80_chars_and_cut_at_a_word()
    {
        var slug = TextRules.Slug(string.Join(' ', Enumerable.Repeat("harbourfront", 12)));
        Assert.True(slug.Length <= 80, slug);
        Assert.False(slug.EndsWith('-'));
        Assert.EndsWith("harbourfront", slug, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("Live Nation Presents: The Weeknd – After Hours Tour 2026", "weeknd after hours")]
    [InlineData("Soulpepper presents A Christmas Carol", "christmas carol")]
    [InlineData("Presents", "presents")]       // nothing after it: fall back to all words
    [InlineData("The Weeknd Tickets", "weeknd")]
    [InlineData("Diana Krall Live in Concert", "diana krall")]
    [InlineData("Jazz Live at The Rex", "jazz rex")]
    [InlineData("Rock & Roll", "rock and roll")]
    [InlineData("Beyoncé!", "beyonce")]
    [InlineData("The Tour", "the tour")]       // nothing left: fall back to all words
    public void Match_titles_drop_stop_words(string title, string match) => Assert.Equal(match, TextRules.MatchTitle(title));

    [Theory]
    [InlineData("The Rex Hotel Jazz & Blues Bar", "rex hotel jazz and blues bar")]
    [InlineData("Massey Hall", "massey hall")]
    [InlineData("St. Lawrence Market", "st lawrence market")]
    [InlineData("  ", null)]
    public void Venue_match_names(string venue, string? match) => Assert.Equal(match, TextRules.VenueMatchName(venue));
}

public class NormaliserTextTests
{
    [Fact]
    public void Html_becomes_plain_text_with_paragraphs()
    {
        const string html = "<p>Join us&nbsp;for <b>jazz</b> &amp; wine.</p><p>Line one<br>Line two<BR/>three</p>"
            + "<script>alert('x')</script><style>p{}</style><!-- note --><ul><li>One</li><li>Two</li></ul>\r\n\r\n\r\n\r\nEnd";
        Assert.Equal("Join us for jazz & wine.\n\nLine one\nLine two\nthree\n\nOne\nTwo\n\nEnd", TextRules.HtmlToText(html));
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("  ", null)]
    [InlineData("<p> </p>", null)]
    [InlineData("a < b and c > d", "a < b and c > d")]
    [InlineData("Plain\n\n\n\ntext   here", "Plain\n\ntext here")]
    [InlineData("&lt;b&gt;escaped&lt;/b&gt;", "escaped")]
    public void Html_edge_cases(string? html, string? text) => Assert.Equal(text, TextRules.HtmlToText(html));

    [Fact]
    public void Truncates_summaries_at_a_word_boundary()
    {
        var text = string.Join(' ', Enumerable.Repeat("harbourfront", 30));
        var summary = TextRules.Truncate(text, 200)!;
        Assert.True(summary.Length <= 200);
        Assert.EndsWith("harbourfront…", summary, StringComparison.Ordinal);
        Assert.Equal("Short one.", TextRules.Truncate("Short\none.", 200));
    }

    [Theory]
    [InlineData("https://example.com/a", "https://example.com/a")]
    [InlineData(" https://example.com/a ", "https://example.com/a")]
    [InlineData("http://example.com/a", null)]
    [InlineData("ftp://example.com/a", null)]
    [InlineData("example.com/a", null)]
    [InlineData("javascript:alert(1)", null)]
    [InlineData(null, null)]
    public void Only_https_urls_survive(string? url, string? expected) => Assert.Equal(expected, TextRules.HttpsOnly(url));

    [Theory]
    [InlineData("https://www.Ticketmaster.CA/event/10006123ABC/?utm_source=x&utm_medium=y#top", "ticketmaster.ca/event/10006123ABC")]
    [InlineData("https://ticketmaster.ca/event/10006123ABC", "ticketmaster.ca/event/10006123ABC")]
    [InlineData("https://shop.example.com/e?id=5&fbclid=abc&gclid=d&ref=home&UTM_Campaign=z", "shop.example.com/e?id=5")]
    [InlineData("https://example.com/", "example.com")]
    [InlineData("https://example.com:8443/x", "example.com:8443/x")]
    public void Ticket_match_urls(string url, string match) => Assert.Equal(match, TextRules.TicketUrlMatch(url));
}

public class NormaliserTests
{
    [Fact]
    public void Normalises_a_full_event()
    {
        var start = Now.AddDays(4);
        var e = Source("JAZZ NIGHT AT MASSEY HALL", start, start.AddHours(2), description: "<p>An evening of <i>jazz</i>.</p>") with
        {
            Subcategories = ["Jazz", "jazz", "Live Music", "  ", "Night Market"],
            SourceUrl = "https://www.toronto.ca/e/1",
            TicketUrl = "https://www.ticketmaster.ca/event/ABC?utm_source=city",
            ImageUrl = "http://img.example.com/x.jpg",
            Address = "  178 Victoria St,   Toronto ",
            Price = new PriceInfo(PriceStatus.Paid, 40m, 90m),
            Attributes = new Dictionary<string, object> { ["age"] = "19+", ["accessibility"] = new[] { "step_free" } },
        };

        var n = Normaliser.Normalise(e);

        Assert.Equal("Jazz Night", n.Title);
        Assert.Equal("jazz-night", n.Slug);
        Assert.Equal("jazz night", n.MatchTitle);
        Assert.Equal("An evening of jazz.", n.Description);
        Assert.Equal("An evening of jazz.", n.Summary);
        Assert.Equal("source", n.SummaryProvenance);
        Assert.Equal(EventCategory.MusicNightlife, n.Category);
        Assert.False(n.CategoryConfident);
        Assert.Equal(["jazz", "live-music", "night-market"], n.Subcategories);
        Assert.Equal(EventKind.Single, n.Kind);
        Assert.Equal("Massey Hall", n.VenueName);
        Assert.Equal("massey hall", n.VenueMatchName);
        Assert.Equal("178 Victoria St, Toronto", n.Address);
        Assert.Equal("https://www.toronto.ca/e/1", n.SourceUrl);
        Assert.Equal("ticketmaster.ca/event/ABC", n.TicketUrlMatch);
        Assert.Null(n.ImageUrl);
        Assert.Equal((MasseyLat, MasseyLng), (n.Latitude, n.Longitude));
        Assert.Equal(new AttributeValue("19+", "source"), n.Attributes["age"]);
        Assert.Equal("source", n.Attributes["accessibility"].Provenance);
        Assert.Equal(2, n.Attributes.Count);
        Assert.Equal(40m, n.Price.Min);
        Assert.Equal(EventStatus.Scheduled, n.Status);
    }

    [Fact]
    public void Source_category_and_summary_win()
    {
        var e = Source("Jazz Night", description: "Long text") with
        {
            Category = EventCategory.Family,
            Summary = "<b>Short</b> blurb",
        };
        var n = Normaliser.Normalise(e);
        Assert.Equal((EventCategory.Family, true), (n.Category, n.CategoryConfident));
        Assert.Equal("Short blurb", n.Summary);
    }

    [Fact]
    public void No_text_means_no_summary_and_no_provenance()
    {
        var n = Normalised();
        Assert.Null(n.Summary);
        Assert.Null(n.SummaryProvenance);
        Assert.Null(n.Description);
    }

    [Fact]
    public void Summary_from_a_long_description_fits_the_column()
    {
        var n = Normalised(Source(description: string.Concat(Enumerable.Repeat("Toronto jazz tonight. ", 40))));
        Assert.True(n.Summary!.Length <= 200);
        Assert.EndsWith("…", n.Summary, StringComparison.Ordinal);
    }

    [Fact]
    public void Http_ticket_url_is_dropped_with_its_match()
    {
        var n = Normalised(Source() with { TicketUrl = "http://tickets.example.com/x" });
        Assert.Null(n.TicketUrl);
        Assert.Null(n.TicketUrlMatch);
    }

    [Fact]
    public void Keeps_at_most_eight_subcategories()
    {
        var n = Normalised(Source() with { Subcategories = [.. Enumerable.Range(1, 12).Select(i => $"Tag {i}")] });
        Assert.Equal(8, n.Subcategories.Count);
        Assert.Equal("tag-1", n.Subcategories[0]);
    }

    [Fact]
    public void Kind_follows_occurrences()
    {
        var start = Now.AddDays(1);
        Assert.Equal(EventKind.Single, Normalised(Source(start: start)).Kind);
        Assert.Equal(EventKind.Single, Normalised(Source(start: start, end: start.AddHours(24))).Kind);
        Assert.Equal(EventKind.Run, Normalised(Source(start: start, end: start.AddDays(30))).Kind);
        var series = Source() with { Occurrences = [new Occurrence(start.AddDays(7)), new Occurrence(start), new Occurrence(start)] };
        var n = Normalised(series);
        Assert.Equal(EventKind.Series, n.Kind);
        Assert.Equal([start, start.AddDays(7)], n.Occurrences.Select(o => o.StartsAt));   // de-duplicated and sorted
        Assert.Equal(EventKind.Run, Normalised(series with { Kind = EventKind.Run }).Kind);  // the source's kind wins
    }

    [Fact]
    public void Throws_on_an_unvalidated_event() =>
        Assert.Throws<ArgumentException>(() => Normaliser.Normalise(Source(lat: null)));
}

public class CategoryRulesTests
{
    [Theory]
    [InlineData("Diana Krall Concert", EventCategory.MusicNightlife)]
    [InlineData("Saturday DJ Set", EventCategory.MusicNightlife)]
    [InlineData("Group Exhibition: New Painters", EventCategory.ArtsExhibitions)]
    [InlineData("Gallery Walk", EventCategory.ArtsExhibitions)]                 // first row that matches wins
    [InlineData("Stand-up Comedy Night", EventCategory.StageScreen)]
    [InlineData("Free Film Screening", EventCategory.StageScreen)]
    [InlineData("Leslieville Farmers' Market", EventCategory.FoodMarkets)]
    [InlineData("Guided Ravine Hike", EventCategory.OutdoorsActive)]
    [InlineData("Heritage Walking Tour", EventCategory.OutdoorsActive)]
    [InlineData("Pottery Workshop", EventCategory.LearnMake)]
    [InlineData("Monthly Book Club", EventCategory.LearnMake)]
    [InlineData("Storytime for Toddlers", EventCategory.Family)]
    [InlineData("Taylor Swift | The Eras Tour", EventCategory.CommunityCulture)]  // bare "tour" is not outdoors
    [InlineData("Lunar New Year Celebration", EventCategory.CommunityCulture)]
    [InlineData("Glassworks", EventCategory.CommunityCulture)]                    // whole words only ("class")
    public void Infers_from_title(string title, EventCategory expected) => Assert.Equal(expected, CategoryRules.Infer(title, []));

    [Fact]
    public void Reads_subcategories_too() =>
        Assert.Equal(EventCategory.LearnMake, CategoryRules.Infer("Tuesday Evenings", ["book-club"]));
}
