using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using CashierGold.Core;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.Infrastructure;

/// سجل مزامنة محلي (ملف نصي JSON لكل سطر) داخل مجلد بيانات البروفايل. لا يغيّر قاعدة البيانات.
public sealed class SyncLogEntry
{
    public string Time { get; set; } = "";
    public string Branch { get; set; } = "";
    public string Direction { get; set; } = "";   // send | receive | check | retry | error | info
    public string Type { get; set; } = "";
    public int Count { get; set; }
    public string Result { get; set; } = "";       // ok | fail | retry
    public string Detail { get; set; } = "";
}

public static class SyncLog
{
    private static readonly object Lock = new();
    private static string FilePath => Path.Combine(AppDataPaths.Root, "sync-log.jsonl");

    public static void Add(string? branch, string direction, string type, int count, string result, string detail)
    {
        try
        {
            var e = new SyncLogEntry { Time = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"), Branch = branch ?? "", Direction = direction, Type = type, Count = count, Result = result, Detail = detail ?? "" };
            lock (Lock)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
                File.AppendAllText(FilePath, JsonSerializer.Serialize(e) + Environment.NewLine, Encoding.UTF8);
                var fi = new FileInfo(FilePath);
                if (fi.Length > 2_000_000) // تقليص: نحتفظ بآخر 2000 سطر
                {
                    var lines = File.ReadAllLines(FilePath, Encoding.UTF8);
                    File.WriteAllLines(FilePath, lines.Skip(Math.Max(0, lines.Length - 2000)), Encoding.UTF8);
                }
            }
        }
        catch { /* السجل لا يجوز أن يعطّل المزامنة أو البيع */ }
    }

    public static List<SyncLogEntry> Read(int max = 300)
    {
        try
        {
            lock (Lock)
            {
                if (!File.Exists(FilePath)) return new();
                var res = new List<SyncLogEntry>();
                foreach (var line in File.ReadLines(FilePath, Encoding.UTF8).Reverse().Take(max))
                {
                    try { var e = JsonSerializer.Deserialize<SyncLogEntry>(line); if (e != null) res.Add(e); } catch { }
                }
                return res;
            }
        }
        catch { return new(); }
    }
}

public sealed class PendingGroup { public string Type { get; set; } = ""; public int Count { get; set; } public string Oldest { get; set; } = ""; }

public static class SyncPending
{
    public static List<PendingGroup> Read()
    {
        try
        {
            using var db = new AppDbContext();
            return db.SyncQueue.AsNoTracking().Where(x => !x.Synced).AsEnumerable().GroupBy(x => x.EntityType)
                .Select(g => new PendingGroup { Type = g.Key, Count = g.Count(), Oldest = g.Min(x => x.CreatedAt).ToString("yyyy-MM-dd HH:mm:ss") }).OrderBy(x => x.Type).ToList();
        }
        catch { return new(); }
    }
    public static int Total() { try { using var db = new AppDbContext(); return db.SyncQueue.Count(x => !x.Synced); } catch { return 0; } }
}

/// عميل إدارة الخدمة المركزية (Cloudflare Worker). كل الاستدعاءات تنتهي بمهلة ولا ترمي استثناءات.
public static class CentralClient
{
    private static readonly HttpClient Http = new() { Timeout = Timeout.InfiniteTimeSpan };

    public static async Task<(int status, string body)> SendAsync(HttpMethod method, string path, object? body = null, SyncSettings? s = null)
    {
        s ??= AppSettingsStore.Load();
        if (string.IsNullOrWhiteSpace(s.ServerUrl)) return (0, "لم يتم إعداد رابط الخادم.");
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(Math.Clamp(s.TimeoutSeconds, 3, 120)));
            using var req = new HttpRequestMessage(method, s.ServerUrl.TrimEnd('/') + path);
            req.Headers.TryAddWithoutValidation("X-CashierGold-Key", (s.SyncKey ?? "").Trim());
            req.Headers.TryAddWithoutValidation("X-CashierGold-Company", s.CompanyCode ?? "MAIN");
            req.Headers.TryAddWithoutValidation("X-CashierGold-Device", s.DeviceId ?? "");
            if (body != null) req.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
            using var res = await Http.SendAsync(req, cts.Token);
            return ((int)res.StatusCode, await res.Content.ReadAsStringAsync(cts.Token));
        }
        catch (OperationCanceledException) { return (0, "انتهت مهلة الاتصال."); }
        catch (Exception ex) { return (0, "تعذّر الاتصال: " + ex.Message); }
    }

    public static async Task<(bool ok, string detail)> PushOwnerUserAsync(string username, string passwordHash, string role, string displayName, bool active, string? branchCode = null, SyncSettings? s = null)
    {
        s ??= AppSettingsStore.Load();
        if (string.IsNullOrWhiteSpace(s.ServerUrl))
            return (false, "لم يتم إعداد رابط الخادم في الإعدادات.");
        if (string.IsNullOrWhiteSpace(s.SyncKey))
            return (false, "مفتاح المزامنة غير مضبوط في الإعدادات (لإضافة حسابات الموبايل والويب استخدم مفتاح صاحب الشركة المركزي).");
        try
        {
            var companyCode = string.IsNullOrWhiteSpace(s.CompanyCode) ? "MAIN" : s.CompanyCode.Trim().ToUpperInvariant();
            var payload = new
            {
                username,
                passwordHash,
                role,
                displayName,
                active,
                companyCode,
                branchCode = string.IsNullOrWhiteSpace(branchCode) ? null : branchCode.Trim().ToUpperInvariant()
            };
            var r = await SendAsync(HttpMethod.Post, "/api/admin/users/upsert", payload, s);
            var ok = r.status >= 200 && r.status < 300;
            var msg = r.body;
            if (!ok)
            {
                try
                {
                    using var doc = JsonDocument.Parse(r.body);
                    if (doc.RootElement.TryGetProperty("error", out var errProp))
                        msg = errProp.GetString() ?? msg;
                }
                catch { }
                if (r.status == 403)
                    msg = "الجهاز مربوط بمفتاح فرع وليس بمفتاح صاحب الشركة المركزي — الحساب محفوظ محليًا على الويندوز فقط ولن يظهر في الموبايل/الويب إلا عند الربط بمفتاح صاحب الشركة أو إضافته من لوحة الويب/الموبايل.";
                else if (r.status == 0)
                    msg = r.body;
            }
            SyncLog.Add(s.BranchCode, "push", "تحديث حساب دخول الموبايل", 1, ok ? "ok" : "fail", ok ? username : msg);
            return (ok, ok ? username : msg);
        }
        catch (Exception ex)
        {
            SyncLog.Add(s.BranchCode, "push", "تحديث حساب دخول الموبايل", 1, "fail", ex.Message);
            return (false, ex.Message);
        }
    }

    // Reachable=false means the server could not be contacted at all (offline/timeout/DNS/etc.) —
    // callers should fall back to trusting the local cached account in that case, to keep the
    // app usable offline. Reachable=true with Ok=false means the server WAS contacted and
    // explicitly rejected the login (wrong password, deactivated account, …) — callers should
    // honor that rejection even if a locally cached password still matches, so a deactivation
    // or role change made centrally takes effect immediately on a connected device instead of
    // only the next time the user's password happens to change.
    public sealed record RemoteLoginResult(bool Ok, string? DisplayName, string? Role, string? BranchCode, string? Error, bool Reachable = true);

    public static async Task<RemoteLoginResult> TryRemoteLoginAsync(string username, string password, SyncSettings? s = null)
    {
        s ??= AppSettingsStore.Load();
        if (string.IsNullOrWhiteSpace(s.ServerUrl))
            return new RemoteLoginResult(false, null, null, null, null, Reachable: false);
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(Math.Clamp(s.TimeoutSeconds, 4, 15)));
            using var req = new HttpRequestMessage(HttpMethod.Post, s.ServerUrl.TrimEnd('/') + "/api/auth/login");
            var companyCode = string.IsNullOrWhiteSpace(s.CompanyCode) ? "MAIN" : s.CompanyCode.Trim().ToUpperInvariant();
            req.Content = new StringContent(JsonSerializer.Serialize(new { username, password, companyCode }), Encoding.UTF8, "application/json");
            using var res = await Http.SendAsync(req, cts.Token);
            var body = await res.Content.ReadAsStringAsync(cts.Token);
            if (!res.IsSuccessStatusCode)
            {
                string? err = null;
                try
                {
                    using var doc = JsonDocument.Parse(body);
                    if (doc.RootElement.TryGetProperty("error", out var ep)) err = ep.GetString();
                }
                catch { }
                return new RemoteLoginResult(false, null, null, null, err, Reachable: true);
            }
            using var okDoc = JsonDocument.Parse(body);
            var root = okDoc.RootElement;
            var disp = root.TryGetProperty("displayName", out var dp) ? dp.GetString() : username;
            // Fail closed when the server response is missing a role entirely, same as the
            // explicit null/unrecognized-role handling in LoginWindow.xaml.cs — never default
            // a malformed/incomplete login response to the most-privileged role.
            var role = root.TryGetProperty("role", out var rp) ? rp.GetString() : "Cashier";
            var br = root.TryGetProperty("branchCode", out var bp) && bp.ValueKind == JsonValueKind.String ? bp.GetString() : null;
            return new RemoteLoginResult(true, disp, role, br, null, Reachable: true);
        }
        catch (Exception ex)
        {
            return new RemoteLoginResult(false, null, null, null, ex.Message, Reachable: false);
        }
    }

    // يرجع true فقط لو كل الحسابات اتبعتت للسيرفر بنجاح. أي فشل (ولو لحساب واحد بس، غالبًا بسبب
    // انقطاع الشبكة مؤقتًا) يرجّع false عشان الاستدعاء يُعاد لاحقًا بدل ما يتعامل معاه كأنه "خلص"
    // لمجرد إنه اتحاول مرة واحدة — ده كان بالضبط سبب إن حساب جديد اتعمل والشبكة مقطوعة وقتها
    // يفضل أبدًا ما يوصل للسيرفر لبقية الجلسة.
    public static async Task<bool> PushAllOwnerUsersAsync(SyncSettings? s = null)
    {
        try
        {
            s ??= AppSettingsStore.Load();
            if (string.IsNullOrWhiteSpace(s.ServerUrl) || string.IsNullOrWhiteSpace(s.SyncKey)) return false;
            using var db = new AppDbContext();
            var branches = db.Branches.AsNoTracking().ToDictionary(b => b.Id, b => b.Code);
            var syncableUsers = db.Users.AsNoTracking()
                .ToList()
                .Where(u => !u.Role.Trim().Equals("Admin", StringComparison.OrdinalIgnoreCase) && !u.UserName.Trim().Equals("gold", StringComparison.OrdinalIgnoreCase))
                .ToList();
            var allOk = true;
            foreach (var u in syncableUsers)
            {
                var isStaff = u.Role.Trim().Equals("Manager", StringComparison.OrdinalIgnoreCase) || u.Role.Trim().Equals("Cashier", StringComparison.OrdinalIgnoreCase);
                var bc = u.BranchId.HasValue && branches.TryGetValue(u.BranchId.Value, out var code)
                    ? code
                    : (isStaff ? s.BranchCode : null);
                var push = await PushOwnerUserAsync(u.UserName, u.PasswordHash, u.Role, u.DisplayName, u.IsActive, bc, s);
                if (!push.ok) allOk = false;
            }
            return allOk;
        }
        catch (Exception ex) { SyncLog.Add((s ?? AppSettingsStore.Load()).BranchCode, "push", "تحديث كل حسابات دخول الموبايل", 0, "fail", ex.Message); return false; }
    }

    /// يرجع (ok, رسالة، role) — role: owner | branch | "" .
    public static async Task<(bool ok, string message, string role)> TestAsync(SyncSettings? s = null)
    {
        s ??= AppSettingsStore.Load();
        var h = await SendAsync(HttpMethod.Get, "/health", null, s);
        if (h.status != 200) { SyncLog.Add(s.BranchCode, "check", "اختبار الاتصال", 0, "fail", h.body.Length > 200 ? h.status.ToString() : h.body); return (false, h.status == 0 ? h.body : $"الخادم رد بالرمز {h.status}", ""); }
        var w = await SendAsync(HttpMethod.Get, "/api/whoami", null, s);
        if (w.status == 200)
        {
            string role = "";
            try { role = JsonDocument.Parse(w.body).RootElement.GetProperty("role").GetString() ?? ""; } catch { }
            SyncLog.Add(s.BranchCode, "check", "اختبار الاتصال", 0, "ok", "role=" + role);
            return (true, role == "owner" ? "تم الاتصال بالخادم بنجاح (مفتاح صاحب الشركة)" : "تم الاتصال بالخادم بنجاح (مفتاح فرع)", role);
        }
        if (w.status == 401 || w.status == 403)
        {
            var keyLen = (s.SyncKey ?? "").Trim().Length;
            SyncLog.Add(s.BranchCode, "check", "اختبار الاتصال", 0, "fail", "المفتاح مرفوض " + w.status + " (طول المفتاح المحفوظ حاليًا: " + keyLen + " حرف)");
            return (false, $"الخادم متاح لكن المفتاح مرفوض أو الفرع موقوف. (طول المفتاح المحفوظ حاليًا في الإعدادات: {keyLen} حرف — قارنه بطول المفتاح اللي طلع من السكريبت)", "");
        }
        // خادم قديم (ASP.NET) لا يعرف /api/whoami
        SyncLog.Add(s.BranchCode, "check", "اختبار الاتصال", 0, "ok", "خادم بدون whoami");
        return (true, "الخادم متاح (خادم قديم: لا يدعم فحص المفتاح ولا إدارة الفروع المركزية)", "legacy");
    }
}
