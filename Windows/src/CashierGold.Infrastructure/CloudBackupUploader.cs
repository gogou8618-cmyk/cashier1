using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using CashierGold.Core;

namespace CashierGold.Infrastructure;

/// <summary>
/// Encrypted Windows backup transport to the company's Cloudflare Worker/R2 bucket.
/// The local ZIP is encrypted before it leaves this device; the Worker stores opaque bytes
/// and enforces company/branch isolation and two-copy retention.
/// </summary>
internal static class CloudBackupUploader
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static readonly HttpClient Http = new() { Timeout = Timeout.InfiniteTimeSpan };
    private static readonly string PendingPath = Path.Combine(AppDataPaths.Root, "backup-cloud-pending.txt");
    private static string Root => AppDataPaths.Root;
    private static string LastSuccessPath => Path.Combine(Root, "r2-last-upload.txt");
    private static DateTime _lastUploadUtc = LoadLastUploadUtc();
    private static readonly Timer RetryTimer = new(_ => _ = RetryPendingAsync(), null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
    private static string LogPath => Path.Combine(Root, "backup-activity.log");

    private static SyncSettings Settings => AppSettingsStore.Load();

    public static bool IsConfigured
    {
        get
        {
            var settings = Settings;
            return !string.IsNullOrWhiteSpace(settings.ServerUrl)
                && !string.IsNullOrWhiteSpace(settings.SyncKey)
                && !string.IsNullOrWhiteSpace(GetSetting("CASHIERGOLD_BACKUP_KEY"));
        }
    }

    public static void RequestThrottledUpload(string archivePath)
    {
        var preferences = BackupPreferences.Load();
        if (!(preferences.CloudAuto || preferences.UploadOnChange) || !File.Exists(archivePath)) return;
        try { Directory.CreateDirectory(Root); File.WriteAllText(PendingPath, archivePath, Encoding.UTF8); }
        catch (Exception ex) { Log("تعذر وضع نسخة R2 في قائمة الانتظار: " + ex.Message); return; }
        _ = RetryPendingAsync();
    }

    public static void RequestImmediateUpload(string archivePath)
    {
        if (!BackupPreferences.Load().CloudAuto || !File.Exists(archivePath)) return;
        try { Directory.CreateDirectory(Root); File.WriteAllText(PendingPath, archivePath, Encoding.UTF8); }
        catch (Exception ex) { Log("تعذر وضع نسخة R2 في قائمة الانتظار: " + ex.Message); return; }
        _ = Task.Run(async () =>
        {
            if (!IsConfigured) { Log("نسخة R2 معلقة: إعداد الخادم أو مفتاح التشفير غير مكتمل"); return; }
            // Shift open/close uploads are mandatory checkpoints: wait for an in-flight
            // scheduled upload instead of silently deferring this checkpoint by 15 minutes.
            await Gate.WaitAsync();
            try
            {
                await UploadAsync(archivePath, CancellationToken.None);
                RecordSuccessfulUpload();
                TryClearPending(archivePath);
                Log("تم رفع النسخة المشفرة والتحقق من R2");
            }
            catch (Exception ex) { Log("فشل رفع R2؛ النسخة المحلية محفوظة وستتم إعادة المحاولة: " + ex.Message); }
            finally { Gate.Release(); }
        });
    }

    private static async Task RetryPendingAsync()
    {
        try
        {
            var preferences = BackupPreferences.Load();
            if (!(preferences.CloudAuto || preferences.UploadOnChange) || !IsConfigured || !File.Exists(PendingPath)) return;
            var path = File.ReadAllText(PendingPath, Encoding.UTF8).Trim();
            if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return;
            if (DateTime.UtcNow - _lastUploadUtc < preferences.CloudInterval) return;
            if (!await Gate.WaitAsync(0)) return;
            try
            {
                await UploadAsync(path, CancellationToken.None);
                RecordSuccessfulUpload();
                TryClearPending(path);
                Log("نجح رفع النسخة المعلقة إلى Cloudflare R2");
            }
            catch (Exception ex) { Log("فشل رفع النسخة المعلقة إلى R2؛ ستتم إعادة المحاولة: " + ex.Message); }
            finally { Gate.Release(); }
        }
        catch { /* retry loop must never crash the cashier */ }
    }

    public static async Task UploadNowAsync(string archivePath, CancellationToken cancellationToken = default)
    {
        if (!File.Exists(archivePath)) throw new FileNotFoundException("Local backup archive was not found.", archivePath);
        try { Directory.CreateDirectory(Root); File.WriteAllText(PendingPath, archivePath, Encoding.UTF8); }
        catch (Exception ex) { throw new IOException("تعذر حفظ طلب الرفع لإعادة المحاولة.", ex); }
        if (!IsConfigured) throw new InvalidOperationException("يلزم ضبط رابط Worker ومفتاح المزامنة وCASHIERGOLD_BACKUP_KEY قبل استخدام R2.");
        await Gate.WaitAsync(cancellationToken);
        try
        {
            await UploadAsync(archivePath, cancellationToken);
            RecordSuccessfulUpload();
            TryClearPending(archivePath);
            Log("تم رفع النسخة المشفرة إلى Cloudflare R2 بنجاح");
        }
        catch (Exception ex)
        {
            Log("فشل رفع R2؛ النسخة المحلية لم تُحذف: " + ex.Message);
            throw;
        }
        finally { Gate.Release(); }
    }

    public static Task<string> DownloadLatestAsync(CancellationToken cancellationToken = default)
        => DownloadByPositionAsync(0, cancellationToken);

    public static Task<string> DownloadPreviousAsync(CancellationToken cancellationToken = default)
        => DownloadByPositionAsync(1, cancellationToken);

    private static async Task<string> DownloadByPositionAsync(int position, CancellationToken cancellationToken)
    {
        if (!IsConfigured) throw new InvalidOperationException("يلزم ضبط رابط Worker ومفتاح المزامنة وCASHIERGOLD_BACKUP_KEY قبل تنزيل نسخة R2.");
        await Gate.WaitAsync(cancellationToken);
        try
        {
            var settings = Settings;
            using var listRequest = CreateRequest(HttpMethod.Get, "/api/backup/list", settings);
            using var listResponse = await Http.SendAsync(listRequest, cancellationToken);
            var listBody = await listResponse.Content.ReadAsStringAsync(cancellationToken);
            if (!listResponse.IsSuccessStatusCode)
                throw new InvalidOperationException(ReadServerError(listBody, "تعذر قراءة قائمة نسخ R2."));
            using var listDoc = JsonDocument.Parse(listBody);
            if (!listDoc.RootElement.TryGetProperty("backups", out var backups) || backups.ValueKind != JsonValueKind.Array || backups.GetArrayLength() <= position)
                throw new InvalidOperationException(position == 0 ? "لا توجد نسخة R2 متاحة لهذا الفرع." : "لا توجد نسخة سابقة محفوظة لهذا الفرع.");
            var id = backups[position].TryGetProperty("id", out var idNode) ? idNode.GetString() : null;
            if (string.IsNullOrWhiteSpace(id)) throw new InvalidDataException("معرف نسخة R2 غير صالح.");
            return await DownloadByIdAsync(settings, id, position == 0 ? "Latest" : "Previous", cancellationToken);
        }
        finally { Gate.Release(); }
    }

    private static async Task<string> DownloadByIdAsync(SyncSettings settings, string id, string suffix, CancellationToken cancellationToken)
    {
        using var downloadRequest = CreateRequest(HttpMethod.Get, "/api/backup/download/" + Uri.EscapeDataString(id), settings);
        using var downloadResponse = await Http.SendAsync(downloadRequest, cancellationToken);
        if (!downloadResponse.IsSuccessStatusCode)
        {
            var errorBody = await downloadResponse.Content.ReadAsStringAsync(cancellationToken);
            throw new InvalidOperationException(ReadServerError(errorBody, "تعذر تنزيل النسخة من R2."));
        }

        var encrypted = await downloadResponse.Content.ReadAsByteArrayAsync(cancellationToken);
        var key = GetKey();
        byte[] plain;
        try { plain = DecryptPayload(encrypted, key); }
        finally { CryptographicOperations.ZeroMemory(key); }

        var output = Path.Combine(Root, "Backups", $"CashierGold_R2_{suffix}.zip");
        var temp = output + "." + Guid.NewGuid().ToString("N") + ".tmp";
        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        try
        {
            await File.WriteAllBytesAsync(temp, plain, cancellationToken);
            using (var archive = ZipFile.OpenRead(temp))
                if (archive.GetEntry("cashier.db") is null)
                    throw new InvalidDataException("الملف الذي تم فك تشفيره ليس نسخة Cashier Gold صالحة.");
            var counts = BackupContent.CountsFromZip(temp);
            if (!counts.HasBusinessData)
                throw new InvalidDataException("نسخة R2 لا تحتوي على بيانات محل فعلية؛ لم يتم اعتمادها للاستعادة.");
            File.Move(temp, output, true);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
            try { if (File.Exists(temp)) File.Delete(temp); } catch { }
        }
        Log($"تم تنزيل نسخة R2 ({suffix}) وفك تشفيرها والتحقق من ملف SQLite");
        return output;
    }

    private static async Task UploadAsync(string archivePath, CancellationToken cancellationToken)
    {
        var counts = BackupContent.CountsFromZip(archivePath);
        if (!counts.HasBusinessData)
            throw new InvalidDataException("تم منع رفع نسخة فارغة حتى لا تستبدل النسخ السحابية السليمة.");
        var key = GetKey();
        var plain = await File.ReadAllBytesAsync(archivePath, cancellationToken);
        byte[] encrypted;
        try { encrypted = EncryptPayload(plain, key); }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
            CryptographicOperations.ZeroMemory(plain);
        }

        try
        {
            var settings = Settings;
            using var request = CreateRequest(HttpMethod.Post, "/api/backup/upload", settings);
            request.Headers.TryAddWithoutValidation("X-CashierGold-Backup-Has-Data", "true");
            request.Headers.TryAddWithoutValidation("X-CashierGold-Backup-Label", Path.GetFileName(archivePath));
            request.Content = new ByteArrayContent(encrypted);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            using var response = await Http.SendAsync(request, cancellationToken);
            var body = await response.Content.ReadAsStringAsync(cancellationToken);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException(ReadServerError(body, "رفض خادم Cashier Gold رفع النسخة إلى R2."));
            using var result = JsonDocument.Parse(body);
            if (!result.RootElement.TryGetProperty("ok", out var ok) || ok.ValueKind != JsonValueKind.True)
                throw new InvalidDataException("لم يؤكد الخادم حفظ النسخة في R2.");
        }
        finally { CryptographicOperations.ZeroMemory(encrypted); }
    }

    private static HttpRequestMessage CreateRequest(HttpMethod method, string path, SyncSettings settings)
    {
        var server = (settings.ServerUrl ?? string.Empty).Trim().TrimEnd('/');
        if (!Uri.TryCreate(server, UriKind.Absolute, out var baseUri) || baseUri.Scheme != Uri.UriSchemeHttps)
            throw new InvalidOperationException("يجب أن يكون رابط Worker صالحًا ويستخدم HTTPS لحماية مفتاح المزامنة أثناء النقل.");
        var request = new HttpRequestMessage(method, server + path);
        request.Headers.TryAddWithoutValidation("X-CashierGold-Key", (settings.SyncKey ?? string.Empty).Trim());
        request.Headers.TryAddWithoutValidation("X-CashierGold-Company", string.IsNullOrWhiteSpace(settings.CompanyCode) ? "MAIN" : settings.CompanyCode.Trim().ToUpperInvariant());
        request.Headers.TryAddWithoutValidation("X-CashierGold-Branch", string.IsNullOrWhiteSpace(settings.BranchCode) ? "MAIN" : settings.BranchCode.Trim().ToUpperInvariant());
        return request;
    }

    private static string ReadServerError(string body, string fallback)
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

    private static string? GetSetting(string name)
    {
        var value = Environment.GetEnvironmentVariable(name);
        if (!string.IsNullOrWhiteSpace(value)) return value;
        try
        {
            value = Environment.GetEnvironmentVariable(name, EnvironmentVariableTarget.User);
            if (!string.IsNullOrWhiteSpace(value)) return value;
        }
        catch { }
        return null;
    }

    private static byte[] GetKey()
    {
        var encoded = GetSetting("CASHIERGOLD_BACKUP_KEY");
        if (string.IsNullOrWhiteSpace(encoded)) throw new InvalidOperationException("CASHIERGOLD_BACKUP_KEY is missing.");
        var key = Convert.FromBase64String(encoded);
        if (key.Length != 32)
        {
            CryptographicOperations.ZeroMemory(key);
            throw new InvalidOperationException("CASHIERGOLD_BACKUP_KEY must decode to exactly 32 bytes.");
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
        return payload;
    }

    private static byte[] DecryptPayload(byte[] payload, byte[] key)
    {
        if (payload.Length < 32 || Encoding.ASCII.GetString(payload, 0, 4) != "CGBA")
            throw new InvalidDataException("Invalid encrypted R2 backup format.");
        var plain = new byte[payload.Length - 32];
        try
        {
            using var aes = new AesGcm(key, 16);
            aes.Decrypt(payload.AsSpan(4, 12), payload.AsSpan(32), payload.AsSpan(16, 16), plain);
            return plain;
        }
        catch
        {
            CryptographicOperations.ZeroMemory(plain);
            throw;
        }
    }

    private static DateTime LoadLastUploadUtc()
    {
        try
        {
            if (File.Exists(LastSuccessPath) && DateTime.TryParse(File.ReadAllText(LastSuccessPath).Trim(), out var stamp))
                return stamp.ToUniversalTime();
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
            File.WriteAllText(LastSuccessPath, DateTime.UtcNow.ToString("O"), Encoding.UTF8);
        }
        catch { }
    }

    private static void TryClearPending(string path)
    {
        try
        {
            if (File.Exists(PendingPath) && string.Equals(File.ReadAllText(PendingPath).Trim(), path, StringComparison.OrdinalIgnoreCase))
                File.Delete(PendingPath);
        }
        catch { }
    }

    private static void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(Root);
            var status = message.Contains("فشل", StringComparison.OrdinalIgnoreCase) || message.Contains("failed", StringComparison.OrdinalIgnoreCase)
                ? "فشل"
                : message.Contains("نجح", StringComparison.OrdinalIgnoreCase) || message.Contains("success", StringComparison.OrdinalIgnoreCase)
                    ? "نجاح" : "معلومات";
            var user = Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "النظام";
            var details = message.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ');
            File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tنسخ سحابي إلى Cloudflare R2\t{status}\t{user}\t{details}{Environment.NewLine}", Encoding.UTF8);
        }
        catch { }
    }
}
