using System;
using System.IO;
using System.Text.Json;

namespace CashierGold.Infrastructure;

/// <summary>Shared backup preferences for the UI and automatic backup services.</summary>
internal sealed class BackupPreferences
{
    public bool LocalAuto { get; set; } = true;
    public bool CloudAuto { get; set; } = true;
    public int ScheduleIndex { get; set; } = 0;
    public string Schedule { get; set; } = "كل 15 دقيقة عند وجود تغييرات + عند فتح وتقفيل الشيفت";
    public bool UnmeteredOnly { get; set; } = false;

    private static string FilePath => Path.Combine(AppDataPaths.Root, "backup-settings.json");

    public static BackupPreferences Load()
    {
        try
        {
            if (!File.Exists(FilePath)) return new BackupPreferences();
            var json = File.ReadAllText(FilePath);
            var loaded = JsonSerializer.Deserialize<BackupPreferences>(json, new JsonSerializerOptions
            {
                PropertyNameCaseInsensitive = true
            });
            if (loaded is null) return DisabledAfterCorruption("Backup preferences contain an empty JSON value.");
            // Migrate settings written by earlier test revisions that saved Schedule text only.
            using var document = JsonDocument.Parse(json);
            var hasScheduleIndex = document.RootElement.TryGetProperty("ScheduleIndex", out _) ||
                                   document.RootElement.TryGetProperty("scheduleIndex", out _);
            if (!hasScheduleIndex)
            {
                var oldSchedule = loaded.Schedule ?? string.Empty;
                if (oldSchedule.Contains("ساعة", StringComparison.OrdinalIgnoreCase) || oldSchedule.Contains("hour", StringComparison.OrdinalIgnoreCase))
                    loaded.ScheduleIndex = 2;
                else if (oldSchedule.Contains("فقط", StringComparison.OrdinalIgnoreCase) || oldSchedule.Contains("only", StringComparison.OrdinalIgnoreCase))
                    loaded.ScheduleIndex = 3;
            }
            loaded.ScheduleIndex = Math.Clamp(loaded.ScheduleIndex, 0, 3);
            loaded.Schedule ??= "كل 15 دقيقة عند وجود تغييرات + عند فتح وتقفيل الشيفت";
            return loaded;
        }
        catch (Exception ex) { return DisabledAfterCorruption(ex.Message); }
    }

    private static BackupPreferences DisabledAfterCorruption(string reason)
    {
        try
        {
            Directory.CreateDirectory(AppDataPaths.Root);
            var warningMarker = Path.Combine(AppDataPaths.Root, "backup-settings-corrupt.marker");
            if (!File.Exists(warningMarker))
            {
                var safeReason = reason.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ');
                File.WriteAllText(warningMarker, DateTime.UtcNow.ToString("O"));
                File.AppendAllText(Path.Combine(AppDataPaths.Root, "backup-activity.log"),
                    $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tتحميل إعدادات النسخ\tتحذير\tالنظام\tتعذر قراءة الإعدادات؛ تم إيقاف النسخ التلقائي لحين حفظ إعدادات سليمة: {safeReason}{Environment.NewLine}", System.Text.Encoding.UTF8);
            }
        }
        catch { }
        return new BackupPreferences { LocalAuto = false, CloudAuto = false };
    }

    public static void Save(BackupPreferences preferences)
    {
        if (preferences is null) throw new ArgumentNullException(nameof(preferences));
        Directory.CreateDirectory(AppDataPaths.Root);
        var tempPath = FilePath + ".tmp";
        try
        {
            using (var stream = new FileStream(tempPath, FileMode.Create, FileAccess.Write, FileShare.None))
            using (var writer = new StreamWriter(stream))
            {
                writer.Write(JsonSerializer.Serialize(preferences, new JsonSerializerOptions { WriteIndented = true }));
                writer.Flush();
                stream.Flush(true);
            }
            File.Move(tempPath, FilePath, true);
            try { File.Delete(Path.Combine(AppDataPaths.Root, "backup-settings-corrupt.marker")); } catch { }
        }
        finally { try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { } }
    }

    public TimeSpan CloudInterval => ScheduleIndex == 2 ? TimeSpan.FromHours(1) : TimeSpan.FromMinutes(15);
    public bool UploadOnChange => CloudAuto && ScheduleIndex != 3;
}
