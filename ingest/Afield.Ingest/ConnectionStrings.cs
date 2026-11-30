using Npgsql;

namespace Afield.Ingest;

/// <summary>
/// Turns AFIELD_DB_URL (a <c>postgres://</c> URI as Neon hands out, or Npgsql keyword form) into
/// an Npgsql connection string. Error messages never include the value: it holds a password.
/// </summary>
internal static class ConnectionStrings
{
    public static string ToNpgsql(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            throw new InvalidOperationException($"{Cli.DbUrlVariable} is not set (environment variable or user-secrets).");

        NpgsqlConnectionStringBuilder builder;
        try
        {
            builder = raw.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase)
                   || raw.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase)
                ? FromUri(new Uri(raw))
                : new NpgsqlConnectionStringBuilder(raw);
        }
        catch (Exception e) when (e is ArgumentException or FormatException or KeyNotFoundException)
        {
            // No inner exception: its message can echo part of the value.
            throw new InvalidOperationException($"{Cli.DbUrlVariable} is not a valid Postgres URI or connection string.");
        }

        builder.ApplicationName ??= "afield-ingest";
        return builder.ConnectionString;
    }

    private static NpgsqlConnectionStringBuilder FromUri(Uri uri)
    {
        var builder = new NpgsqlConnectionStringBuilder
        {
            Host = uri.Host,
            Port = uri.Port > 0 ? uri.Port : 5432,
            Database = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/')),
        };

        var userInfo = uri.UserInfo.Split(':', 2);
        if (userInfo[0].Length > 0) builder.Username = Uri.UnescapeDataString(userInfo[0]);
        if (userInfo.Length == 2) builder.Password = Uri.UnescapeDataString(userInfo[1]);

        foreach (var pair in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var kv = pair.Split('=', 2);
            var key = Uri.UnescapeDataString(kv[0]);
            var value = kv.Length == 2 ? Uri.UnescapeDataString(kv[1]) : "";
            switch (key)
            {
                case "sslmode": builder.SslMode = Enum.Parse<SslMode>(value.Replace("-", ""), ignoreCase: true); break;
                case "channel_binding": builder.ChannelBinding = Enum.Parse<ChannelBinding>(value, ignoreCase: true); break;
                default: throw new InvalidOperationException($"{Cli.DbUrlVariable} has an unsupported URI parameter '{key}'.");
            }
        }
        return builder;
    }
}
