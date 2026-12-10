using System.IO;
using System.Net.Http;
using System.Globalization;
using System.Text.Json;
using CashierGold.Core;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.Infrastructure;

/// <summary>
/// Re-publishes a restored local branch snapshot to the existing sync Worker.
/// It never deletes cloud rows; the Worker acknowledges exact replays and protects
/// invoices/catalog prices already present in D1.
/// </summary>
public sealed class RestoreSyncService
{
    private const int BatchSize = 25;
    private static string PendingMarkerPath => Path.Combine(AppDataPaths.Root, "restore-sync-pending.flag");

    public static bool HasPending => File.Exists(PendingMarkerPath);

    public static bool ShouldRetry
    {
        get
        {
            if (!HasPending) return false;
            try
            {
                var raw = File.ReadAllText(PendingMarkerPath);
                if (!DateTimeOffset.TryParse(raw, CultureInfo.InvariantCulture, DateTimeStyles.None, out var lastAttempt))
                    return true;
                return DateTimeOffset.UtcNow - lastAttempt >= TimeSpan.FromMinutes(5);
            }
            catch { return true; }
        }
    }

    public static void MarkPending()
    {
        Directory.CreateDirectory(AppDataPaths.Root);
        File.WriteAllText(PendingMarkerPath, DateTimeOffset.UtcNow.ToString("O"));
    }

    private static void ClearPending()
    {
        try { if (File.Exists(PendingMarkerPath)) File.Delete(PendingMarkerPath); } catch { }
    }

    /// <summary>
    /// Identifies identities allowed to replay a whole-company restore snapshot.
    /// The system gold account remains Admin; ordinary Admin users are not promoted.
    /// </summary>
    public static bool IsCompanyWideRestoreIdentity(string role, string username)
    {
        if (string.Equals(role?.Trim(), "owner", StringComparison.OrdinalIgnoreCase))
            return true;

        return string.Equals(role?.Trim(), "admin", StringComparison.OrdinalIgnoreCase)
            && string.Equals(username?.Trim(), "gold", StringComparison.OrdinalIgnoreCase);
    }

    private static readonly SemaphoreSlim RestoreGate = new(1, 1);

    public async Task<(bool ok, string message)> RepublishAfterRestoreAsync()
    {
        if (!await RestoreGate.WaitAsync(0))
            return (false, "إعادة نشر بيانات النسخة قيد التنفيذ بالفعل؛ انتظر انتهاء المحاولة الحالية.");
        try { return await RepublishCoreAsync(); }
        finally { RestoreGate.Release(); }
    }

    private async Task<(bool ok, string message)> RepublishCoreAsync()
    {
        try { MarkPending(); } catch { /* retry state is best-effort; never stop local restore */ }
        var settings = AppSettingsStore.Load();
        if (string.IsNullOrWhiteSpace(settings.ServerUrl) || string.IsNullOrWhiteSpace(settings.SyncKey))
            return (false, "تمت الاستعادة محليًا، لكن لم تتم إعادة المزامنة: رابط الخادم أو مفتاح الاتصال غير مضبوط.");
        if (string.IsNullOrWhiteSpace(settings.BranchCode))
            return (false, "تمت الاستعادة محليًا، لكن كود الفرع غير مضبوط؛ لم يتم إرسال أي بيانات.");

        settings.CompanyCode = string.IsNullOrWhiteSpace(settings.CompanyCode) ? "MAIN" : settings.CompanyCode.Trim().ToUpperInvariant();
        settings.BranchCode = settings.BranchCode.Trim().ToUpperInvariant();
        // Restore is a bulk operation; use a longer in-memory timeout without changing
        // the user's saved sync preference.
        settings.TimeoutSeconds = Math.Max(settings.TimeoutSeconds, 60);
        if (string.IsNullOrWhiteSpace(settings.DeviceId))
        {
            settings.DeviceId = Environment.MachineName + "-" + Guid.NewGuid().ToString("N")[..8];
            AppSettingsStore.Save(settings);
        }

        var who = await CentralClient.SendAsync(HttpMethod.Get, "/api/whoami", null, settings);
        if (who.status != 200)
            return (false, "تمت الاستعادة محليًا، لكن تعذر التحقق من صلاحية الخادم (HTTP " + who.status + "). لم يتم إرسال بيانات.");
        string role;
        string username;
        try
        {
            using var doc = JsonDocument.Parse(who.body);
            role = doc.RootElement.TryGetProperty("role", out var rp) ? (rp.GetString() ?? "") : "";
            username = doc.RootElement.TryGetProperty("username", out var up) ? (up.GetString() ?? "") : "";
        }
        catch { return (false, "استجابة صلاحيات الخادم غير مفهومة؛ لم يتم إرسال بيانات."); }

        // The system account "gold" is intentionally an Admin, not an Owner.
        // The Worker exposes it as role=admin + username=gold and separately
        // enforces Gold-only authorization on /api/sync/restore-replay.
        var isCompanyOwner = IsCompanyWideRestoreIdentity(role, username);
        var isBranchKey = role.Equals("branch", StringComparison.OrdinalIgnoreCase);
        if (!isCompanyOwner && !isBranchKey)
            return (false, "إعادة نشر النسخة تتطلب مفتاح صاحب الشركة أو مفتاح الفرع. لم يتم إرسال بيانات.");

        using var db = new AppDbContext();
        var branches = db.Branches.AsNoTracking().ToList();
        var targetBranches = isCompanyOwner
            ? branches.Where(x => x.IsActive).ToList()
            : branches.Where(x => x.IsActive && x.Code.Equals(settings.BranchCode, StringComparison.OrdinalIgnoreCase)).ToList();

        if (targetBranches.Count == 0 && isBranchKey)
            return (false, "الفرع المحدد غير موجود محليًا أو غير نشط؛ لم يتم إرسال بيانات.");
        if (isBranchKey && targetBranches.Count != 1)
            return (false, "تعذر تحديد فرع واحد للمفتاح الحالي؛ لم يتم إرسال بيانات.");

        var allowedBranchCodes = targetBranches.Select(x => x.Code).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var envelopes = new List<SyncEnvelope>();

        void Add(string eventId, string branchCode, string type, string operation, object payload, DateTime createdAt)
        {
            if (string.IsNullOrWhiteSpace(branchCode)) return;
            if (isBranchKey && !branchCode.Equals(settings.BranchCode, StringComparison.OrdinalIgnoreCase)) return;
            if (!isCompanyOwner && !allowedBranchCodes.Contains(branchCode) && !branchCode.Equals("CENTRAL", StringComparison.OrdinalIgnoreCase)) return;
            envelopes.Add(new SyncEnvelope
            {
                EventId = eventId,
                CompanyCode = settings.CompanyCode,
                DeviceId = settings.DeviceId,
                BranchCode = branchCode,
                EntityType = type,
                Operation = operation,
                Payload = JsonSerializer.Serialize(payload),
                CreatedAt = createdAt
            });
        }

        // Replay the durable outbox first. Its event IDs are the same IDs used by normal
        // sync, so a record already in D1 is acknowledged rather than inserted again.
        var queue = db.SyncQueue.AsNoTracking().OrderBy(x => x.Id).ToList();
        foreach (var q in queue)
        {
            // Products are rebuilt once from the current restored catalog below; replaying
            // historical product upserts first could make an older name/price win.
            if (q.EntityType.Equals("Product", StringComparison.OrdinalIgnoreCase)) continue;
            var id = settings.CompanyCode + ":" + settings.BranchCode + ":" + settings.DeviceId + ":" + q.Id;
            var branchCode = settings.BranchCode;
            JsonElement queuePayload;
            try
            {
                using var payloadDoc = JsonDocument.Parse(q.Payload);
                queuePayload = payloadDoc.RootElement.Clone();
                foreach (var key in new[] { "BranchCode", "branchCode", "FromBranchCode", "fromBranchCode" })
                {
                    if (queuePayload.TryGetProperty(key, out var bp) && bp.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(bp.GetString()))
                    { branchCode = bp.GetString()!.Trim().ToUpperInvariant(); break; }
                }
            }
            catch (Exception ex)
            {
                return (false, "تعذر قراءة حدث محفوظ في طابور المزامنة المحلي؛ لم يتم إرسال الدفعة: " + ex.Message);
            }
            Add(id, branchCode, q.EntityType, q.Operation, queuePayload, q.CreatedAt);
        }

        // Rebuild missing historical operations from the restored SQLite database.
        // Natural keys on the Worker prevent these projections from duplicating records
        // that were already synchronized before the backup was restored.
        var productBranch = isCompanyOwner ? "CENTRAL" : settings.BranchCode;
        foreach (var p in db.Products.AsNoTracking().OrderBy(x => x.Id))
            Add(settings.CompanyCode + ":restore:v1:product:" + p.Id, productBranch, "Product", "Upsert", p, DateTime.UtcNow);

        foreach (var branch in targetBranches)
        {
            var branchSales = db.Sales.AsNoTracking().Where(x => x.BranchId == branch.Id).OrderBy(x => x.Id).ToList();
            var saleIds = branchSales.Select(x => x.Id).ToHashSet();
            var saleItems = db.SaleItems.AsNoTracking().Where(x => saleIds.Contains(x.SaleId)).ToList();
            var products = db.Products.AsNoTracking().ToDictionary(x => x.Id);
            var warehouses = db.Warehouses.AsNoTracking().ToDictionary(x => x.Id);
            var users = db.Users.AsNoTracking().ToDictionary(x => x.Id);

            foreach (var sale in branchSales)
            {
                var items = saleItems.Where(x => x.SaleId == sale.Id).Select(x =>
                {
                    var product = products.GetValueOrDefault(x.ProductId);
                    return new
                    {
                        Barcode = product?.Barcode ?? "",
                        Name = product?.Name ?? "",
                        Quantity = x.Quantity,
                        UnitPrice = x.UnitPrice,
                        Discount = x.Discount,
                        Total = x.Total
                    };
                }).Where(x => !string.IsNullOrWhiteSpace(x.Barcode)).ToList();
                if (items.Count == 0) continue;
                var warehouseName = warehouses.GetValueOrDefault(sale.WarehouseId)?.Name ?? "";
                if (sale.IsReturn)
                {
                    var originalInvoice = sale.OriginalSaleId.HasValue
                        ? branchSales.FirstOrDefault(x => x.Id == sale.OriginalSaleId.Value)?.InvoiceNo ?? ""
                        : "";
                    var payload = new
                    {
                        Sale = sale,
                        BranchCode = branch.Code,
                        WarehouseName = warehouseName,
                        OriginalInvoiceNo = originalInvoice,
                        Items = items
                    };
                    Add(settings.CompanyCode + ":restore:v1:return:" + sale.Id, branch.Code, "Return", "Create", payload, sale.CreatedAt);
                }
                else
                {
                    var payload = new { Sale = sale, BranchCode = branch.Code, WarehouseName = warehouseName, Items = items };
                    Add(settings.CompanyCode + ":restore:v1:sale:" + sale.Id, branch.Code, "Sale", "Create", payload, sale.CreatedAt);
                }
            }

            var purchases = db.Purchases.AsNoTracking().Where(x => x.BranchId == branch.Id).OrderBy(x => x.Id).ToList();
            var purchaseIds = purchases.Select(x => x.Id).ToHashSet();
            var purchaseItems = db.PurchaseItems.AsNoTracking().Where(x => purchaseIds.Contains(x.PurchaseId)).ToList();
            foreach (var purchase in purchases)
            {
                var items = purchaseItems.Where(x => x.PurchaseId == purchase.Id).Select(x =>
                {
                    var product = products.GetValueOrDefault(x.ProductId);
                    return new { Barcode = product?.Barcode ?? "", Name = product?.Name ?? "", Quantity = x.Quantity, UnitPrice = x.UnitPrice, Total = x.Total };
                }).Where(x => !string.IsNullOrWhiteSpace(x.Barcode)).ToList();
                if (items.Count == 0) continue;
                var payload = new { Purchase = purchase, BranchCode = branch.Code, Items = items };
                Add(settings.CompanyCode + ":restore:v1:purchase:" + purchase.Id, branch.Code, "Purchase", "Create", payload, purchase.CreatedAt);
            }

            var expenses = db.Expenses.AsNoTracking().Where(x => x.BranchId == branch.Id).OrderBy(x => x.Id).ToList();
            foreach (var expense in expenses)
            {
                var user = users.GetValueOrDefault(expense.UserId);
                var payload = new
                {
                    Expense = expense,
                    BranchCode = branch.Code,
                    UserName = user?.UserName ?? "",
                    DisplayName = user?.DisplayName ?? user?.UserName ?? "",
                    EmployeeName = user?.DisplayName ?? user?.UserName ?? ""
                };
                Add(settings.CompanyCode + ":restore:v1:expense:" + expense.Id, branch.Code, "Expense", "Create", payload, expense.CreatedAt);
            }

            // Preserve every queued open/close transition. If a transition is missing
            // from the outbox, synthesize only the current state from the restored row.
            var queuedShiftStates = new Dictionary<long, HashSet<string>>();
            foreach (var queued in queue.Where(x => x.EntityType == "Shift"))
            {
                try
                {
                    using var shiftDoc = JsonDocument.Parse(queued.Payload);
                    var root = shiftDoc.RootElement;
                    if (root.TryGetProperty("Shift", out var shiftNode) &&
                        shiftNode.TryGetProperty("Status", out var statusNode) &&
                        statusNode.ValueKind == JsonValueKind.String)
                    {
                        if (!queuedShiftStates.TryGetValue(queued.EntityId, out var states))
                            queuedShiftStates[queued.EntityId] = states = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                        states.Add(statusNode.GetString() ?? "");
                    }
                }
                catch { }
            }
            foreach (var shift in db.Shifts.AsNoTracking().Where(x => x.BranchId == branch.Id).OrderBy(x => x.Id))
            {
                if (queuedShiftStates.TryGetValue(shift.Id, out var states) && states.Contains(shift.Status)) continue;
                var user = users.GetValueOrDefault(shift.UserId);
                var payload = new { Shift = shift, BranchCode = branch.Code, UserName = user?.UserName ?? "", DisplayName = user?.DisplayName ?? user?.UserName ?? "" };
                var stateKey = string.IsNullOrWhiteSpace(shift.Status) ? "Unknown" : shift.Status;
                Add(settings.CompanyCode + ":restore:v1:shift:" + shift.Id + ":state:" + stateKey.ToLowerInvariant(),
                    branch.Code, "Shift", "Upsert", payload, shift.ClosedAt ?? shift.StartedAt);
            }

            // Cross-branch transfers are replayed from the original durable outbox
            // below; do not synthesize a second transfer from relational stock rows.
            var warehouseIds = db.Warehouses.AsNoTracking().Where(x => x.BranchId == branch.Id).Select(x => x.Id).ToHashSet();
            var adjustmentMoves = db.StockMovements.AsNoTracking()
                .Where(x => warehouseIds.Contains(x.WarehouseId) && x.Type == "Adjustment")
                .OrderBy(x => x.Id).ToList();
            foreach (var movement in adjustmentMoves)
            {
                var product = products.GetValueOrDefault(movement.ProductId);
                if (product == null) continue;
                var payload = new
                {
                    Barcode = product.Barcode,
                    Delta = movement.Quantity,
                    Reason = movement.Reference,
                    CreatedAt = movement.CreatedAt,
                    UserName = users.GetValueOrDefault(movement.UserId)?.UserName ?? "",
                    RestoreMovementId = movement.Id
                };
                Add(settings.CompanyCode + ":restore:v1:adjustment:" + movement.Id, branch.Code, "StockAdjustment", "Create", payload, movement.CreatedAt);
            }
        }

        // Existing outbox items can include StockDelta/Transfer events that have no
        // relational equivalent suitable for reconstruction; replaying them preserves
        // the exact source event IDs and their normal idempotency.
        var sent = 0;
        var skipped = 0;
        for (var offset = 0; offset < envelopes.Count; offset += BatchSize)
        {
            var batch = envelopes.Skip(offset).Take(BatchSize).ToList();
            var result = await CentralClient.SendAsync(HttpMethod.Post, "/api/sync/restore-replay", batch, settings);
            if (result.status < 200 || result.status >= 300)
                return (false, "تم إرسال " + sent + " حدثًا قبل توقف العملية (HTTP " + result.status + "). أعد المحاولة؛ الإرسال مصمم لمنع التكرار. " + result.body);
            try
            {
                using var doc = JsonDocument.Parse(result.body);
                var root = doc.RootElement;
                var rejected = root.TryGetProperty("rejected", out var rej) && rej.ValueKind == JsonValueKind.Array ? rej.GetArrayLength() : 0;
                var accepted = root.TryGetProperty("accepted", out var acc) && acc.TryGetInt32(out var n) ? n : 0;
                var skippedCount = root.TryGetProperty("skipped", out var sk) && sk.ValueKind == JsonValueKind.Array ? sk.GetArrayLength() : 0;
                if (rejected > 0)
                    return (false, "الخادم رفض " + rejected + " حدثًا بعد قبول " + sent + " حدثًا. لم تُحذف بيانات الخادم. راجع إعدادات الفرع ثم أعد المحاولة.");
                sent += accepted;
                skipped += skippedCount;
            }
            catch
            {
                return (false, "الخادم لم يرجع تأكيدًا مفهومًا بعد إرسال دفعة؛ أعد المحاولة بأمان لأن الأحداث مكررة بمعرّفات ثابتة.");
            }
        }

        ClearPending();
        SyncLog.Add(settings.BranchCode, "restore-replay", "استعادة البيانات إلى الخادم", sent, "ok",
            "تم قبول/تأكيد " + sent + " حدثًا؛ سجلات موجودة مسبقًا ومحفوظة: " + skipped);
        return (true, "تمت إعادة نشر بيانات النسخة إلى الخادم بنجاح. الأحداث المؤكدة: " + sent + "، الموجودة مسبقًا دون تكرار: " + skipped + ".");
    }
}
