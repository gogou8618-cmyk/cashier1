using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace CashierGold.Core;

public static class PasswordSecurity
{
    public static string HashPassword(string password)
    {
        byte[] salt = RandomNumberGenerator.GetBytes(16);
        byte[] hash = Rfc2898DeriveBytes.Pbkdf2(password, salt, 120_000, HashAlgorithmName.SHA256, 32);
        return $"PBKDF2$120000${Convert.ToBase64String(salt)}${Convert.ToBase64String(hash)}";
    }

    public static bool Verify(string password, string stored)
    {
        if (string.IsNullOrWhiteSpace(stored)) return false;
        if (stored.StartsWith("PBKDF2$", StringComparison.OrdinalIgnoreCase))
        {
            var p = stored.Split('$');
            if (p.Length != 4 || !int.TryParse(p[1], out int iterations)) return false;
            byte[] salt = Convert.FromBase64String(p[2]);
            byte[] expected = Convert.FromBase64String(p[3]);
            byte[] actual = Rfc2898DeriveBytes.Pbkdf2(password, salt, iterations, HashAlgorithmName.SHA256, expected.Length);
            return CryptographicOperations.FixedTimeEquals(actual, expected);
        }
        // Compatibility with the original V1 admin account.
        string legacy = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(password)));
        return CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(legacy), Encoding.UTF8.GetBytes(stored));
    }
}

public sealed class SyncEnvelope
{
    public string EventId { get; set; } = "";
    public string CompanyCode { get; set; } = "MAIN";
    public string DeviceId { get; set; } = "";
    public string BranchCode { get; set; } = "";
    public string EntityType { get; set; } = "";
    public string Operation { get; set; } = "";
    public string Payload { get; set; } = "";
    public DateTime CreatedAt { get; set; }
}

public sealed class SyncSettings
{
    public string ServerUrl { get; set; } = "";
    public string CompanyCode { get; set; } = "MAIN";
    public string SyncKey { get; set; } = "";
    public string DeviceId { get; set; } = "";
    public string BranchCode { get; set; } = "";
    public int LastServerEventId { get; set; }
    /// يُفعَّل يدويًا فقط: أكتر من كاشير على نفس الفرع بيشاركوا نفس أرصدة المخزون عبر المزامنة (شفت كل جهاز مستقل).
    public bool EnableMultiCashier { get; set; } = false;
    // إعدادات ربط الفروع (FIX52)
    public bool AutoSync { get; set; } = true;
    public int SyncIntervalMinutes { get; set; } = 1;
    public bool SyncOnStartup { get; set; } = true;
    public bool SyncOnClose { get; set; } = false;
    public bool NotifySyncStatus { get; set; } = true;
    public int TimeoutSeconds { get; set; } = 8;
    public int RetryCount { get; set; } = 2;
    public string LastSuccessfulSync { get; set; } = "";
    public string Language { get; set; } = "ar";
    public bool DarkTheme { get; set; } = true;
    public string ReceiptLogoPath { get; set; } = "";
    public ReceiptSettings Receipt { get; set; } = new();
    // Tracks a currently-failing incoming server event so a single bad/unsupported event cannot
    // block sync forever: ServerId of the event currently failing to apply (0 = none stuck), and
    // how many consecutive sync cycles it has failed on. See AuthAndSyncServices.SyncOnceAsync.
    public int StuckEventServerId { get; set; } = 0;
    public int StuckEventFailCount { get; set; } = 0;
}
