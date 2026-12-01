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

    /// FIX82: يُستدعى كل ما يُحفظ مستخدم من صفحة (المستخدمون) — يرسل بياناته (بما فيها كلمة
    /// المرور المشفّرة PBKDF2 الجاهزة أصلًا، مش نص صريح أبدًا) للسيرفر المركزي، عشان يقدر
    /// يدخل من تطبيق الموبايل لو كانت صلاحيته "مالك". عملية غير حرجة ولا توقف الحفظ المحلي
    /// لو فشلت (الشبكة مقطوعة مثلًا) — بتتسجل في سجل المزامنة بس وتتجاهل.
    public static async Task PushOwnerUserAsync(string username, string passwordHash, string role, string displayName, bool active, SyncSettings? s = null)
    {
        try
        {
            s ??= AppSettingsStore.Load();
            if (string.IsNullOrWhiteSpace(s.ServerUrl) || string.IsNullOrWhiteSpace(s.SyncKey)) return; // المزامنة غير مفعّلة بعد — تجاهل بصمت
            var r = await SendAsync(HttpMethod.Post, "/api/admin/users/upsert", new { username, passwordHash, role, displayName, active }, s);
            SyncLog.Add(s.BranchCode, "push", "تحديث حساب دخول الموبايل", 1, r.status == 200 ? "ok" : "fail", r.status == 200 ? username : r.body);
        }
        catch (Exception ex) { SyncLog.Add((s ?? AppSettingsStore.Load()).BranchCode, "push", "تحديث حساب دخول الموبايل", 1, "fail", ex.Message); }
    }

    /// FIX84: يدفع كل حسابات (Owner/Admin) المحلية للسيرفر المركزي — بما فيها حساب "gold" (مدير النظام)
    /// اللي صفحة (المستخدمون) ما بتعرضوش وما بتسمحش بتعديله، فمكانش بيتدفع قبل كده أبدًا، وده السبب في
    /// إن تسجيل الدخول بيه من تطبيق الموبايل كان بيفشل دايمًا. تتنفذ مرة واحدة فقط لكل جلسة تشغيل للبرنامج
    /// (مش كل دقيقة) عشان نقلل الطلبات الإضافية على حد Cloudflare المجاني.
    public static async Task PushAllOwnerUsersAsync(SyncSettings? s = null)
    {
        try
        {
            s ??= AppSettingsStore.Load();
            if (string.IsNullOrWhiteSpace(s.ServerUrl) || string.IsNullOrWhiteSpace(s.SyncKey)) return;
            using var db = new AppDbContext();
            var owners = db.Users.AsNoTracking()
                .Where(u => u.Role == "Owner" || u.Role == "Admin")
                .ToList();
            foreach (var u in owners)
                await PushOwnerUserAsync(u.UserName, u.PasswordHash, u.Role, u.DisplayName, u.IsActive, s);
        }
        catch (Exception ex) { SyncLog.Add((s ?? AppSettingsStore.Load()).BranchCode, "push", "تحديث كل حسابات دخول الموبايل", 0, "fail", ex.Message); }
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
