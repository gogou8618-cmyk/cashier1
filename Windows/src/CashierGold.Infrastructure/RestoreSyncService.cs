using System.Net.Http;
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
    private const int BatchSize = 50;
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };

    public async Task<(bool ok, string message)> RepublishAfterRestoreAsync()
    {
        var settings = AppSettingsStore.Load();
        if (string.IsNullOrWhiteSpace(settings.ServerUrl) || string.IsNullOrWhiteSpace(settings.SyncKey))
            return (false, "تمت الاستعادة محليًا، لكن لم تتم إعادة المزامنة: رابط الخادم أو مفتاح الاتصال غير مضبوط.");
        if (string.IsNullOrWhiteSpace(settings.BranchCode))
            return (false, "تمت الاستعادة محليًا، لكن كود الفرع غير مضبوط؛ لم يتم إرسال أي بيانات.");

        settings.CompanyCode = string.IsNullOrWhiteSpace(settings.CompanyCode) ? "MAIN" : settings.CompanyCode.Trim().ToUpperInvariant();
        settings.BranchCode = settings.BranchCode.Trim().ToUpperInvariant();
        if (string.IsNullOrWhiteSpace(settings.DeviceId))
        {
            settings.DeviceId = Environment.MachineName + "-" + Guid.NewGuid().ToString("N")[..8];
            AppSettingsStore.Save(settings);
        }

        var who = await CentralClient.SendAsync(HttpMethod.Get, "/api/whoami", null, settings);
        if (who.status != 200)
            return (false, "تمت الاستعادة محليًا، لكن تعذر التحقق من صلاحية الخادم (HTTP " + who.status + "). لم يتم إرسال بيانات.");
        string role;
        try
        {
            using var doc = JsonDocument.Parse(who.body);
            role = doc.RootElement.TryGetProperty("role", out var rp) ? (rp.GetString() ?? "") : "";
        }
        catch { return (false, "استجابة صلاحيات الخادم غير مفهومة؛ لم يتم إرسال بيانات."); }

        var isCompanyOwner = role.Equals("owner", StringComparison.OrdinalIgnoreCase);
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

        var branchById = branches.ToDictionary(x => x.Id, x => x.Code);
        var allowedBranchCodes = targetBranches.Select(x => x.Code).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var envelopes = new List<SyncEnvelope>();
        var queueEnvelopeIds = new Dictionary<string, long>(StringComparer.Ordinal);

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
            var id = settings.CompanyCode + ":" + settings.BranchCode + ":" + settings.DeviceId + ":" + q.Id;
            var branchCode = settings.BranchCode;
            try
            {
                using var payloadDoc = JsonDocument.Parse(q.Payload);
                var root = payloadDoc.RootElement;
                foreach (var key in new[] { "BranchCode", "branchCode", "FromBranchCode", "fromBranchCode" })
                {
                    if (root.TryGetProperty(key, out var bp) && bp.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(bp.GetString()))
                    { branchCode = bp.GetString()!.Trim().ToUpperInvariant(); break; }
                }
            }
            catch { }
            Add(id, branchCode, q.EntityType, q.Operation, JsonDocument.Parse(q.Payload).RootElement.Clone(), q.CreatedAt);
            queueEnvelopeIds[id] = q.Id;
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

            // Preserve both open and close events from the outbox. Only synthesize a
            // shift when the restored database has no corresponding queued shift event.
            var queuedShiftIds = queue.Where(x => x.EntityType == "Shift").Select(x => x.EntityId).ToHashSet();
            foreach (var shift in db.Shifts.AsNoTracking().Where(x => x.BranchId == branch.Id && !queuedShiftIds.Contains(x.Id)).OrderBy(x => x.Id))
            {
                var user = users.GetValueOrDefault(shift.UserId);
                var payload = new { Shift = shift, BranchCode = branch.Code, UserName = user?.UserName ?? "", DisplayName = user?.DisplayName ?? user?.UserName ?? "" };
                Add(settings.CompanyCode + ":restore:v1:shift:" + shift.Id, branch.Code, "Shift", "Upsert", payload, shift.ClosedAt ?? shift.StartedAt);
            }

            var transfers = db.StockTransfers.AsNoTracking().Where(x => x.Status != "Cancelled").OrderBy(x => x.Id).ToList();
            var transferIds = transfers.Select(x => x.Id).ToHashSet();
            var transferItems = db.StockTransferItems.AsNoTracking().Where(x => transferIds.Contains(x.StockTransferId)).ToList();
            foreach (var transfer in transfers)
            {
                var fromWh = warehouses.GetValueOrDefault(transfer.FromWarehouseId);
                var toWh = warehouses.GetValueOrDefault(transfer.ToWarehouseId);
                if (fromWh == null || toWh == null || !fromWh.BranchId.Equals(branch.Id)) continue;
                var fromBranch = branchById.GetValueOrDefault(fromWh.BranchId, "");
                var toBranch = branchById.GetValueOrDefault(toWh.BranchId, "");
                var user = users.GetValueOrDefault(transfer.UserId);
                foreach (var item in transferItems.Where(x => x.StockTransferId == transfer.Id))
                {
                    var product = products.GetValueOrDefault(item.ProductId);
                    if (product == null || string.IsNullOrWhiteSpace(toBranch)) continue;
                    var payload = new
                    {
                        FromBranchCode = fromBranch,
                        FromWarehouseName = fromWh.Name,
                        ToBranchCode = toBranch,
                        ToWarehouseName = toWh.Name,
                        Barcode = product.Barcode,
                        Name = product.Name,
                        SalePrice = product.SalePrice,
                        Quantity = item.Quantity,
                        Reference = "RESTORE-TRF-" + transfer.Id + "-" + item.Id,
                        UserName = user?.UserName ?? ""
                    };
                    Add(settings.CompanyCode + ":restore:v1:transfer:" + transfer.Id + ":" + item.Id, fromBranch, "Transfer", "Create", payload, transfer.CreatedAt);
                }
            }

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

        SyncLog.Add(settings.BranchCode, "restore-replay", "استعادة البيانات إلى الخادم", sent, "ok",
            "تم قبول/تأكيد " + sent + " حدثًا؛ سجلات موجودة مسبقًا ومحفوظة: " + skipped);
        return (true, "تمت إعادة نشر بيانات النسخة إلى الخادم بنجاح. الأحداث المؤكدة: " + sent + "، الموجودة مسبقًا دون تكرار: " + skipped + ".");
    }
}
