using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using Microsoft.Data.Sqlite;

namespace CashierGold.Infrastructure;

/// <summary>Row counts used to tell a real backup from an empty one. "integrity_check = ok" does NOT mean the database has data.
/// مراجعة خارجية رابعة (موحَّدة، بند 11): كان الفحص يغطي 6 جداول بس (Products/Sales/Purchases/
/// Expenses/Shifts/Users) - نسخة احتياطية فيها كل مخزون الفرع وعملاءه وموردوه ومخازنه وتحويلاته
/// وأجهزته وطابور مزامنته (بدون أي فاتورة بيع جديدة بالصدفة) كانت ممكن تُعتبر "فاضية" خطأً فتُرفض
/// أو تُستبدل. الجداول المضافة هنا مطابقة تمامًا لقائمة "البيانات التشغيلية" المُعتمدة فعلًا في
/// App.xaml.cs's EnsureDefaultData (نفس المنطق المستخدم هناك لمنع تشغيل البرنامج على قاعدة بيانات
/// فيها بيانات غير مرتبطة بفرع) - باستثناء Branches، لأن فرعًا واحدًا بعدد صفر فروع هو حالة طبيعية
/// تمامًا لتثبيت جديد لم يُنشئ فيه صاحب الشركة أي فرع بعد (نفس الملحوظة الموجودة في App.xaml.cs).</summary>
public readonly record struct BackupCounts(
    long Products, long Sales, long Purchases, long Expenses, long Shifts, long Users,
    long Customers, long Suppliers, long Warehouses, long StockMovements, long StockBalances,
    long StockTransfers, long Devices, long SyncQueue, long Branches)
{
    /// <summary>Users always has at least one row (the default admin), so it is not counted as business data.
    /// Branches is reported/displayed but excluded too - a fresh, not-yet-set-up installation
    /// legitimately has zero branches (see App.xaml.cs EnsureDefaultData).</summary>
    public bool HasBusinessData => Products > 0 || Sales > 0 || Purchases > 0 || Expenses > 0 || Shifts > 0
        || Customers > 0 || Suppliers > 0 || StockMovements > 0 || StockBalances > 0 || StockTransfers > 0 || SyncQueue > 0;
    public long BusinessRowCount => Products + Sales + Purchases + Expenses + Shifts
        + Customers + Suppliers + StockMovements + StockBalances + StockTransfers + SyncQueue;

    /// <summary>true إذا كانت الجداول الجوهرية لقاعدة بيانات Cashier Gold كلها موجودة فعلًا (بغض
    /// النظر عن عدد صفوفها - صفر صف ليس دليل فساد). false تعني غالبًا إن الملف أصلًا مش قاعدة
    /// بيانات Cashier Gold (ملف SQLite عشوائي آخر، مثلًا) وليس مجرد "نسخة فاضية من البيانات".
    /// مراجعة خارجية رابعة (موحَّدة، بند 11): مطلوبة بشكل منفصل عن HasBusinessData تحديدًا عشان
    /// نفرّق بين "نسخة Cashier Gold حقيقية لكن فاضية من البيانات" (IsValidSchema=true, HasBusinessData=false
    /// - مقبولة) و"ملف مش Cashier Gold خالص" (IsValidSchema=false - مرفوضة دائمًا مهما كان حجمها).</summary>
    public bool IsValidSchema { get; init; } = true;
}

public static class BackupRotationPolicy
{
    public static bool ShouldRejectNewSnapshot(bool newHasBusinessData, bool currentHasBusinessData, bool previousHasBusinessData) =>
        !newHasBusinessData && (currentHasBusinessData || previousHasBusinessData);

    public static bool ShouldRotateCurrentToPrevious(
        bool currentArchiveIsValid, bool currentHasBusinessData, bool previousHasBusinessData,
        long currentBusinessRows, long previousBusinessRows)
    {
        if (!currentArchiveIsValid) return false;
        if (!currentHasBusinessData && previousHasBusinessData) return false;
        // Do not replace a richer Previous copy with a smaller Current copy.
        if (currentHasBusinessData && previousHasBusinessData && previousBusinessRows > currentBusinessRows) return false;
        return currentHasBusinessData || !previousHasBusinessData;
    }
}

public static class BackupContent
{
    public static BackupCounts ReadCounts(string dbPath)
    {
        using var c = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = dbPath,
            Mode = SqliteOpenMode.ReadOnly,
            Pooling = false,
            DefaultTimeout = 30
        }.ToString());
        c.Open();
        // بند 11: جداول جوهرية لازم تكون موجودة فعلًا (بغض النظر عن عدد صفوفها) عشان نعتبر الملف
        // قاعدة بيانات Cashier Gold أصلًا - وليس أي ملف SQLite آخر عشوائي بنفس الامتداد.
        var coreTables = new[] { "Products", "Sales", "Purchases", "Branches", "Users", "Warehouses" };
        var isValidSchema = coreTables.All(t => TableExists(c, t));
        return new BackupCounts(
            Count(c, "Products"), Count(c, "Sales"), Count(c, "Purchases"), Count(c, "Expenses"), Count(c, "Shifts"), Count(c, "Users"),
            Count(c, "Customers"), Count(c, "Suppliers"), Count(c, "Warehouses"), Count(c, "StockMovements"), Count(c, "StockBalances"),
            Count(c, "StockTransfers"), Count(c, "Devices"), Count(c, "SyncQueue"), Count(c, "Branches"))
        { IsValidSchema = isValidSchema };
    }

    private static bool TableExists(SqliteConnection c, string table)
    {
        try
        {
            using var cmd = c.CreateCommand();
            cmd.CommandText = "SELECT 1 FROM sqlite_master WHERE type='table' AND name=@n";
            cmd.Parameters.AddWithValue("@n", table);
            return cmd.ExecuteScalar() != null;
        }
        catch (SqliteException) { return false; }
    }

    // A missing table counts as 0, so a file that is not a Cashier Gold database is treated as empty.
    // مراجعة خارجية سادسة: كان أي استثناء SQLite (مش بس "الجدول غير موجود") بيتحول لـ0 بصمت -
    // يعني خطأ حقيقي (قفل مؤقت على الملف، قاعدة بيانات تالفة جزئيًا، مساحة قرص ممتلئة أثناء القراءة...)
    // كان ممكن يُقرأ غلط كـ"الجدول فاضي فعلًا"، فيتسبب في اعتبار نسخة احتياطية حقيقية فيها بيانات
    // "فاضية" خطأً. نفرّق هنا بين "الجدول غير موجود أصلًا" (الحالة المتوقعة لملف SQLite مش تابع
    // لـCashier Gold خالص - نعتبره 0 بأمان، وIsValidSchema أصلًا بيرفض هذا الملف لاحقًا) وأي خطأ
    // آخر (نُعيد رفعه كـ Exception حقيقي بدل إخفائه) - المتصلين الحاليين لـReadCounts/CountsFromZip
    // أصلًا بيتعاملوا مع استثناء كامل بأمان (TryReadBackupCounts بيعتبر النسخة غير صالحة، وCreateRollingSnapshot
    // بيُفشل محاولة النسخ الحالية مع تسجيلها بدل ما تُستبدل نسخة سليمة بأخرى "فاضية" وهميًا).
    private static long Count(SqliteConnection c, string table)
    {
        try
        {
            using var cmd = c.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM \"" + table + "\"";
            return Convert.ToInt64(cmd.ExecuteScalar());
        }
        catch (SqliteException ex) when (ex.Message.Contains("no such table", StringComparison.OrdinalIgnoreCase))
        {
            return 0;
        }
    }

    public static BackupCounts CountsFromZip(string zipPath)
    {
        var tmp = Path.Combine(Path.GetTempPath(), "cg-count-" + Guid.NewGuid().ToString("N") + ".db");
        try
        {
            using (var zip = ZipFile.OpenRead(zipPath))
            {
                var entry = zip.GetEntry("cashier.db") ?? throw new InvalidDataException("cashier.db is missing from the backup.");
                using var input = entry.Open();
                using var output = File.Create(tmp);
                input.CopyTo(output);
            }
            return ReadCounts(tmp);
        }
        finally
        {
            foreach (var p in new[] { tmp, tmp + "-wal", tmp + "-shm" })
            {
                try { if (File.Exists(p)) File.Delete(p); } catch { }
            }
        }
    }
}
