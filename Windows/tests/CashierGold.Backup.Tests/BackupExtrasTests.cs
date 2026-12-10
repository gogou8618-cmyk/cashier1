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
            File.WriteAllText(Path.Combine(root, "future", "settings-v2.json"), "{\"ApiKey\":\"private\",\"Theme\":\"dark\"}");
            File.WriteAllText(Path.Combine(root, "future", "new-data.bin"), "future-data");
            File.WriteAllText(Path.Combine(root, "dbkey.protected"), "device-key");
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
            Assert.DoesNotContain("extra/Backups/old-backup.zip", names);

            using var settingsReader = new StreamReader(read.GetEntry("settings.json")!.Open());
            var settings = settingsReader.ReadToEnd();
            Assert.Contains("\"SyncKey\":\"\"", settings);

            using var futureReader = new StreamReader(read.GetEntry("extra/future/settings-v2.json")!.Open());
            var futureSettings = futureReader.ReadToEnd();
            Assert.Contains("\"ApiKey\":\"\"", futureSettings);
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
}
