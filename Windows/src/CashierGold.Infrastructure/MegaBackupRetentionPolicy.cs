using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace CashierGold.Infrastructure;

public static class MegaBackupRetentionPolicy
{
    public static string BuildFileName(string prefix, DateTime utcTime, string uniqueSuffix)
    {
        if (string.IsNullOrWhiteSpace(prefix)) throw new ArgumentException("A backup scope prefix is required.", nameof(prefix));
        if (string.IsNullOrWhiteSpace(uniqueSuffix)) throw new ArgumentException("A unique suffix is required.", nameof(uniqueSuffix));
        return prefix + utcTime.ToUniversalTime().ToString("yyyyMMddHHmmssfffffff", CultureInfo.InvariantCulture) +
            "_" + uniqueSuffix + ".cgba";
    }

    public static IReadOnlyList<T> OrderForRetention<T>(
        IEnumerable<T> files, string justUploadedId, Func<T, string> getId, Func<T, string> getName)
    {
        var candidates = files.ToList();
        if (!candidates.Any(item => string.Equals(getId(item), justUploadedId, StringComparison.Ordinal)))
            return Array.Empty<T>();

        return candidates
            .OrderByDescending(item => string.Equals(getId(item), justUploadedId, StringComparison.Ordinal))
            .ThenByDescending(getName, StringComparer.OrdinalIgnoreCase)
            .ThenByDescending(getId, StringComparer.Ordinal)
            .ToList();
    }
}
