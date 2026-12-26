using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using CashierGold.Core;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.App;

public partial class PurchasesPage
{
    public sealed class PurchRow
    {
        public long Id { get; set; } public string InvoiceNo { get; set; } = ""; public string Date { get; set; } = ""; public string User { get; set; } = "";
        public int Items { get; set; } public decimal Qty { get; set; }
        public ImageSource Icon => Icons.Get(Session.IsManager ? "edit" : "eye");
        public string ActionText => Session.IsManager ? (LanguageManager.IsArabic ? "عرض / تعديل" : "View / Edit") : (LanguageManager.IsArabic ? "عرض" : "View");
    }

    public sealed class PLine { public int ProductId { get; set; } public string Barcode { get; set; } = ""; public string Name { get; set; } = ""; public decimal Quantity { get; set; } public decimal Original { get; set; } }

    static string T2(string ar, string en) => LanguageManager.IsArabic ? ar : en;

    void LoadHistory()
    {
        try
        {
            using var db = new AppDbContext();
            var branch = Session.CurrentUser?.BranchId ?? 1;
            var list = db.Purchases.AsNoTracking().Where(x => x.BranchId == branch).OrderByDescending(x => x.CreatedAt).Take(100).ToList();
            var ids = list.Select(x => x.Id).ToList();
            var items = db.PurchaseItems.AsNoTracking().Where(x => ids.Contains(x.PurchaseId)).ToList();
            var users = db.Users.AsNoTracking().ToDictionary(x => x.Id, x => string.IsNullOrWhiteSpace(x.DisplayName) ? x.UserName : x.DisplayName);
            HistGrid.ItemsSource = list.Select(p => new PurchRow
            {
                Id = p.Id, InvoiceNo = p.InvoiceNo, Date = Fmt.DateTime12(p.CreatedAt),
                User = users.GetValueOrDefault(p.UserId, ""), Items = items.Count(i => i.PurchaseId == p.Id), Qty = items.Where(i => i.PurchaseId == p.Id).Sum(i => i.Quantity)
            }).ToList();
            HistTitle.Text = T2("سجل فواتير المشتريات", "Purchase invoices log");
            if (HistGrid.Columns.Count >= 5)
            {
                HistGrid.Columns[0].Header = T2("رقم الفاتورة", "Invoice no."); HistGrid.Columns[1].Header = T2("التاريخ", "Date");
                HistGrid.Columns[2].Header = T2("المستخدم", "User"); HistGrid.Columns[3].Header = T2("عدد الأصناف", "Items"); HistGrid.Columns[4].Header = T2("إجمالي الكمية", "Total qty");
            }
        }
        catch { }
    }

    void HistOpen_Click(object s, RoutedEventArgs e)
    {
        if ((s as Button)?.Tag is not PurchRow r) return;
        bool canEdit = Session.IsManager; // صاحب المحل أو المدير فقط
        List<PLine> lines;
        Purchase purchase;
        using (var db = new AppDbContext())
        {
            var branchId = Session.CurrentUser?.BranchId ?? 1;
            purchase = db.Purchases.AsNoTracking().FirstOrDefault(x => x.Id == r.Id && (Session.IsOwner || x.BranchId == branchId))!;
            if (purchase == null)
            {
                LanguageManager.Box(T2("لا تملك صلاحية الوصول إلى فاتورة هذا الفرع.", "You do not have access to this branch invoice."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            lines = (from i in db.PurchaseItems.AsNoTracking() where i.PurchaseId == r.Id join p in db.Products.AsNoTracking() on i.ProductId equals p.Id
                     select new PLine { ProductId = p.Id, Barcode = p.Barcode, Name = p.Name, Quantity = i.Quantity, Original = i.Quantity }).ToList();
        }
        var grid = new DataGrid { AutoGenerateColumns = false, CanUserAddRows = false, CanUserDeleteRows = false, IsReadOnly = !canEdit, HeadersVisibility = DataGridHeadersVisibility.Column, Background = Brushes.Transparent, BorderThickness = new Thickness(0), ItemsSource = lines, MaxHeight = 320 };
        grid.Columns.Add(new DataGridTextColumn { Header = T2("الباركود", "Barcode"), Binding = new System.Windows.Data.Binding("Barcode"), IsReadOnly = true, Width = 160 });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("المنتج", "Product"), Binding = new System.Windows.Data.Binding("Name"), IsReadOnly = true, Width = new DataGridLength(1, DataGridLengthUnitType.Star) });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("الكمية", "Quantity"), Binding = new System.Windows.Data.Binding("Quantity") { StringFormat = "0.###", Mode = System.Windows.Data.BindingMode.TwoWay, UpdateSourceTrigger = System.Windows.Data.UpdateSourceTrigger.LostFocus }, Width = 130 });

        var body = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        var dateTb = new TextBlock { Text = Fmt.DateTime12(purchase.CreatedAt), Margin = new Thickness(0, 4, 0, 0) };
        dateTb.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        body.Children.Add(UiKit.Card(new StackPanel { Children = {
            new TextBlock { Text = T2("فاتورة رقم: ", "Invoice: ") + purchase.InvoiceNo, FontWeight = FontWeights.Bold, FontSize = 16 },
            dateTb } }, 14, 0));
        body.Children.Add(UiKit.Card(grid, 4, 8));
        var note = new TextBlock { TextWrapping = TextWrapping.Wrap, Margin = new Thickness(2, 0, 2, 8) };
        note.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        note.Text = canEdit ? T2("يمكنك تعديل الكمية عند وجود خطأ (صاحب المحل والمدير فقط). سيتم تعديل رصيد المخزن بالفرق تلقائيًا. الكمية صفر = حذف الصنف من الفاتورة.", "You can fix a wrong quantity (owner/manager only). Stock is adjusted by the difference automatically. Quantity 0 removes the item.")
                            : T2("عرض فقط — تعديل الفواتير متاح لصاحب المحل والمدير.", "View only — editing invoices is for the owner and manager.");
        body.Children.Add(note);
        Window? win = null;
        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Left, FlowDirection = FlowDirection.LeftToRight };
        var closeB = new Button { Content = T2("إغلاق", "Close"), Style = (Style)FindResource("ActionButtonStyle"), MinWidth = 110, Height = 42 };
        closeB.Click += (_, _) => win!.DialogResult = false;
        btns.Children.Add(closeB);
        if (canEdit)
        {
            var save = new Button { Content = Icons.Label("check", T2("حفظ التعديل", "Save changes"), 20), Style = (Style)FindResource("GoldButtonStyle"), MinWidth = 160, Height = 42 };
            save.Click += (_, _) =>
            {
                grid.CommitEdit(DataGridEditingUnit.Row, true);
                if (SaveEdits(purchase, lines)) { win!.DialogResult = true; LoadHistory(); }
            };
            btns.Children.Add(save);
        }
        body.Children.Add(btns);
        win = UiKit.Shell(T2("فاتورة مشتريات", "Purchase invoice"), "purchases", 660, 100, body, Window.GetWindow(this));
        win.SizeToContent = SizeToContent.Height;
        win.ShowDialog();
    }

    bool SaveEdits(Purchase purchase, List<PLine> lines)
    {
        if (!Session.IsManager) { LanguageManager.Box(T2("ليس لديك صلاحية تعديل الفواتير.", "You do not have permission to edit invoices."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning); return false; }
        if (lines.Any(l => l.Quantity < 0)) { LanguageManager.Box(T2("الكمية لا يمكن أن تكون سالبة.", "Quantity cannot be negative."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning); return false; }
        var changed = lines.Where(l => l.Quantity != l.Original).ToList();
        if (changed.Count == 0) return true;
        try
        {
            using var db = new AppDbContext();
            var branchId = Session.CurrentUser?.BranchId ?? 1;
            var storedPurchase = db.Purchases.FirstOrDefault(x => x.Id == purchase.Id && (Session.IsOwner || x.BranchId == branchId));
            if (storedPurchase == null)
            {
                LanguageManager.Box(T2("لا تملك صلاحية تعديل فاتورة هذا الفرع.", "You do not have permission to edit this branch invoice."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
                return false;
            }
            purchase = storedPurchase;
            using var transaction = db.Database.BeginTransaction();
            var inv = new InventoryService();
            var uid = Session.CurrentUser?.Id ?? 1;
            foreach (var l in changed)
            {
                var delta = l.Quantity - l.Original;
                if (delta < 0)
                {
                    var bal = db.StockBalances.FirstOrDefault(x => x.WarehouseId == purchase.WarehouseId && x.ProductId == l.ProductId)?.Quantity ?? 0m;
                    if (bal < -delta)
                    {
                        LanguageManager.Box(T2($"لا يمكن تقليل الكمية للصنف «{l.Name}» لأن رصيد المخزن الحالي ({bal:0.###}) أقل من الفرق ({-delta:0.###}).", $"Cannot reduce «{l.Name}»: current stock ({bal:0.###}) is lower than the difference ({-delta:0.###})."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
                        return false;
                    }
                }
            }
            foreach (var l in changed)
            {
                var delta = l.Quantity - l.Original;
                var item = db.PurchaseItems.First(x => x.PurchaseId == purchase.Id && x.ProductId == l.ProductId);
                if (l.Quantity == 0) db.PurchaseItems.Remove(item); else { item.Quantity = l.Quantity; item.Total = item.Quantity * item.UnitPrice; }
                inv.ApplyMovement(db, purchase.WarehouseId, l.ProductId, delta, "PurchaseEdit", purchase.InvoiceNo, uid);
            }
            db.SaveChanges();
            var p = db.Purchases.First(x => x.Id == purchase.Id);
            p.Total = db.PurchaseItems.Where(x => x.PurchaseId == p.Id).ToList().Sum(x => x.Total);
            db.SaveChanges();

            var branchCode = db.Branches.FirstOrDefault(x => x.Id == p.BranchId)?.Code ?? "MAIN";
            var userRecord = db.Users.AsNoTracking().FirstOrDefault(x => x.Id == uid);
            var userName = userRecord?.UserName ?? Session.CurrentUser?.UserName ?? "";
            var displayName = string.IsNullOrWhiteSpace(userRecord?.DisplayName) ? userName : userRecord!.DisplayName;
            var updatedItems = (from item in db.PurchaseItems.AsNoTracking()
                                where item.PurchaseId == p.Id
                                join product in db.Products.AsNoTracking() on item.ProductId equals product.Id
                                select new
                                {
                                    Barcode = product.Barcode,
                                    Name = product.Name,
                                    Quantity = item.Quantity,
                                    UnitPrice = item.UnitPrice,
                                    Total = item.Total
                                }).ToList();
            var adjustments = changed.Select(line => new
            {
                Barcode = line.Barcode,
                Name = line.Name,
                Delta = line.Quantity - line.Original
            }).ToList();
            // نفس إضافة PurchasesPage.xaml.cs (فاتورة مشتريات جديدة): كان اسم المخزن غائبًا تمامًا
            // عن حمولة PurchaseEdit (فقط WarehouseId محلي لا معنى له عبر الأجهزة/الفروع)، فالسيرفر
            // ما كانش يقدر يربط تعديل الفاتورة برصيد المخزون المركزي (stock_ledger) لأي مخزن. إضافة
            // صرفة لحقل JSON، بلا أي تغيير في الواجهة أو السلوك المحلي.
            var warehouseName = db.Warehouses.AsNoTracking().FirstOrDefault(w => w.Id == purchase.WarehouseId)?.Name ?? "";

            db.SyncQueue.Add(new SyncQueue
            {
                EntityType = "PurchaseEdit",
                EntityId = p.Id,
                Operation = "Create",
                Payload = System.Text.Json.JsonSerializer.Serialize(new
                {
                    Purchase = p,
                    BranchCode = branchCode,
                    WarehouseName = warehouseName,
                    Items = updatedItems,
                    Adjustments = adjustments,
                    EditedAt = DateTime.Now,
                    UserName = userName,
                    DisplayName = displayName,
                    EmployeeName = displayName
                })
            });
            db.SaveChanges();
            transaction.Commit();
            LanguageManager.Box(T2("تم تعديل الفاتورة وتحديث رصيد المخزن.", "Invoice updated and stock adjusted."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
            return true;
        }
        catch (Exception ex) { LanguageManager.Box(ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error); return false; }
    }
}
