using System.Windows;
using System.Windows.Controls;
using CashierGold.Core;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.App;

public class TransferRow
{
    public string DateText { get; set; } = "";
    public string ProductName { get; set; } = "";
    public string QtyText { get; set; } = "";
    public string From { get; set; } = "";
    public string To { get; set; } = "";
    public string StatusText { get; set; } = "";
}

public partial class TransfersPage : Page
{
    public TransfersPage()
    {
        InitializeComponent();
        Load();
    }

    void Load()
    {
        using var db = new AppDbContext();
        var branchId = Session.CurrentUser?.BranchId ?? 1;
        var isOwner = Session.IsOwner;

        var warehouseQuery = db.Warehouses.AsNoTracking().Where(x => x.IsActive);
        if (!isOwner) warehouseQuery = warehouseQuery.Where(x => x.BranchId == branchId);
        var warehouses = warehouseQuery.OrderBy(x => x.Name).ToList();

        From.ItemsSource = warehouses;
        To.ItemsSource = warehouses;
        From.SelectedIndex = 0;
        To.SelectedIndex = warehouses.Count > 1 ? 1 : 0;

        var branchWarehouseIds = db.Warehouses.AsNoTracking()
            .Where(x => x.BranchId == branchId)
            .Select(x => x.Id)
            .ToList();
        var movementQuery = db.StockMovements
            .Where(x => x.Type.StartsWith("Transfer"))
            .AsNoTracking();
        if (!isOwner) movementQuery = movementQuery.Where(x => branchWarehouseIds.Contains(x.WarehouseId));

        var moves = movementQuery.ToList();
        var productNames = db.Products.AsNoTracking().ToDictionary(p => p.Id, p => p.Name);
        var rows = new List<(DateTime sort, TransferRow row)>();

        foreach (var group in moves.GroupBy(x => x.Reference))
        {
            var outRow = group.FirstOrDefault(x => x.Type == "TransferOut");
            var inRow = group.FirstOrDefault(x => x.Type == "TransferIn");
            var any = outRow ?? inRow;
            if (any == null) continue;

            var status = outRow != null && inRow != null
                ? LanguageManager.T("تم التحويل")
                : outRow != null
                    ? LanguageManager.T("بانتظار استلام الفرع الآخر")
                    : LanguageManager.T("مستلم من فرع آخر");

            rows.Add((any.CreatedAt, new TransferRow
            {
                DateText = Fmt.DateTime12(any.CreatedAt),
                ProductName = productNames.TryGetValue(any.ProductId, out var name) ? name : any.ProductId.ToString(),
                QtyText = Math.Abs(any.Quantity).ToString("#,##0.##"),
                From = any.FromLabel ?? "-",
                To = any.ToLabel ?? "-",
                StatusText = status
            }));
        }

        Grid.ItemsSource = rows.OrderByDescending(x => x.sort).Select(x => x.row).ToList();
    }

    void Transfer_Click(object sender, RoutedEventArgs e)
    {
        if (From.SelectedValue is not int fromId || To.SelectedValue is not int toId || fromId == toId)
        {
            LanguageManager.Box(LanguageManager.T("اختر مخزنين مختلفين."));
            return;
        }

        if (!decimal.TryParse(Qty.Text, out var quantity) || quantity <= 0)
        {
            LanguageManager.Box(LanguageManager.T("الكمية غير صحيحة."));
            return;
        }

        using var db = new AppDbContext();
        var branchId = Session.CurrentUser?.BranchId ?? 1;
        var isOwner = Session.IsOwner;

        // Re-check both warehouse permissions against the database; never trust the UI selection.
        var fromWarehouse = db.Warehouses.FirstOrDefault(x =>
            x.Id == fromId && x.IsActive && (isOwner || x.BranchId == branchId));
        var toWarehouse = db.Warehouses.FirstOrDefault(x =>
            x.Id == toId && x.IsActive && (isOwner || x.BranchId == branchId));

        if (fromWarehouse == null || toWarehouse == null)
        {
            LanguageManager.Box(LanguageManager.T("لا تملك صلاحية الوصول إلى أحد المخزنين المحددين."));
            return;
        }

        if (!isOwner && fromWarehouse.BranchId != toWarehouse.BranchId)
        {
            LanguageManager.Box(LanguageManager.T("التحويل بين الفروع متاح لصاحب الشركة أو مدير النظام فقط."));
            return;
        }

        var product = db.Products.FirstOrDefault(x => x.IsActive && x.Barcode == Barcode.Text.Trim());
        if (product == null)
        {
            LanguageManager.Box(LanguageManager.T("المنتج غير موجود أو غير نشط."));
            return;
        }

        try
        {
            var userId = Session.CurrentUser?.Id ?? 1;

            if (fromWarehouse.BranchId != toWarehouse.BranchId)
            {
                // Cross-branch transfers are owner-only and are delivered through branch sync.
                var balance = db.StockBalances.FirstOrDefault(x =>
                    x.WarehouseId == fromId && x.ProductId == product.Id)?.Quantity ?? 0m;
                if (balance < quantity)
                {
                    LanguageManager.Box(LanguageManager.T("الرصيد غير كافٍ في المخزن المحوَّل منه."));
                    return;
                }

                var fromBranch = db.Branches.First(x => x.Id == fromWarehouse.BranchId);
                var toBranch = db.Branches.First(x => x.Id == toWarehouse.BranchId);
                var reference = $"TRF-OUT-{DateTime.Now:yyyyMMddHHmmssfff}";

                new InventoryService().ApplyMovement(
                    db, fromId, product.Id, -quantity, "TransferOut", reference, userId,
                    $"{fromBranch.Name} - {fromWarehouse.Name}",
                    $"{toBranch.Name} - {toWarehouse.Name}");

                db.SyncQueue.Add(new SyncQueue
                {
                    EntityType = "Transfer",
                    EntityId = 0,
                    Operation = "Create",
                    Payload = System.Text.Json.JsonSerializer.Serialize(new
                    {
                        FromBranchCode = fromBranch.Code,
                        FromWarehouseName = fromWarehouse.Name,
                        ToBranchCode = toBranch.Code,
                        ToWarehouseName = toWarehouse.Name,
                        Barcode = product.Barcode,
                        Name = product.Name,
                        SalePrice = product.SalePrice,
                        Quantity = quantity,
                        Reference = reference
                    })
                });
                db.SaveChanges();
                Load();

                LanguageManager.Box(LanguageManager.IsArabic
                    ? $"تم خصم الكمية من مخزنك وإرسال التحويل إلى فرع «{toBranch.Name}». ستظهر في مخزنه عند مزامنته."
                    : $"Quantity deducted and the transfer was sent to branch «{toBranch.Name}». It will appear in its stock on its next sync.");
                return;
            }

            new InventoryService().Transfer(db, fromId, toId, product.Id, quantity, userId);
            // Same-branch transfer (both warehouses share fromWarehouse.BranchId here): unlike the
            // cross-branch path above, this never pushed its own "Transfer" sync event before, so
            // other devices/registers at this same branch never learned the stock moved and their
            // own local StockBalance copy went stale. Push the same event shape the cross-branch
            // path already uses (and that ApplyRemoteAsync's "Transfer" handler already parses),
            // just with FromBranchCode == ToBranchCode, so every other device at this branch
            // applies both the TransferOut and TransferIn sides and stays in sync.
            var sameBranchRow = db.Branches.First(x => x.Id == fromWarehouse.BranchId);
            db.SyncQueue.Add(new SyncQueue
            {
                EntityType = "Transfer",
                EntityId = 0,
                Operation = "Create",
                Payload = System.Text.Json.JsonSerializer.Serialize(new
                {
                    FromBranchCode = sameBranchRow.Code,
                    FromWarehouseName = fromWarehouse.Name,
                    ToBranchCode = sameBranchRow.Code,
                    ToWarehouseName = toWarehouse.Name,
                    Barcode = product.Barcode,
                    Name = product.Name,
                    SalePrice = product.SalePrice,
                    Quantity = quantity
                })
            });
            db.SaveChanges();
            Load();
            LanguageManager.Box(LanguageManager.T("تم التحويل بنجاح."));
        }
        catch (Exception ex)
        {
            LanguageManager.Box(ex.Message);
        }
    }
}
