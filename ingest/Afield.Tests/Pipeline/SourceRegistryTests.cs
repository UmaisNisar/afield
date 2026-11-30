using Afield.Ingest;

namespace Afield.Tests.Pipeline;

public class SourceRegistryTests
{
    [Fact]
    public void Ticketmaster_is_registered_only_with_an_api_key()
    {
        Assert.Equal(["toronto-open-data-events", "tpl-events"], SourceRegistry.Create(_ => null).Select(s => s.Key));
        Assert.Equal(["toronto-open-data-events", "tpl-events", "ticketmaster"],
            SourceRegistry.Create(k => k == SourceRegistry.TicketmasterKeyVariable ? "k" : null).Select(s => s.Key));
    }
}
