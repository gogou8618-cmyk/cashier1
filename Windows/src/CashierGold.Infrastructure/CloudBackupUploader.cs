using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Security.Cryptography;
using System.Text;
using CG.Web.MegaApiClient;

namespace CashierGold.Infrastructure;

/// <summary>
/// MEGA backup provider for the isolated Cashier Gold test build.
/// Credentials and the AES key are supplied through Windows environment variables;
/// no credentials are embedded in the source or executable.
/// </summary>
internal static class CloudBackupUploader
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static readonly string PendingPath = Path.Combine(AppDataPaths.Root, "backup-cloud-pending.txt");
    private static string Root => AppDataPaths.Root;
    private static string LastSuccessPath => Path.Combine(Root, "mega-last-upload.txt");
    private static DateTime _lastUploadUtc = LoadLastUploadUtc();
    private static readonly Timer RetryTimer = new(_ => _ = RetryPendingAsync(), null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
    private static string LogPath => Path.Combine(Root, "backup-activity.log");
    private const string RemoteFolderName = "CashierGold-Backups";
    private const string BackupPrefix = "CashierGold_";

    private static string ProfileTag
    {
        get
        {
            var raw = Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE");
            if (string.IsNullOrWhiteSpace(raw)) raw = "MAIN";
            var safe = new string(raw.Trim().Where(c => char.IsLetterOrDigit(c) || c == '-' || c == '_').ToArray());
            return string.IsNullOrWhiteSpace(safe) ? "MAIN" : safe;
        }
    }

    /// <summary>
    /// كود الشركة (من صفحة الإعدادات) يُضاف لاسم ملف النسخة الاحتياطية لتمييز بيانات كل محل/عميل
    /// عن غيره عند استخدام نفس حساب MEGA لأكثر من عميل. فارغ إذا لم يُدخل العميل كود شركة.
    /// </summary>
    private static string ShopTag
    {
        get
        {
            try
            {
                var raw = AppSettingsStore.Load().CompanyCode;
                if (string.IsNullOrWhiteSpace(raw)) return "";
                var safe = new string(raw.Trim().Where(c => char.IsLetterOrDigit(c) || c == '-' || c == '_').ToArray());
                return string.IsNullOrWhiteSpace(safe) ? "" : safe + "_";
            }
            catch { return ""; }
        }
    }

    public static void RequestThrottledUpload(string archivePath)
    {
        var preferences = BackupPreferences.Load();
        if (!preferences.UploadOnChange || !File.Exists(archivePath)) return;
        try { Directory.CreateDirectory(Root); File.WriteAllText(PendingPath, archivePath, Encoding.UTF8); } catch { }
        _ = RetryPendingAsync();
    }

    public static void RequestImmediateUpload(string archivePath)
    {
        if (!BackupPreferences.Load().CloudAuto || !File.Exists(archivePath)) return;
        try { Directory.CreateDirectory(Root); File.WriteAllText(PendingPath, archivePath, Encoding.UTF8); } catch { }
        _ = Task.Run(async () =>
        {
            if (!IsConfigured) { Log("MEGA backup pending: configuration missing"); return; }
            if (!await Gate.WaitAsync(0)) return;
            try
            {
                await UploadAsync(archivePath, CancellationToken.None);
                RecordSuccessfulUpload();
                TryClearPending(archivePath);
                Log("Immediate MEGA backup upload succeeded");
            }
            catch (Exception ex) { Log("Immediate MEGA backup upload failed; queued for retry: " + ex.Message); }
            finally { Gate.Release(); }
        });
    }

    private static async Task RetryPendingAsync()
    {
        try
        {
            if (!BackupPreferences.Load().CloudAuto || !IsConfigured || !File.Exists(PendingPath)) return;
            var path = File.ReadAllText(PendingPath, Encoding.UTF8).Trim();
            if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return;
            if (DateTime.UtcNow - _lastUploadUtc < BackupPreferences.Load().CloudInterval) return;
            if (!await Gate.WaitAsync(0)) return;
            try
            {
                await UploadAsync(path, CancellationToken.None);
                RecordSuccessfulUpload();
                TryClearPending(path);
                Log("Queued MEGA backup upload succeeded");
            }
            catch (Exception ex) { Log("Queued MEGA backup upload failed; will retry: " + ex.Message); }
            finally { Gate.Release(); }
        }
        catch { /* retry loop must never crash the app */ }
    }

    public static async Task UploadNowAsync(string archivePath, CancellationToken cancellationToken = default)
    {
        if (!File.Exists(archivePath)) throw new FileNotFoundException("Local backup archive was not found.", archivePath);
        // Keep the request queued even if configuration/network is currently unavailable.
        try { Directory.CreateDirectory(Root); File.WriteAllText(PendingPath, archivePath, Encoding.UTF8); } catch { }
        if (!IsConfigured) throw new InvalidOperationException("MEGA backup is not configured. Set CASHIERGOLD_MEGA_EMAIL, CASHIERGOLD_MEGA_PASSWORD, and CASHIERGOLD_BACKUP_KEY.");
        await Gate.WaitAsync(cancellationToken);
        try
        {
            await UploadAsync(archivePath, cancellationToken);
            RecordSuccessfulUpload();
            TryClearPending(archivePath);
            Log("MEGA cloud backup upload and remote verification succeeded");
        }
        catch (Exception ex) { Log("MEGA cloud backup upload failed; local backup retained: " + ex.Message); throw; }
        finally { Gate.Release(); }
    }

    public static async Task<string> DownloadLatestAsync(CancellationToken cancellationToken = default)
    {
        if (!IsConfigured) throw new InvalidOperationException("MEGA backup is not configured.");
        var output = Path.Combine(AppDataPaths.Root, "Backups", "CashierGold_MEGA_Latest.zip");
        var encryptedPath = output + ".cgba.tmp";
        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        var key = GetKey();
        try
        {
            var client = await CreateClientAsync(cancellationToken);
            try
            {
                var folder = await GetOrCreateFolderAsync(client, cancellationToken);
                var candidates = (await client.GetNodesAsync(folder))
                    .Where(n => n.Type == NodeType.File && n.Name.StartsWith(GetBackupPrefix(), StringComparison.OrdinalIgnoreCase) && n.Name.EndsWith(".cgba", StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(n => n.Name, StringComparer.OrdinalIgnoreCase)
                    .ToList();
                if (candidates.Count == 0) throw new FileNotFoundException("No MEGA backup was found for this test profile.");
                await client.DownloadFileAsync(candidates[0], encryptedPath, null, cancellationToken);
                var encrypted = await File.ReadAllBytesAsync(encryptedPath, cancellationToken);
                var plain = DecryptPayload(encrypted, key);
                var tempZip = output + ".tmp";
                try
                {
                    await File.WriteAllBytesAsync(tempZip, plain, cancellationToken);
                    using (var archive = System.IO.Compression.ZipFile.OpenRead(tempZip))
                        if (archive.GetEntry("cashier.db") is null) throw new InvalidDataException("Decrypted MEGA archive is not a Cashier Gold backup.");
                    File.Move(tempZip, output, true);
                }
                finally { CryptographicOperations.ZeroMemory(plain); try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch { } }
                Log("Latest MEGA backup downloaded, decrypted, and archive-validated");
                return output;
            }
            finally { await SafeLogoutAsync(client); }
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
            try { if (File.Exists(encryptedPath)) File.Delete(encryptedPath); } catch { }
        }
    }

    // Read process variables first, then the current Windows user's persistent environment.
    // This covers launches from an already-running Explorer/shell that has not refreshed its
    // inherited environment after the user-level variables were configured.
    private static string? GetSetting(string name)
    {
        var value = Environment.GetEnvironmentVariable(name);
        if (!string.IsNullOrWhiteSpace(value)) return value;
        try
        {
            value = Environment.GetEnvironmentVariable(name, EnvironmentVariableTarget.User);
            if (!string.IsNullOrWhiteSpace(value)) return value;
        }
        catch { /* User environment lookup can be unavailable in restricted contexts. */ }
        return null;
    }

    public static bool IsConfigured =>
        !string.IsNullOrWhiteSpace(GetSetting("CASHIERGOLD_MEGA_EMAIL")) &&
        !string.IsNullOrWhiteSpace(GetSetting("CASHIERGOLD_MEGA_PASSWORD")) &&
        !string.IsNullOrWhiteSpace(GetSetting("CASHIERGOLD_BACKUP_KEY"));

    private static async Task UploadAsync(string archivePath, CancellationToken ct)
    {
        // An empty database must never cause older (possibly good) cloud backups to be deleted.
        bool safeToPrune;
        try { safeToPrune = BackupContent.CountsFromZip(archivePath).HasBusinessData; }
        catch { safeToPrune = false; }
        if (!safeToPrune) Log("Backup has no products/invoices (or could not be read): uploading it, but older MEGA backups will NOT be deleted");
        var key = GetKey();
        var plain = await File.ReadAllBytesAsync(archivePath, ct);
        var payload = EncryptPayload(plain, key);
        CryptographicOperations.ZeroMemory(key);
        CryptographicOperations.ZeroMemory(plain);
        // MegaApiClient uploads using the local file name. Keep the local staging file's
        // extension and name identical to the intended remote object so list/restore/retention
        // (which intentionally accept only *.cgba) can find the verified upload.
        var tempEncrypted = Path.Combine(Root, "Backups", $"{GetBackupPrefix()}{DateTime.UtcNow:yyyyMMdd_HHmmss}_{Guid.NewGuid():N}.cgba");
        Directory.CreateDirectory(Path.GetDirectoryName(tempEncrypted)!);
        var remoteName = Path.GetFileName(tempEncrypted);
        try
        {
            await File.WriteAllBytesAsync(tempEncrypted, payload, ct);
            CryptographicOperations.ZeroMemory(payload);
            var client = await CreateClientAsync(ct);
            try
            {
                var folder = await GetOrCreateFolderAsync(client, ct);
                await client.UploadFileAsync(tempEncrypted, folder, null, ct);
                // Verify by downloading the uploaded object and comparing its SHA-256 before pruning old copies.
                var downloadedCheck = tempEncrypted + ".verify";
                try
                {
                    var refreshed = (await client.GetNodesAsync(folder)).FirstOrDefault(n => n.Type == NodeType.File && n.Name == remoteName);
                    if (refreshed is null || refreshed.Size != new FileInfo(tempEncrypted).Length)
                        throw new InvalidDataException("MEGA upload verification failed: remote file or size does not match.");
                    await client.DownloadFileAsync(refreshed, downloadedCheck, null, ct);
                    var localHash = await HashFileAsync(tempEncrypted, ct);
                    var remoteHash = await HashFileAsync(downloadedCheck, ct);
                    if (!CryptographicOperations.FixedTimeEquals(localHash, remoteHash))
                        throw new InvalidDataException("MEGA upload verification failed: downloaded content hash does not match.");
                    if (safeToPrune) await KeepLatestTwoAsync(client, folder, remoteName, ct);
                }
                finally { try { if (File.Exists(downloadedCheck)) File.Delete(downloadedCheck); } catch { } }
            }
            finally { await SafeLogoutAsync(client); }
        }
        finally
        {
            try { if (File.Exists(tempEncrypted)) File.Delete(tempEncrypted); } catch { }
            CryptographicOperations.ZeroMemory(payload);
        }
    }

    private static async Task KeepLatestTwoAsync(MegaApiClient client, INode folder, string justUploadedName, CancellationToken ct)
    {
        var backups = (await client.GetNodesAsync(folder))
            .Where(n => n.Type == NodeType.File && n.Name.StartsWith(GetBackupPrefix(), StringComparison.OrdinalIgnoreCase) && n.Name.EndsWith(".cgba", StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(n => n.Name, StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (!backups.Any(n => n.Name == justUploadedName)) throw new InvalidDataException("New MEGA backup was not present after upload verification; older backups were retained.");
        foreach (var old in backups.Skip(2))
        {
            ct.ThrowIfCancellationRequested();
            await client.DeleteAsync(old, true);
        }
    }

    private static async Task<MegaApiClient> CreateClientAsync(CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var client = new MegaApiClient();
        await client.LoginAsync(GetSetting("CASHIERGOLD_MEGA_EMAIL")!.Trim(), GetSetting("CASHIERGOLD_MEGA_PASSWORD")!);
        return client;
    }

    private static async Task<INode> GetOrCreateFolderAsync(MegaApiClient client, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var nodes = await client.GetNodesAsync();
        var root = nodes.FirstOrDefault(n => n.Type == NodeType.Root) ?? throw new InvalidOperationException("MEGA root folder was not found.");
        var children = await client.GetNodesAsync(root);
        var folder = children.FirstOrDefault(n => n.Type == NodeType.Directory && n.Name == RemoteFolderName);
        if (folder is not null) return folder;
        return await client.CreateFolderAsync(RemoteFolderName, root);
    }

    private static string GetBackupPrefix() => BackupPrefix + ShopTag + ProfileTag + "_";

    private static byte[] GetKey()
    {
        var encoded = GetSetting("CASHIERGOLD_BACKUP_KEY");
        if (string.IsNullOrWhiteSpace(encoded)) throw new InvalidOperationException("CASHIERGOLD_BACKUP_KEY is missing.");
        var key = Convert.FromBase64String(encoded);
        if (key.Length != 32) { CryptographicOperations.ZeroMemory(key); throw new InvalidOperationException("CASHIERGOLD_BACKUP_KEY must decode to exactly 32 bytes."); }
        return key;
    }

    private static byte[] EncryptPayload(byte[] plain, byte[] key)
    {
        var nonce = RandomNumberGenerator.GetBytes(12);
        var cipher = new byte[plain.Length];
        var tag = new byte[16];
        using (var aes = new AesGcm(key, tag.Length)) aes.Encrypt(nonce, plain, cipher, tag);
        var payload = new byte[4 + nonce.Length + tag.Length + cipher.Length];
        Encoding.ASCII.GetBytes("CGBA").CopyTo(payload, 0);
        nonce.CopyTo(payload, 4); tag.CopyTo(payload, 16); cipher.CopyTo(payload, 32);
        CryptographicOperations.ZeroMemory(cipher);
        return payload;
    }

    private static byte[] DecryptPayload(byte[] payload, byte[] key)
    {
        if (payload.Length < 32 || Encoding.ASCII.GetString(payload, 0, 4) != "CGBA") throw new InvalidDataException("Invalid encrypted MEGA backup format.");
        var plain = new byte[payload.Length - 32];
        try { using var aes = new AesGcm(key, 16); aes.Decrypt(payload.AsSpan(4, 12), payload.AsSpan(32), payload.AsSpan(16, 16), plain); return plain; }
        catch { CryptographicOperations.ZeroMemory(plain); throw; }
    }

    private static async Task<byte[]> HashFileAsync(string path, CancellationToken ct)
    {
        await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
        using var sha = SHA256.Create();
        return await sha.ComputeHashAsync(stream, ct);
    }

    private static async Task SafeLogoutAsync(MegaApiClient client)
    {
        try { if (client.IsLoggedIn) await client.LogoutAsync(); } catch { }
    }

    private static DateTime LoadLastUploadUtc()
    {
        try
        {
            if (File.Exists(LastSuccessPath) && DateTime.TryParse(File.ReadAllText(LastSuccessPath).Trim(), out var localTime))
                return localTime.ToUniversalTime();
        }
        catch { }
        return DateTime.MinValue;
    }

    private static void RecordSuccessfulUpload()
    {
        _lastUploadUtc = DateTime.UtcNow;
        try
        {
            Directory.CreateDirectory(Root);
            File.WriteAllText(LastSuccessPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"), Encoding.UTF8);
        }
        catch { }
    }

    private static void TryClearPending(string path)
    {
        try { if (File.Exists(PendingPath) && string.Equals(File.ReadAllText(PendingPath).Trim(), path, StringComparison.OrdinalIgnoreCase)) File.Delete(PendingPath); } catch { }
    }

    private static void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(Root);
            var status = message.Contains("failed", StringComparison.OrdinalIgnoreCase) || message.Contains("failure", StringComparison.OrdinalIgnoreCase)
                ? "فشل"
                : message.Contains("succeeded", StringComparison.OrdinalIgnoreCase) || message.Contains("success", StringComparison.OrdinalIgnoreCase)
                    ? "نجاح" : "معلومات";
            var user = Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "النظام";
            var details = message.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ');
            File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tنسخ سحابي إلى MEGA\t{status}\t{user}\t{details}{Environment.NewLine}", Encoding.UTF8);
        }
        catch { }
    }
}
