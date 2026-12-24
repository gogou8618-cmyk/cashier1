using System;
using System.Linq;
using CashierGold.Core;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using CG.Web.MegaApiClient;

namespace CashierGold.Infrastructure;

/// <summary>
/// Uploads locally encrypted Windows backup archives to the shop's own MEGA account
/// (mega.nz) using the MegaApiClient library. MEGA never receives the plaintext
/// database archive — only the opaque AES-256-GCM payload produced on this machine.
/// This restores the original MEGA-based cloud backup path (as it shipped before the
/// Cloudflare R2 experiment). Cloudflare R2 is intentionally not used for backups.
/// </summary>
internal static class MegaBackupUploader
{
    private const string RemoteFolderName = "CashierGold-Backups";
    private const string ExistingFolderId = "bD4XRaYQ";
    private const int KeepVerifiedCopies = 2;
    // MegaApiClient's default HttpClient timeout is infinite. Bound every API response.
    private const int MegaApiResponseTimeoutMilliseconds = 90_000;

    private static readonly SemaphoreSlim Gate = new(1, 1);

    private static MegaApiClient CreateClient()
    {
        // Bound retries too: the library default allows 17 attempts with exponential delays.
        return new MegaApiClient(
            new Options(computeApiRequestRetryWaitDelay: ComputeRetryDelay),
            new WebClient(responseTimeout: MegaApiResponseTimeoutMilliseconds));
    }

    private static bool ComputeRetryDelay(int attempt, out TimeSpan delay)
    {
        if (attempt > 3)
        {
            delay = default;
            return false;
        }

        delay = TimeSpan.FromSeconds(Math.Min(attempt, 2));
        return true;
    }
    private static readonly string Root = AppDataPaths.Root;
    private static readonly string PendingPath = Path.Combine(Root, "backup-cloud-pending.txt");
    private static readonly string LastSuccessPath = Path.Combine(Root, "mega-last-upload.txt");
    private static readonly string LogPath = Path.Combine(Root, "backup-activity.log");
    private static DateTime _lastUploadUtc = LoadLastUploadUtc();
    private static readonly Timer RetryTimer = new(_ => _ = RetryPendingAsync(), null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));

    public static bool IsConfigured
    {
        get
        {
            try
            {
                var (email, password) = GetCredentials();
                if (string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(password)) return false;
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
                await UploadAsync(archivePath, CancellationToken.None);
                RecordSuccessfulUpload();
                TryClearPending(archivePath);
                CleanupCloudStagingArchive(archivePath);
                Log("Immediate MEGA backup upload and verification succeeded");
            }
            catch (Exception ex) { CleanupIfSuperseded(archivePath); Log("Immediate MEGA backup upload failed; queued for retry: " + ex.Message); }
            finally { Gate.Release(); }
        });
    }

    private static void Queue(string archivePath)
    {
        try
        {
            Directory.CreateDirectory(Root);
            var fullPath = Path.GetFullPath(archivePath);
            string? superseded = null;
            try { if (File.Exists(PendingPath)) superseded = File.ReadAllText(PendingPath, Encoding.UTF8).Trim(); } catch { }
            var temp = PendingPath + ".tmp";
            File.WriteAllText(temp, fullPath, Encoding.UTF8);
            File.Move(temp, PendingPath, true);
            if (!string.IsNullOrWhiteSpace(superseded) &&
                !string.Equals(superseded, fullPath, StringComparison.OrdinalIgnoreCase) &&
                Gate.Wait(0))
            {
                try { CleanupCloudStagingArchive(superseded); }
                finally { Gate.Release(); }
            }
        }
        catch (Exception ex) { Log("Could not queue MEGA backup: " + ex.Message); }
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
            if (!await Gate.WaitAsync(0)) return;
            try
            {
                await UploadAsync(path, CancellationToken.None);
                RecordSuccessfulUpload();
                TryClearPending(path);
                CleanupCloudStagingArchive(path);
                Log("Queued MEGA backup upload and verification succeeded");
            }
            catch (Exception ex) { CleanupIfSuperseded(path); Log("Queued MEGA backup upload failed; will retry: " + ex.Message); }
            finally { Gate.Release(); }
        }
        catch { /* the retry timer must never crash the cashier */ }
    }

    public static async Task UploadNowAsync(string archivePath, CancellationToken cancellationToken = default)
    {
        if (!File.Exists(archivePath)) throw new FileNotFoundException("Local backup archive was not found.", archivePath);
        Queue(archivePath);
        if (!IsConfigured) throw new InvalidOperationException("MEGA backup is not configured. Set CASHIERGOLD_MEGA_EMAIL, CASHIERGOLD_MEGA_PASSWORD and CASHIERGOLD_BACKUP_KEY.");
        await Gate.WaitAsync(cancellationToken);
        try
        {
            await UploadAsync(archivePath, cancellationToken);
            RecordSuccessfulUpload();
            TryClearPending(archivePath);
            CleanupCloudStagingArchive(archivePath);
            Log("MEGA backup upload and remote SHA-256 verification succeeded");
        }
        catch (Exception ex)
        {
            Log("MEGA backup upload failed; local backup retained: " + ex.Message);
            throw;
        }
        finally { Gate.Release(); }
    }

    public static async Task<string> DownloadLatestAsync(CancellationToken cancellationToken = default)
    {
        var (email, password) = GetCredentials();
        var settings = AppSettingsStore.Load();
        var branch = MegaBackupScope.Normalize(settings.BranchCode);
        var company = MegaBackupScope.Normalize(settings.CompanyCode);
        var profile = GetProfileCode();
        var key = GetKey();
        var output = Path.Combine(Root, "Backups", "CashierGold_Mega_Latest.zip");
        var tempZip = output + ".tmp";
        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        var client = CreateClient();
        try
        {
            Log("MEGA restore: connecting to account");
            await client.LoginAsync(email, password, ComputeCurrentMfaCodeOrNull());
            Log("MEGA restore: account login succeeded; locating existing backup folder");
            var folder = await GetExistingFolderAsync(client);
            var nodes = await client.GetNodesAsync(folder);
            var prefix = BuildScopePrefix(company, profile, branch);
            var node = nodes
                .Where(n => n.Type == NodeType.File && n.Name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && n.Name.EndsWith(".cgba", StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(n => n.Name, StringComparer.OrdinalIgnoreCase)
                .ThenByDescending(n => n.Id, StringComparer.Ordinal)
                .FirstOrDefault();

            // Older releases used readable slugs without fingerprints. Only query
            // those names when every scope component is plain ASCII alphanumeric;
            // punctuation, Unicode and truncation can make distinct identifiers collide.
            if (node is null &&
                MegaBackupScope.CanUseLegacy(settings.CompanyCode) &&
                MegaBackupScope.CanUseLegacy(GetProfileCodeRaw()) &&
                MegaBackupScope.CanUseLegacy(settings.BranchCode))
            {
                var legacyPrefix = MegaBackupScope.NormalizeLegacy(settings.CompanyCode) + "_" +
                    MegaBackupScope.NormalizeLegacy(GetProfileCodeRaw()) + "_" +
                    MegaBackupScope.NormalizeLegacy(settings.BranchCode) + "_";
                node = nodes
                    .Where(n => n.Type == NodeType.File && n.Name.StartsWith(legacyPrefix, StringComparison.OrdinalIgnoreCase) && n.Name.EndsWith(".cgba", StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(n => n.Name, StringComparer.OrdinalIgnoreCase)
                    .ThenByDescending(n => n.Id, StringComparer.Ordinal)
                    .FirstOrDefault();
            }

            // The original branch-only format existed only for the default MAIN profile.
            // It is still safe for plain alphanumeric branch codes; otherwise refuse
            // to guess between branches that once shared the same normalized slug.
            if (node is null &&
                string.Equals(MegaBackupScope.NormalizeLegacy(settings.CompanyCode), "MAIN", StringComparison.OrdinalIgnoreCase) &&
                string.Equals(MegaBackupScope.NormalizeLegacy(GetProfileCodeRaw()), "MAIN", StringComparison.OrdinalIgnoreCase) &&
                MegaBackupScope.CanUseLegacy(settings.BranchCode))
            {
                var legacyPrefix = MegaBackupScope.NormalizeLegacy(settings.BranchCode) + "_";
                node = nodes
                    .Where(n => n.Type == NodeType.File && n.Name.StartsWith(legacyPrefix, StringComparison.OrdinalIgnoreCase) && n.Name.EndsWith(".cgba", StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(n => n.Name, StringComparer.OrdinalIgnoreCase)
                    .ThenByDescending(n => n.Id, StringComparer.Ordinal)
                    .FirstOrDefault();
            }
            if (node is null) throw new InvalidOperationException("No MEGA backup was found for this company, profile, and branch.");

            byte[] encrypted;
            using (var remote = await client.DownloadAsync(node))
            using (var ms = new MemoryStream())
            {
                await remote.CopyToAsync(ms, cancellationToken);
                encrypted = ms.ToArray();
            }
            try
            {
                if (encrypted.Length < 32 || Encoding.ASCII.GetString(encrypted, 0, 4) != "CGBA")
                    throw new InvalidDataException("MEGA object is not a valid encrypted Cashier Gold archive.");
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
                    await File.WriteAllBytesAsync(tempZip, plain, cancellationToken);
                    using (var archive = ZipFile.OpenRead(tempZip))
                    {
                        var db = archive.GetEntry("cashier.db");
                        if (db is null || db.Length <= 0) throw new InvalidDataException("Decrypted MEGA file is not a valid Cashier Gold backup.");
                    }
                    File.Move(tempZip, output, true);
                }
                finally { CryptographicOperations.ZeroMemory(plain); }
            }
            finally { CryptographicOperations.ZeroMemory(encrypted); }
            Log("Latest MEGA backup downloaded, decrypted, and archive-validated");
            return output;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
            TryDelete(tempZip);
            try { await client.LogoutAsync(); } catch { }
        }
    }

    private static async Task UploadAsync(string archivePath, CancellationToken cancellationToken)
    {
        var (email, password) = GetCredentials();
        var settings = AppSettingsStore.Load();
        var branch = MegaBackupScope.Normalize(settings.BranchCode);
        var company = MegaBackupScope.Normalize(settings.CompanyCode);
        var profile = GetProfileCode();
        var prefix = BuildScopePrefix(company, profile, branch);
        bool safeToPrune;
        // بند 11/13 (مراجعة خارجية رابعة): لا نعتبره آمنًا لتقليم النسخ القديمة على MEGA إلا لو
        // كان فعلًا بيانات Cashier Gold حقيقية (IsValidSchema) وفيها بيانات تشغيلية - مش مجرد ملف
        // سليم فنيًا لكن مش النوع الصح، ومش نسخة فاضية بالصدفة.
        try { var bc = BackupContent.CountsFromZip(archivePath); safeToPrune = bc.IsValidSchema && bc.HasBusinessData; }
        catch { safeToPrune = false; }
        if (!safeToPrune) Log("Backup contains no verified business data; older MEGA backups will not be pruned.");

        var key = GetKey();
        byte[]? plain = null;
        byte[]? encrypted = null;
        var client = CreateClient();
        try
        {
            plain = await File.ReadAllBytesAsync(archivePath, cancellationToken);
            encrypted = EncryptPayload(plain, key);

            Log("MEGA upload: connecting to account");
            await client.LoginAsync(email, password, ComputeCurrentMfaCodeOrNull());
            Log("MEGA upload: account login succeeded; locating backup folder");
            var folder = await GetOrCreateFolderAsync(client);
            Log("MEGA upload: backup folder ready; uploading encrypted archive");
            // Fixed-width UTC ticks plus a random suffix keep names unique and sortable within the same second.
            var fileName = MegaBackupRetentionPolicy.BuildFileName(prefix, DateTime.UtcNow, Guid.NewGuid().ToString("N").Substring(0, 8));

            INode uploaded;
            using (var ms = new MemoryStream(encrypted))
                uploaded = await client.UploadAsync(ms, fileName, folder);

            Log("MEGA upload: encrypted archive uploaded; verifying remote bytes");
            // Read the exact object back and compare its hash before recording success and pruning.
            byte[] remoteBytes;
            using (var remote = await client.DownloadAsync(uploaded))
            using (var verifyMs = new MemoryStream())
            {
                await remote.CopyToAsync(verifyMs, cancellationToken);
                remoteBytes = verifyMs.ToArray();
            }
            try
            {
                var localHash = SHA256.HashData(encrypted);
                var remoteHash = SHA256.HashData(remoteBytes);
                if (remoteBytes.Length != encrypted.Length || !CryptographicOperations.FixedTimeEquals(localHash, remoteHash))
                    throw new InvalidDataException("MEGA upload verification failed: downloaded bytes do not match the uploaded archive.");
                CryptographicOperations.ZeroMemory(localHash);
                CryptographicOperations.ZeroMemory(remoteHash);
            }
            finally { CryptographicOperations.ZeroMemory(remoteBytes); }

            Log("MEGA upload: remote SHA-256 verification succeeded");
            if (safeToPrune) await PruneOldCopiesAsync(client, folder, prefix, uploaded.Id);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
            if (plain is not null) CryptographicOperations.ZeroMemory(plain);
            if (encrypted is not null) CryptographicOperations.ZeroMemory(encrypted);
            try { await client.LogoutAsync(); } catch { }
        }
    }

    private static async Task PruneOldCopiesAsync(MegaApiClient client, INode folder, string prefix, string justUploadedId)
    {
        try
        {
            var files = (await client.GetNodesAsync(folder))
                .Where(n => n.Type == NodeType.File && n.Name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && n.Name.EndsWith(".cgba", StringComparison.OrdinalIgnoreCase));
            // Never prune unless the exact just-uploaded node is visible after verification.
            var copies = MegaBackupRetentionPolicy.OrderForRetention(files, justUploadedId, n => n.Id, n => n.Name);
            if (copies.Count == 0)
            {
                Log("MEGA retention skipped: the verified uploaded node was not present in the folder listing.");
                return;
            }
            // Pin the verified upload as the first retained item; never rely on timestamp ties.
            foreach (var old in copies.Skip(KeepVerifiedCopies))
            {
                try { await client.DeleteAsync(old); }
                catch (Exception ex) { Log("Could not prune old MEGA backup '" + old.Name + "': " + ex.Message); }
            }
        }
        catch (Exception ex) { Log("MEGA backup retention cleanup failed (old copies left in place): " + ex.Message); }
    }

    // Used for restore: a missing folder means there is genuinely nothing to restore yet,
    // so this never creates one — it only ever looks for what might already be there.
    private static async Task<INode> GetExistingFolderAsync(MegaApiClient client)
    {
        var nodes = (await client.GetNodesAsync()).ToList();
        var existing = nodes.FirstOrDefault(n => n.Type == NodeType.Directory &&
            string.Equals(n.Id, ExistingFolderId, StringComparison.Ordinal));
        if (existing is not null) return existing;

        var root = nodes.Single(n => n.Type == NodeType.Root);
        var named = nodes.FirstOrDefault(n => n.Type == NodeType.Directory && n.ParentId == root.Id &&
            string.Equals(n.Name, RemoteFolderName, StringComparison.OrdinalIgnoreCase));
        return named ?? throw new InvalidOperationException(
            "No MEGA backup folder was found yet. Upload a backup first.");
    }

    // Used for upload: reuse the existing MEGA folder by its known node handle or name,
    // and only create a fresh "CashierGold-Backups" folder when the account has neither —
    // this is the normal case for any MEGA account that has never stored a Cashier Gold
    // backup before, so upload must not be permanently blocked by a folder that was never
    // there to begin with. It never creates a second folder once one already exists.
    private static async Task<INode> GetOrCreateFolderAsync(MegaApiClient client)
    {
        var nodes = (await client.GetNodesAsync()).ToList();
        var existing = nodes.FirstOrDefault(n => n.Type == NodeType.Directory &&
            string.Equals(n.Id, ExistingFolderId, StringComparison.Ordinal));
        if (existing is not null) return existing;

        var root = nodes.Single(n => n.Type == NodeType.Root);
        var named = nodes.FirstOrDefault(n => n.Type == NodeType.Directory && n.ParentId == root.Id &&
            string.Equals(n.Name, RemoteFolderName, StringComparison.OrdinalIgnoreCase));
        if (named is not null) return named;

        Log("MEGA upload: no existing backup folder found in this account; creating '" + RemoteFolderName + "'");
        return await client.CreateFolderAsync(RemoteFolderName, root);
    }

    private static string GetProfileCodeRaw()
    {
        var rootName = Path.GetFileName(Path.GetFullPath(Root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
        const string prefix = "CashierGold-";
        return rootName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
            ? rootName.Substring(prefix.Length)
            : "MAIN";
    }

    private static string GetProfileCode() => MegaBackupScope.Normalize(GetProfileCodeRaw());

    private static string BuildScopePrefix(string company, string profile, string branch) =>
        company + "_" + profile + "_" + branch + "_";

    private static (string email, string password) GetCredentials()
    {
        string? email = Environment.GetEnvironmentVariable("CASHIERGOLD_MEGA_EMAIL")
            ?? Environment.GetEnvironmentVariable("CASHIERGOLD_MEGA_EMAIL", EnvironmentVariableTarget.User);
        string? password = Environment.GetEnvironmentVariable("CASHIERGOLD_MEGA_PASSWORD")
            ?? Environment.GetEnvironmentVariable("CASHIERGOLD_MEGA_PASSWORD", EnvironmentVariableTarget.User);
        if (string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(password))
            throw new InvalidOperationException("CASHIERGOLD_MEGA_EMAIL / CASHIERGOLD_MEGA_PASSWORD are missing.");
        return (email.Trim(), password);
    }

    // مراجعة خارجية خامسة (بند 22): حساب MEGA للنسخ الاحتياطي كان بدون أي دعم للمصادقة الثنائية
    // (MFA/2FA) في كود تسجيل الدخول - لو صاحب المتجر فعّل الـ 2FA بنفسه من حساب MEGA مباشرة (وده
    // قرار لازم ياخده هو بنفسه؛ هنا ما بنلمسش حساب MEGA ولا كلمة سره ولا مفاتيح التشفير الحالية
    // إطلاقًا، وده نفس الالتزام الثابت طول هذا المشروع)، كانت رفعة/استعادة النسخة الاحتياطية
    // هتفشل تلقائيًا لأن LoginAsync(email,password) من غير كود الـ 2FA هيترفض من MEGA. مكتبة
    // MegaApiClient (المستخدمة هنا فعلًا) بتدعم LoginAsync(email,password,mfaKey) حيث mfaKey هو
    // نفس الكود السداسي الرقمي اللي بيظهر في تطبيق المصادقة (نفس خوارزمية TOTP القياسية RFC 6238
    // اللي بيستخدمها Google Authenticator/Authy وغيرهم). عشان العملية تفضل تلقائية بدون تدخل بشري
    // عند كل رفعة نسخة احتياطية، بنخزن "سر TOTP" (مش كلمة مرور ولا مفتاح تشفير - ده المفتاح اللي
    // MEGA بيوريه مرة واحدة كـ QR code/نص عند تفعيل الـ 2FA) في متغير بيئة منفصل تمامًا، وبنحسب
    // منه الكود الحالي وقت كل تسجيل دخول. لو المتغير مش موجود (الوضع الافتراضي - لا تغيير)،
    // السلوك زي ما هو بالظبط من غير أي كود 2FA.
    private static string? GetMfaSecret()
    {
        var secret = Environment.GetEnvironmentVariable("CASHIERGOLD_MEGA_MFA_SECRET")
            ?? Environment.GetEnvironmentVariable("CASHIERGOLD_MEGA_MFA_SECRET", EnvironmentVariableTarget.User);
        return string.IsNullOrWhiteSpace(secret) ? null : secret.Trim().Replace(" ", "").ToUpperInvariant();
    }

    private static string? ComputeCurrentMfaCodeOrNull()
    {
        var secret = GetMfaSecret();
        if (secret == null) return null;
        try { return ComputeTotp(secret, DateTimeOffset.UtcNow); }
        catch (Exception ex) { Log("MEGA MFA: failed to compute TOTP code from CASHIERGOLD_MEGA_MFA_SECRET: " + ex.Message); return null; }
    }

    /// <summary>
    /// RFC 6238 TOTP (HMAC-SHA1, 30-second step, 6 digits) - the same algorithm used by
    /// Google Authenticator/Authy and by MEGA's own 2FA. <paramref name="base32Secret"/> is the
    /// shared secret MEGA displays once when 2FA is first enabled on the account.
    /// </summary>
    internal static string ComputeTotp(string base32Secret, DateTimeOffset at, int step = 30, int digits = 6)
    {
        var key = Base32Decode(base32Secret);
        long counter = at.ToUnixTimeSeconds() / step;
        var counterBytes = BitConverter.GetBytes(counter);
        if (BitConverter.IsLittleEndian) Array.Reverse(counterBytes);
        using var hmac = new HMACSHA1(key);
        var hash = hmac.ComputeHash(counterBytes);
        int offset = hash[^1] & 0x0F;
        int binary = ((hash[offset] & 0x7F) << 24) | ((hash[offset + 1] & 0xFF) << 16) | ((hash[offset + 2] & 0xFF) << 8) | (hash[offset + 3] & 0xFF);
        int otp = binary % (int)Math.Pow(10, digits);
        return otp.ToString(new string('0', digits));
    }

    private static byte[] Base32Decode(string input)
    {
        const string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        input = input.TrimEnd('=');
        var bits = new List<byte>(input.Length * 5 / 8 + 1);
        int buffer = 0, bitsLeft = 0;
        foreach (var c in input)
        {
            int idx = alphabet.IndexOf(char.ToUpperInvariant(c));
            if (idx < 0) throw new FormatException("CASHIERGOLD_MEGA_MFA_SECRET is not a valid Base32 TOTP secret.");
            buffer = (buffer << 5) | idx;
            bitsLeft += 5;
            if (bitsLeft >= 8)
            {
                bitsLeft -= 8;
                bits.Add((byte)((buffer >> bitsLeft) & 0xFF));
            }
        }
        return bits.ToArray();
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
            throw new InvalidDataException("Invalid encrypted MEGA backup format.");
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

    private static void CleanupIfSuperseded(string path)
    {
        try
        {
            var current = File.Exists(PendingPath) ? File.ReadAllText(PendingPath, Encoding.UTF8).Trim() : string.Empty;
            if (!string.Equals(current, Path.GetFullPath(path), StringComparison.OrdinalIgnoreCase))
                CleanupCloudStagingArchive(path);
        }
        catch { }
    }

    private static void CleanupCloudStagingArchive(string path)
    {
        try
        {
            var backupRoot = Path.GetFullPath(Path.Combine(Root, "Backups")) + Path.DirectorySeparatorChar;
            var fullPath = Path.GetFullPath(path);
            if (!fullPath.StartsWith(backupRoot, StringComparison.OrdinalIgnoreCase)) return;
            if (Path.GetFileName(fullPath).StartsWith("CashierGold_CloudPending_", StringComparison.OrdinalIgnoreCase))
                TryDelete(fullPath);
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
            File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\tنسخ سحابي إلى MEGA\t{status}\t{user}\t{details}{Environment.NewLine}", Encoding.UTF8);
        }
        catch { }
    }

    private sealed class SensitiveBytes : IDisposable
    {
        private readonly byte[] _bytes;
        public SensitiveBytes(byte[] bytes) => _bytes = bytes;
        public void Dispose() => CryptographicOperations.ZeroMemory(_bytes);
    }
}
