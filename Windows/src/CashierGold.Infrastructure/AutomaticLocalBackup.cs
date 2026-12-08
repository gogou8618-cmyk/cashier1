using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Data.Sqlite;
using System.IO.Compression;
using System.Text;

namespace CashierGold.Infrastructure;

/// <summary>
/// Creates a validated rolling local snapshot after every successful database write.
/// Backup errors are logged and never cancel a completed business transaction.
/// </summary>
internal static class AutomaticLocalBackup
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static int _queued;
    private static int _deferredQueued;
    private static long _writeVersion;
    private static long _snapshotVersion;
    private static DateTime _lastSnapshotUtc = DateTime.MinValue;
    private static readonly TimeSpan MinInterval = TimeSpan.FromSeconds(45);
    private static readonly Timer DeferredSnapshotTimer = new(_ => RunDeferredSnapshot(), null, Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
    private static string Root => AppDataPaths.Root;
    private static string DatabasePath => Path.Combine(Root, "cashier.db");
    private static string BackupDirectory => Path.Combine(Root, "Backups");
    private static string LogPath => Path.Combine(Root, "backup-activity.log");

    public static void RequestAfterWrite()
    {
        if (!BackupPreferences.Load().LocalAuto || !File.Exists(DatabasePath)) return;
        Interlocked.Increment(ref _writeVersion);
        QueueSnapshot();
    }

    private static void QueueSnapshot()
    {
        if (!BackupPreferences.Load().LocalAuto || !File.Exists(DatabasePath)) return;
        if (DateTime.UtcNow - _lastSnapshotUtc < MinInterval || Interlocked.Exchange(ref _queued, 1) != 0)
        {
            ScheduleDeferredSnapshot();
            return;
        }
        _ = Task.Run(() =>
        {
            try { TryCreateAfterWrite(); }
            finally
            {
                Interlocked.Exchange(ref _queued, 0);
                if (Interlocked.Read(ref _writeVersion) > Interlocked.Read(ref _snapshotVersion))
                    ScheduleDeferredSnapshot();
            }
        });
    }

    private static void ScheduleDeferredSnapshot()
    {
        if (!BackupPreferences.Load().LocalAuto || !File.Exists(DatabasePath)) return;
        var remaining = MinInterval - (DateTime.UtcNow - _lastSnapshotUtc);
        if (remaining < TimeSpan.FromSeconds(1)) remaining = TimeSpan.FromSeconds(1);
        if (Interlocked.Exchange(ref _deferredQueued, 1) == 0)
            DeferredSnapshotTimer.Change(remaining, Timeout.InfiniteTimeSpan);
    }

    private static void RunDeferredSnapshot()
    {
        if (Interlocked.Exchange(ref _deferredQueued, 0) == 0) return;
        QueueSnapshot();
    }

    public static void TryCreateAfterWrite()
    {
        var version = Interlocked.Read(ref _writeVersion);
        if (TryCreate(force: false))
            Interlocked.Exchange(ref _snapshotVersion, version);
    }

    /// <summary>Creates a safety snapshot when a shift opens, even if routine automatic snapshots are disabled.</summary>
    public static bool TryCreateForShiftOpen() => TryCreateForcedSnapshot();

    /// <summary>Creates a safety snapshot for shift close even if routine automatic snapshots are disabled.</summary>
    public static bool TryCreateForShiftClose() => TryCreateForcedSnapshot();

    private static bool TryCreateForcedSnapshot()
    {
        var version = Interlocked.Read(ref _writeVersion);
        var created = TryCreate(force: true);
        if (created) Interlocked.Exchange(ref _snapshotVersion, version);
        return created;
    }

    private static bool TryCreate(bool force)
    {
        if (!force && !BackupPreferences.Load().LocalAuto) return false;
        if (!File.Exists(DatabasePath)) return false;
        try
        {
            Gate.Wait();
            try { CreateRollingSnapshot(); _lastSnapshotUtc = DateTime.UtcNow; return true; }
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
            return false;
        }
    }

    private static void CreateRollingSnapshot()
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
            // Never let an empty database overwrite a backup that still contains the shop's data.
            if (File.Exists(current) && !BackupContent.ReadCounts(snapshotDb).HasBusinessData && BackupContent.CountsFromZip(current).HasBusinessData)
                throw new InvalidOperationException("The database has no products/invoices; the previous backup that contains data was kept.");
            // Do not disturb either good copy until the new archive has passed validation.
            if (File.Exists(current))
            {
                var stagedPrevious = Path.Combine(BackupDirectory, $"previous-{id}.tmp.zip");
                File.Copy(current, stagedPrevious, false);
                if (File.Exists(previous)) File.Delete(previous);
                File.Move(stagedPrevious, previous);
            }
            File.Move(tempZip, current, true);
            var user = Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "النظام";
            File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tإنشاء نسخة محلية تلقائية\tنجاح\t{user}\tتم إنشاء النسخة والتحقق من سلامتها{Environment.NewLine}", Encoding.UTF8);
            CloudBackupUploader.RequestThrottledUpload(current);
        }
        finally
        {
            TryDelete(snapshotDb);
            TryDelete(tempZip);
        }
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
    }
}
