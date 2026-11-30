namespace Afield.Domain;

/// <summary>
/// What a source says about price. Null amounts mean unknown, never zero.
/// Mirrors the DB checks: amounts ≥ 0, max ≥ min, ISO 4217 currency.
/// </summary>
public sealed record PriceInfo
{
    public static PriceInfo Unknown { get; } = new(PriceStatus.Unknown);

    public PriceInfo(PriceStatus status, decimal? min = null, decimal? max = null, string currency = "CAD")
    {
        if (min < 0) throw new ArgumentOutOfRangeException(nameof(min), min, "Price can't be negative.");
        if (max < 0) throw new ArgumentOutOfRangeException(nameof(max), max, "Price can't be negative.");
        if (max < min) throw new ArgumentException($"Max price {max} is below min price {min}.", nameof(max));
        if (currency is not { Length: 3 } || !currency.All(char.IsAsciiLetterUpper))
            throw new ArgumentException($"Currency must be a 3-letter upper-case code, got '{currency}'.", nameof(currency));

        Status = status;
        Min = min;
        Max = max;
        Currency = currency;
    }

    public PriceStatus Status { get; }
    public decimal? Min { get; }
    public decimal? Max { get; }
    public string Currency { get; }
}
