using CashierGold.Core;
using System.IO;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.Infrastructure;

public static class Session
{
    public static AppUser? CurrentUser { get; set; }
    public static bool IsLoggedIn => CurrentUser != null;
    public static bool Is(string role) => CurrentUser?.Role.Equals(role, StringComparison.OrdinalIgnoreCase) == true;
    public static bool IsAdmin => Is("Admin") || (CurrentUser?.UserName.Equals("gold", StringComparison.OrdinalIgnoreCase) ?? false);
    public static bool IsGoldAdmin => CurrentUser?.UserName.Equals("gold", StringComparison.OrdinalIgnoreCase) == true;
    public static bool IsOwner => Is("Owner") || IsAdmin;
    public static bool IsManager => IsOwner || Is("Manager");
    public static bool Can(string feature) => feature switch
    {
        "Home" => IsManager,
        "POS" => IsLoggedIn,
        "Returns" => IsLoggedIn,
        "Stock" => IsManager,
        "Purchases" => IsLoggedIn,
        "Transfers" => IsManager,
        "ShopPurchase" => IsLoggedIn,
        "TraderPayment" => IsLoggedIn,
        "ExpensesLog" => IsOwner,
        "Branches" => IsOwner,
        "Sales" => IsManager,
        "Reports" => IsManager,
        "Settings" => IsOwner,
        "Users" => IsOwner,
        "Backup" => IsGoldAdmin,
        _ => false
    };
}

public static class AppSettingsStore
{
    private static string FilePath => Path.Combine(AppDataPaths.Root, "settings.json");
    public static SyncSettings Load()
    {
        try { if (File.Exists(FilePath)) return JsonSerializer.Deserialize<SyncSettings>(File.ReadAllText(FilePath)) ?? new(); }
        catch { }
        return new SyncSettings();
    }
    public static void Save(SyncSettings settings)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(settings, new JsonSerializerOptions { WriteIndented = true }));
    }
}

public sealed class SyncService
{
    private static readonly HttpClient Http = new() { Timeout = Timeout.InfiniteTimeSpan };
    public const string NoConnectionMessage = "لا يوجد اتصال بالخادم حالياً. سيظل البرنامج يعمل Offline.";
    private static readonly SemaphoreSlim Gate = new(1, 1);

    /// مزامنة مع إعادة المحاولة (حسب الإعدادات) وتسجيل كل عملية. لا تُوقف الكاشير أبدًا: أي فشل يرجع (false, رسالة).
    public async Task<(bool ok, string message)> SyncAsync()
    {
        if (!await Gate.WaitAsync(0)) return (false, "هناك مزامنة قيد التنفيذ بالفعل.");
        try
        {
            var cfg = AppSettingsStore.Load();
            (bool ok, string message) restoreReplay = (true, "");
            if (RestoreSyncService.ShouldRetry)
            {
                // A restore may have been offline or interrupted. Retry its idempotent
                // full replay before normal incremental sync on the next sync cycle.
                restoreReplay = await new RestoreSyncService().RepublishAfterRestoreAsync();
                if (!restoreReplay.ok)
                    SyncLog.Add(cfg.BranchCode, "restore-replay", "استعادة البيانات إلى الخادم", 0, "retry", restoreReplay.message);
            }

            var attempts = Math.Clamp(cfg.RetryCount, 0, 10) + 1;
            (bool ok, string message) r = (false, "");
            for (var i = 1; i <= attempts; i++)
            {
                r = await SyncOnceAsync();
                if (r.ok || r.message != NoConnectionMessage || i == attempts) break;
                SyncLog.Add(cfg.BranchCode, "info", "-", 0, "retry", $"إعادة المحاولة {i}/{attempts - 1} بعد فشل الاتصال");
                await Task.Delay(TimeSpan.FromSeconds(2 * i));
            }

            if (!restoreReplay.ok)
            {
                r = (false, r.ok
                    ? "اكتملت المزامنة العادية، لكن إعادة نشر بيانات النسخة المستعادة ما زالت معلقة: " + restoreReplay.message
                    : restoreReplay.message + " — " + r.message);
            }
            if (r.ok) { var s2 = AppSettingsStore.Load(); s2.LastSuccessfulSync = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"); AppSettingsStore.Save(s2); }
            else SyncLog.Add(cfg.BranchCode, "error", "-", 0, "fail", r.message);
            return r;
        }
        catch (Exception ex) { SyncLog.Add("", "error", "-", 0, "fail", ex.Message); return (false, ex.Message); }
        finally { Gate.Release(); }
    }

    private async Task<(bool ok, string message)> SyncOnceAsync()
    {
        var settings = AppSettingsStore.Load();
        if (string.IsNullOrWhiteSpace(settings.ServerUrl)) return (false, "لم يتم إعداد رابط خادم المزامنة.");
        settings.ServerUrl = settings.ServerUrl.TrimEnd('/');
        if (string.IsNullOrWhiteSpace(settings.DeviceId)) { settings.DeviceId = Environment.MachineName + "-" + Guid.NewGuid().ToString("N")[..8]; AppSettingsStore.Save(settings); }
        using var db = new AppDbContext();
        if (string.IsNullOrWhiteSpace(settings.BranchCode))
            return (false, "كود الفرع غير مضبوط. افتح الإعدادات وحدد كود الفرع الصحيح قبل المزامنة.");
        var wantedCode = (settings.BranchCode ?? "").ToUpper();
        var branch = db.Branches.FirstOrDefault(b => b.Code.ToUpper() == wantedCode);
        // جهاز فرع جديد (أول تشغيل بعد الربط): الفرع لسه مش موجود محليًا، لإن قاعدة البيانات فاضية ولسه ماجاش
        // منها Pull من الخادم. بدل ما نوقف كل حاجة فورًا، نسمح بمحاولة Pull واحدة بس (بدون أي Push) عشان
        // الخادم يرجعلنا سجل الفرع نفسه (كان اتسجل فيه وقت الإضافة من جهاز صاحب الشركة) فيتسجل محليًا تلقائيًا،
        // وبعدها لو اتأكد وجوده نكمل عادي، ولو لسه مش موجود فالكود غالبًا غلط فعلاً ونوقف بأمان.
        var bootstrapping = branch == null;
        if (bootstrapping)
            SyncLog.Add(settings.BranchCode, "info", "-", 0, "ok", $"الفرع '{settings.BranchCode}' غير مسجّل محليًا بعد — جارٍ محاولة استقباله من الخادم أولًا قبل إرسال أي بيانات.");
        var branchCodeForSync = branch?.Code ?? (settings.BranchCode ?? "").ToUpperInvariant();

        var pending = bootstrapping ? new List<SyncQueue>() : db.SyncQueue.Where(x => !x.Synced).OrderBy(x => x.Id).Take(200).ToList();
        var envelopes = pending.Select(q => new SyncEnvelope
        {
            EventId = $"{settings.CompanyCode}:{branchCodeForSync}:{settings.DeviceId}:{q.Id}", CompanyCode = settings.CompanyCode, DeviceId = settings.DeviceId, BranchCode = branchCodeForSync, EntityType = q.EntityType,
            Operation = q.Operation, Payload = q.Payload, CreatedAt = q.CreatedAt
        }).ToList();

        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(Math.Clamp(settings.TimeoutSeconds, 3, 120)));
            if (envelopes.Any())
            {
                using var pushRequest = new HttpRequestMessage(HttpMethod.Post, settings.ServerUrl + "/api/sync/push") { Content = JsonContent.Create(envelopes) };
                AddHeaders(pushRequest, settings);
                var push = await Http.SendAsync(pushRequest, cts.Token);
                if (!push.IsSuccessStatusCode) return (false, $"الخادم رفض المزامنة: {(int)push.StatusCode}");

                // لا نعلّم كل الطابور بأنه متزامن لمجرد أن HTTP رجع بنجاح؛
                // نعلّم فقط الأحداث التي أكد الخادم حفظها أو وجودها مسبقًا.
                var pushResult = await push.Content.ReadFromJsonAsync<SyncPushResponse>(cancellationToken: cts.Token);
                if (pushResult?.AcceptedEventIds == null)
                    return (false, "الخادم استجاب لكن لم يرجع تأكيدًا واضحًا للأحداث؛ ستظل العمليات معلّقة لإعادة المحاولة.");

                var acceptedIds = pushResult.AcceptedEventIds.ToHashSet(StringComparer.Ordinal);
                foreach (var q in pending)
                {
                    var eventId = $"{settings.CompanyCode}:{branchCodeForSync}:{settings.DeviceId}:{q.Id}";
                    if (acceptedIds.Contains(eventId)) q.Synced = true;
                }
                await db.SaveChangesAsync();
                foreach (var g in pending.GroupBy(x => x.EntityType))
                    SyncLog.Add(branchCodeForSync, "send", g.Key, g.Count(g2 => acceptedIds.Contains($"{settings.CompanyCode}:{branchCodeForSync}:{settings.DeviceId}:{g2.Id}")), "ok", g.Count() + " مُرسل");
            }

            var url = settings.ServerUrl + "/api/sync/pull?afterId=" + settings.LastServerEventId + "&branchCode=" + Uri.EscapeDataString(branchCodeForSync) + "&deviceId=" + Uri.EscapeDataString(settings.DeviceId ?? "");
            using var pullRequest = new HttpRequestMessage(HttpMethod.Get, url); AddHeaders(pullRequest, settings);
            var responseMessage = await Http.SendAsync(pullRequest, cts.Token);
            if (responseMessage.StatusCode == System.Net.HttpStatusCode.Unauthorized || responseMessage.StatusCode == System.Net.HttpStatusCode.Forbidden)
                return (false, $"الخادم رفض المفتاح أو كود الفرع ({(int)responseMessage.StatusCode}). تأكد أن مفتاح الاتصال هو مفتاح هذا الفرع وأن كود الفرع في الإعدادات صحيح وأن الفرع غير موقوف.");
            responseMessage.EnsureSuccessStatusCode();
            var response = await responseMessage.Content.ReadFromJsonAsync<SyncPullResponse>(cancellationToken: cts.Token);
            if (response != null)
            {
                foreach (var evt in response.Events.OrderBy(e => e.ServerId))
                {
                    // لا نحفظ مؤشر التقدم قبل تطبيق الحدث بنجاح. عند وصول نوع غير مدعوم
                    // نتوقف عنده ونحتفظ بالمؤشر القديم حتى لا نتجاوز حدثًا لم يُطبّق.
                    // أحداث فرعنا نفسه تُطبَّق فقط لو كانت من الأنواع اللي بتأثر على المخزون المشترك بين
                    // أكتر من جهاز/كاشير بنفس الفرع: "StockDelta" (مشاركة رصيد مخزن)، "StockAdjustment"
                    // (تسوية مخزون من الموبايل)، "Purchase"/"PurchaseEdit" (فاتورة استلام بضاعة أو
                    // تعديل عليها من جهاز/واجهة تانية بنفس الفرع)، "Return" (مرتجع بيرجّع المخزون)،
                    // "Sale" (فاتورة بيع من جهاز/كاشير تاني بنفس الفرع بتخصم من نفس المخزن المشترك —
                    // المالك أكّد إن المخزن واحد لكل الأجهزة بنفس الفرع، فالكمية المتاحة لازم تبقى
                    // متطابقة على كل الأجهزة)، أو "Product" (منتج أنشأه مدير/كاشير بنفس الفرع — السيرفر
                    // بيخزّنه بكود فرعه هو، فهو "نفس الفرع" من منظور هذا الشرط، مش حالة عابرة للفروع).
                    // أي نوع آخر بنفس الفرع يُتجاهل عمدًا لمنع ازدواج الفواتير/الشفتات محليًا.
                    // ملحوظة مهمة اتكررت أكتر من مرة ولازم الانتباه ليها مستقبلًا: كل ما بند جديد بيتضاف
                    // لمرشّح نفس الفرع في handlePull على السيرفر، لازم يتضاف هنا في نفس اللحظة — نسيان ده
                    // هو السبب اللي خلّى إصلاح Purchase/PurchaseEdit قبل كده كود ميت فعليًا، وهو بالظبط
                    // نفس الغلطة اللي حصلت تانيًا مع "Product": اتصلح مرشّح السيرفر عشان يوصّل منتج
                    // بنفس الفرع لكل الأجهزة، لكن "Product" اتنسي من القائمة هنا، فالحدث كان يوصل من
                    // السيرفر ويتجاهل هنا قبل ما يوصل لمعالج Product، وكمان المؤشر (LastServerEventId)
                    // بيتقدم بعده فيضيع الحدث نهائيًا بدل ما يُعاد لاحقًا. اتأكد الخطأ ده بمراجعة خارجية
                    // وتم تصحيحه هنا.
                    // "Transfer" added here: the server's handlePull now also forwards a same-branch
                    // Transfer (warehouse-to-warehouse move within this branch) to this branch's
                    // other devices, same as Sale/Return/Purchase. Without this, that fix was dead
                    // code client-side - the event would reach the device but be silently skipped
                    // right here, never reaching ApplyRemoteAsync's existing "Transfer"+"Create" case.
                    var sameBranch = evt.BranchCode.Equals(branchCodeForSync, StringComparison.OrdinalIgnoreCase);
                    if (!sameBranch || evt.Event.EntityType == "StockDelta" || evt.Event.EntityType == "StockAdjustment"
                        || evt.Event.EntityType == "Purchase" || evt.Event.EntityType == "PurchaseEdit"
                        || evt.Event.EntityType == "Return" || evt.Event.EntityType == "Sale"
                        || evt.Event.EntityType == "Product" || evt.Event.EntityType == "Transfer")
                    {
                        var applied = await ApplyRemoteAsync(db, evt.Event);
                        if (!applied)
                        {
                            // تم اكتشافه بمراجعة خارجية ثالثة: التوقف الدائم عند أول حدث فاشل كان بيعني إن
                            // حدثًا واحدًا تالفًا أو معتمدًا على بيانات (مثل منتج) لم تصل بعد يوقف المزامنة
                            // نهائيًا للأبد - نفس الحدث يُعاد جلبه كل دورة لكن بقية الأحداث الأحدث منه تفضل
                            // عالقة خلفه إلى ما لا نهاية. الحل: نعطي الحدث نفسه عدة محاولات متتالية (يغطي
                            // حالة ترتيب وصول بيانات معتمدة متأخرة قليلًا)، وبعدها نتخطى هذا الحدث تحديدًا
                            // فقط (وليس كل ما بعده) مع تسجيله بوضوح شديد في سجل المزامنة لمراجعته يدويًا.
                            const int maxConsecutiveFailuresBeforeSkip = 10;
                            if (settings.StuckEventServerId == evt.ServerId) settings.StuckEventFailCount++;
                            else { settings.StuckEventServerId = evt.ServerId; settings.StuckEventFailCount = 1; }
                            if (settings.StuckEventFailCount < maxConsecutiveFailuresBeforeSkip)
                            {
                                AppSettingsStore.Save(settings);
                                return (false, $"توقفت المزامنة بأمان عند الحدث {evt.ServerId} (محاولة {settings.StuckEventFailCount} من {maxConsecutiveFailuresBeforeSkip}) لأن نوعه غير مدعوم أو بياناته غير مكتملة. ستتم إعادة المحاولة تلقائيًا في الدورة القادمة.");
                            }
                            SyncLog.Add(branchCodeForSync, "receive", evt.Event.EntityType, 1, "skipped",
                                $"تم تخطي الحدث {evt.ServerId} نهائيًا بعد {settings.StuckEventFailCount} محاولة فاشلة متتالية حتى لا تتوقف باقي الأحداث للأبد. راجع هذا الحدث يدويًا. البيانات: {evt.Event.Payload}");
                            settings.StuckEventServerId = 0;
                            settings.StuckEventFailCount = 0;
                            // لا return هنا: نكمل الحلقة فنتخطى هذا الحدث فقط ونطبّق بقية الأحداث الأحدث.
                        }
                    }
                    settings.LastServerEventId = Math.Max(settings.LastServerEventId, evt.ServerId);
                }
                await db.SaveChangesAsync();
                AppSettingsStore.Save(settings);
                foreach (var g in response.Events.GroupBy(x => x.Event.EntityType))
                    SyncLog.Add(branchCodeForSync, "receive", g.Key, g.Count(), "ok", g.Count() + " مستلم");
            }
            if (bootstrapping)
            {
                var nowExists = db.Branches.Any(b => b.Code.ToUpper() == wantedCode);
                if (!nowExists)
                    return (false, $"كود الفرع '{settings.BranchCode}' غير موجود على الخادم أصلاً (تم الاتصال بنجاح واستقبال البيانات، لكن لا يوجد فرع بهذا الكود). تأكد من كود الفرع في صفحة الإعدادات، أو تأكد إن صاحب الشركة أضاف هذا الفرع فعلًا من جهازه وسجّله على الخادم.");
                SyncLog.Add(settings.BranchCode, "info", "-", 0, "ok", $"تم استقبال بيانات الفرع '{settings.BranchCode}' من الخادم بنجاح؛ الجهاز جاهز للمزامنة الكاملة من الآن.");
            }
            return (true, $"تمت المزامنة. المعلّق: {pending.Count}");
        }
        catch (Exception)
        {
            return (false, NoConnectionMessage);
        }
    }

    private static void AddHeaders(HttpRequestMessage request, SyncSettings settings)
    {
        request.Headers.TryAddWithoutValidation("X-CashierGold-Key", settings.SyncKey ?? "");
        request.Headers.TryAddWithoutValidation("X-CashierGold-Company", settings.CompanyCode ?? "MAIN");
        request.Headers.TryAddWithoutValidation("X-CashierGold-Device", settings.DeviceId ?? "");
    }

    // محاولة ربط حدث مستلم من جهاز/فرع آخر بالمستخدم المحلي الصحيح بدل افتراض "أول مستخدم محلي"
    // أو "المستخدم المسجل دخوله على جهاز الاستقبال" (وهو خطأ شائع لأن كل جهاز له Id مستقل
    // تمامًا لجدول Users الخاص به، فلا معنى لمقارنة الأرقام بين الأجهزة). بدلاً من ذلك نحاول
    // المطابقة بالاسم: اسم المستخدم (UserName) أولاً ثم الاسم الظاهر (DisplayName)، باستخدام أي
    // اسم وصلنا مع الحدث (من حقل علوي مثل UserName، أو حقل متداخل مثل Sale.CashierName). هذا لا
    // يضمن نجاح المطابقة دائمًا (قد لا يوجد مستخدم بهذا الاسم على الجهاز المستقبل بعد)، فتبقى
    // المناداة الحالية بالراجع الاحتياطي (fallback) كما هي عند الفشل.
    private static int? ResolveRemoteUserId(AppDbContext db, params string?[] candidateNames)
    {
        foreach (var raw in candidateNames)
        {
            var name = raw?.Trim();
            if (string.IsNullOrWhiteSpace(name)) continue;
            var byUserName = db.Users.FirstOrDefault(u => u.UserName == name);
            if (byUserName != null) return byUserName.Id;
            var byDisplayName = db.Users.FirstOrDefault(u => u.DisplayName == name);
            if (byDisplayName != null) return byDisplayName.Id;
        }
        return null;
    }

    private static async Task<bool> ApplyRemoteAsync(AppDbContext db, SyncEnvelope evt)
    {
        if (evt.EntityType == "Branch" && evt.Operation == "Upsert")
        {
            Branch? incoming;
            try { incoming = JsonSerializer.Deserialize<Branch>(evt.Payload); }
            catch (JsonException) { return false; }
            if (incoming == null || string.IsNullOrWhiteSpace(incoming.Code) || string.IsNullOrWhiteSpace(incoming.Name)) return false;
            var local = db.Branches.FirstOrDefault(x => x.Code == incoming.Code);
            if (local == null)
            {
                var branch = new Branch { CompanyId = 1, Code = incoming.Code, Name = incoming.Name, Address = incoming.Address, IsActive = incoming.IsActive };
                db.Branches.Add(branch);
                await db.SaveChangesAsync();
                if (!db.Warehouses.Any(w => w.BranchId == branch.Id))
                {
                    db.Warehouses.Add(new Warehouse { BranchId = branch.Id, Name = "مخزن " + branch.Name, IsActive = true });
                    await db.SaveChangesAsync();
                }
            }
            else
            {
                // حماية: لا نعدّل أو نوقف فرعًا موجودًا محليًا بناءً على حدث مستلم من الخادم.
                // (الإيقاف الفعلي يُفرض من الخادم برفض مفتاح الفرع الموقوف.)
                SyncLog.Add(AppSettingsStore.Load().BranchCode, "info", "Branch", 0, "ok", $"تجاهل تعديل مستلم للفرع {incoming.Code} (الفرع موجود محليًا ولا يُعدَّل تلقائيًا)");
            }
            return true;
        }

        if (evt.EntityType == "StockDelta" && evt.Operation == "Create")
        {
            // ملحوظة: الجهة المُرسِلة (Services.cs/InventoryService.LocalOriginTypes) بقت ما
            // بتولّدش أحداث StockDelta تانية لحركات Sale/Return/Purchase/PurchaseEdit (كانت
            // بتسبب تطبيق الحركة مرتين على أي جهاز مستقبل عنده EnableMultiCashier مفعّل، لأن هذه
            // الأنواع الأربعة بقى ليها مزامنة أصلية خاصة بيها). هذا المعالج فاضل هنا احتياطيًا لأي
            // حدث StockDelta قديم لسه في طابور المزامنة، أو لو الميكانيزم اتفعّل تاني لنوع جديد.
            var settingsNow = AppSettingsStore.Load();
            if (!settingsNow.EnableMultiCashier) return true; // الميزة مش مفعّلة على هذا الجهاز، نتجاهل الحدث بأمان
            System.Text.Json.Nodes.JsonObject? d;
            try { d = System.Text.Json.Nodes.JsonNode.Parse(evt.Payload) as System.Text.Json.Nodes.JsonObject; }
            catch (JsonException) { return false; }
            if (d == null) return false;
            string S(string k) => d[k]?.ToString() ?? "";
            var reference = "SDLT:" + evt.EventId;
            if (db.StockMovements.Any(m => m.Reference == reference)) return true; // طُبِّق سابقًا
            if (!decimal.TryParse(S("Quantity"), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var qty) || qty == 0) return false;
            var barcode = S("Barcode"); var wantedWh = S("WarehouseName");
            if (string.IsNullOrWhiteSpace(barcode)) return false;
            var bid = Session.CurrentUser?.BranchId ?? db.Branches.FirstOrDefault(b => b.Code.ToUpper() == settingsNow.BranchCode.ToUpper())?.Id;
            if (bid == null) return false;
            var whList = db.Warehouses.Where(w => w.BranchId == bid.Value && w.IsActive).ToList();
            var target = whList.FirstOrDefault(w => w.Name == wantedWh) ?? whList.FirstOrDefault();
            if (target == null) return false;
            var prod = db.Products.FirstOrDefault(x => x.Barcode == barcode);
            // لازم نرجّع false هنا، مش true: نفس الخطأ اللي اتصلّح في StockAdjustment (بند 6 من
            // القائمة الأصلية) وكان لسه موجود هنا — رجوع true كان معناه "اعتبره متطبَّق" فيتقدّم
            // المؤشر (LastServerEventId) ويضيع الحدث للأبد بدل ما يُعاد تطبيقه لاحقًا لما المنتج
            // يوصل من مزامنة المنتجات.
            if (prod == null) return false;
            new InventoryService().ApplyMovement(db, target.Id, prod.Id, qty, "RemoteStockDelta", reference, 1);
            await db.SaveChangesAsync();
            SyncLog.Add(settingsNow.BranchCode, "info", "StockDelta", 1, "ok", $"تحديث رصيد مشترك: {prod.Name} {(qty >= 0 ? "+" : "")}{qty:0.###}");
            return true;
        }

        if (evt.EntityType == "StockAdjustment" && evt.Operation == "Create")
        {
            // Stock adjustments created from a mobile device (inventory count corrections)
            // at this same branch. Payload shape matches what RestoreSyncService already
            // emits when replaying local adjustments: { Barcode, Delta, Reason, ... }.
            System.Text.Json.Nodes.JsonObject? d;
            try { d = System.Text.Json.Nodes.JsonNode.Parse(evt.Payload) as System.Text.Json.Nodes.JsonObject; }
            catch (JsonException) { return false; }
            if (d == null) return false;
            string S(string k) => d[k]?.ToString() ?? "";
            var reference = "SADJ:" + evt.EventId;
            if (db.StockMovements.Any(m => m.Reference == reference)) return true; // طُبِّق سابقًا
            var barcode = S("Barcode"); if (string.IsNullOrWhiteSpace(barcode)) barcode = S("barcode");
            if (string.IsNullOrWhiteSpace(barcode)) return false;
            var deltaRaw = S("Delta"); if (string.IsNullOrWhiteSpace(deltaRaw)) deltaRaw = S("delta");
            if (!decimal.TryParse(deltaRaw, System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var qty) || qty == 0) return false;
            var settingsNow = AppSettingsStore.Load();
            var bid = Session.CurrentUser?.BranchId ?? db.Branches.FirstOrDefault(b => b.Code.ToUpper() == settingsNow.BranchCode.ToUpper())?.Id;
            if (bid == null) return false;
            var target = db.Warehouses.Where(w => w.BranchId == bid.Value && w.IsActive).OrderBy(w => w.Id).FirstOrDefault();
            if (target == null) return false;
            var prod = db.Products.FirstOrDefault(x => x.Barcode == barcode);
            // لازم نرجّع false هنا، مش true: الاستدعاء اللي بينادي الدالة دي (في السطر اللي بيلف
            // على response.Events) بيحرّك مؤشر آخر حدث متزامن (LastServerEventId) بس لما تطبيق
            // الحدث ينجح فعلًا؛ رجوع true هنا كان معناه "اعتبره متطبَّق" فيتخطّى الحدث للأبد
            // ويتقدّم المؤشر، فلما المنتج يوصل لاحقًا من مزامنة المنتجات ما كانش هيتحاول تاني
            // خالص — التسوية كانت بتضيع فعلًا بدل ما تتأجل. رجوع false بيوقف هذه الدفعة من
            // المزامنة عند هذا الحدث بالذات ويحتفظ بالمؤشر القديم، فيُعاد جلب نفس الحدث ومحاولة
            // تطبيقه في كل دورة مزامنة تالية لحد ما المنتج يبقى موجود محليًا وينجح التطبيق.
            if (prod == null) return false;
            var reason = S("Reason"); if (string.IsNullOrWhiteSpace(reason)) reason = S("reason");
            // FromLabel/ToLabel render as a "from → to" route in StockPage, which doesn't fit a
            // plain reason string — keep them null here (same as RemoteStockDelta) and surface
            // the reason only in the sync log instead.
            new InventoryService().ApplyMovement(db, target.Id, prod.Id, qty, "RemoteStockAdjustment", reference, 1);
            await db.SaveChangesAsync();
            SyncLog.Add(settingsNow.BranchCode, "info", "StockAdjustment", 1, "ok", $"تسوية مخزون من الموبايل: {prod.Name} {(qty >= 0 ? "+" : "")}{qty:0.###}" + (string.IsNullOrWhiteSpace(reason) ? "" : $" ({reason})"));
            return true;
        }

        if (evt.EntityType == "Transfer" && evt.Operation == "Create")
        {
            System.Text.Json.Nodes.JsonObject? t;
            try { t = System.Text.Json.Nodes.JsonNode.Parse(evt.Payload) as System.Text.Json.Nodes.JsonObject; }
            catch (JsonException) { return false; }
            if (t == null) return false;
            string S(string k) => t[k]?.ToString() ?? "";
            var settingsNow = AppSettingsStore.Load();
            var myCode = (settingsNow.BranchCode ?? "").ToUpper();
            var toBranch = S("ToBranchCode").ToUpper();
            var fromBranch = S("FromBranchCode").ToUpper();
            // لا علاقة لهذا الفرع بالتحويل من أي جهة (لا هو المُرسِل ولا المُستقبِل)
            if (toBranch != myCode && fromBranch != myCode) return true;
            if (!decimal.TryParse(S("Quantity"), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var qty) || qty <= 0) return false;
            var barcode = S("Barcode");
            if (string.IsNullOrWhiteSpace(barcode)) return false;
            var branchRow = db.Branches.FirstOrDefault(b => b.Code.ToUpper() == myCode);
            if (branchRow == null) return false;
            // الفرع الفعلي الذي يستخدمه الكاشير/المخزن = فرع المستخدمين النشطين (قد يختلف عن صف الفرع بالكود)
            var branchIds = new List<int>();
            if (db.Users.Any(u => u.BranchId == branchRow.Id)) branchIds.Add(branchRow.Id);
            var common = db.Users.Where(u => u.BranchId != null).GroupBy(u => u.BranchId).OrderByDescending(g => g.Count()).Select(g => g.Key).FirstOrDefault();
            if (common.HasValue && !branchIds.Contains(common.Value)) branchIds.Add(common.Value);
            if (!branchIds.Contains(branchRow.Id)) branchIds.Add(branchRow.Id);
            Warehouse? FindWarehouse(string wantedName)
            {
                foreach (var bid in branchIds)
                {
                    var wh = db.Warehouses.Where(w => w.BranchId == bid && w.IsActive).OrderBy(w => w.Id).ToList();
                    var found = wh.FirstOrDefault(w => w.Name == wantedName) ?? wh.FirstOrDefault();
                    if (found != null) return found;
                }
                return null;
            }

            if (toBranch == myCode)
            {
                var reference = "TRF:" + evt.EventId;
                if (!db.StockMovements.Any(m => m.Reference == reference))
                {
                    var target = FindWarehouse(S("ToWarehouseName"));
                    if (target == null) return false;
                    var prod = db.Products.FirstOrDefault(x => x.Barcode == barcode);
                    if (prod == null)
                    {
                        var categoryId = db.Categories.Select(x => (int?)x.Id).FirstOrDefault();
                        var unitId = db.Units.Select(x => (int?)x.Id).FirstOrDefault();
                        if (categoryId == null || unitId == null) return false;
                        decimal.TryParse(S("SalePrice"), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var sp);
                        prod = new Product { Barcode = barcode, Name = string.IsNullOrWhiteSpace(S("Name")) ? barcode : S("Name"), Sku = barcode, SalePrice = sp, CategoryId = categoryId.Value, UnitId = unitId.Value, IsActive = true };
                        db.Products.Add(prod);
                        await db.SaveChangesAsync();
                    }
                    var fromLabel = string.IsNullOrWhiteSpace(S("FromWarehouseName")) ? S("FromBranchCode") : $"{S("FromBranchCode")} - {S("FromWarehouseName")}";
                    new InventoryService().ApplyMovement(db, target.Id, prod.Id, qty, "TransferIn", reference, 1, fromLabel, $"{myCode} - {target.Name}");
                    await db.SaveChangesAsync();
                    SyncLog.Add(settingsNow.BranchCode, "info", "Transfer", 1, "ok", $"استلام تحويل: {prod.Name} × {qty:0.###} من {S("FromBranchCode")}");
                }
            }

            if (fromBranch == myCode)
            {
                // جهاز آخر (غير الجهاز اللي أنشأ التحويل فعليًا) في نفس فرع المُرسِل: المرسِل الأصلي
                // خصم الكمية من رصيده المحلي فورًا وقت إنشاء التحويل، لكن باقي أجهزة نفس الفرع (كل
                // جهاز له قاعدة بياناته المحلية الخاصة) لم تكن تعرف بذلك إطلاقًا قبل هذا الإصلاح. هذا
                // انعكاس تكميلي للخصم نفسه هنا، بنفس منطق الاستلام أعلاه لكن بالسالب وبمرجع منفصل.
                var referenceOut = "TRF-OUT:" + evt.EventId;
                if (!db.StockMovements.Any(m => m.Reference == referenceOut))
                {
                    var source = FindWarehouse(S("FromWarehouseName"));
                    var prod = db.Products.FirstOrDefault(x => x.Barcode == barcode);
                    // لا نفشل المزامنة كلها (ولا نوقفها عند هذا الحدث) لو المخزن/المنتج غير موجودين
                    // محليًا هنا: الخصم الحقيقي والموثوق أصلاً تم على جهاز المُرسِل وقت الإنشاء؛ هذا
                    // مجرد محاولة أفضل-جهد لمطابقة باقي الأجهزة معه.
                    if (source != null && prod != null)
                    {
                        var toLabel = string.IsNullOrWhiteSpace(S("ToWarehouseName")) ? S("ToBranchCode") : $"{S("ToBranchCode")} - {S("ToWarehouseName")}";
                        new InventoryService().ApplyMovement(db, source.Id, prod.Id, -qty, "TransferOut", referenceOut, 1, $"{myCode} - {source.Name}", toLabel);
                        await db.SaveChangesAsync();
                        SyncLog.Add(settingsNow.BranchCode, "info", "Transfer", 1, "ok", $"تحويل صادر من جهاز آخر لنفس الفرع: {prod.Name} × {qty:0.###} إلى {S("ToBranchCode")}");
                    }
                }
            }

            return true;
        }

        if (evt.EntityType == "Purchase" && evt.Operation == "Create")
        {
            // فاتورة مشتريات أُنشئت من جهاز ويندوز آخر لنفس الفرع (أكتر من كاشير/جهاز) أو من
            // واجهة الموبايل/الويب. لازم تنعكس هنا كمان عشان رصيد المخزون يفضل متطابق بين
            // كل الأجهزة على نفس الفرع. الحمولة بالشكل: { Purchase: {InvoiceNo,...}, BranchCode,
            // Items: [{Barcode,Name,Quantity,UnitPrice,Total}] }.
            System.Text.Json.Nodes.JsonObject? p;
            try { p = System.Text.Json.Nodes.JsonNode.Parse(evt.Payload) as System.Text.Json.Nodes.JsonObject; }
            catch (JsonException) { return false; }
            if (p == null) return false;
            var items = p["Items"] as System.Text.Json.Nodes.JsonArray;
            if (items == null || items.Count == 0) return false;
            var settingsNow = AppSettingsStore.Load();
            var bid = Session.CurrentUser?.BranchId ?? db.Branches.FirstOrDefault(b => b.Code.ToUpper() == settingsNow.BranchCode.ToUpper())?.Id;
            if (bid == null) return false;
            var target = db.Warehouses.Where(w => w.BranchId == bid.Value && w.IsActive).OrderBy(w => w.Id).FirstOrDefault();
            if (target == null) return false;
            var invoiceNo = p["Purchase"]?["InvoiceNo"]?.ToString() ?? evt.EventId;
            // لازم صف Purchase محلي كمان (مش بس حركة المخزون) عشان الفاتورة نفسها تظهر في شاشة
            // سجل المشتريات على هذا الجهاز، مش بس تحديث الكمية بصمت بدون أي أثر للفاتورة.
            // المطابقة بين الأجهزة بـ(InvoiceNo, BranchId) وليس بالـId المحلي المتسلسل، لأن الـId
            // يختلف بطبيعته من جهاز لآخر.
            var localPurchase = db.Purchases.FirstOrDefault(x => x.BranchId == bid.Value && x.InvoiceNo == invoiceNo);
            if (localPurchase == null)
            {
                // الخادم (Worker) يضمن أن حقل Purchase.UserName يحمل اسم المستخدم الحقيقي المصادَق
                // عليه (auth.username) لأي فاتورة من الموبايل/الويب (انظر handleMobileOperations في
                // index.js)، فنحاول أولاً إيجاد مستخدم محلي بنفس الاسم على هذا الجهاز بدل افتراض
                // "المستخدم الحالي على جهاز الاستقبال" أو "أول مستخدم محلي" بلا أي علاقة بمن أنشأ الفاتورة فعليًا.
                var purchaseUserId = ResolveRemoteUserId(db, p["Purchase"]?["UserName"]?.ToString(), p["UserName"]?.ToString())
                    ?? Session.CurrentUser?.Id ?? db.Users.Select(u => u.Id).FirstOrDefault();
                if (purchaseUserId == 0) return false; // لا يوجد مستخدم محلي بعد؛ أعِد المحاولة لاحقًا
                decimal.TryParse(p["Purchase"]?["Total"]?.ToString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var declaredTotal);
                var createdAt = DateTime.TryParse(p["Purchase"]?["CreatedAt"]?.ToString(), System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var parsedCreatedAt) ? parsedCreatedAt.ToLocalTime() : DateTime.Now;
                localPurchase = new Purchase { InvoiceNo = invoiceNo, BranchId = bid.Value, WarehouseId = target.Id, UserId = purchaseUserId, Total = declaredTotal, CreatedAt = createdAt };
                db.Purchases.Add(localPurchase);
                await db.SaveChangesAsync();
            }
            var appliedAny = false;
            // مرجع مستقل لكل صنف (مش لكل الفاتورة) عشان لو فشل تطبيق صنف في النص (مثلاً منتج
            // جديد ومفيش فئة/وحدة محليًا بعد)، الأصناف اللي قبله تفضل متطبّقة ومحاولة إعادة
            // المزامنة بعد كده تكمل من الصنف اللي فشل بس، مش تكرر تطبيق اللي خلص.
            for (int i = 0; i < items.Count; i++)
            {
                if (items[i] is not System.Text.Json.Nodes.JsonObject item) continue;
                var barcode = item["Barcode"]?.ToString() ?? "";
                if (string.IsNullOrWhiteSpace(barcode)) continue;
                if (!decimal.TryParse(item["Quantity"]?.ToString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var qty) || qty <= 0) continue;
                var reference = "PUR:" + evt.EventId + ":" + i;
                if (db.StockMovements.Any(m => m.Reference == reference)) continue; // هذا الصنف طُبِّق سابقًا
                var prod = db.Products.FirstOrDefault(x => x.Barcode == barcode);
                decimal.TryParse(item["UnitPrice"]?.ToString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var unitPrice);
                if (prod == null)
                {
                    var categoryId = db.Categories.Select(x => (int?)x.Id).FirstOrDefault();
                    var unitId = db.Units.Select(x => (int?)x.Id).FirstOrDefault();
                    if (categoryId == null || unitId == null) return false; // لا فئة/وحدة محليًا بعد؛ أعِد محاولة هذا الحدث لاحقًا
                    var name = item["Name"]?.ToString();
                    prod = new Product { Barcode = barcode, Name = string.IsNullOrWhiteSpace(name) ? barcode : name, Sku = barcode, PurchasePrice = unitPrice, CategoryId = categoryId.Value, UnitId = unitId.Value, IsActive = true };
                    db.Products.Add(prod);
                    await db.SaveChangesAsync();
                }
                new InventoryService().ApplyMovement(db, target.Id, prod.Id, qty, "RemotePurchase", reference, 1);
                if (!db.PurchaseItems.Any(x => x.PurchaseId == localPurchase.Id && x.ProductId == prod.Id))
                {
                    decimal.TryParse(item["Total"]?.ToString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var lineTotal);
                    if (lineTotal <= 0) lineTotal = decimal.Round(qty * unitPrice, 2, MidpointRounding.AwayFromZero);
                    db.PurchaseItems.Add(new PurchaseItem { PurchaseId = localPurchase.Id, ProductId = prod.Id, Quantity = qty, UnitPrice = unitPrice, Total = lineTotal });
                }
                await db.SaveChangesAsync();
                appliedAny = true;
            }
            if (appliedAny) SyncLog.Add(settingsNow.BranchCode, "info", "Purchase", items.Count, "ok", $"استلام فاتورة مشتريات من جهاز آخر: {invoiceNo}");
            return true;
        }

        if (evt.EntityType == "PurchaseEdit" && evt.Operation == "Create")
        {
            // تعديل فاتورة مشتريات موجودة، من جهاز آخر لنفس الفرع. الحمولة تحمل Adjustments
            // (فروق الكمية فقط لكل صنف اتغيّر)، فبنطبّقها كحركة مخزون مباشرة بدل إعادة حساب
            // الفاتورة كلها، بنفس أسلوب StockAdjustment.
            System.Text.Json.Nodes.JsonObject? p;
            try { p = System.Text.Json.Nodes.JsonNode.Parse(evt.Payload) as System.Text.Json.Nodes.JsonObject; }
            catch (JsonException) { return false; }
            if (p == null) return false;
            var adjustments = p["Adjustments"] as System.Text.Json.Nodes.JsonArray;
            if (adjustments == null || adjustments.Count == 0) return true; // لا تغييرات فعلية في الكمية
            var settingsNow = AppSettingsStore.Load();
            var bid = Session.CurrentUser?.BranchId ?? db.Branches.FirstOrDefault(b => b.Code.ToUpper() == settingsNow.BranchCode.ToUpper())?.Id;
            if (bid == null) return false;
            var target = db.Warehouses.Where(w => w.BranchId == bid.Value && w.IsActive).OrderBy(w => w.Id).FirstOrDefault();
            if (target == null) return false;
            var invoiceNo = p["Purchase"]?["InvoiceNo"]?.ToString() ?? evt.EventId;
            // نفس مبدأ معالج Purchase: نطابق الفاتورة المحلية بـ(InvoiceNo, BranchId) لأن الـId
            // المتسلسل يختلف بين الأجهزة. لو الفاتورة نفسها لسه ما وصلتش لهذا الجهاز (مثلاً حدث
            // Purchase الأصلي معلّق على نفس المزامنة ولسه ما اتطبّقش)، نكتفي بتحديث المخزون فقط
            // (زي ما كان بيحصل قبل هذا التحسين) ونأجّل تحديث سطر الفاتورة المحلي لمرة لاحقة —
            // الـEventId بتاع Purchase نفسه هيوصل قبل أو مع نفس الدفعة لأنه بيتسجّل واتُبِّق أولاً
            // على السيرفر، لكن لسنا نفشل كل العملية لو حصل تأخير.
            var localPurchase = db.Purchases.FirstOrDefault(x => x.BranchId == bid.Value && x.InvoiceNo == invoiceNo);
            var appliedAny = false;
            for (int i = 0; i < adjustments.Count; i++)
            {
                if (adjustments[i] is not System.Text.Json.Nodes.JsonObject adj) continue;
                var barcode = adj["Barcode"]?.ToString() ?? "";
                if (string.IsNullOrWhiteSpace(barcode)) continue;
                if (!decimal.TryParse(adj["Delta"]?.ToString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var delta) || delta == 0) continue;
                var reference = "PUE:" + evt.EventId + ":" + i;
                if (db.StockMovements.Any(m => m.Reference == reference)) continue; // هذا الصنف طُبِّق سابقًا
                var prod = db.Products.FirstOrDefault(x => x.Barcode == barcode);
                // نفس منطق بند 6: منتج غير معروف محليًا بعد → false عشان يتعاد تطبيقه لاحقًا
                // بدل ما التعديل يضيع نهائيًا.
                if (prod == null) return false;
                new InventoryService().ApplyMovement(db, target.Id, prod.Id, delta, "RemotePurchaseEdit", reference, 1);
                if (localPurchase != null)
                {
                    var localItem = db.PurchaseItems.FirstOrDefault(x => x.PurchaseId == localPurchase.Id && x.ProductId == prod.Id);
                    if (localItem == null)
                    {
                        // الصنف ده أُضيف للفاتورة لأول مرة عبر التعديل (مش موجود في الفاتورة الأصلية محليًا).
                        db.PurchaseItems.Add(new PurchaseItem { PurchaseId = localPurchase.Id, ProductId = prod.Id, Quantity = Math.Max(0, delta), UnitPrice = prod.PurchasePrice, Total = decimal.Round(Math.Max(0, delta) * prod.PurchasePrice, 2, MidpointRounding.AwayFromZero) });
                    }
                    else
                    {
                        var newQty = localItem.Quantity + delta;
                        if (newQty <= 0) db.PurchaseItems.Remove(localItem);
                        else { localItem.Quantity = newQty; localItem.Total = decimal.Round(newQty * localItem.UnitPrice, 2, MidpointRounding.AwayFromZero); }
                    }
                }
                await db.SaveChangesAsync();
                appliedAny = true;
            }
            if (localPurchase != null && appliedAny)
            {
                localPurchase.Total = db.PurchaseItems.Where(x => x.PurchaseId == localPurchase.Id).ToList().Sum(x => x.Total);
                await db.SaveChangesAsync();
            }
            if (appliedAny) SyncLog.Add(settingsNow.BranchCode, "info", "PurchaseEdit", adjustments.Count, "ok", $"تعديل فاتورة مشتريات من جهاز آخر: {invoiceNo}");
            return true;
        }

        // ملحوظة: نوع "Return" له معالج جاهز وأشمل بالأسفل (RemoteReturnPayload) بيستخدمه مرتجع
        // الموبايل (handleMobileReturn) ومرتجع الويندوز نفسه (ReturnService.CreateReturn) على حد
        // سواء — بينشئ صف Sale/SaleItem محلي كامل (يظهر في سجل المبيعات/المرتجعات) مش بس يحرّك
        // المخزون بصمت. لا تضيف معالج "Return" تاني هنا فوق، هيحجب الوصول للمعالج الصحيح بالأسفل.

        if (evt.EntityType == "Product" && evt.Operation == "Upsert")
        {
            Product? incoming;
            try { incoming = JsonSerializer.Deserialize<Product>(evt.Payload); }
            catch (JsonException) { return false; }
            if (incoming == null || string.IsNullOrWhiteSpace(incoming.Barcode) || string.IsNullOrWhiteSpace(incoming.Name)) return false;
            var local = db.Products.FirstOrDefault(x => x.Barcode == incoming.Barcode);
            if (local == null)
            {
                // بيانات المنتج المشتركة فقط. سعر الشراء وحد المخزون يظلان محليين لكل فرع.
                var categoryId = db.Categories.Select(x => (int?)x.Id).FirstOrDefault();
                var unitId = db.Units.Select(x => (int?)x.Id).FirstOrDefault();
                if (categoryId == null || unitId == null) return false;
                var newProduct = new Product { Barcode = incoming.Barcode, Sku = incoming.Sku, Name = incoming.Name,
                    CategoryId = categoryId.Value, UnitId = unitId.Value, PurchasePrice = 0, SalePrice = incoming.SalePrice,
                    MinStock = 0, IsActive = incoming.IsActive, IsWeighed = incoming.IsWeighed };
                db.Products.Add(newProduct);
                await db.SaveChangesAsync();
                // صف مخزون بكمية صفر في مخازن هذا الفرع حتى يظهر المنتج في قائمة المخزن (الكمية تظل مستقلة لكل فرع).
                var myCode = (AppSettingsStore.Load().BranchCode ?? "").ToUpper();
                var myBranch = db.Branches.FirstOrDefault(b => b.Code.ToUpper() == myCode);
                if (myBranch != null)
                    foreach (var wh0 in db.Warehouses.Where(w => w.BranchId == myBranch.Id).ToList())
                        if (!db.StockBalances.Any(x => x.WarehouseId == wh0.Id && x.ProductId == newProduct.Id))
                            db.StockBalances.Add(new StockBalance { WarehouseId = wh0.Id, ProductId = newProduct.Id, Quantity = 0 });
            }
            else
            {
                local.Sku = incoming.Sku;
                local.Name = incoming.Name;
                local.SalePrice = incoming.SalePrice;
                local.IsActive = incoming.IsActive;
                local.IsWeighed = incoming.IsWeighed;
            }
            return true;
        }

        if (evt.EntityType == "Sale" && evt.Operation == "Create")
        {
            RemoteSalePayload? payload;
            try { payload = JsonSerializer.Deserialize<RemoteSalePayload>(evt.Payload); }
            catch (JsonException) { return false; }
            if (payload?.Sale == null || string.IsNullOrWhiteSpace(payload.Sale.InvoiceNo) || payload.Items.Count == 0) return false;

            var branch = db.Branches.FirstOrDefault(x => x.Code == payload.BranchCode);
            if (branch == null) return false;
            // أرقام الفواتير قد تتكرر بين فرعين؛ إزالة التكرار تكون داخل الفرع نفسه.
            if (db.Sales.Any(x => x.BranchId == branch.Id && x.InvoiceNo == payload.Sale.InvoiceNo)) return true;
            var wh = db.Warehouses.FirstOrDefault(x => x.BranchId == branch.Id && x.Name == payload.WarehouseName)
                     ?? db.Warehouses.FirstOrDefault(x => x.BranchId == branch.Id);
            // UserId داخل payload.Sale هو رقم محلي من جهاز الإرسال (مُسلسل تلقائيًا لكل جهاز على حدة)
            // ولا علاقة له بترقيم جدول Users على جهاز الاستقبال، فمطابقته برقم الـId كانت تُسند
            // الفاتورة لمستخدم عشوائي (غالبًا نفس رقم الإنشاء بالصدفة). بدلاً من ذلك نحاول المطابقة
            // بالاسم أولاً عبر الحقول التي يضمن Worker تعبئتها باسم المستخدم المصادق عليه فعليًا
            // لعمليات الموبايل/الويب (انظر handleMobileOperations: Sale.CashierName / Sale.EmployeeName /
            // UserName على المستوى الأعلى)، مع إبقاء رقم الـId كخيار أخير فقط لتوافق الإصدارات القديمة.
            string? remoteSaleUserName = null, remoteSaleUserName2 = null, remoteSaleUserName3 = null;
            try
            {
                var raw = System.Text.Json.Nodes.JsonNode.Parse(evt.Payload) as System.Text.Json.Nodes.JsonObject;
                remoteSaleUserName = raw?["Sale"]?["CashierName"]?.ToString();
                remoteSaleUserName2 = raw?["Sale"]?["EmployeeName"]?.ToString();
                remoteSaleUserName3 = raw?["UserName"]?.ToString() ?? raw?["EmployeeName"]?.ToString();
            }
            catch (JsonException) { /* تحليل إضافي اختياري لتحديد المستخدم فقط؛ لا نوقف التطبيق إن فشل */ }
            var user = (ResolveRemoteUserId(db, remoteSaleUserName, remoteSaleUserName2, remoteSaleUserName3) is int resolvedSaleUserId
                    ? db.Users.FirstOrDefault(x => x.Id == resolvedSaleUserId) : null)
                ?? db.Users.FirstOrDefault(x => x.Id == payload.Sale.UserId) ?? db.Users.FirstOrDefault();
            if (wh == null || user == null) return false;

            var products = new Dictionary<string, Product>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in payload.Items)
            {
                if (string.IsNullOrWhiteSpace(item.Barcode)) return false;
                var product = db.Products.FirstOrDefault(x => x.Barcode == item.Barcode);
                if (product == null) return false;
                products[item.Barcode] = product;
            }

            await using var transaction = await db.Database.BeginTransactionAsync();
            var sale = new Sale { InvoiceNo = payload.Sale.InvoiceNo, BranchId = branch.Id, WarehouseId = wh.Id,
                UserId = user.Id, Subtotal = payload.Sale.Subtotal, Discount = payload.Sale.Discount,
                Tax = payload.Sale.Tax, Total = payload.Sale.Total, PaymentMethod = payload.Sale.PaymentMethod,
                CreatedAt = payload.Sale.CreatedAt, IsReturn = payload.Sale.IsReturn };
            db.Sales.Add(sale);
            await db.SaveChangesAsync();
            foreach (var item in payload.Items)
            {
                var product = products[item.Barcode];
                db.SaleItems.Add(new SaleItem { SaleId = sale.Id, ProductId = product.Id, Quantity = item.Quantity,
                    UnitPrice = item.UnitPrice, Discount = item.Discount, Total = item.Total });
                new InventoryService().ApplyMovement(db, wh.Id, product.Id, -item.Quantity,
                    "RemoteSale", sale.InvoiceNo, user.Id);
            }
            await db.SaveChangesAsync();
            await transaction.CommitAsync();
            return true;
        }

        if (evt.EntityType == "Return" && evt.Operation == "Create")
        {
            RemoteReturnPayload? payload;
            try { payload = JsonSerializer.Deserialize<RemoteReturnPayload>(evt.Payload); }
            catch (JsonException) { return false; }
            if (payload?.Sale == null || string.IsNullOrWhiteSpace(payload.Sale.InvoiceNo) || payload.Items.Count == 0) return false;

            var branch = db.Branches.FirstOrDefault(x => x.Code == payload.BranchCode);
            if (branch == null) return false;
            if (db.Sales.Any(x => x.BranchId == branch.Id && x.InvoiceNo == payload.Sale.InvoiceNo)) return true;
            var wh = db.Warehouses.FirstOrDefault(x => x.BranchId == branch.Id && x.Name == payload.WarehouseName)
                     ?? db.Warehouses.FirstOrDefault(x => x.BranchId == branch.Id);
            // نفس ملاحظة حالة "Sale" أعلاه: payload.Sale.UserId رقم محلي من جهاز الإرسال ولا يصلح
            // للمطابقة المباشرة على جهاز الاستقبال. مرتجع الموبايل تحديدًا لا يملأ هذا الحقل أصلاً
            // (يرسل بدلاً منه EmployeeName/CashierName على مستويات متعددة)، فالمطابقة بالاسم هنا
            // أهم من حالة البيع العادي، وليست مجرد تحسين بديل.
            string? remoteRetUserName = null, remoteRetUserName2 = null, remoteRetUserName3 = null;
            try
            {
                var raw = System.Text.Json.Nodes.JsonNode.Parse(evt.Payload) as System.Text.Json.Nodes.JsonObject;
                remoteRetUserName = raw?["Sale"]?["CashierName"]?.ToString();
                remoteRetUserName2 = raw?["Sale"]?["EmployeeName"]?.ToString();
                remoteRetUserName3 = raw?["UserName"]?.ToString() ?? raw?["EmployeeName"]?.ToString();
            }
            catch (JsonException) { /* تحليل إضافي اختياري لتحديد المستخدم فقط؛ لا نوقف التطبيق إن فشل */ }
            var user = (ResolveRemoteUserId(db, remoteRetUserName, remoteRetUserName2, remoteRetUserName3) is int resolvedRetUserId
                    ? db.Users.FirstOrDefault(x => x.Id == resolvedRetUserId) : null)
                ?? db.Users.FirstOrDefault(x => x.Id == payload.Sale.UserId) ?? db.Users.FirstOrDefault();
            if (wh == null || user == null) return false;

            var products = new Dictionary<string, Product>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in payload.Items)
            {
                if (string.IsNullOrWhiteSpace(item.Barcode)) return false;
                var product = db.Products.FirstOrDefault(x => x.Barcode == item.Barcode);
                if (product == null) return false;
                products[item.Barcode] = product;
            }

            await using var transaction = await db.Database.BeginTransactionAsync();
            var ret = new Sale { InvoiceNo = payload.Sale.InvoiceNo, BranchId = branch.Id, WarehouseId = wh.Id,
                UserId = user.Id, Subtotal = payload.Sale.Subtotal, Total = payload.Sale.Total,
                PaymentMethod = payload.Sale.PaymentMethod, CreatedAt = payload.Sale.CreatedAt, IsReturn = true };
            db.Sales.Add(ret);
            await db.SaveChangesAsync();
            // مراجعة ثالثة: الكود القديم كان يضبط OriginalSaleId = ret.Id (إشارة ذاتية دائمًا) حتى لو
            // كانت الفاتورة الأصلية موجودة فعليًا محليًا بنفس الفرع - وده بيظهر غلط في شاشات زي
            // ReturnsPage.xaml.cs اللي بتستخدم هذا الحقل تحديدًا لعرض "رقم الفاتورة الأصلية". الحمولة
            // (RemoteReturnPayload) بتحمل OriginalInvoiceNo كنص جاهز، فنبحث عن البيع الأصلي بيه فعليًا،
            // ولا نستخدم الإشارة الذاتية إلا لو الفاتورة الأصلية مش موجودة محليًا (تمت على جهاز/فرع آخر
            // ولم تصل بعد) - في هذه الحالة فقط تبقى مجرد علامة غير فارغة حتى يُحتسب هذا المرتجع عند
            // إقفال شيفت اليوم في هذا الفرع، كما كان الغرض الأصلي من هذا الحقل.
            var originalSale = !string.IsNullOrWhiteSpace(payload.OriginalInvoiceNo)
                ? db.Sales.FirstOrDefault(x => x.BranchId == branch.Id && x.InvoiceNo == payload.OriginalInvoiceNo && !x.IsReturn)
                : null;
            ret.OriginalSaleId = originalSale?.Id ?? ret.Id;
            foreach (var item in payload.Items)
            {
                var product = products[item.Barcode];
                db.SaleItems.Add(new SaleItem { SaleId = ret.Id, ProductId = product.Id, Quantity = item.Quantity,
                    UnitPrice = item.UnitPrice, Total = item.Total });
                new InventoryService().ApplyMovement(db, wh.Id, product.Id, item.Quantity, "RemoteReturn", ret.InvoiceNo, user.Id);
            }
            await db.SaveChangesAsync();
            await transaction.CommitAsync();
            return true;
        }

        // لا نتجاوز أحداثًا لم يكتمل دعمها بعد (مثل المشتريات والتحويلات والحذف).
        return false;
    }

    private sealed class SyncPushResponse
    {
        public int Accepted { get; set; }
        public List<string> AcceptedEventIds { get; set; } = new();
    }
    private sealed class SyncPullResponse { public List<ServerEvent> Events { get; set; } = new(); }
    private sealed class ServerEvent { public int ServerId { get; set; } public string BranchCode { get; set; } = ""; public SyncEnvelope Event { get; set; } = new(); }
    private sealed class RemoteSalePayload { public Sale? Sale { get; set; } public string BranchCode { get; set; } = ""; public string WarehouseName { get; set; } = ""; public List<RemoteSaleItem> Items { get; set; } = new(); }
    private sealed class RemoteSaleItem { public string Barcode { get; set; } = ""; public decimal Quantity { get; set; } public decimal UnitPrice { get; set; } public decimal Discount { get; set; } public decimal Total { get; set; } }
    private sealed class RemoteReturnPayload { public Sale? Sale { get; set; } public string OriginalInvoiceNo { get; set; } = ""; public string BranchCode { get; set; } = ""; public string WarehouseName { get; set; } = ""; public List<RemoteReturnItem> Items { get; set; } = new(); }
    private sealed class RemoteReturnItem { public string Barcode { get; set; } = ""; public decimal Quantity { get; set; } public decimal UnitPrice { get; set; } public decimal Total { get; set; } }
}
