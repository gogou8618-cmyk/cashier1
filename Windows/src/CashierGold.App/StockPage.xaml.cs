using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using CashierGold.Core;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.App;

public partial class StockPage : Page
{
    public StockPage() : this(false) { }

    public StockPage(bool initialLowStockOnly)
    {
        InitializeComponent();
        if (initialLowStockOnly) LowStockOnlyToggle.IsChecked = true;
        Load();
    }

    static string T2(string ar, string en) => LanguageManager.IsArabic ? ar : en;

    void Load()
    {
        using var db = new AppDbContext();
        var bid = Session.CurrentUser?.BranchId ?? 1;
        var all = (from b in db.StockBalances.AsNoTracking()
                   join p in db.Products.AsNoTracking() on b.ProductId equals p.Id
                   join w in db.Warehouses.AsNoTracking() on b.WarehouseId equals w.Id
                   where w.BranchId == bid && p.IsActive
                   select new StockRow
                   {
                       ProductId = p.Id,
                       WarehouseId = w.Id,
                       Barcode = p.Barcode,
                       Sku = p.Sku,
                       Name = p.Name,
                       WarehouseName = w.Name,
                       Quantity = b.Quantity,
                       Threshold = p.MinStock > 0 ? p.MinStock : 3m,
                       SalePrice = p.SalePrice,
                       IsWeighed = p.IsWeighed
                   }).ToList();

        int alertCount = all.Count(x => x.IsLow);
        LowStockCountBadge.Text = alertCount.ToString();
        LowStockCountPill.Visibility = alertCount > 0 ? Visibility.Visible : Visibility.Collapsed;

        bool lowOnly = LowStockOnlyToggle.IsChecked == true;
        var term = SearchBox.Text?.Trim() ?? "";
        var filtered = all.Where(x =>
            (!lowOnly || x.IsLow) &&
            (string.IsNullOrWhiteSpace(term) ||
             x.Name.Contains(term, StringComparison.OrdinalIgnoreCase) ||
             x.Barcode.Contains(term, StringComparison.OrdinalIgnoreCase) ||
             (!string.IsNullOrEmpty(x.Sku) && x.Sku.Contains(term, StringComparison.OrdinalIgnoreCase))));

        Grid.ItemsSource = (lowOnly ? filtered.OrderBy(x => x.Quantity) : filtered.OrderBy(x => x.Name)).ToList();
    }

    public void ApplyLanguage()
    {
        bool ar = LanguageManager.IsArabic;
        FlowDirection = LanguageManager.Direction;
        StockPageTitle.Text = ar ? "المخزن" : "Inventory";
        StockPageSubtitle.Text = ar ? "إدارة كميات المنتجات وتعديل بيانات المنتج." : "Manage product quantities and edit item details.";
        AddProductButton.Content = ar ? "إضافة منتج جديد" : "Add new product";
        StockReportButton.Content = ar ? "تقارير المخزن" : "Stock reports";
        LowStockOnlyLabel.Text = ar ? "الأصناف التي وصلت لحد التنبيه فقط" : "Low stock alert items only";
        SearchBox.Tag = ar ? "بحث في المخزن" : "Search inventory";
        SearchButton.Content = ar ? "بحث / تحديث" : "Search / Refresh";
        if (Grid.Columns.Count >= 8)
        {
            Grid.Columns[0].Header = ar ? "الباركود" : "Barcode";
            Grid.Columns[1].Header = "SKU";
            Grid.Columns[2].Header = ar ? "المنتج" : "Product";
            Grid.Columns[3].Header = ar ? "المخزن" : "Warehouse";
            Grid.Columns[4].Header = ar ? "الرصيد" : "Stock";
            Grid.Columns[5].Header = ar ? "سعر البيع" : "Sale price";
            Grid.Columns[6].Header = ar ? "حركة الصنف" : "Movements";
            Grid.Columns[7].Header = ar ? "تعديل" : "Edit";
        }
        PlaceholderService.RefreshAll(this);
        Load();
    }

    void Search_Click(object s, RoutedEventArgs e) => Load();
    void Search_Changed(object s, TextChangedEventArgs e) => Load();
    void SearchBox_KeyDown(object s, KeyEventArgs e) { if (e.Key == Key.Enter) Load(); }
    void LowStockOnly_Changed(object s, RoutedEventArgs e) => Load();
    void StockReport_Click(object s, RoutedEventArgs e) => StockReportDialog.Show(Window.GetWindow(this));

    void AddProduct_Click(object s, RoutedEventArgs e)
    {
        var d = new ProductEditor();
        if (d.ShowDialog() != true) return;
        try
        {
            using var db = new AppDbContext();
            using var transaction = db.Database.BeginTransaction();
            var product = d.Product;
            var bid = Session.CurrentUser?.BranchId ?? 1;
            var wh = db.Warehouses.FirstOrDefault(x => x.BranchId == bid && x.IsActive);
            if (wh == null)
            {
                LanguageManager.Box(LanguageManager.T("لا يوجد مخزن نشط تابع لهذا الفرع. أنشئ مخزنًا للفرع أولاً."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            if (db.Products.Any(x => x.Barcode == product.Barcode))
            {
                LanguageManager.Box(LanguageManager.T("هذا الباركود مستخدم بالفعل."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            var category = db.Categories.OrderBy(x => x.Id).FirstOrDefault() ?? new Category { Name = "عام", IsActive = true };
            if (category.Id == 0) db.Categories.Add(category);
            var unit = db.Units.OrderBy(x => x.Id).FirstOrDefault() ?? new Unit { Name = "قطعة", Symbol = "قطعة", IsActive = true };
            if (unit.Id == 0) db.Units.Add(unit);
            db.SaveChanges();
            product.CategoryId = category.Id;
            product.UnitId = unit.Id;
            db.Products.Add(product);
            db.SaveChanges();
            if (!string.Equals(Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE"), "BR002", StringComparison.OrdinalIgnoreCase))
            {
                db.SyncQueue.Add(new SyncQueue { EntityType = "Product", EntityId = product.Id, Operation = "Upsert", Payload = SyncPayload.Product(product) });
                db.SaveChanges();
            }
            if (!db.StockBalances.Any(x => x.WarehouseId == wh.Id && x.ProductId == product.Id))
            {
                db.StockBalances.Add(new StockBalance { WarehouseId = wh.Id, ProductId = product.Id, Quantity = 0 });
                db.SaveChanges();
            }
            transaction.Commit();
            Load();
            LanguageManager.Box(LanguageManager.T("تمت إضافة المنتج بنجاح."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
        }
        catch (Exception ex)
        {
            LanguageManager.Box(LanguageManager.T("تعذر حفظ المنتج.\n\n") + (ex.InnerException?.Message ?? ex.Message), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    void Edit_Click(object s, RoutedEventArgs e)
    {
        if ((s as Button)?.Tag is not StockRow row) return;
        using var db = new AppDbContext();
        var p = db.Products.Find(row.ProductId);
        if (p == null) return;
        var originalSalePrice = p.SalePrice;
        var originalMinStock = p.MinStock;
        var originalName = p.Name;
        var originalSku = p.Sku;
        var originalActive = p.IsActive;
        var originalWeighed = p.IsWeighed;
        var d = new ProductEditor(p);
        if (d.ShowDialog() == true)
        {
            using var transaction = db.Database.BeginTransaction();
            try
            {
                db.SaveChanges();
                bool isBranch002 = string.Equals(Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE"), "BR002", StringComparison.OrdinalIgnoreCase);
                if (!isBranch002 && (p.SalePrice != originalSalePrice || p.MinStock != originalMinStock || p.IsWeighed != originalWeighed || p.Name != originalName || p.Sku != originalSku || p.IsActive != originalActive))
                {
                    db.SyncQueue.Add(new SyncQueue { EntityType = "Product", EntityId = p.Id, Operation = "Upsert", Payload = SyncPayload.Product(p) });
                    db.SaveChanges();
                }
                transaction.Commit();
                Load();
            }
            catch (Exception ex)
            {
                transaction.Rollback();
                LanguageManager.Box(LanguageManager.T("تعذر حفظ تعديل المنتج. لم يتم اعتماد أي تغيير.\n\n") + (ex.InnerException?.Message ?? ex.Message), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error);
            }
        }
    }

    void Movements_Click(object s, RoutedEventArgs e)
    {
        if ((s as Button)?.Tag is not StockRow row) return;
        ShowMovementsDialog(row);
    }

    void ShowMovementsDialog(StockRow row)
    {
        List<MovementView> moves;
        using (var db = new AppDbContext())
        {
            var bid = Session.CurrentUser?.BranchId ?? 1;
            var whIds = db.Warehouses.AsNoTracking().Where(w => w.BranchId == bid).Select(w => w.Id).ToList();
            moves = db.StockMovements.AsNoTracking()
                .Where(m => m.ProductId == row.ProductId && whIds.Contains(m.WarehouseId))
                .OrderByDescending(m => m.CreatedAt)
                .Take(120)
                .ToList()
                .Select(m => new MovementView
                {
                    DateText = Fmt.DateTime12(m.CreatedAt),
                    TypeText = MovementTypeLabel(m.Type),
                    QtyText = (m.Quantity >= 0 ? "+" : "") + Fmt.Qty(m.Quantity, row.IsWeighed),
                    Reference = string.IsNullOrWhiteSpace(m.Reference) ? "—" : m.Reference,
                    RouteText = !string.IsNullOrWhiteSpace(m.FromLabel) || !string.IsNullOrWhiteSpace(m.ToLabel)
                        ? $"{m.FromLabel ?? "—"} → {m.ToLabel ?? "—"}" : "—"
                }).ToList();
        }

        var body = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        var head = new StackPanel();
        head.Children.Add(new TextBlock { Text = row.Name, FontSize = 18, FontWeight = FontWeights.Bold });
        var headInfo = new TextBlock
        {
            Text = $"{T2("الباركود", "Barcode")}: {row.Barcode}" + (string.IsNullOrWhiteSpace(row.Sku) ? "" : $"   •   SKU: {row.Sku}") + $"   •   {T2("الرصيد الحالي", "Current stock")}: {row.QtyText}",
            Margin = new Thickness(0, 4, 0, 0)
        };
        headInfo.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        head.Children.Add(headInfo);
        body.Children.Add(UiKit.Card(head, 12, 0));

        if (moves.Count == 0)
        {
            var emptyTb = new TextBlock
            {
                Text = T2("لا توجد حركات مسجلة لهذا الصنف.", "No movements recorded for this item."),
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 14, 0, 14)
            };
            emptyTb.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
            body.Children.Add(UiKit.Card(emptyTb, 14, 8));
        }
        else
        {
            var dg = new DataGrid
            {
                AutoGenerateColumns = false, CanUserAddRows = false, CanUserDeleteRows = false, IsReadOnly = true,
                HeadersVisibility = DataGridHeadersVisibility.Column, Background = Brushes.Transparent,
                BorderThickness = new Thickness(0), ItemsSource = moves, MaxHeight = 360
            };
            dg.Columns.Add(new DataGridTextColumn { Header = T2("التاريخ والوقت", "Date & Time"), Binding = new System.Windows.Data.Binding("DateText"), Width = 175 });
            dg.Columns.Add(new DataGridTextColumn { Header = T2("النوع", "Type"), Binding = new System.Windows.Data.Binding("TypeText"), Width = 120 });
            dg.Columns.Add(new DataGridTextColumn { Header = T2("الكمية", "Quantity"), Binding = new System.Windows.Data.Binding("QtyText"), Width = 100 });
            dg.Columns.Add(new DataGridTextColumn { Header = T2("المرجع", "Reference"), Binding = new System.Windows.Data.Binding("Reference"), Width = 140 });
            dg.Columns.Add(new DataGridTextColumn { Header = T2("من / إلى", "From / To"), Binding = new System.Windows.Data.Binding("RouteText"), Width = new DataGridLength(1, DataGridLengthUnitType.Star) });
            body.Children.Add(UiKit.Card(dg, 4, 8));
        }

        Window? win = null;
        var closeBtn = new Button
        {
            Content = T2("إغلاق", "Close"),
            Style = (Style)Application.Current.FindResource("ActionButtonStyle"),
            MinWidth = 110,
            Height = 40,
            HorizontalAlignment = HorizontalAlignment.Left
        };
        closeBtn.Click += (_, _) => win!.DialogResult = false;
        body.Children.Add(closeBtn);

        win = UiKit.Shell(T2("حركة الصنف", "Item movements"), "clock", 760, 100, body, Window.GetWindow(this), resizable: true);
        win.SizeToContent = SizeToContent.Height;
        win.ShowDialog();
    }

    static string MovementTypeLabel(string t) => t switch
    {
        "Sale" => T2("بيع", "Sale"),
        "Return" => T2("مرتجع", "Return"),
        "Purchase" => T2("مشتريات", "Purchase"),
        "PurchaseEdit" => T2("تعديل مشتريات", "Purchase edit"),
        "TransferOut" => T2("تحويل صادر", "Transfer out"),
        "TransferIn" => T2("تحويل وارد", "Transfer in"),
        "Adjustment" => T2("جرد / تسوية", "Adjustment"),
        _ => string.IsNullOrWhiteSpace(t) ? "—" : t
    };

    public sealed class MovementView
    {
        public string DateText { get; set; } = "";
        public string TypeText { get; set; } = "";
        public string QtyText { get; set; } = "";
        public string Reference { get; set; } = "";
        public string RouteText { get; set; } = "";
    }

    public class StockRow
    {
        public int ProductId { get; set; }
        public int WarehouseId { get; set; }
        public string Barcode { get; set; } = "";
        public string Sku { get; set; } = "";
        public string Name { get; set; } = "";
        public string WarehouseName { get; set; } = "";
        public decimal Quantity { get; set; }
        public decimal Threshold { get; set; } = 3m;
        public decimal SalePrice { get; set; }
        public bool IsWeighed { get; set; }
        public bool IsLow => Quantity <= Threshold;
        public string QtyText => Fmt.Qty(Quantity, IsWeighed);
        public string QtyDisplayText => IsLow ? $"{QtyText}  (≤ {Fmt.Qty(Threshold)})" : QtyText;
        public Brush QtyBrush => UiKit.Res(IsLow ? "DangerBrush" : "SuccessBrush");
    }
}
