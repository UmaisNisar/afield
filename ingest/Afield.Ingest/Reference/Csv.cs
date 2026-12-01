using System.Text;

namespace Afield.Ingest.Reference;

/// <summary>
/// A minimal RFC 4180 reader: comma-separated, double-quoted fields with <c>""</c> escapes and
/// embedded commas or line breaks. It reads one record at a time, so a 285 MB GTFS
/// <c>stop_times.txt</c> streams through in constant memory. The BOM is left to the
/// <see cref="StreamReader"/>.
/// </summary>
internal static class Csv
{
    /// <summary>Records in order; the header is the first record. Blank lines are skipped.</summary>
    public static IEnumerable<string[]> Read(TextReader reader)
    {
        var fields = new List<string>();
        var field = new StringBuilder();
        while (reader.ReadLine() is { } line)
        {
            if (line.Length == 0) continue;
            var quoted = false;
            var i = 0;
            while (true)
            {
                if (i >= line.Length)
                {
                    if (!quoted) break;
                    // A quoted field holds a line break: keep it and continue on the next line.
                    if (reader.ReadLine() is not { } next) throw new InvalidDataException("CSV ends inside a quoted field.");
                    field.Append('\n');
                    line = next;
                    i = 0;
                    continue;
                }
                var c = line[i++];
                if (quoted)
                {
                    if (c != '"') field.Append(c);
                    else if (i < line.Length && line[i] == '"') { field.Append('"'); i++; }
                    else quoted = false;
                }
                else if (c == '"') quoted = true;
                else if (c == ',') { fields.Add(field.ToString()); field.Clear(); }
                else field.Append(c);
            }
            fields.Add(field.ToString());
            field.Clear();
            yield return [.. fields];
            fields.Clear();
        }
    }

    /// <summary>The index of each wanted column in <paramref name="header"/> (names trimmed, case-insensitive).</summary>
    /// <exception cref="InvalidDataException">A wanted column is missing.</exception>
    public static int[] Columns(string[] header, string file, params string[] names)
    {
        var trimmed = header.Select(h => h.Trim()).ToArray();
        return [.. names.Select(n => Array.FindIndex(trimmed, h => string.Equals(h, n, StringComparison.OrdinalIgnoreCase)) is var i and >= 0
            ? i : throw new InvalidDataException($"{file} has no '{n}' column."))];
    }

    /// <summary>The field at <paramref name="index"/>, trimmed; empty when the row is short.</summary>
    public static string At(string[] row, int index) => index < row.Length ? row[index].Trim() : "";
}
