using System.Buffers;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Afield.Sources.Common;

internal static class Json
{
    /// <summary>camelCase, case-insensitive (CKAN, Ticketmaster).</summary>
    public static JsonSerializerOptions Web { get; } = Create(new JsonSerializerOptions(JsonSerializerDefaults.Web));

    /// <summary>snake_case (City of Toronto feed).</summary>
    public static JsonSerializerOptions SnakeCase { get; } =
        Create(new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower });

    /// <summary>Exact PascalCase names (TPL feed).</summary>
    public static JsonSerializerOptions Exact { get; } = Create(new JsonSerializerOptions());

    private static JsonSerializerOptions Create(JsonSerializerOptions options)
    {
        // Open-data feeds mix "25.00" and 25 for the same field; a type flip must not kill a run.
        options.Converters.Add(new LenientStringConverter());
        options.MakeReadOnly(populateMissingResolver: true);
        return options;
    }

    /// <summary>
    /// Streams the elements of the array held by the top-level property <paramref name="arrayProperty"/>
    /// (e.g. <c>{"value":[...]}</c>) without buffering the document: a <see cref="Utf8JsonReader"/> runs over
    /// a pooled buffer that only has to hold one element at a time.
    /// </summary>
    public static async IAsyncEnumerable<T> ReadArrayPropertyAsync<T>(
        Stream stream, string arrayProperty, JsonSerializerOptions options,
        [EnumeratorCancellation] CancellationToken ct, int initialBufferSize = 64 * 1024)
    {
        var scan = new ArrayScan(arrayProperty);
        var buffer = ArrayPool<byte>.Shared.Rent(initialBufferSize);
        var filled = 0;
        var final = false;
        var first = true;
        var items = new List<T>();
        try
        {
            while (true)
            {
                if (filled == buffer.Length)
                {
                    // One element is bigger than the buffer: grow it.
                    var bigger = ArrayPool<byte>.Shared.Rent(buffer.Length * 2);
                    buffer.AsSpan(0, filled).CopyTo(bigger);
                    ArrayPool<byte>.Shared.Return(buffer);
                    buffer = bigger;
                }

                if (!final)
                {
                    var read = await stream.ReadAsync(buffer.AsMemory(filled), ct).ConfigureAwait(false);
                    if (read == 0) final = true;
                    filled += read;
                }

                var start = 0;
                if (first && filled >= 3)
                {
                    first = false;
                    if (buffer.AsSpan(0, 3).SequenceEqual("﻿"u8)) start = 3;
                }

                var consumed = start + Parse(buffer.AsSpan(start, filled - start), final, scan, items, options);
                foreach (var item in items) yield return item;
                items.Clear();

                if (scan.Done) yield break;
                if (final && consumed == 0)
                    throw new JsonException($"The JSON ended before the '{arrayProperty}' array closed.");

                buffer.AsSpan(consumed, filled - consumed).CopyTo(buffer);
                filled -= consumed;
            }
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    /// <summary>Reads every complete token in <paramref name="data"/>; returns the bytes consumed.</summary>
    private static int Parse<T>(ReadOnlySpan<byte> data, bool final, ArrayScan scan, List<T> items, JsonSerializerOptions options)
    {
        var reader = new Utf8JsonReader(data, final, scan.State);
        while (true)
        {
            var checkpoint = reader;
            if (!reader.Read())
            {
                if (final)
                    throw new JsonException(scan.Phase == ScanPhase.SeekProperty
                        ? $"No '{scan.Property}' array found."
                        : $"The JSON ended before the '{scan.Property}' array closed.");
                scan.State = checkpoint.CurrentState;
                return (int)checkpoint.BytesConsumed;
            }

            switch (scan.Phase)
            {
                case ScanPhase.SeekProperty:
                    if (reader is { TokenType: JsonTokenType.PropertyName, CurrentDepth: 1 } && reader.ValueTextEquals(scan.Property))
                        scan.Phase = ScanPhase.ExpectArray;
                    break;
                case ScanPhase.ExpectArray:
                    if (reader.TokenType != JsonTokenType.StartArray)
                        throw new JsonException($"'{scan.Property}' is not an array.");
                    scan.Phase = ScanPhase.InArray;
                    break;
                case ScanPhase.InArray:
                    if (reader.TokenType == JsonTokenType.EndArray)
                    {
                        scan.Phase = ScanPhase.Done;
                        scan.State = reader.CurrentState;
                        return (int)reader.BytesConsumed;
                    }

                    var probe = reader;
                    if (!probe.TrySkip())
                    {
                        // The element is not complete yet: rewind to before it and wait for more bytes.
                        scan.State = checkpoint.CurrentState;
                        return (int)checkpoint.BytesConsumed;
                    }

                    items.Add(JsonSerializer.Deserialize<T>(ref reader, options)!);
                    break;
            }
        }
    }

    private enum ScanPhase { SeekProperty, ExpectArray, InArray, Done }

    private sealed class ArrayScan(string property)
    {
        public string Property { get; } = property;
        public ScanPhase Phase { get; set; }
        public JsonReaderState State { get; set; }
        public bool Done => Phase == ScanPhase.Done;
    }

    /// <summary>Reads a JSON string, number or boolean into a string (numbers keep their raw text).</summary>
    private sealed class LenientStringConverter : JsonConverter<string>
    {
        public override string? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
            reader.TokenType switch
            {
                JsonTokenType.String => reader.GetString(),
                JsonTokenType.Number => System.Text.Encoding.UTF8.GetString(reader.ValueSpan),
                JsonTokenType.True => "true",
                JsonTokenType.False => "false",
                JsonTokenType.Null => null,
                _ => throw new JsonException($"Expected a string, got {reader.TokenType}."),
            };

        public override void Write(Utf8JsonWriter writer, string value, JsonSerializerOptions options) =>
            writer.WriteStringValue(value);
    }
}
