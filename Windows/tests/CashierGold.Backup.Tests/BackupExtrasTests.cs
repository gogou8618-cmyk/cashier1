using System.IO.Compression;
using System.Text;
using CashierGold.Infrastructure;
using Xunit;

namespace CashierGold.Backup.Tests;

public sealed class BackupExtrasTests
{
    [Fact]
    public void AddToIncludesNewSafeFilesAndExcludesDeviceSecretsAndBackupArchives()
    {
        var previousProfile = Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE");
        var profile = "BackupExtras-" + Guid.NewGuid().ToString("N");
        Environment.SetEnvironmentVariable("CASHIERGOLD_PROFILE", profile);
        var root = AppDataPaths.Root;

        try
        {
            Directory.CreateDirectory(Path.Combine(root, "future"));
            Directory.CreateDirectory(Path.Combine(root, "Backups"));
            File.WriteAllText(Path.Combine(root, "settings.json"), "{\"SyncKey\":\"live-key\",\"Language\":\"ar\"}");
            File.WriteAllText(Path.Combine(root, "future", "settings-v2.json"), "{\"ApiKey\":\"private\",\"JWT_SECRET\":\"private-jwt\",\"Authorization\":\"Bearer private\",\"AccessKeyId\":\"private-id\",\"Cookie\":\"private-cookie\",\"Theme\":\"dark\"}");
            File.WriteAllText(Path.Combine(root, "future", "new-data.bin"), "future-data");
            File.WriteAllText(Path.Combine(root, "dbkey.protected"), "device-key");
            File.WriteAllText(Path.Combine(root, ".env"), "MEGA_PASSWORD=private");
            File.WriteAllText(Path.Combine(root, "auth-config.json"), "{\"token\":\"private\"}");
            File.WriteAllText(Path.Combine(root, "settings.json.pre-restore.test.bak"), "{\"SyncKey\":\"local-secret\"}");
            File.WriteAllText(Path.Combine(root, "settings.json.restore.test.tmp"), "{\"SyncKey\":\"local-secret\"}");
            File.WriteAllText(Path.Combine(root, "cashier.db"), "live-db");
            File.WriteAllText(Path.Combine(root, "Backups", "old-backup.zip"), "old-backup");

            using var memory = new MemoryStream();
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Create, true))
            {
                BackupExtras.WriteRedactedSettings(archive, root);
                BackupExtras.AddTo(archive);
            }

            memory.Position = 0;
            using var read = new ZipArchive(memory, ZipArchiveMode.Read);
            var names = read.Entries.Select(x => x.FullName).ToArray();

            Assert.Contains("settings.json", names);
            Assert.Contains("extra/future/settings-v2.json", names);
            Assert.Contains("extra/future/new-data.bin", names);
            Assert.DoesNotContain("extra/dbkey.protected", names);
            Assert.DoesNotContain("extra/cashier.db", names);
            Assert.DoesNotContain("extra/.env", names);
            Assert.DoesNotContain("extra/auth-config.json", names);
            Assert.DoesNotContain("extra/settings.json.pre-restore.test.bak", names);
            Assert.DoesNotContain("extra/settings.json.restore.test.tmp", names);
            Assert.DoesNotContain("extra/Backups/old-backup.zip", names);

            using var settingsReader = new StreamReader(read.GetEntry("settings.json")!.Open());
            var settings = settingsReader.ReadToEnd();
            Assert.Contains("\"SyncKey\":\"\"", settings);

            using var futureReader = new StreamReader(read.GetEntry("extra/future/settings-v2.json")!.Open());
            var futureSettings = futureReader.ReadToEnd();
            Assert.Contains("\"ApiKey\":\"\"", futureSettings);
            Assert.Contains("\"JWT_SECRET\":\"\"", futureSettings);
            Assert.Contains("\"Authorization\":\"\"", futureSettings);
            Assert.Contains("\"AccessKeyId\":\"\"", futureSettings);
            Assert.Contains("\"Cookie\":\"\"", futureSettings);
            Assert.Contains("\"Theme\":\"dark\"", futureSettings);
        }
        finally
        {
            try { if (Directory.Exists(root)) Directory.Delete(root, true); } catch { }
            Environment.SetEnvironmentVariable("CASHIERGOLD_PROFILE", previousProfile);
        }
    }

    [Fact]
    public void RestoreFromRestoresNestedFilesAndRejectsPathTraversal()
    {
        var root = Path.Combine(Path.GetTempPath(), "CashierGoldBackupExtras-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            using var memory = new MemoryStream();
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Create, true))
            {
                using (var writer = new StreamWriter(archive.CreateEntry("extra/future/config.json").Open(), Encoding.UTF8))
                    writer.Write("{\"Theme\":\"dark\"}");
            }

            memory.Position = 0;
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Read, true))
                Assert.Equal(1, BackupExtras.RestoreFrom(archive, root));

            Assert.Equal("{\"Theme\":\"dark\"}", File.ReadAllText(Path.Combine(root, "future", "config.json")));

            using var maliciousMemory = new MemoryStream();
            using (var archive = new ZipArchive(maliciousMemory, ZipArchiveMode.Create, true))
            {
                using var writer = new StreamWriter(archive.CreateEntry("extra/../escape.txt").Open(), Encoding.UTF8);
                writer.Write("outside");
            }
            maliciousMemory.Position = 0;
            using (var malicious = new ZipArchive(maliciousMemory, ZipArchiveMode.Read, true))
                Assert.Throws<InvalidOperationException>(() => BackupExtras.RestoreFrom(malicious, root));

            Assert.False(File.Exists(Path.Combine(Directory.GetParent(root)!.FullName, "escape.txt")));
        }
        finally
        {
            try { if (Directory.Exists(root)) Directory.Delete(root, true); } catch { }
        }
    }
    [Fact]
    public void ManifestRestoreRemovesOnlyManagedFilesMissingFromBackupAndKeepsDeviceSecrets()
    {
        var root = Path.Combine(Path.GetTempPath(), "CashierGoldBackupExtras-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            Directory.CreateDirectory(Path.Combine(root, "future"));
            Directory.CreateDirectory(Path.Combine(root, "Backups"));
            File.WriteAllText(Path.Combine(root, "future", "obsolete.json"), "{\"Theme\":\"light\",\"SyncKey\":\"local-secret\"}");
            File.WriteAllText(Path.Combine(root, "future", "keep.txt"), "old");
            File.WriteAllText(Path.Combine(root, "dbkey.protected"), "device-key");
            File.WriteAllText(Path.Combine(root, "unrelated.txt"), "do-not-delete");
            File.WriteAllText(Path.Combine(root, "Backups", "local.zip"), "existing-backup");

            var priorBackup = Path.Combine(root, "Backups", "prior-managed.zip");
            using (var prior = ZipFile.Open(priorBackup, ZipArchiveMode.Create))
            {
                using (var writer = new StreamWriter(prior.CreateEntry("extra/future/obsolete.json").Open(), Encoding.UTF8))
                    writer.Write("{\"Theme\":\"light\"}");
                using (var writer = new StreamWriter(prior.CreateEntry("extra/future/keep.txt").Open(), Encoding.UTF8))
                    writer.Write("old");
            }
            BackupExtras.RecordManagedFilesFromArchive(priorBackup, root);

            using var memory = new MemoryStream();
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Create, true))
            {
                archive.CreateEntry("extra/.cashiergold-manifest-v1");
                using var writer = new StreamWriter(archive.CreateEntry("extra/future/keep.txt").Open(), Encoding.UTF8);
                writer.Write("from-backup");
            }

            memory.Position = 0;
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Read, true))
                Assert.Equal(1, BackupExtras.RestoreFrom(archive, root));

            Assert.False(File.Exists(Path.Combine(root, "future", "obsolete.json")));
            Assert.Equal("from-backup", File.ReadAllText(Path.Combine(root, "future", "keep.txt")));
            Assert.Equal("device-key", File.ReadAllText(Path.Combine(root, "dbkey.protected")));
            Assert.Equal("do-not-delete", File.ReadAllText(Path.Combine(root, "unrelated.txt")));
            Assert.Equal("existing-backup", File.ReadAllText(Path.Combine(root, "Backups", "local.zip")));
            Assert.Single(Directory.GetFiles(Path.Combine(root, "Backups"), "CashierGold_ExtraFiles_PreRestore_*.zip"));
        }
        finally
        {
            try { if (Directory.Exists(root)) Directory.Delete(root, true); } catch { }
        }
    }

    [Fact]
    public void RestoreFailureRollsBackFilesAlreadyApplied()
    {
        var root = Path.Combine(Path.GetTempPath(), "CashierGoldBackupExtras-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            File.WriteAllText(Path.Combine(root, "first.txt"), "before");
            File.WriteAllText(Path.Combine(root, "blocked"), "not-a-directory");

            using var memory = new MemoryStream();
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Create, true))
            {
                archive.CreateEntry("extra/.cashiergold-manifest-v1");
                using (var writer = new StreamWriter(archive.CreateEntry("extra/first.txt").Open(), Encoding.UTF8))
                    writer.Write("after");
                using (var writer = new StreamWriter(archive.CreateEntry("extra/blocked/child.txt").Open(), Encoding.UTF8))
                    writer.Write("cannot-apply");
            }

            memory.Position = 0;
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Read, true))
                Assert.Throws<InvalidOperationException>(() => BackupExtras.RestoreFrom(archive, root));

            Assert.Equal("before", File.ReadAllText(Path.Combine(root, "first.txt")));
            Assert.Equal("not-a-directory", File.ReadAllText(Path.Combine(root, "blocked")));
        }
        finally
        {
            try { if (Directory.Exists(root)) Directory.Delete(root, true); } catch { }
        }
    }

    [Fact]
    public void RestoreFailureRecreatesEmptyDirectoryReplacedByAFile()
    {
        var root = Path.Combine(Path.GetTempPath(), "CashierGoldBackupExtras-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "folder"));
        try
        {
            File.WriteAllText(Path.Combine(root, "blocked"), "not-a-directory");
            var priorBackup = Path.Combine(root, "prior-managed.zip");
            using (var prior = ZipFile.Open(priorBackup, ZipArchiveMode.Create))
            {
                using var writer = new StreamWriter(prior.CreateEntry("extra/folder/old.txt").Open(), Encoding.UTF8);
                writer.Write("old");
            }
            BackupExtras.RecordManagedFilesFromArchive(priorBackup, root);

            using var memory = new MemoryStream();
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Create, true))
            {
                archive.CreateEntry("extra/.cashiergold-manifest-v1");
                using (var writer = new StreamWriter(archive.CreateEntry("extra/folder").Open(), Encoding.UTF8))
                    writer.Write("new-file");
                using (var writer = new StreamWriter(archive.CreateEntry("extra/blocked/child.txt").Open(), Encoding.UTF8))
                    writer.Write("cannot-apply");
            }

            memory.Position = 0;
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Read, true))
                Assert.Throws<InvalidOperationException>(() => BackupExtras.RestoreFrom(archive, root));

            Assert.True(Directory.Exists(Path.Combine(root, "folder")));
            Assert.False(File.Exists(Path.Combine(root, "folder")));
            Assert.Equal("not-a-directory", File.ReadAllText(Path.Combine(root, "blocked")));
        }
        finally
        {
            try { if (Directory.Exists(root)) Directory.Delete(root, true); } catch { }
        }
    }

    [Fact]
    public void LegacyArchiveWithoutManifestDoesNotDeleteNewerFiles()
    {
        var root = Path.Combine(Path.GetTempPath(), "CashierGoldBackupExtras-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            File.WriteAllText(Path.Combine(root, "newer.txt"), "keep");
            using var memory = new MemoryStream();
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Create, true))
            {
                using var writer = new StreamWriter(archive.CreateEntry("extra/older.txt").Open(), Encoding.UTF8);
                writer.Write("legacy");
            }
            memory.Position = 0;
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Read, true))
                BackupExtras.RestoreFrom(archive, root);
            Assert.Equal("keep", File.ReadAllText(Path.Combine(root, "newer.txt")));
            Assert.Equal("legacy", File.ReadAllText(Path.Combine(root, "older.txt")));
        }
        finally
        {
            try { if (Directory.Exists(root)) Directory.Delete(root, true); } catch { }
        }
    }

    [Fact]
    public void RestorePreservesCurrentSensitiveValuesInsideJsonExtras()
    {
        var root = Path.Combine(Path.GetTempPath(), "CashierGoldBackupExtras-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "future"));
        try
        {
            var target = Path.Combine(root, "future", "settings-v2.json");
            File.WriteAllText(target, "{\"SyncKey\":\"device-key\",\"Theme\":\"light\"}");
            using var memory = new MemoryStream();
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Create, true))
            {
                archive.CreateEntry("extra/.cashiergold-manifest-v1");
                using var writer = new StreamWriter(archive.CreateEntry("extra/future/settings-v2.json").Open(), Encoding.UTF8);
                writer.Write("{\"SyncKey\":\"\",\"Theme\":\"dark\"}");
            }
            memory.Position = 0;
            using (var archive = new ZipArchive(memory, ZipArchiveMode.Read, true))
                BackupExtras.RestoreFrom(archive, root);

            var restored = File.ReadAllText(target);
            Assert.Contains("\"SyncKey\":\"device-key\"", restored);
            Assert.Contains("\"Theme\":\"dark\"", restored);
        }
        finally
        {
            try { if (Directory.Exists(root)) Directory.Delete(root, true); } catch { }
        }
    }

}
