using System.IO;
using System.Security.Cryptography;
using CashierGold.Infrastructure;

namespace CashierGold.App;

/// <summary>
/// تشفير قاعدة البيانات "أثناء الغلق" فقط: ما دام البرنامج شغال، يتعامل مع cashier.db كملف
/// عادي بلا أي تغيير في الأداء أو طريقة القراءة/الكتابة الحالية. عند إغلاق البرنامج بشكل سليم
/// يُشفَّر الملف ويُحذف النص الصريح فقط بعد التأكد من فك التشفير بنجاح (لا حذف بلا تحقق).
/// عند التشغيل التالي يُفك التشفير تلقائيًا قبل فتح قاعدة البيانات.
/// المفتاح مربوط بالجهاز عبر حماية ويندوز (DPAPI بنطاق الجهاز)، فنسخ الملفين لجهاز آخر لا يفتحهما.
/// ⚠ هذا يحمي من نسخ الملفات وهي بعيدة عن البرنامج (مثلاً فلاشة أو نسخة يدوية)، ولا يحمي من نسخ
/// المجلد أثناء تشغيل البرنامج، لأن الملف وقتها يكون بصيغته العادية (غير مشفّر) كالمعتاد.
/// </summary>
internal static class DbAtRest
{
    static string Root => AppDataPaths.Root;
    static string DbPath => Path.Combine(Root, "cashier.db");
    static string EncPath => Path.Combine(Root, "cashier.db.enc");
    static string KeyPath => Path.Combine(Root, "dbkey.protected");
    static string LogPath => Path.Combine(Root, "backup-activity.log");

    static void Log(string msg)
    {
        try { Directory.CreateDirectory(Root); File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tDbAtRest\t{msg}{Environment.NewLine}"); }
        catch { }
    }

    static byte[] LoadOrCreateKey()
    {
        if (File.Exists(KeyPath))
        {
            var protectedBytes = File.ReadAllBytes(KeyPath);
            return ProtectedData.Unprotect(protectedBytes, null, DataProtectionScope.LocalMachine);
        }
        var key = RandomNumberGenerator.GetBytes(32);
        var wrapped = ProtectedData.Protect(key, null, DataProtectionScope.LocalMachine);
        Directory.CreateDirectory(Root);
        File.WriteAllBytes(KeyPath, wrapped);
        return key;
    }

    /// <summary>يُستدعى قبل فتح قاعدة البيانات عند بدء التشغيل. يرمي استثناء واضح بدل إنشاء قاعدة فارغة بالخطأ.</summary>
    public static void UnlockAtStartup()
    {
        if (File.Exists(DbPath)) return; // نسخة نص صريح موجودة بالفعل (أول تشغيل، أو إغلاق سابق لم يكتمل تشفيره) — تُستخدم كما هي
        if (!File.Exists(EncPath)) return; // تركيب جديد تمامًا: لا شيء لفك تشفيره

        byte[] key;
        try { key = LoadOrCreateKey(); }
        catch (CryptographicException)
        {
            throw new InvalidOperationException(
                LanguageManager.IsArabic
                    ? "تعذّر فتح بيانات هذا الجهاز: مفتاح التشفير غير صالح لهذا الجهاز (مثلاً نُسخت البيانات من جهاز آخر). استرجع من النسخة الاحتياطية بدلًا من ذلك."
                    : "Could not unlock this device's data: the encryption key is not valid for this machine (data may have been copied from another machine). Restore from a backup instead.");
        }

        var tmp = DbPath + ".unlock.tmp";
        try
        {
            using (var aes = new AesGcm(key, 16))
            {
                var blob = File.ReadAllBytes(EncPath);
                if (blob.Length < 12 + 16) throw new InvalidDataException("corrupt");
                var nonce = blob.AsSpan(0, 12);
                var tag = blob.AsSpan(12, 16);
                var cipher = blob.AsSpan(28);
                var plain = new byte[cipher.Length];
                aes.Decrypt(nonce, cipher, tag, plain);
                File.WriteAllBytes(tmp, plain);
            }
            File.Move(tmp, DbPath);
            File.Delete(EncPath);
            Log("unlocked ok");
        }
        catch (Exception ex) when (ex is CryptographicException or InvalidDataException)
        {
            try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
            throw new InvalidOperationException(
                LanguageManager.IsArabic
                    ? "تعذّر فك تشفير قاعدة البيانات (الملف تالف أو المفتاح غير مطابق). لم يتم حذف أي شيء. استرجع من النسخة الاحتياطية."
                    : "Could not decrypt the database (corrupt file or mismatched key). Nothing was deleted. Restore from a backup.");
        }
    }

    /// <summary>يُستدعى عند إغلاق البرنامج بشكل سليم. لا يحذف cashier.db إلا بعد تحقّق كامل من نجاح التشفير.</summary>
    public static void LockOnExit()
    {
        try
        {
            if (!File.Exists(DbPath)) return;
            // طيّ أي بيانات WAL غير مكتملة داخل الملف الرئيسي قبل التشفير
            try
            {
                using var conn = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={DbPath}");
                conn.Open();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = "PRAGMA wal_checkpoint(TRUNCATE);";
                cmd.ExecuteNonQuery();
            }
            catch { /* إن فشل الطيّ، نتجاهل التشفير هذه المرة بدل المخاطرة */ return; }

            if (File.Exists(DbPath + "-wal") && new FileInfo(DbPath + "-wal").Length > 0) return;

            var key = LoadOrCreateKey();
            var plain = File.ReadAllBytes(DbPath);
            var nonce = RandomNumberGenerator.GetBytes(12);
            var cipher = new byte[plain.Length];
            var tag = new byte[16];
            using (var aes = new AesGcm(key, 16)) aes.Encrypt(nonce, plain, cipher, tag);

            var tmpEnc = EncPath + ".tmp";
            using (var fs = new FileStream(tmpEnc, FileMode.Create, FileAccess.Write))
            {
                fs.Write(nonce); fs.Write(tag); fs.Write(cipher);
            }

            // تحقّق: فك التشفير من الملف المكتوب فعليًا ومطابقته بايتًا ببايت قبل حذف النص الصريح
            var blob = File.ReadAllBytes(tmpEnc);
            var nonce2 = blob.AsSpan(0, 12); var tag2 = blob.AsSpan(12, 16); var cipher2 = blob.AsSpan(28);
            var roundTrip = new byte[cipher2.Length];
            using (var aes = new AesGcm(key, 16)) aes.Decrypt(nonce2, cipher2, tag2, roundTrip);
            if (!roundTrip.AsSpan().SequenceEqual(plain))
            {
                try { File.Delete(tmpEnc); } catch { }
                Log("verify failed, keeping plaintext");
                return;
            }

            if (File.Exists(EncPath)) File.Delete(EncPath);
            File.Move(tmpEnc, EncPath);
            File.Delete(DbPath);
            try { if (File.Exists(DbPath + "-wal")) File.Delete(DbPath + "-wal"); if (File.Exists(DbPath + "-shm")) File.Delete(DbPath + "-shm"); } catch { }
            Log("locked ok");
        }
        catch (Exception ex)
        {
            // لا تمنع إغلاق البرنامج أبدًا بسبب التشفير، والملف الصريح يبقى كما هو عند أي فشل
            Log("lock failed: " + ex.Message);
        }
    }
}
