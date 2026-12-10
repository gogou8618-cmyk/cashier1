using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.Json.Nodes;

namespace CashierGold.Infrastructure;

/// <summary>
/// Includes application data files outside the SQLite database in every backup.
/// New safe files and subfolders under the app data root are picked up automatically.
/// Device-bound keys, live databases, temporary files, backup archives, and credentials are excluded.
/// </summary>
public static class BackupExtras
{
    const string Prefix = "extra/";
    const long MaxFileBytes = 256L * 1024 * 1024;

    static bool IsExtra(string relativePath)
    {
        if (string.IsNullOrWhiteSpace(relativePath) || Path.IsPathRooted(relativePath)) return false;
        var normalized = relativePath.Replace('\\', '/');
        var parts = normalized.Split('/');
        if (parts.Any(x => string.IsNullOrWhiteSpace(x) || x == "." || x == "..")) return false;
        if (parts.Any(x => x.Equals("Backups", StringComparison.OrdinalIgnoreCase)
            || x.Equals("cache", StringComparison.OrdinalIgnoreCase)
            || x.Equals("temp", StringComparison.OrdinalIgnoreCase)
            || x.Equals(".git", StringComparison.OrdinalIgnoreCase)
            || x.StartsWith(".restore-extra-", StringComparison.OrdinalIgnoreCase))) return false;

        var name = parts[^1];
        if (parts.Length == 1 && name.Equals("settings.json", StringComparison.OrdinalIgnoreCase)) return false;
        if (name.Equals("cashier.db", StringComparison.OrdinalIgnoreCase)
            || name.Equals("cashier.db.enc", StringComparison.OrdinalIgnoreCase)
            || name.Equals("dbkey.protected", StringComparison.OrdinalIgnoreCase)
            || name.Equals("backup-cloud-pending.txt", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".db", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".db-wal", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".db-shm", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".db.enc", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".protected", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".key", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".pem", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".pfx", StringComparison.OrdinalIgnoreCase)) return false;

        if (name.Contains("password", StringComparison.OrdinalIgnoreCase)
            || name.Contains("secret", StringComparison.OrdinalIgnoreCase)
            || name.Contains("credential", StringComparison.OrdinalIgnoreCase)
            || name.Contains("access-token", StringComparison.OrdinalIgnoreCase)
            || name.Contains("refresh-token", StringComparison.OrdinalIgnoreCase)) return false;

        return true;
    }

    static bool IsSensitiveProperty(string name) =>
        name.Equals("SyncKey", StringComparison.OrdinalIgnoreCase)
        || name.Equals("Password", StringComparison.OrdinalIgnoreCase)
        || name.Equals("Token", StringComparison.OrdinalIgnoreCase)
        || name.Equals("AccessToken", StringComparison.OrdinalIgnoreCase)
        || name.Equals("RefreshToken", StringComparison.OrdinalIgnoreCase)
        || name.Equals("ApiKey", StringComparison.OrdinalIgnoreCase)
        || name.Equals("ClientSecret", StringComparison.OrdinalIgnoreCase)
        || name.Equals("Secret", StringComparison.OrdinalIgnoreCase)
        || name.Equals("BackupKey", StringComparison.OrdinalIgnoreCase)
        || name.Equals("EncryptionKey", StringComparison.OrdinalIgnoreCase)
        || name.Equals("PrivateKey", StringComparison.OrdinalIgnoreCase)
        || name.Equals("MegaPassword", StringComparison.OrdinalIgnoreCase);

    static void RemoveSecrets(JsonNode? node)
    {
        if (node is JsonObject obj)
        {
            foreach (var item in obj.ToList())
            {
                if (IsSensitiveProperty(item.Key)) obj[item.Key] = "";
                else RemoveSecrets(item.Value);
            }
        }
        else if (node is JsonArray array)
        {
            foreach (var item in array) RemoveSecrets(item);
        }
    }

    static string RedactJson(string json, string displayName)
    {
        try
        {
            var node = JsonNode.Parse(json) ?? throw new InvalidDataException("JSON file is empty.");
            RemoveSecrets(node);
            return node.ToJsonString();
        }
        catch (Exception ex) when (ex is System.Text.Json.JsonException or InvalidDataException)
        {
            throw new InvalidDataException($"Could not safely include '{displayName}' in the backup; no incomplete backup was created.", ex);
        }
    }

    /// <summary>Recursively adds safe app-data files. Root settings.json is written separately after secret redaction.</summary>
    public static int AddTo(ZipArchive archive)
    {
        var root = AppDataPaths.Root;
        if (!Directory.Exists(root)) return 0;
        var rootFull = Path.GetFullPath(root);
        int count = 0;

        foreach (var file in Directory.EnumerateFiles(rootFull, "*", SearchOption.AllDirectories))
        {
            var relative = Path.GetRelativePath(rootFull, file);
            if (!IsExtra(relative)) continue;
            if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0) continue;

            var info = new FileInfo(file);
            if (info.Length > MaxFileBytes)
                throw new InvalidDataException($"App data file '{relative}' exceeds the backup safety limit ({MaxFileBytes} bytes).");

            var entryName = Prefix + relative.Replace('\\', '/');
            var entry = archive.CreateEntry(entryName, CompressionLevel.Optimal);
            if (Path.GetExtension(file).Equals(".json", StringComparison.OrdinalIgnoreCase))
            {
                var safeJson = RedactJson(File.ReadAllText(file), relative);
                using var writer = new StreamWriter(entry.Open(), new UTF8Encoding(false));
                writer.Write(safeJson);
            }
            else
            {
                using var source = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                using var destination = entry.Open();
                source.CopyTo(destination);
            }
            count++;
        }

        return count;
    }

    /// <summary>Writes root settings.json after removing device/connection credentials.</summary>
    public static void WriteRedactedSettings(ZipArchive archive, string root)
    {
        var path = Path.Combine(root, "settings.json");
        if (!File.Exists(path)) return;
        var safeJson = RedactJson(File.ReadAllText(path), "settings.json");
        var entry = archive.CreateEntry("settings.json", CompressionLevel.Optimal);
        using var writer = new StreamWriter(entry.Open(), new UTF8Encoding(false));
        writer.Write(safeJson);
    }

    /// <summary>
    /// Restores all archived extra files as one file-set operation. Paths are validated,
    /// writes are staged, and any failed replacement rolls the changed files back.
    /// </summary>
    public static int RestoreFrom(ZipArchive archive, string dataDir)
    {
        var entries = archive.Entries.Where(e => e.FullName.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase)).ToList();
        if (entries.Count == 0) return 0;

        var root = Path.GetFullPath(dataDir);
        Directory.CreateDirectory(root);
        var token = Guid.NewGuid().ToString("N");
        var stagingRoot = Path.Combine(root, ".restore-extra-staging-" + token);
        var rollbackRoot = Path.Combine(root, ".restore-extra-rollback-" + token);
        var rootPrefix = root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var staged = new List<(string Target, string Staged, string? Previous, bool Existed)>();
        var applied = new List<(string Target, string? Previous, bool Existed)>();
        var preserveRollbackFiles = false;

        try
        {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var entry in entries)
            {
                var relative = entry.FullName.Substring(Prefix.Length).Replace('\\', '/');
                if (!IsExtra(relative))
                {
                    if (relative.Contains("..", StringComparison.Ordinal) || Path.IsPathRooted(relative))
                        throw new InvalidDataException("Backup contains an unsafe file path.");
                    continue;
                }
                if (entry.Length > MaxFileBytes)
                    throw new InvalidDataException($"Backup file '{relative}' exceeds the restore safety limit.");
                if (!seen.Add(relative)) throw new InvalidDataException($"Backup contains duplicate file '{relative}'.");

                var target = Path.GetFullPath(Path.Combine(root, relative.Replace('/', Path.DirectorySeparatorChar)));
                if (!target.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Backup contains a file path outside the Cashier Gold data folder.");

                var stagePath = Path.Combine(stagingRoot, relative.Replace('/', Path.DirectorySeparatorChar));
                Directory.CreateDirectory(Path.GetDirectoryName(stagePath)!);
                using (var input = entry.Open())
                using (var output = new FileStream(stagePath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    input.CopyTo(output);

                string? previous = null;
                var existed = File.Exists(target);
                if (existed)
                {
                    previous = Path.Combine(rollbackRoot, relative.Replace('/', Path.DirectorySeparatorChar));
                    Directory.CreateDirectory(Path.GetDirectoryName(previous)!);
                    File.Copy(target, previous, false);
                }
                staged.Add((target, stagePath, previous, existed));
            }

            foreach (var item in staged)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(item.Target)!);
                File.Move(item.Staged, item.Target, true);
                applied.Add((item.Target, item.Previous, item.Existed));
            }
            return applied.Count;
        }
        catch (Exception restoreError)
        {
            var rollbackErrors = new List<Exception>();
            foreach (var item in applied.AsEnumerable().Reverse())
            {
                try
                {
                    if (item.Existed && item.Previous is not null)
                        File.Copy(item.Previous, item.Target, true);
                    else if (File.Exists(item.Target))
                        File.Delete(item.Target);
                }
                catch (Exception ex) { rollbackErrors.Add(ex); }
            }
            if (rollbackErrors.Count > 0)
            {
                preserveRollbackFiles = true;
                rollbackErrors.Insert(0, restoreError);
                throw new AggregateException("Extra-file restore failed and rollback was incomplete. Recovery files were retained.", rollbackErrors);
            }
            throw new InvalidOperationException("Extra-file restore failed; the previous extra files were restored.", restoreError);
        }
        finally
        {
            try { if (Directory.Exists(stagingRoot)) Directory.Delete(stagingRoot, true); } catch { }
            if (!preserveRollbackFiles)
                try { if (Directory.Exists(rollbackRoot)) Directory.Delete(rollbackRoot, true); } catch { }
        }
    }
}
