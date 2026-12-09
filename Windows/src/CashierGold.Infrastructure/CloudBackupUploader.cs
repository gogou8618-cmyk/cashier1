using System;
using System.Linq;
using CashierGold.Core;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace CashierGold.Infrastructure;

/// <summary>
/// Uploads locally encrypted Windows backup archives to the company's Cloudflare R2
/// bucket through the authenticated Cashier Gold Worker API. The Worker stores the
/// opaque AES-GCM payload; it never receives the plaintext database archive.
/// </summary>
internal static class CloudBackupUploader
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static readonly HttpClient Http = new() { Timeout = Timeout.InfiniteTimeSpan };
    private static readonly string Root = AppDataPaths.Root;
    private static readonly string PendingPath = Path.Combine(Root, "backup-cloud-pending.txt");
    private static readonly string LastSuccessPath = Path.Combine(Root, "r2-last-upload.txt");
    private static readonly string LogPath = Path.Combine(Root, "backup-activity.log");
    private static DateTime _lastUploadUtc = LoadLastUploadUtc();
    private static DateTime _lastAttemptUtc = DateTime.MinValue;
    private static readonly Timer RetryTimer = new(_ => _ = RetryPendingAsync(), null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));

    private sealed class UploadResponse
    {
        public bool Ok { get; set; }
        public string Id { get; set; } = "";
        public string BranchCode { get; set; } = "";
        public long SizeBytes { get; set; }
        public bool Encrypted { get; set; }
        public string Storage { get; set; } = "";
    }

    private sealed class DownloadResponse
    {
        public string Id { get; set; } = "";
        public string BranchCode { get; set; } = "";
        public long SizeBytes { get; set; }
        public string PayloadBase64 { get; set; } = "";
    }

    public static bool IsConfigured
    {
        get
        {
            var settings = AppSettingsStore.Load();
            if (string.IsNullOrWhiteSpace(settings.ServerUrl) || string.IsNullOrWhiteSpace(settings.SyncKey)) return false;
            try
            {
                using var key = new SensitiveBytes(GetKey());
                return true;
            }
            catch { return false; }
        }
    }

    public static void RequestThrottledUpload(string archivePath)
    {
        var preferences = BackupPreferences.Load();
        if (!preferences.UploadOnChange || !File.Exists(archivePath)) return;
        Queue(archivePath);
        _ = RetryPendingAsync();
    }

    public static void RequestImmediateUpload(string archivePath)
    {
        if (!BackupPreferences.Load().CloudAuto || !File.Exists(archivePath)) return;
        Queue(archivePath);
        _ = Task.Run(async () =>
        {
            if (!IsConfigured || !await Gate.WaitAsync(0)) return;
            try
            {
                _lastAttemptUtc = DateTime.UtcNow;
                await UploadAsync(archivePath, CancellationToken.None);
                RecordSuccessfulUpload();
                TryClearPending(archivePath);
                Log("Immediate Cloudflare R2 backup upload and verification succeeded");
            }
            catch (Exception ex) { Log("Immediate Cloudflare R2 backup upload failed; queued for retry: " + ex.Message); }
            finally { Gate.Release(); }
        });
    }

    private static void Queue(string archivePath)
    {
        try
        {
            Directory.CreateDirectory(Root);
            var temp = PendingPath + ".tmp";
            File.WriteAllText(temp, Path.GetFullPath(archivePath), Encoding.UTF8);
            File.Move(temp, PendingPath, true);
        }
        catch (Exception ex) { Log("Could not queue R2 backup: " + ex.Message); }
    }

    private static async Task RetryPendingAsync()
    {
        try
        {
            var preferences = BackupPreferences.Load();
            if (!preferences.CloudAuto || !IsConfigured || !File.Exists(PendingPath)) return;
            var path = File.ReadAllText(PendingPath, Encoding.UTF8).Trim();
            if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return;
            if (DateTime.UtcNow - _lastUploadUtc < preferences.CloudInterval) return;
            if (DateTime.UtcNow - _lastAttemptUtc < TimeSpan.FromMinutes(5)) return;
            if (!await Gate.WaitAsync(0)) return;
            try
            {
                _lastAttemptUtc = DateTime.UtcNow;
                await UploadAsync(path, CancellationToken.None);
                RecordSuccessfulUpload();
                TryClearPending(path);
                Log("Queued Cloudflare R2 backup upload and verification succeeded");
            }
            catch (Exception ex) { Log("Queued Cloudflare R2 backup upload failed; will retry: " + ex.Message); }
            finally { Gate.Release(); }
        }
        catch { /* the retry timer must never crash the cashier */ }
    }

    public static async Task UploadNowAsync(string archivePath, CancellationToken cancellationToken = default)
    {
        if (!File.Exists(archivePath)) throw new FileNotFoundException("Local backup archive was not found.", archivePath);
        Queue(archivePath);
        if (!IsConfigured) throw new InvalidOperationException("Cloudflare R2 backup is not configured. Check the server URL, owner sync key, and CASHIERGOLD_BACKUP_KEY.");
        await Gate.WaitAsync(cancellationToken);
        try
        {
            _lastAttemptUtc = DateTime.UtcNow;
            await UploadAsync(archivePath, cancellationToken);
            RecordSuccessfulUpload();
            TryClearPending(archivePath);
            Log("Cloudflare R2 backup upload and remote SHA-256 verification succeeded");
        }
        catch (Exception ex)
        {
            Log("Cloudflare R2 backup upload failed; local backup retained: " + ex.Message);
            throw;
        }
        finally { Gate.Release(); }
    }

    public static async Task<string> DownloadLatestAsync(CancellationToken cancellationToken = default)
    {
        var settings = AppSettingsStore.Load();
        EnsureServerSettings(settings);
        var branch = NormalizeBranch(settings.BranchCode);
        var key = GetKey();
        var output = Path.Combine(Root, "Backups", "CashierGold_R2_Latest.zip");
        var encryptedPath = output + ".cgba.tmp";
        var tempZip = output + ".tmp";
        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            cts.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(settings.TimeoutSeconds, 3, 120)));
            using var request = CreateRequest(HttpMethod.Get, "/api/admin/backup/archive/latest?branchCode=" + Uri.EscapeDataString(branch), settings);
            using var response = await Http.SendAsync(request, cts.Token);
            var responseText = await response.Content.ReadAsStringAsync(cts.Token);
            if (!response.IsSuccessStatusCode) throw new InvalidOperationException(ReadError(responseText, "Cloudflare R2 download failed: " + (int)response.StatusCode));
            var result = JsonSerializer.Deserialize<DownloadResponse>(responseText, JsonOptions) ?? throw new InvalidDataException("R2 returned an empty backup response.");
            if (string.IsNullOrWhiteSpace(result.PayloadBase64)) throw new InvalidDataException("R2 backup payload is empty.");
            var encrypted = Convert.FromBase64String(result.PayloadBase64);
            try
            {
                if (encrypted.Length < 32 || Encoding.ASCII.GetString(encrypted, 0, 4) != "CGBA")
                    throw new InvalidDataException("R2 object is not a valid encrypted Cashier Gold archive.");
                await File.WriteAllBytesAsync(encryptedPath, encrypted, cts.Token);
                byte[] plain;
                try { plain = DecryptPayload(encrypted, key); }
                catch (CryptographicException)
                {
                    var oldKey = GetOldKey();
                    if (oldKey is null) throw;
                    try { plain = DecryptPayload(encrypted, oldKey); }
                    finally { CryptographicOperations.ZeroMemory(oldKey); }
                }
                try
                {
                    await File.WriteAllBytesAsync(tempZip, plain, cts.Token);
                    using (var archive = ZipFile.OpenRead(tempZip))
                    {
                        var db = archive.GetEntry("cashier.db");
                        if (db is null || db.Length <= 0) throw new InvalidDataException("Decrypted R2 file is not a valid Cashier Gold backup.");
                    }
                    File.Move(tempZip, output, true);
                }
                finally { CryptographicOperations.ZeroMemory(plain); }
            }
            finally { CryptographicOperations.ZeroMemory(encrypted); }
            Log("Latest Cloudflare R2 backup downloaded, decrypted, and archive-validated");
            return output;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
            TryDelete(encryptedPath);
            TryDelete(tempZip);
        }
    }

    private static async Task UploadAsync(string archivePath, CancellationToken cancellationToken)
    {
        var settings = AppSettingsStore.Load();
        EnsureServerSettings(settings);
        var branch = NormalizeBranch(settings.BranchCode);
        bool safeToPrune;
        try { safeToPrune = BackupContent.CountsFromZip(archivePath).HasBusinessData; }
        catch { safeToPrune = false; }
        if (!safeToPrune) Log("Backup contains no verified business data; older R2 backups will not be pruned.");

        var key = GetKey();
        byte[]? plain = null;
        byte[]? encrypted = null;
        try
        {
            plain = await File.ReadAllBytesAsync(archivePath, cancellationToken);
            encrypted = EncryptPayload(plain, key);
            if (encrypted.Length > 50 * 1024 * 1024) throw new InvalidDataException("Encrypted backup exceeds the 50 MB Cloudflare R2 upload limit.");
            var body = JsonSerializer.Serialize(new
            {
                branchCode = branch,
                label = Path.GetFileName(archivePath),
                payloadBase64 = Convert.ToBase64String(encrypted),
                allowPrune = safeToPrune
            });
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            cts.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(settings.TimeoutSeconds, 3, 120)));
            using var request = CreateRequest(HttpMethod.Post, "/api/admin/backup/archive", settings);
            request.Content = new StringContent(body, Encoding.UTF8, "application/json");
            using var response = await Http.SendAsync(request, cts.Token);
            var responseText = await response.Content.ReadAsStringAsync(cts.Token);
            if (!response.IsSuccessStatusCode) throw new InvalidOperationException(ReadError(responseText, "Cloudflare R2 upload failed: " + (int)response.StatusCode));
            var uploaded = JsonSerializer.Deserialize<UploadResponse>(responseText, JsonOptions) ?? throw new InvalidDataException("Cloudflare R2 returned an empty upload confirmation.");
            if (!uploaded.Ok || string.IsNullOrWhiteSpace(uploaded.Id) || !string.Equals(uploaded.Storage, "r2", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Cloudflare R2 did not confirm durable storage.");

            // Read the exact object back and compare its hash before recording success.
            using var verifyCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            verifyCts.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(settings.TimeoutSeconds, 3, 120)));
            using var verifyRequest = CreateRequest(HttpMethod.Get, "/api/admin/backup/archive/" + Uri.EscapeDataString(uploaded.Id), settings);
            using var verifyResponse = await Http.SendAsync(verifyRequest, verifyCts.Token);
            var verifyText = await verifyResponse.Content.ReadAsStringAsync(verifyCts.Token);
            if (!verifyResponse.IsSuccessStatusCode) throw new InvalidDataException(ReadError(verifyText, "R2 upload verification could not read the uploaded object."));
            var downloaded = JsonSerializer.Deserialize<DownloadResponse>(verifyText, JsonOptions) ?? throw new InvalidDataException("R2 verification response is empty.");
            var remoteBytes = Convert.FromBase64String(downloaded.PayloadBase64);
            try
            {
                var localHash = SHA256.HashData(encrypted);
                var remoteHash = SHA256.HashData(remoteBytes);
                if (remoteBytes.Length != encrypted.Length || !CryptographicOperations.FixedTimeEquals(localHash, remoteHash))
                    throw new InvalidDataException("Cloudflare R2 upload verification failed: downloaded bytes do not match the uploaded archive.");
                CryptographicOperations.ZeroMemory(localHash);
                CryptographicOperations.ZeroMemory(remoteHash);
            }
            finally { CryptographicOperations.ZeroMemory(remoteBytes); }
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
            if (plain is not null) CryptographicOperations.ZeroMemory(plain);
            if (encrypted is not null) CryptographicOperations.ZeroMemory(encrypted);
        }
    }

    private static HttpRequestMessage CreateRequest(HttpMethod method, string path, SyncSettings settings)
    {
        var baseUrl = settings.ServerUrl.Trim().TrimEnd('/');
        if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri) ||
            uri.Scheme != Uri.UriSchemeHttps ||
            uri.Port != 443 ||
            !string.IsNullOrEmpty(uri.UserInfo) ||
            !string.IsNullOrEmpty(uri.Query) ||
            !string.IsNullOrEmpty(uri.Fragment) ||
            (uri.AbsolutePath != "/" && uri.AbsolutePath.Length != 0))
            throw new InvalidOperationException("The Cashier Gold Worker URL must be a clean HTTPS URL on port 443. HTTP and custom ports are not allowed because the sync key and encrypted backups must never travel over an untrusted connection.");
        var request = new HttpRequestMessage(method, new Uri(uri, path));
        request.Headers.TryAddWithoutValidation("X-CashierGold-Key", settings.SyncKey.Trim());
        request.Headers.TryAddWithoutValidation("X-CashierGold-Company", string.IsNullOrWhiteSpace(settings.CompanyCode) ? "MAIN" : settings.CompanyCode.Trim().ToUpperInvariant());
        return request;
    }

    private static void EnsureServerSettings(SyncSettings settings)
    {
        if (string.IsNullOrWhiteSpace(settings.ServerUrl)) throw new InvalidOperationException("Cashier Gold Worker URL is missing from sync settings.");
        if (string.IsNullOrWhiteSpace(settings.SyncKey)) throw new InvalidOperationException("The owner sync key is missing from sync settings.");
    }

    private static string NormalizeBranch(string? branchCode)
    {
        var branch = string.IsNullOrWhiteSpace(branchCode) ? "MAIN" : branchCode.Trim().ToUpperInvariant();
        if (branch.Length > 32 || branch.Any(c => !char.IsLetterOrDigit(c) && c != '_' && c != '-'))
            throw new InvalidOperationException("The configured branch code is invalid.");
        return branch;
    }

    private static string ReadError(string body, string fallback)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.String)
                return error.GetString() ?? fallback;
        }
        catch { }
        return fallback;
    }

    private static byte[] GetKey()
    {
        var encoded = Environment.GetEnvironmentVariable("CASHIERGOLD_BACKUP_KEY");
        if (string.IsNullOrWhiteSpace(encoded))
        {
            try { encoded = Environment.GetEnvironmentVariable("CASHIERGOLD_BACKUP_KEY", EnvironmentVariableTarget.User); }
            catch { }
        }
        if (string.IsNullOrWhiteSpace(encoded)) throw new InvalidOperationException("CASHIERGOLD_BACKUP_KEY is missing.");
        var key = Convert.FromBase64String(encoded);
        if (key.Length != 32)
        {
            CryptographicOperations.ZeroMemory(key);
            throw new InvalidOperationException("CASHIERGOLD_BACKUP_KEY must decode to exactly 32 bytes.");
        }
        return key;
    }

    private static byte[]? GetOldKey()
    {
        var encoded = Environment.GetEnvironmentVariable("CASHIERGOLD_BACKUP_KEY_OLD");
        if (string.IsNullOrWhiteSpace(encoded))
        {
            try { encoded = Environment.GetEnvironmentVariable("CASHIERGOLD_BACKUP_KEY_OLD", EnvironmentVariableTarget.User); }
            catch { }
        }
        if (string.IsNullOrWhiteSpace(encoded)) return null;
        var key = Convert.FromBase64String(encoded);
        if (key.Length != 32)
        {
            CryptographicOperations.ZeroMemory(key);
            throw new InvalidOperationException("CASHIERGOLD_BACKUP_KEY_OLD must decode to exactly 32 bytes.");
        }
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
        nonce.CopyTo(payload, 4);
        tag.CopyTo(payload, 16);
        cipher.CopyTo(payload, 32);
        CryptographicOperations.ZeroMemory(cipher);
        CryptographicOperations.ZeroMemory(nonce);
        CryptographicOperations.ZeroMemory(tag);
        return payload;
    }

    private static byte[] DecryptPayload(byte[] payload, byte[] key)
    {
        if (payload.Length < 32 || Encoding.ASCII.GetString(payload, 0, 4) != "CGBA")
            throw new InvalidDataException("Invalid encrypted Cloudflare R2 backup format.");
        var plain = new byte[payload.Length - 32];
        try
        {
            using var aes = new AesGcm(key, 16);
            aes.Decrypt(payload.AsSpan(4, 12), payload.AsSpan(32), payload.AsSpan(16, 16), plain);
            return plain;
        }
        catch { CryptographicOperations.ZeroMemory(plain); throw; }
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
        _lastAttemptUtc = _lastUploadUtc;
        try
        {
            Directory.CreateDirectory(Root);
            File.WriteAllText(LastSuccessPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"), Encoding.UTF8);
        }
        catch { }
    }

    private static void TryClearPending(string path)
    {
        try
        {
            if (File.Exists(PendingPath) && string.Equals(File.ReadAllText(PendingPath).Trim(), Path.GetFullPath(path), StringComparison.OrdinalIgnoreCase))
                File.Delete(PendingPath);
        }
        catch { }
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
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
            File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tنسخ سحابي إلى Cloudflare R2\t{status}\t{user}\t{details}{Environment.NewLine}", Encoding.UTF8);
        }
        catch { }
    }

    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };

    private sealed class SensitiveBytes : IDisposable
    {
        private readonly byte[] _bytes;
        public SensitiveBytes(byte[] bytes) => _bytes = bytes;
        public void Dispose() => CryptographicOperations.ZeroMemory(_bytes);
    }
}
