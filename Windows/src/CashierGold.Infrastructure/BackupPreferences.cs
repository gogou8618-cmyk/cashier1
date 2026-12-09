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
            if (loaded is null) return new BackupPreferences();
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
            return loaded;
        }
        catch { return new BackupPreferences(); }
    }

    public static void Save(BackupPreferences preferences)
    {
        Directory.CreateDirectory(AppDataPaths.Root);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(preferences, new JsonSerializerOptions { WriteIndented = true }));
    }

    public TimeSpan CloudInterval => ScheduleIndex == 2 ? TimeSpan.FromHours(1) : TimeSpan.FromMinutes(15);
    public bool UploadOnChange => CloudAuto && ScheduleIndex != 3;
}
