using System;
using System.Linq;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Data.Sqlite;

namespace CashierGold.Infrastructure;

/// <summary>ملفات البرنامج الأخرى (غير قاعدة البيانات) التي تدخل في كل نسخة احتياطية وتُستعاد معها.</summary>
public static class BackupExtras
{
    const string Prefix = "extra/";
    const long MaxFileBytes = 25L * 1024 * 1024;

    static bool IsExtra(string name)
    {
        if (name.Equals("settings.json", StringComparison.OrdinalIgnoreCase)) return false; // يُحفظ ويُستعاد بمساره الخاص
        return name.Equals("backup-settings.json", StringComparison.OrdinalIgnoreCase)
            || name.Equals("sync-log.jsonl", StringComparison.OrdinalIgnoreCase)
            || name.StartsWith("receipt-logo.", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>يضيف: تفضيلات النسخ الاحتياطي، لوجو الفاتورة، سجل المزامنة.</summary>
    public static int AddTo(ZipArchive archive)
    {
        int n = 0;
        var root = AppDataPaths.Root;
        if (!Directory.Exists(root)) return 0;
        foreach (var f in Directory.GetFiles(root))
        {
            var name = Path.GetFileName(f);
            if (!IsExtra(name)) continue;
            try
            {
                if (new FileInfo(f).Length > MaxFileBytes) continue;
                var entry = archive.CreateEntry(Prefix + name, CompressionLevel.Optimal);
                using var src = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                using var dst = entry.Open();
                src.CopyTo(dst);
                n++;
            }
            catch { /* ملف ثانوي: لا يوقف النسخة */ }
        }
        return n;
    }


    /// <summary>يكتب settings.json داخل النسخة بعد حذف مفتاح المزامنة (SyncKey) منه، لأن نسخ الزيب المحلية غير مشفّرة.</summary>
    public static void WriteRedactedSettings(ZipArchive archive, string root)
    {
        var path = Path.Combine(root, "settings.json");
        if (!File.Exists(path)) return;
        try
        {
            var json = File.ReadAllText(path);
            var node = System.Text.Json.Nodes.JsonNode.Parse(json);
            if (node?["SyncKey"] != null) node["SyncKey"] = "";
            var entry = archive.CreateEntry("settings.json", CompressionLevel.Optimal);
            using var w = new StreamWriter(entry.Open(), Encoding.UTF8);
            w.Write(node?.ToJsonString() ?? json);
        }
        catch
        {
            // في حالة فشل التحليل، انسخ الملف كما هو حتى لا تفشل النسخة الاحتياطية كاملة
            if (!archive.Entries.Any(e => e.FullName == "settings.json"))
                archive.CreateEntryFromFile(path, "settings.json", CompressionLevel.Optimal);
        }
    }

    /// <summary>يستعيد الملفات الإضافية. يتجاهل أي اسم فيه مسار (حماية). يعيد عدد الملفات المستعادة.</summary>
    public static int RestoreFrom(ZipArchive archive, string dataDir)
    {
        int n = 0;
        foreach (var e in archive.Entries)
        {
            if (!e.FullName.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase)) continue;
            var name = e.FullName.Substring(Prefix.Length);
            if (name.Length == 0 || name != Path.GetFileName(name) || !IsExtra(name)) continue;
            try
            {
                var target = Path.Combine(dataDir, name);
                var tmp = target + ".restore.tmp";
                using (var input = e.Open())
                using (var output = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None)) input.CopyTo(output);
                File.Move(tmp, target, true);
                n++;
            }
            catch { /* ملف ثانوي */ }
        }
        return n;
    }
}

