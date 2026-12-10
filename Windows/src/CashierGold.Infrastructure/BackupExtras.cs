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
    const string ManifestEntry = Prefix + ".cashiergold-manifest-v1";
    const string ManagedManifestFile = "backup-managed-extras.json";
    const long MaxFileBytes = 256L * 1024 * 1024;

    static bool HasReparsePointInPath(string root, string fullPath)
    {
        var fullRoot = Path.GetFullPath(root);
        var full = Path.GetFullPath(fullPath);
        var prefix = fullRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return true;

        if (Directory.Exists(fullRoot) &&
            (File.GetAttributes(fullRoot) & FileAttributes.ReparsePoint) != 0) return true;

        var relative = Path.GetRelativePath(fullRoot, full);
        var parts = relative.Split(new[] { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar },
            StringSplitOptions.RemoveEmptyEntries);
        var current = fullRoot;
        for (var i = 0; i < parts.Length; i++)
        {
            current = Path.Combine(current, parts[i]);
            if (i < parts.Length - 1 && Directory.Exists(current))
            {
                if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) return true;
            }
            else if (File.Exists(current) &&
                     (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) return true;
        }
        return false;
    }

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
        if (parts.Length == 1 && (name.Equals("settings.json", StringComparison.OrdinalIgnoreCase)
            || name.Equals(ManagedManifestFile, StringComparison.OrdinalIgnoreCase))) return false;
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
            || name.EndsWith(".pfx", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase)
            || name.Contains(".pre-restore.", StringComparison.OrdinalIgnoreCase)
            || name.Contains(".restore.", StringComparison.OrdinalIgnoreCase)) return false;

        if (name.Equals(".env", StringComparison.OrdinalIgnoreCase)
            || name.StartsWith(".env.", StringComparison.OrdinalIgnoreCase)
            || name.Contains("password", StringComparison.OrdinalIgnoreCase)
            || name.Contains("secret", StringComparison.OrdinalIgnoreCase)
            || name.Contains("credential", StringComparison.OrdinalIgnoreCase)
            || name.Contains("token", StringComparison.OrdinalIgnoreCase)
            || name.Contains("auth", StringComparison.OrdinalIgnoreCase)
            || name.Contains("cookie", StringComparison.OrdinalIgnoreCase)
            || name.Contains("api-key", StringComparison.OrdinalIgnoreCase)
            || name.Contains("api_key", StringComparison.OrdinalIgnoreCase)
            || name.Contains("access-key", StringComparison.OrdinalIgnoreCase)
            || name.Contains("access_key", StringComparison.OrdinalIgnoreCase)
            || name.Contains("private-key", StringComparison.OrdinalIgnoreCase)
            || name.Contains("private_key", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".jks", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".keystore", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".p12", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".crt", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".cer", StringComparison.OrdinalIgnoreCase)) return false;

        return true;
    }

    static bool IsSensitiveProperty(string name)
    {
        // Normalize separators so JWT_SECRET, jwt-secret and JwtSecret receive the
        // same treatment. Any property ending in Key is considered device/account-bound.
        var compact = new string(name.Where(char.IsLetterOrDigit).ToArray());
        return compact.Contains("password", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("secret", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("token", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("credential", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("authorization", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("cookie", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("bearer", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("apikey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("accesskey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("privatekey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("clientkey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("ownerkey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("synckey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("backupkey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("encryptionkey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("signingkey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("connectionkey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("workerkey", StringComparison.OrdinalIgnoreCase)
            || compact.Contains("jwtkey", StringComparison.OrdinalIgnoreCase)
            || compact.Equals("key", StringComparison.OrdinalIgnoreCase)
            || compact.EndsWith("key", StringComparison.OrdinalIgnoreCase)
            || compact.Equals("syncid", StringComparison.OrdinalIgnoreCase);
    }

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
        // Presence of this marker distinguishes a complete file-set backup from older
        // additive archives. It allows restore to remove only managed files absent here.
        archive.CreateEntry(ManifestEntry, CompressionLevel.NoCompression);
        if (!Directory.Exists(root)) return 0;
        var rootFull = Path.GetFullPath(root);
        int count = 0;

        foreach (var file in Directory.EnumerateFiles(rootFull, "*", SearchOption.AllDirectories))
        {
            var relative = Path.GetRelativePath(rootFull, file);
            if (!IsExtra(relative)) continue;
            if (HasReparsePointInPath(rootFull, file)) continue;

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

    /// <summary>
    /// Records the managed extra-file list only after a complete backup archive has
    /// been validated and committed. Restore uses this local index to avoid deleting
    /// files that were never previously captured by Cashier Gold.
    /// </summary>
    public static void RecordManagedFilesFromArchive(string archivePath, string? dataDir = null)
    {
        using var archive = ZipFile.OpenRead(archivePath);
        var files = archive.Entries
            .Where(e => e.FullName.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(e.FullName, ManifestEntry, StringComparison.OrdinalIgnoreCase))
            .Select(e => e.FullName.Substring(Prefix.Length).Replace('\\', '/'))
            .Where(IsExtra)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(x => x, StringComparer.OrdinalIgnoreCase)
            .ToArray();

        var root = Path.GetFullPath(dataDir ?? AppDataPaths.Root);
        var path = Path.Combine(root, ManagedManifestFile);
        Directory.CreateDirectory(root);
        var temp = path + ".tmp";
        try
        {
            File.WriteAllText(temp, System.Text.Json.JsonSerializer.Serialize(files), new UTF8Encoding(false));
            File.Move(temp, path, true);
        }
        finally { try { if (File.Exists(temp)) File.Delete(temp); } catch { } }
    }

    private static HashSet<string> LoadManagedFiles(string root)
    {
        try
        {
            var path = Path.Combine(root, ManagedManifestFile);
            if (!File.Exists(path)) return new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var values = System.Text.Json.JsonSerializer.Deserialize<string[]>(File.ReadAllText(path)) ?? Array.Empty<string>();
            return values.Where(IsExtra).Select(x => x.Replace('\\', '/'))
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
        }
        catch { return new HashSet<string>(StringComparer.OrdinalIgnoreCase); }
    }

    private static void SaveManagedFiles(string root, IEnumerable<string> files)
    {
        var path = Path.Combine(root, ManagedManifestFile);
        var temp = path + ".tmp";
        try
        {
            var values = files.Where(IsExtra).Select(x => x.Replace('\\', '/'))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .OrderBy(x => x, StringComparer.OrdinalIgnoreCase).ToArray();
            File.WriteAllText(temp, System.Text.Json.JsonSerializer.Serialize(values), new UTF8Encoding(false));
            File.Move(temp, path, true);
        }
        finally { try { if (File.Exists(temp)) File.Delete(temp); } catch { } }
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
        var hasManifest = archive.GetEntry(ManifestEntry) is not null;
        var entries = archive.Entries
            .Where(e => e.FullName.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase) &&
                        !string.Equals(e.FullName, ManifestEntry, StringComparison.OrdinalIgnoreCase))
            .ToList();
        // A legacy archive without extra/ entries has no file-set information. Do not
        // interpret it as an instruction to delete current app data.
        if (!hasManifest && entries.Count == 0) return 0;

        var root = Path.GetFullPath(dataDir);
        Directory.CreateDirectory(root);
        var token = Guid.NewGuid().ToString("N");
        var stagingRoot = Path.Combine(root, ".restore-extra-staging-" + token);
        var rollbackRoot = Path.Combine(root, ".restore-extra-rollback-" + token);
        var backupsRoot = Path.Combine(root, "Backups");
        var safetyArchive = Path.Combine(backupsRoot,
            $"CashierGold_ExtraFiles_PreRestore_{DateTime.UtcNow:yyyyMMdd_HHmmss}_{token}.zip");
        var rootPrefix = root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var staged = new List<(string Relative, string Target, string Staged, string? Previous, bool Existed, bool DirectoryExisted)>();
        var applied = new List<(string Target, string? Previous, bool Existed, bool DirectoryExisted)>();
        var preserveRollbackFiles = false;
        var safetyArchiveComplete = false;

        try
        {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var desired = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var previouslyManaged = LoadManagedFiles(root);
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
                if (!target.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase) ||
                    HasReparsePointInPath(root, target))
                    throw new InvalidDataException("Backup contains an unsafe file path or a reparse-point destination.");

                var stagePath = Path.Combine(stagingRoot, relative.Replace('/', Path.DirectorySeparatorChar));
                Directory.CreateDirectory(Path.GetDirectoryName(stagePath)!);
                using (var input = entry.Open())
                using (var output = new FileStream(stagePath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    input.CopyTo(output);

                // JSON extras are redacted in cloud/local archives. Preserve the current
                // device-bound values while restoring the historical business settings.
                if (Path.GetExtension(relative).Equals(".json", StringComparison.OrdinalIgnoreCase) && File.Exists(target))
                {
                    var restoredNode = JsonNode.Parse(File.ReadAllText(stagePath))
                        ?? throw new InvalidDataException($"Backup JSON '{relative}' is empty.");
                    var currentNode = JsonNode.Parse(File.ReadAllText(target))
                        ?? throw new InvalidDataException($"Current JSON '{relative}' is empty and cannot be safely merged.");
                    RestoreSensitiveValues(restoredNode, currentNode);
                    File.WriteAllText(stagePath, restoredNode.ToJsonString());
                }

                string? previous = null;
                var existed = File.Exists(target);
                var directoryExisted = Directory.Exists(target);
                if (existed)
                {
                    previous = Path.Combine(rollbackRoot, relative.Replace('/', Path.DirectorySeparatorChar));
                    Directory.CreateDirectory(Path.GetDirectoryName(previous)!);
                    File.Copy(target, previous, false);
                }
                desired.Add(relative);
                staged.Add((relative, target, stagePath, previous, existed, directoryExisted));
            }

            // Build a durable, local pre-restore safety archive of every currently
            // managed extra file before changing or deleting anything.
            Directory.CreateDirectory(backupsRoot);
            using (var safety = ZipFile.Open(safetyArchive, ZipArchiveMode.Create))
            {
                if (Directory.Exists(root))
                {
                    foreach (var file in Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories))
                    {
                        var relative = Path.GetRelativePath(root, file);
                        if (!IsExtra(relative)) continue;
                        if (HasReparsePointInPath(root, file)) continue;
                        var info = new FileInfo(file);
                        if (info.Length > MaxFileBytes)
                            throw new InvalidDataException($"Current app data file '{relative}' exceeds the safety-backup limit.");
                        var entry = safety.CreateEntry(Prefix + relative.Replace('\\', '/'), CompressionLevel.Optimal);
                        using var source = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                        using var destination = entry.Open();
                        source.CopyTo(destination);
                    }
                }
            }
            safetyArchiveComplete = true;

            // A manifest means the archive is a complete managed-file snapshot. Remove
            // only app-managed files absent from it; secrets, device identity, Backups,
            // cache, temp, databases and unknown protected files are never candidates.
            if (hasManifest)
            {
                foreach (var file in Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories))
                {
                    var relative = Path.GetRelativePath(root, file).Replace('\\', '/');
                    if (!IsExtra(relative) || desired.Contains(relative) || !previouslyManaged.Contains(relative)) continue;
                    if (HasReparsePointInPath(root, file)) continue;
                    var target = Path.GetFullPath(file);
                    if (!target.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Current app data contains a path outside the Cashier Gold data folder.");
                    var previous = Path.Combine(rollbackRoot, relative.Replace('/', Path.DirectorySeparatorChar));
                    Directory.CreateDirectory(Path.GetDirectoryName(previous)!);
                    File.Copy(target, previous, false);
                    staged.Add((relative, target, string.Empty, previous, true, false));
                }
            }

            // Remove stale managed files first so a historical file/directory shape
            // change (for example "cache" becoming "cache/index.json") can be applied.
            // Unknown files are never deleted; a non-empty conflicting directory makes
            // the restore fail safely and triggers rollback.
            foreach (var item in staged.OrderBy(x => x.Staged.Length == 0 ? 0 : 1))
            {
                // Register before touching disk so even a failure halfway through a
                // file/directory shape change can restore the original empty directory.
                applied.Add((item.Target, item.Previous, item.Existed, item.DirectoryExisted));
                if (item.Staged.Length == 0)
                {
                    if (File.Exists(item.Target)) File.Delete(item.Target);
                }
                else
                {
                    if (Directory.Exists(item.Target)) Directory.Delete(item.Target, false);
                    Directory.CreateDirectory(Path.GetDirectoryName(item.Target)!);
                    File.Move(item.Staged, item.Target, true);
                }
            }
            if (hasManifest) SaveManagedFiles(root, desired);
            return applied.Count(x => File.Exists(x.Target));
        }
        catch (Exception restoreError)
        {
            var rollbackErrors = new List<Exception>();
            foreach (var item in applied.AsEnumerable().Reverse())
            {
                try
                {
                    if (item.Existed && item.Previous is not null)
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(item.Target)!);
                        File.Copy(item.Previous, item.Target, true);
                    }
                    else if (File.Exists(item.Target))
                        File.Delete(item.Target);

                    if (item.DirectoryExisted && !Directory.Exists(item.Target))
                        Directory.CreateDirectory(item.Target);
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
            if (!safetyArchiveComplete)
                try { if (File.Exists(safetyArchive)) File.Delete(safetyArchive); } catch { }
        }
    }

    private static void RestoreSensitiveValues(JsonNode? restored, JsonNode? current)
    {
        if (restored is JsonObject restoredObject && current is JsonObject currentObject)
        {
            foreach (var item in restoredObject.ToList())
            {
                if (IsSensitiveProperty(item.Key))
                {
                    if (currentObject.TryGetPropertyValue(item.Key, out var currentValue))
                        restoredObject[item.Key] = currentValue?.DeepClone();
                }
                else if (currentObject.TryGetPropertyValue(item.Key, out var matchingCurrent))
                    RestoreSensitiveValues(item.Value, matchingCurrent);
            }
        }
        else if (restored is JsonArray restoredArray && current is JsonArray currentArray)
        {
            for (var i = 0; i < Math.Min(restoredArray.Count, currentArray.Count); i++)
                RestoreSensitiveValues(restoredArray[i], currentArray[i]);
        }
    }

}
