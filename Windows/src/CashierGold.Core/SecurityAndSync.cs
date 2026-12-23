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
    // مراجعة خارجية رابعة (موحَّدة، بند 4): استبدلت الحقلين القديمين (StuckEventServerId/
    // StuckEventFailCount - كانا يتتبعوا حدث واحد بس وبيتخطوه نهائيًا بعد 10 محاولات) بقائمة دائمة
    // كاملة لا تُفقد أي عملية مالية/مخزون منها أبدًا - انظر AuthAndSyncServices.SyncOnceAsync.
    public List<StuckSyncEvent> StuckEvents { get; set; } = new();
}

/// حدث وصل من السيرفر لكن فشل تطبيقه محليًا (مثلًا منتج/مخزن مرتبط لسه مش موجود). نحتفظ بمحتواه
/// الكامل هنا لأن مؤشر المزامنة (LastServerEventId) بيتقدّم فوقه فورًا حتى لا يحجب الأحداث الأحدث،
/// والسيرفر بالتالي لن يرجّعه مرة أخرى في أي pull قادم - فبدون هذه النسخة المحلية كان سيضيع نهائيًا.
/// يُحذف من settings.StuckEvents فقط عند نجاح إعادة تطبيقه، بلا أي حد أقصى لعدد المحاولات.
public sealed class StuckSyncEvent
{
    public int ServerId { get; set; }
    public string EntityType { get; set; } = "";
    public string Operation { get; set; } = "";
    public string Payload { get; set; } = "";
    public string BranchCode { get; set; } = "";
    public DateTime FirstFailedAt { get; set; } = DateTime.Now;
    public DateTime LastTriedAt { get; set; } = DateTime.Now;
    public int FailCount { get; set; } = 1;
}
