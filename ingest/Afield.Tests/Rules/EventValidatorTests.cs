using Afield.Domain;
using Afield.Ingest.Rules;
using static Afield.Tests.Rules.RuleBuilders;

namespace Afield.Tests.Rules;

public class EventValidatorTests
{
    private static RejectReason? Reason(SourceEvent e) => EventValidator.Validate(e, Now).Reason;

    [Fact]
    public void Accepts_a_normal_upcoming_toronto_event()
    {
        var result = EventValidator.Validate(Source(), Now);
        Assert.True(result.IsValid);
        Assert.NotNull(result.Event);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("🎉 ★ !!")]
    public void Rejects_a_missing_title(string title) => Assert.Equal(RejectReason.MissingTitle, Reason(Source(title)));

    [Fact]
    public void Rejects_no_occurrences() =>
        Assert.Equal(RejectReason.MissingStart, Reason(Source() with { Occurrences = [] }));

    [Fact]
    public void Drops_past_occurrences_and_keeps_the_rest()
    {
        var past = new Occurrence(Now.AddDays(-2), Now.AddDays(-2).AddHours(2));
        var endedJustNow = new Occurrence(Now.AddHours(-4), Now.AddMinutes(-1));
        var unknownEndStillOn = new Occurrence(Now.AddHours(-2));      // start + 3 h is still ahead
        var unknownEndOver = new Occurrence(Now.AddHours(-3).AddMinutes(-1));
        var future = new Occurrence(Now.AddDays(1));
        var e = Source() with { Occurrences = [past, endedJustNow, unknownEndStillOn, unknownEndOver, future] };

        var kept = EventValidator.Validate(e, Now).Event!.Occurrences;

        Assert.Equal([unknownEndStillOn, future], kept);
    }

    [Fact]
    public void All_day_occurrence_without_end_stays_for_the_whole_day()
    {
        var todayAllDay = new Occurrence(Now.AddHours(-10), allDay: true);         // 3 h rule would drop it
        var yesterdayAllDay = new Occurrence(Now.AddHours(-25), allDay: true);
        var e = Source() with { Occurrences = [yesterdayAllDay, todayAllDay] };
        Assert.Equal([todayAllDay], EventValidator.Validate(e, Now).Event!.Occurrences);
    }

    [Fact]
    public void Keeps_an_occurrence_ending_exactly_now() =>
        Assert.True(EventValidator.Validate(Source(start: Now.AddHours(-1), end: Now), Now).IsValid);

    [Fact]
    public void Rejects_when_every_occurrence_is_past()
    {
        var result = EventValidator.Validate(Source(start: Now.AddDays(-1), end: Now.AddDays(-1).AddHours(2)), Now);
        Assert.Equal(RejectReason.AllPast, result.Reason);
        Assert.Null(result.Event);
    }

    [Fact]
    public void Eighteen_months_is_relative_to_now()
    {
        Assert.True(EventValidator.Validate(Source(start: Now.AddMonths(18)), Now).IsValid);
        Assert.Equal(RejectReason.TooFarAhead, Reason(Source(start: Now.AddMonths(18).AddMinutes(1))));
    }

    [Fact]
    public void Too_far_ahead_looks_at_the_first_upcoming_start()
    {
        var e = Source() with { Occurrences = [new Occurrence(Now.AddMonths(20)), new Occurrence(Now.AddDays(5))] };
        Assert.True(EventValidator.Validate(e, Now).IsValid);
    }

    [Theory]
    [InlineData(null, -79.38)]
    [InlineData(43.65, null)]
    [InlineData(double.NaN, -79.38)]
    public void Rejects_missing_coordinates(double? lat, double? lng) =>
        Assert.Equal(RejectReason.NoLocation, Reason(Source(lat: lat, lng: lng)));

    [Theory]
    [InlineData(43.581, -79.639, true)]       // south-west corner of the box
    [InlineData(43.856, -79.116, true)]       // north-east corner
    [InlineData(43.570, -79.40, true)]        // 1.2 km south of the box: inside the 2 km buffer
    [InlineData(43.555, -79.40, false)]       // 2.9 km south
    [InlineData(43.70, -79.095, true)]        // ~1.7 km east, inside the longitude buffer
    [InlineData(43.70, -79.080, false)]       // ~2.9 km east
    [InlineData(43.59, -79.65, true)]         // just west, Mississauga edge (the box approximation)
    [InlineData(45.4215, -75.6972, false)]    // Ottawa
    [InlineData(43.2557, -79.8711, false)]    // Hamilton
    public void Checks_the_buffered_toronto_box(double lat, double lng, bool inside)
    {
        var reason = Reason(Source(lat: lat, lng: lng));
        Assert.Equal(inside ? null : RejectReason.OutsideToronto, reason);
    }

    [Theory]
    [InlineData("Private Event: Holiday Party", null)]
    [InlineData("Winter Social", "This is a MEMBERS ONLY evening.")]
    [InlineData("Staff Only Training", null)]
    [InlineData("Gala", "Attendance is by invitation only.")]
    [InlineData("Launch", "Members-only preview")]
    public void Rejects_non_public_markers(string title, string? description) =>
        Assert.Equal(RejectReason.NonPublic, Reason(Source(title, description: description)));

    [Fact]
    public void Venue_boilerplate_about_private_events_is_not_a_marker() =>
        Assert.True(EventValidator.Validate(
            Source(description: "Open to all. We also host private events and staff picks every Friday."), Now).IsValid);

    [Fact]
    public void Rejects_online_only_but_not_hybrid()
    {
        Assert.Equal(RejectReason.OnlineOnly, Reason(Source() with { OnlineOnly = true }));
        Assert.True(EventValidator.Validate(Source() with { OnlineOnly = false }, Now).IsValid);
    }

    [Fact]
    public void First_failing_check_wins_in_enum_order()
    {
        // Past, outside Toronto, private and online: AllPast comes first.
        var e = Source("Private event", start: Now.AddDays(-3), lat: 45.42, lng: -75.69) with { OnlineOnly = true };
        Assert.Equal(RejectReason.AllPast, Reason(e));
        // Outside Toronto and private and online: OutsideToronto comes before NonPublic and OnlineOnly.
        Assert.Equal(RejectReason.OutsideToronto, Reason(e with { Occurrences = [new Occurrence(Now.AddDays(1))] }));
    }
}
