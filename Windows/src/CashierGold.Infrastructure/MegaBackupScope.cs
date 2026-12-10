using System;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace CashierGold.Infrastructure;

/// <summary>
/// Produces filename-safe MEGA scope components. A short SHA-256 fingerprint of
/// the canonical raw code prevents punctuation/whitespace normalization collisions.
/// </summary>
public static class MegaBackupScope
{
    public static string Normalize(string? value)
    {
        var canonical = Canonicalize(value);
        var slug = BuildLegacySlug(canonical);
        if (slug.Length > 23) slug = slug[..23].TrimEnd('_', '-');
        var fingerprint = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)))[..12];
        return slug + "_" + fingerprint;
    }

    /// <summary>Pre-fingerprint naming retained only for safe legacy lookup.</summary>
    public static string NormalizeLegacy(string? value)
    {
        var canonical = Canonicalize(value);
        var slug = BuildLegacySlug(canonical);
        if (slug.Length == 0)
            throw new InvalidOperationException("The company/branch code contains no usable letters or digits for the MEGA backup name.");
        if (slug.Length > 32)
        {
            var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)))[..8];
            slug = slug[..23].TrimEnd('_', '-') + "_" + hash;
        }
        return slug;
    }

    private static string Canonicalize(string? value)
    {
        var raw = string.IsNullOrWhiteSpace(value) ? "MAIN" : value.Trim();
        return raw.Normalize(NormalizationForm.FormKC).ToUpperInvariant();
    }

    private static string BuildLegacySlug(string canonical)
    {
        var builder = new StringBuilder(canonical.Length);
        var separator = false;
        foreach (var c in canonical)
        {
            if (char.IsLetterOrDigit(c))
            {
                builder.Append(c);
                separator = false;
            }
            else if (c == '_' || c == '-' || char.IsWhiteSpace(c) || char.IsPunctuation(c) || char.IsSymbol(c))
            {
                if (!separator && builder.Length > 0) builder.Append('_');
                separator = true;
            }
        }
        return builder.ToString().Trim('_', '-');
    }
}
