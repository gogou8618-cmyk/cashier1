using System;
using System.IO;
using System.Linq;

namespace CashierGold.Infrastructure;

/// <summary>Per-instance data root. With no profile set, preserves the existing production data path.</summary>
public static class AppDataPaths
{
    public static string Root
    {
        get
        {
            var profile = Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE");
            var baseDir = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (string.IsNullOrWhiteSpace(profile)) return Path.Combine(baseDir, "CashierGold");
            var safe = new string(profile.Trim().Where(c => char.IsLetterOrDigit(c) || c == '-' || c == '_').ToArray());
            if (string.IsNullOrWhiteSpace(safe)) safe = "TEST";
            return Path.Combine(baseDir, "CashierGold-" + safe);
        }
    }
}
