using CashierGold.Core;
using Microsoft.EntityFrameworkCore;
using System.Text.Json;

namespace CashierGold.Infrastructure;
public class InventoryService
{
 // تنبيه مهم (من مراجعة فنية خارجية لاحقة، تأكدت صحتها): هذه المجموعة كانت فاضية عمدًا لفترة.
 // كانت قديمًا تحتوي على {"Sale","Return","Purchase","PurchaseEdit"} عشان ميزة "الكاشير المتعدد"
 // (EnableMultiCashier) تبث تحديث مخزون خفيف (StockDelta) لباقي أجهزة نفس الفرع فور أي حركة من
 // هذه الأنواع على هذا الجهاز — كانت وقتها الطريقة الوحيدة لمشاركة المخزون بين أكتر من جهاز.
 // لكن دلوقتي كل الأربعة أنواع دي بقى ليها مزامنة أصلية كاملة بين أجهزة نفس الفرع (حدث Sale/Return/
 // Purchase/PurchaseEdit نفسه بيوصل لباقي الأجهزة عبر نفس آلية المزامنة، بغض النظر عن تفعيل
 // الكاشير المتعدد من عدمه). فلو رجّعنا الأربعة دي للقائمة، كل حركة كانت هتتطبق مرتين على أي
 // جهاز مستقبل عنده "الكاشير المتعدد" مفعّل كمان: مرة عبر حدث Sale/Return/Purchase/PurchaseEdit
 // نفسه (RemoteSale/RemoteReturn/...)، ومرة تانية عبر StockDelta (RemoteStockDelta) — تخصيم/إضافة
 // مضاعفة بالظبط لنفس الكمية، وهو عيب حرج ظهر بالمراجعة الخارجية وتأكدنا منه هنا بقراءة الكود.
 //
 // "TransferOut"/"TransferIn" كانت اتضافت هنا في مراجعة سابقة (ثالثة) بافتراض إن التحويل بين
 // مخزنين (Transfer) معندوش أي حدث مزامنة أصلي خاص بيه - لكن في نفس التعديل ده بالظبط، اتضاف
 // كمان في TransfersPage.xaml.cs دفع صريح لحدث "Transfer" الأصلي (EntityType="Transfer") لكل
 // تحويل بين فرعين مختلفين (موجود من الأول) ولكل تحويل داخل نفس الفرع (مُضاف وقتها). فبقى في
 // الحقيقة مصدرين للمزامنة بيوصفوا نفس حركة المخزون بالظبط: حدث "StockDelta" (من هنا عبر
 // LocalOriginTypes، بس لو EnableMultiCashier مفعّل) + حدث "Transfer" الأصلي (دايمًا، بغض النظر
 // عن EnableMultiCashier). مراجعة خارجية رابعة (موحَّدة) اكتشفت واتأكدنا من صحتها بقراءة الكود
 // والسيرفر: أي جهاز تاني بنفس الفرع (مش الجهاز اللي عمل التحويل) هيستقبل الاتنين معًا عند أي
 // مزامنة (السيرفر بيستبعد فقط أحداث نفس الجهاز اللي أنشأها، مش أحداث الأجهزة التانية)، فتتطبّق
 // نفس حركة التحويل مرتين بالظبط على رصيده - تمامًا نفس العيب اللي كان موجود قديمًا مع
 // Sale/Return/Purchase/PurchaseEdit واتصلّح بإفراغ هذه القائمة منهم. الحل: نفس المبدأ - حدث
 // "Transfer" الأصلي (في TransfersPage.xaml.cs) كافي لوحده لتوصيل كل أنواع التحويل (نفس الفرع
 // وعابر الفروع) لباقي أجهزة الفرع المعني، فـ TransferOut/TransferIn اتشالوا من هذه القائمة
 // تاني؛ تفضل القائمة فاضية عمدًا (نفس حالتها الأصلية) إلا لو احتجنا مستقبلًا نوع حركة جديد
 // معندوش مزامنة أصلية خاصة بيه.
 static readonly HashSet<string> LocalOriginTypes = new(StringComparer.Ordinal){};
 public void ApplyMovement(AppDbContext db,int warehouseId,int productId,decimal qty,string type,string reference,int userId,string? fromLabel=null,string? toLabel=null)
 {
  var b=db.StockBalances.SingleOrDefault(x=>x.WarehouseId==warehouseId&&x.ProductId==productId); if(b==null){b=new StockBalance{WarehouseId=warehouseId,ProductId=productId,Quantity=0};db.StockBalances.Add(b);} b.Quantity+=qty;
  db.StockMovements.Add(new StockMovement{WarehouseId=warehouseId,ProductId=productId,Quantity=qty,Type=type,Reference=reference,UserId=userId,FromLabel=fromLabel,ToLabel=toLabel});
  if(LocalOriginTypes.Contains(type))
  {
   try
   {
    var settings=AppSettingsStore.Load();
    if(settings.EnableMultiCashier)
    {
     var wh=db.Warehouses.Find(warehouseId); var p=db.Products.Find(productId);
     if(wh!=null && p!=null)
      db.SyncQueue.Add(new SyncQueue{EntityType="StockDelta",EntityId=0,Operation="Create",Payload=System.Text.Json.JsonSerializer.Serialize(new{Barcode=p.Barcode,WarehouseName=wh.Name,Quantity=qty})});
    }
   }
   catch { /* لا نعطّل عملية البيع/الشراء بسبب فشل في تجهيز المزامنة */ }
  }
 }
 public void Transfer(AppDbContext db,int from,int to,int productId,decimal qty,int userId){
  if(qty<=0)throw new Exception("الكمية يجب أن تكون أكبر من صفر");
  var wFrom=db.Warehouses.FirstOrDefault(x=>x.Id==from&&x.IsActive)??throw new Exception("المخزن المحوَّل منه غير موجود أو غير نشط");
  var wTo=db.Warehouses.FirstOrDefault(x=>x.Id==to&&x.IsActive)??throw new Exception("المخزن المحوَّل إليه غير موجود أو غير نشط");
  if(from==to)throw new Exception("اختر مخزنين مختلفين");
  if(Session.CurrentUser is { } current && !Session.IsOwner &&
     (wFrom.BranchId!=current.BranchId || wTo.BranchId!=current.BranchId))
   throw new UnauthorizedAccessException("التحويل مسموح داخل فرع المستخدم فقط؛ التحويل بين الفروع لصاحب الشركة أو مدير النظام.");
  var b=db.StockBalances.SingleOrDefault(x=>x.WarehouseId==from&&x.ProductId==productId);if(b==null||b.Quantity<qty)throw new Exception("الرصيد غير كافٍ");
  var reference=$"TRF-{DateTime.Now:yyyyMMddHHmmssfff}";
  ApplyMovement(db,from,productId,-qty,"TransferOut",reference,userId,wFrom.Name,wTo.Name);
  ApplyMovement(db,to,productId,qty,"TransferIn",reference,userId,wFrom.Name,wTo.Name);
 }
}
public class SaleService
{
    public Sale CreateSale(
        AppDbContext db,
        int branch,
        int warehouse,
        int user,
        IEnumerable<(int productId, decimal qty)> lines,
        string payment,
        decimal discount = 0)
    {
        var items = lines
            .GroupBy(x => x.productId)
            .Select(group => (productId: group.Key, qty: group.Sum(x => x.qty)))
            .ToList();

        if (items.Count == 0) throw new Exception("الفاتورة فارغة");
        if (items.Any(x => x.qty <= 0)) throw new Exception("الكمية يجب أن تكون أكبر من صفر");
        if (discount < 0) throw new Exception("الخصم لا يمكن أن يكون سالبًا");
        if (payment != "Cash" && payment != "Card") throw new Exception("طريقة الدفع غير صحيحة");

        _ = db.Warehouses.FirstOrDefault(x => x.Id == warehouse && x.IsActive && x.BranchId == branch)
            ?? throw new Exception("المخزن غير نشط أو لا يتبع الفرع المحدد");

        if (Session.CurrentUser is { } current && !Session.IsOwner &&
            (branch != current.BranchId || user != current.Id))
            throw new UnauthorizedAccessException("لا يمكن تسجيل بيع باسم مستخدم أو فرع آخر");

        // Start the transaction before reading stock so two concurrent checkouts cannot both
        // validate against the same old balance and oversell the same units.
        using var tx = db.Database.BeginTransaction();
        try
        {
            var productIds = items.Select(x => x.productId).ToList();
            var products = db.Products
                .Where(p => p.IsActive && productIds.Contains(p.Id))
                .ToDictionary(p => p.Id);

            if (products.Count != productIds.Count)
                throw new Exception("يوجد منتج غير موجود أو غير نشط");

            decimal subtotal = 0;
            foreach (var line in items)
            {
                var balance = db.StockBalances.SingleOrDefault(x =>
                    x.WarehouseId == warehouse && x.ProductId == line.productId);
                if (balance == null || balance.Quantity < line.qty)
                    throw new Exception($"الرصيد غير كافٍ للمنتج: {products[line.productId].Name}");

                subtotal += products[line.productId].SalePrice * line.qty;
            }

            if (discount > subtotal) throw new Exception("الخصم أكبر من إجمالي الفاتورة");

            var sale = new Sale
            {
                // مراجعة ثالثة (B2): الاعتماد على الوقت لحد المللي ثانية وحده عرضة لتصادم رقم الفاتورة
                // بين جهازين مختلفين ضغطوا دفع في نفس المللي ثانية بالظبط. إضافة لاحقة عشوائية قصيرة
                // تجعل التفرد شبه مضمون حتى مع هذا التزامن النادر، من غير تغيير شكل الرقم المعتاد.
                InvoiceNo = $"S-{DateTime.Now:yyyyMMddHHmmssfff}-{Random.Shared.Next(1000, 9999)}",
                BranchId = branch,
                WarehouseId = warehouse,
                UserId = user,
                Subtotal = subtotal,
                Discount = discount,
                Total = subtotal - discount,
                PaymentMethod = payment
            };
            db.Sales.Add(sale);
            db.SaveChanges();

            var inventory = new InventoryService();
            foreach (var line in items)
            {
                var product = products[line.productId];
                var lineTotal = product.SalePrice * line.qty;
                db.SaleItems.Add(new SaleItem
                {
                    SaleId = sale.Id,
                    ProductId = line.productId,
                    Quantity = line.qty,
                    UnitPrice = product.SalePrice,
                    Total = lineTotal
                });
                inventory.ApplyMovement(db, warehouse, line.productId, -line.qty, "Sale", sale.InvoiceNo, user);
            }
            db.SaveChanges();

            var payload = new
            {
                Sale = sale,
                BranchCode = db.Branches.FirstOrDefault(x => x.Id == branch)?.Code ?? "MAIN",
                WarehouseName = db.Warehouses.FirstOrDefault(x => x.Id == warehouse)?.Name ?? "",
                Items = items.Select(line =>
                {
                    var product = products[line.productId];
                    return new
                    {
                        Barcode = product.Barcode,
                        Quantity = line.qty,
                        UnitPrice = product.SalePrice,
                        Discount = 0m,
                        Total = product.SalePrice * line.qty
                    };
                }).ToList()
            };

            db.SyncQueue.Add(new SyncQueue
            {
                EntityType = "Sale",
                EntityId = sale.Id,
                Operation = "Create",
                Payload = JsonSerializer.Serialize(payload)
            });
            db.SaveChanges();

            tx.Commit();
            return sale;
        }
        catch
        {
            tx.Rollback();
            throw;
        }
    }
}

public static class ShiftService
{
    public static Shift? OpenShift(AppDbContext db, int branchId, int userId) =>
        db.Shifts.FirstOrDefault(x => x.BranchId == branchId && x.UserId == userId && x.Status == "Open");

    public static Shift Start(AppDbContext db, int branchId, int userId)
    {
        if (Session.CurrentUser is { } current && !Session.IsOwner &&
            (branchId != current.BranchId || userId != current.Id))
            throw new UnauthorizedAccessException("لا يمكن بدء شفت لفرع أو مستخدم آخر");

        using var transaction = db.Database.BeginTransaction();
        var existing = OpenShift(db, branchId, userId);
        if (existing != null) return existing;

        var shift = new Shift { BranchId = branchId, UserId = userId, StartedAt = DateTime.Now, Status = "Open" };
        db.Shifts.Add(shift);
        db.SaveChanges();

        var code = db.Branches.FirstOrDefault(x => x.Id == branchId)?.Code ?? "MAIN";
        var userRecord = db.Users.AsNoTracking().FirstOrDefault(x => x.Id == userId);
        var userName = userRecord?.UserName ?? Session.CurrentUser?.UserName ?? "";
        var displayName = string.IsNullOrWhiteSpace(userRecord?.DisplayName) ? userName : userRecord!.DisplayName;
        db.SyncQueue.Add(new SyncQueue
        {
            EntityType = "Shift",
            EntityId = shift.Id,
            Operation = "Upsert",
            Payload = JsonSerializer.Serialize(new { Shift = shift, BranchCode = code, UserName = userName, DisplayName = displayName })
        });
        db.SaveChanges();
        transaction.Commit();

        AutomaticLocalBackup.TryCreateForShiftOpen();
        return shift;
    }

    public static Shift Close(AppDbContext db, Shift shift)
    {
        if (Session.CurrentUser is { } current && !Session.IsOwner &&
            (shift.BranchId != current.BranchId || shift.UserId != current.Id))
            throw new UnauthorizedAccessException("لا يمكن إغلاق شفت لفرع أو مستخدم آخر");
        using var transaction = db.Database.BeginTransaction();
        var latestShift = db.Shifts.AsNoTracking().FirstOrDefault(x => x.Id == shift.Id);
        if (latestShift == null || latestShift.Status != "Open")
            throw new InvalidOperationException("الشفت مغلق بالفعل أو لم يعد موجودًا");
        var now = DateTime.Now;
        var sales = db.Sales.Where(x =>
            x.UserId == shift.UserId && x.BranchId == shift.BranchId && !x.IsReturn &&
            x.CreatedAt >= shift.StartedAt && x.CreatedAt <= now);
        // Returns are deducted from the shift in which the return was performed.
        var returns = db.Sales.Where(x =>
            x.UserId == shift.UserId && x.BranchId == shift.BranchId && x.IsReturn &&
            x.OriginalSaleId != null && x.CreatedAt >= shift.StartedAt && x.CreatedAt <= now);

        shift.CashSales =
            sales.Where(x => x.PaymentMethod == "Cash").Select(x => x.Total).ToList().Sum() -
            returns.Where(x => x.PaymentMethod == "Cash").Select(x => x.Total).ToList().Sum();
        shift.CardSales =
            sales.Where(x => x.PaymentMethod == "Card").Select(x => x.Total).ToList().Sum() -
            returns.Where(x => x.PaymentMethod == "Card").Select(x => x.Total).ToList().Sum();

        shift.TraderPayments = db.Expenses.Where(x =>
            x.UserId == shift.UserId && x.BranchId == shift.BranchId &&
            x.Description.StartsWith("دفع فاتورة لتاجر:") && x.CreatedAt >= shift.StartedAt && x.CreatedAt <= now)
            .Select(x => x.Amount).ToList().Sum();
        shift.ShopPurchases = db.Expenses.Where(x =>
            x.UserId == shift.UserId && x.BranchId == shift.BranchId &&
            x.Description.StartsWith("شراء منتج للمحل:") && x.CreatedAt >= shift.StartedAt && x.CreatedAt <= now)
            .Select(x => x.Amount).ToList().Sum();

        // Ordinary expenses remain stored separately; the shift report's defined total is
        // calculated from TraderPayments + ShopPurchases in the report layer.
        shift.GeneralExpenses = db.Expenses.Where(x =>
            x.UserId == shift.UserId && x.BranchId == shift.BranchId &&
            !x.Description.StartsWith("شراء منتج للمحل:") &&
            !x.Description.StartsWith("دفع فاتورة لتاجر:") &&
            x.CreatedAt >= shift.StartedAt && x.CreatedAt <= now)
            .Select(x => x.Amount).ToList().Sum();

        shift.ClosedAt = now;
        shift.Status = "Closed";
        db.SaveChanges();

        var branchCode = db.Branches.FirstOrDefault(x => x.Id == shift.BranchId)?.Code ?? "MAIN";
        var userRecord = db.Users.AsNoTracking().FirstOrDefault(x => x.Id == shift.UserId);
        var userName = userRecord?.UserName ?? Session.CurrentUser?.UserName ?? "";
        var displayName = string.IsNullOrWhiteSpace(userRecord?.DisplayName) ? userName : userRecord!.DisplayName;
        db.SyncQueue.Add(new SyncQueue
        {
            EntityType = "Shift",
            EntityId = shift.Id,
            Operation = "Upsert",
            Payload = JsonSerializer.Serialize(new { Shift = shift, BranchCode = branchCode, UserName = userName, DisplayName = displayName })
        });
        db.SaveChanges();
        transaction.Commit();

        AutomaticLocalBackup.TryCreateForShiftClose();
        return shift;
    }
}

/// <summary>مرتجع جزئي أو كلي على أصناف فاتورة بيع قائمة.</summary>
public class ReturnService
{
    /// <param name="lines">قائمة (معرّف سطر الفاتورة، الكمية المطلوب إرجاعها). يجب ألا تتجاوز الكمية المتاحة (المباعة ناقص المرتجع سابقًا).</param>
    public Sale CreateReturn(AppDbContext db, long originalSaleId, IEnumerable<(long saleItemId, decimal qty)> lines, int userId)
    {
        var requested = lines.Where(l => l.qty > 0).ToList();
        if (requested.Count == 0) throw new Exception("حدد كمية مرتجع على الأقل");

        var original = db.Sales.FirstOrDefault(x => x.Id == originalSaleId)
            ?? throw new Exception("الفاتورة الأصلية غير موجودة");
        if (original.IsReturn) throw new Exception("لا يمكن إرجاع فاتورة مرتجع");
        if (Session.CurrentUser is { } current && !Session.IsOwner &&
            (original.BranchId != current.BranchId || userId != current.Id))
            throw new UnauthorizedAccessException("لا يمكن تنفيذ مرتجع لفاتورة من فرع أو مستخدم آخر");
        if (!Session.IsOwner && ShiftService.OpenShift(db, original.BranchId, userId) == null)
            throw new Exception("ابدأ شفت جديد قبل تسجيل المرتجع");

        var items = db.SaleItems.Where(x => x.SaleId == originalSaleId)
            .ToDictionary(x => x.Id);

        using var tx = db.Database.BeginTransaction();
        try
        {
            decimal total = 0;
            var previousRefundedTotal = db.Sales.AsNoTracking()
                .Where(x => x.IsReturn && x.OriginalSaleId == originalSaleId)
                .Select(x => x.Total).ToList().Sum();
            var remainingRefundAmount = Math.Max(0m, original.Total - previousRefundedTotal);
            var returnPayloadItems = new List<object>();
            var refundRatio = original.Subtotal > 0m
                ? Math.Clamp(original.Total / original.Subtotal, 0m, 1m)
                : 1m;
            var ret = new Sale
            {
                // نفس ملاحظة B2 أعلاه (تصادم رقم الفاتورة بين جهازين في نفس المللي ثانية).
                InvoiceNo = $"R-{DateTime.Now:yyyyMMddHHmmssfff}-{Random.Shared.Next(1000, 9999)}",
                BranchId = original.BranchId,
                WarehouseId = original.WarehouseId,
                UserId = userId,
                PaymentMethod = original.PaymentMethod,
                CreatedAt = DateTime.Now,
                IsReturn = true,
                OriginalSaleId = original.Id
            };
            db.Sales.Add(ret);
            db.SaveChanges();

            var inv = new InventoryService();
            foreach (var (saleItemId, qty) in requested)
            {
                if (!items.TryGetValue(saleItemId, out var line) || line.SaleId != originalSaleId)
                    throw new Exception("سطر فاتورة غير صحيح");
                var remaining = line.Quantity - line.ReturnedQuantity;
                if (qty > remaining) throw new Exception($"الكمية المطلوب إرجاعها أكبر من المتاح (المتاح: {remaining})");

                // Refund the same proportional invoice discount that was applied to the original sale.
                // Cumulative rounding prevents several partial returns from refunding more than the line's net value.
                var beforeRefund = decimal.Round(line.Total * line.ReturnedQuantity / line.Quantity * refundRatio, 2, MidpointRounding.AwayFromZero);
                var afterRefund = decimal.Round(line.Total * (line.ReturnedQuantity + qty) / line.Quantity * refundRatio, 2, MidpointRounding.AwayFromZero);
                var proposedLineTotal = Math.Max(0m, afterRefund - beforeRefund);
                var lineTotal = Math.Min(proposedLineTotal, remainingRefundAmount);
                remainingRefundAmount = Math.Max(0m, remainingRefundAmount - lineTotal);
                total += lineTotal;
                line.ReturnedQuantity += qty;

                var refundUnitPrice = qty > 0 ? lineTotal / qty : 0m;
                db.SaleItems.Add(new SaleItem
                {
                    SaleId = ret.Id, ProductId = line.ProductId, Quantity = qty,
                    UnitPrice = refundUnitPrice, Discount = 0m, Total = lineTotal
                });
                var product = db.Products.FirstOrDefault(p => p.Id == line.ProductId);
                returnPayloadItems.Add(new
                {
                    Barcode = product?.Barcode ?? "",
                    Name = product?.Name ?? "",
                    Quantity = qty,
                    UnitPrice = refundUnitPrice,
                    Discount = 0m,
                    Total = lineTotal
                });
                inv.ApplyMovement(db, original.WarehouseId, line.ProductId, qty, "Return", original.InvoiceNo, userId);
            }

            ret.Subtotal = total; ret.Total = total;

            var retUser = db.Users.AsNoTracking().FirstOrDefault(u => u.Id == userId);
            var retUserName = retUser?.UserName ?? Session.CurrentUser?.UserName ?? "";
            var retDisplayName = string.IsNullOrWhiteSpace(retUser?.DisplayName) ? retUserName : retUser!.DisplayName;
            var payload = new
            {
                Sale = ret,
                UserName = retUserName,
                DisplayName = retDisplayName,
                CashierName = retDisplayName,
                OriginalInvoiceNo = original.InvoiceNo,
                BranchCode = db.Branches.FirstOrDefault(x => x.Id == original.BranchId)?.Code ?? "MAIN",
                WarehouseName = db.Warehouses.FirstOrDefault(x => x.Id == original.WarehouseId)?.Name ?? "",
                Items = returnPayloadItems
            };
            db.SyncQueue.Add(new SyncQueue { EntityType = "Return", EntityId = ret.Id, Operation = "Create", Payload = System.Text.Json.JsonSerializer.Serialize(payload) });

            db.SaveChanges();
            tx.Commit();
            return ret;
        }
        catch { tx.Rollback(); throw; }
    }
}
