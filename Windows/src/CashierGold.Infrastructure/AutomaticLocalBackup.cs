using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Data.Sqlite;
using System.IO.Compression;
using System.Text;

namespace CashierGold.Infrastructure;

/// <summary>
/// Creates a validated rolling snapshot promptly after successful database writes. Bursts are coalesced to avoid excessive disk I/O.
/// Backup errors are logged and never cancel a completed business transaction.
/// </summary>
internal static class AutomaticLocalBackup
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static int _queued;
    private static int _pendingWrite;
    private static DateTime _lastSnapshotUtc = DateTime.MinValue;
    // Bound the normal post-write backup delay to five seconds while coalescing rapid multi-table saves.
    private static readonly TimeSpan MinInterval = TimeSpan.FromSeconds(5);
    private static readonly Timer SnapshotTimer = new(_ => SchedulePendingSnapshot(), null, Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
    private static string Root => AppDataPaths.Root;
    private static string DatabasePath => Path.Combine(Root, "cashier.db");
    private static string BackupDirectory => Path.Combine(Root, "Backups");
    private static string LogPath => Path.Combine(Root, "backup-activity.log");

    public static void RequestAfterWrite()
    {
        var preferences = BackupPreferences.Load();
        // Local and cloud backups are independent: a cloud-only configuration must
        // still create an encrypted staging snapshot after a successful database write.
        if (!preferences.LocalAuto && !preferences.UploadOnChange) return;
        Interlocked.Exchange(ref _pendingWrite, 1);
        SchedulePendingSnapshot();
    }

    private static void SchedulePendingSnapshot()
    {
        if (Volatile.Read(ref _pendingWrite) == 0 || Volatile.Read(ref _queued) != 0) return;
        var remaining = MinInterval - (DateTime.UtcNow - _lastSnapshotUtc);
        if (remaining > TimeSpan.Zero)
        {
            try { SnapshotTimer.Change(remaining, Timeout.InfiniteTimeSpan); } catch { }
            return;
        }
        if (Interlocked.Exchange(ref _queued, 1) != 0) return;
        _ = Task.Run(() =>
        {
            try
            {
                if (Interlocked.Exchange(ref _pendingWrite, 0) == 1) TryCreateAfterWrite();
            }
            finally
            {
                Interlocked.Exchange(ref _queued, 0);
                if (Volatile.Read(ref _pendingWrite) == 1) SchedulePendingSnapshot();
            }
        });
    }

    public static void TryCreateAfterWrite() => TryCreate(out _, force: false, allowCloudOnly: true);

    /// <summary>Creates a fresh local archive for an explicit manual MEGA upload without queuing a second automatic upload.</summary>
    public static string? TryCreateForManualUpload() => TryCreate(out var path, force: true, requestCloudUpload: false, persistLocalOnForce: false) ? path : null;

    /// <summary>Creates a safety snapshot for shift open even if routine automatic snapshots are disabled.</summary>
    public static bool TryCreateForShiftOpen()
    {
        var schedule = BackupPreferences.Load().ScheduleIndex;
        return TryCreate(out _, force: true, immediateCloud: schedule == 0);
    }

    public static bool TryCreateForShiftClose()
    {
        var schedule = BackupPreferences.Load().ScheduleIndex;
        return TryCreate(out _, force: true, immediateCloud: schedule == 0 || schedule == 3);
    }

    private static bool TryCreate(out string completedArchive, bool force, bool immediateCloud = false, bool allowCloudOnly = false, bool requestCloudUpload = true, bool persistLocalOnForce = true)
    {
        completedArchive = string.Empty;
        var preferences = BackupPreferences.Load();
        if (!force && !preferences.LocalAuto && !(allowCloudOnly && preferences.UploadOnChange)) return false;
        if (!File.Exists(DatabasePath)) return false;
        // The explicit shift/manual snapshot satisfies writes already queued by SaveChanges.
        if (force) Interlocked.Exchange(ref _pendingWrite, 0);
        try
        {
            Gate.Wait();
            try
            {
                var persistLocal = preferences.LocalAuto || (force && persistLocalOnForce);
                completedArchive = CreateRollingSnapshot(immediateCloud, persistLocal, requestCloudUpload && preferences.CloudAuto);
                _lastSnapshotUtc = DateTime.UtcNow;
                return true;
            }
            finally { Gate.Release(); }
        }
        catch (Exception ex)
        {
            try
            {
                Directory.CreateDirectory(Root);
                var user = Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "النظام";
                var details = ex.ToString().Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ');
                File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tإنشاء نسخة محلية تلقائية\tفشل\t{user}\t{details}{Environment.NewLine}", Encoding.UTF8);
            }
            catch { /* backup diagnostics must never block sales */ }
            // A failed post-write snapshot attempt had already consumed the pending-write flag
            // (SchedulePendingSnapshot's Task.Run resets it to 0 before calling TryCreateAfterWrite),
            // so without this it would never be retried until the NEXT database write happened to
            // request one. Re-arm it here so the existing coalescing timer retries automatically.
            // Also stamp _lastSnapshotUtc on failure (not just on success) so the retry is still
            // throttled by the normal MinInterval backoff instead of looping tightly on a
            // persistent failure (e.g. disk full / permission denied).
            if (!force)
            {
                _lastSnapshotUtc = DateTime.UtcNow;
                Interlocked.Exchange(ref _pendingWrite, 1);
            }
            return false;
        }
    }

    private static string CreateRollingSnapshot(bool immediateCloud, bool persistLocal, bool requestCloudUpload)
    {
        Directory.CreateDirectory(BackupDirectory);
        var id = Guid.NewGuid().ToString("N");
        var snapshotDb = Path.Combine(BackupDirectory, $"snapshot-{id}.tmp.db");
        var tempZip = Path.Combine(BackupDirectory, $"backup-{id}.tmp.zip");
        try
        {
            using (var source = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = DatabasePath, Mode = SqliteOpenMode.ReadWrite, Pooling = false, DefaultTimeout = 30
            }.ToString()))
            using (var destination = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = snapshotDb, Mode = SqliteOpenMode.ReadWriteCreate, Pooling = false, DefaultTimeout = 30
            }.ToString()))
            {
                source.Open();
                destination.Open();
                source.BackupDatabase(destination);
            }

            using (var archive = ZipFile.Open(tempZip, ZipArchiveMode.Create))
            {
                archive.CreateEntryFromFile(snapshotDb, "cashier.db", CompressionLevel.Optimal);
                BackupExtras.WriteRedactedSettings(archive, Root);
                BackupExtras.AddTo(archive);
                var manifest = archive.CreateEntry("backup-info.txt");
                using var writer = new StreamWriter(manifest.Open(), Encoding.UTF8);
                writer.WriteLine("Cashier Gold automatic local backup");
                writer.WriteLine($"CreatedAtLocal={DateTimeOffset.Now:O}");
                writer.WriteLine($"CreatedAtUtc={DateTime.UtcNow:O}");
                writer.WriteLine($"Machine={Environment.MachineName}");
            }

            using (var archive = ZipFile.OpenRead(tempZip))
            {
                var entry = archive.GetEntry("cashier.db") ?? throw new InvalidDataException("Database entry missing.");
                if (entry.Length <= 0) throw new InvalidDataException("Database snapshot is empty.");
                using var stream = entry.Open();
                var extracted = Path.Combine(BackupDirectory, $"verify-{id}.tmp.db");
                try
                {
                    using (var output = File.Create(extracted)) stream.CopyTo(output);
                    using var validation = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = extracted, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString());
                    validation.Open();
                    using var command = validation.CreateCommand();
                    command.CommandText = "PRAGMA integrity_check;";
                    var result = Convert.ToString(command.ExecuteScalar());
                    if (!string.Equals(result, "ok", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("SQLite integrity check failed for the new backup.");
                }
                finally { TryDelete(Path.Combine(BackupDirectory, $"verify-{id}.tmp.db")); }
            }

            var current = Path.Combine(BackupDirectory, "CashierGold_Current.zip");
            var previous = Path.Combine(BackupDirectory, "CashierGold_Previous.zip");
            string completedArchive;
            if (persistLocal)
            {
                // A blank new snapshot must never displace either known-good rolling copy.
                var newHasData = BackupContent.ReadCounts(snapshotDb).HasBusinessData;
                var currentIsValid = TryReadBackupCounts(current, out var currentCounts);
                var previousIsValid = TryReadBackupCounts(previous, out var previousCounts);
                var currentHasData = currentIsValid && currentCounts.HasBusinessData;
                var previousHasData = previousIsValid && previousCounts.HasBusinessData;
                if (BackupRotationPolicy.ShouldRejectNewSnapshot(newHasData, currentHasData, previousHasData))
                    throw new InvalidOperationException("The new database snapshot has no business data; existing data-bearing backups were preserved.");

                // Only rotate a readable Current archive. If Current is empty/corrupt while
                // Previous contains the last good data, leave Previous untouched.
                if (BackupRotationPolicy.ShouldRotateCurrentToPrevious(
                    currentIsValid, currentHasData, previousHasData,
                    currentCounts.BusinessRowCount, previousCounts.BusinessRowCount))
                {
                    var stagedPrevious = Path.Combine(BackupDirectory, "previous-" + id + ".tmp.zip");
                    File.Copy(current, stagedPrevious, false);
                    File.Move(stagedPrevious, previous, true);
                }
                File.Move(tempZip, current, true);
                completedArchive = current;
            }
            else
            {
                // Cloud-only mode keeps its retryable staging archive separate from the
                // user's disabled local-backup rotation.
                completedArchive = Path.Combine(BackupDirectory, $"CashierGold_CloudPending_{DateTime.UtcNow:yyyyMMddHHmmss}_{id}.zip");
                File.Move(tempZip, completedArchive, false);
            }
            try { BackupExtras.RecordManagedFilesFromArchive(completedArchive); }
            catch (Exception manifestError)
            {
                try
                {
                    var detail = manifestError.Message.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ');
                    File.AppendAllText(LogPath,
                        $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tتحديث سجل ملفات النسخ\tتحذير\tالنظام\t{detail}{Environment.NewLine}", Encoding.UTF8);
                }
                catch { }
            }

            var user = Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "النظام";
            File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tإنشاء نسخة تلقائية\tنجاح\t{user}\tتم إنشاء النسخة والتحقق من سلامتها{Environment.NewLine}", Encoding.UTF8);
            if (requestCloudUpload)
            {
                if (immediateCloud) MegaBackupUploader.RequestImmediateUpload(completedArchive);
                else MegaBackupUploader.RequestThrottledUpload(completedArchive);
            }
            return completedArchive;
        }
        finally
        {
            TryDelete(snapshotDb);
            TryDelete(tempZip);
        }
    }

    private static bool TryReadBackupCounts(string path, out BackupCounts counts)
    {
        counts = default;
        if (!File.Exists(path)) return false;
        // بند 11 (مراجعة خارجية رابعة): لا نعتبر الأرشيف "صالحًا" لو الملف جوّاه مش فعليًا قاعدة
        // بيانات Cashier Gold (جداول أساسية ناقصة) - حتى لو فُتح الـzip وقُرئ بنجاح فنيًا.
        try { counts = BackupContent.CountsFromZip(path); return counts.IsValidSchema; }
        catch { return false; }
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
    }
}
