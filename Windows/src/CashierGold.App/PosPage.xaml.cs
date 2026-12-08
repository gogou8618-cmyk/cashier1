using System.Collections.ObjectModel;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media.Imaging;
using CashierGold.Core;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.App;

public partial class PosPage : Page
{
    ObservableCollection<CartLine> cart = PosOrders.Current.Cart;
    int previousWarehouseId;

    public PosPage()
    {
        InitializeComponent();
        CartGrid.ItemsSource = cart;
        AddedItemsGrid.ItemsSource = cart;
        Qty.Text = "";
        UpdateEmptyState();
        LoadWarehouses();
        LoadReceiptLogo();
        RefreshShiftStatus();
        HookKeys();
        PaidAmount.Text = PosOrders.Current.Paid;
        RebuildTabs();
        LoadHistory();
        if (cart.Count > 0) RefreshCartViews();
        Loaded += (_, _) => ApplyPosResponsiveLayout();
    }

    void PosPage_SizeChanged(object sender, SizeChangedEventArgs e) => ApplyPosResponsiveLayout();

    void ApplyPosResponsiveLayout()
    {
        double w = PosScroller.ActualWidth > 0 ? PosScroller.ActualWidth : ActualWidth;
        double h = PosScroller.ActualHeight > 0 ? PosScroller.ActualHeight : ActualHeight;
        if (w <= 0) return;

        bool stacked = w < 780;
        bool compactH = h > 0 && h < 620;
        bool shortMode = h > 0 && h < 445;

        PosSubtitle.Visibility = w < 720 || compactH ? Visibility.Collapsed : Visibility.Visible;
        PosHeaderCard.Padding = compactH ? new Thickness(10, 5, 10, 5) : new Thickness(12, 6, 12, 6);
        OrderTabsCard.Padding = compactH ? new Thickness(6, 3, 6, 3) : new Thickness(6, 4, 6, 4);
        WarehouseBox.Width = w < 960 ? 150 : 185;

        double payH = compactH ? 44 : 48;
        ClearButton.Height = payH;
        CardButton.Height = payH;
        CashButton.Height = payH;

        if (stacked)
        {
            ReceiptColumn.Width = new GridLength(0);
            StackedReceiptRow.Height = GridLength.Auto;
            Grid.SetRow(ItemsPanel, 2);
            Grid.SetColumn(ItemsPanel, 0);
            Grid.SetColumnSpan(ItemsPanel, 2);
            ItemsPanel.Margin = new Thickness(0, 0, 0, 8);
            ItemsPanel.Height = 230;

            Grid.SetRow(ReceiptPanel, 3);
            Grid.SetColumn(ReceiptPanel, 0);
            Grid.SetColumnSpan(ReceiptPanel, 2);
            ReceiptPanel.Height = double.NaN;
            PosRootGrid.Height = double.NaN;
        }
        else
        {
            double receiptW = Math.Clamp(w * 0.37, 305, 425);
            ReceiptColumn.Width = new GridLength(receiptW);
            StackedReceiptRow.Height = new GridLength(0);

            Grid.SetRow(ItemsPanel, 2);
            Grid.SetColumn(ItemsPanel, 0);
            Grid.SetColumnSpan(ItemsPanel, 1);
            ItemsPanel.Margin = new Thickness(0, 0, 8, 0);
            ItemsPanel.Height = double.NaN;

            Grid.SetRow(ReceiptPanel, 2);
            Grid.SetColumn(ReceiptPanel, 1);
            Grid.SetColumnSpan(ReceiptPanel, 1);
            ReceiptPanel.Height = double.NaN;

            double vh = PosScroller.ViewportHeight > 0 ? PosScroller.ViewportHeight : h;
            bool historyOpen = HistoryGrid.Visibility == Visibility.Visible;
            PosRootGrid.Height = (!shortMode && !historyOpen && vh >= 445) ? vh : double.NaN;
        }
    }

    public static string ViewText => LanguageManager.IsArabic ? "عرض" : "View";
    public static string PrintText => LanguageManager.IsArabic ? "طبع الفاتورة" : "Print invoice";
    static string TT(string ar, string en) => LanguageManager.IsArabic ? ar : en;

    // ---------- الطلبات المتعددة ----------
    void RebuildTabs()
    {
        OrderTabs.Children.Clear();
        for (int i = 0; i < PosOrders.All.Count; i++)
        {
            int idx = i; var o = PosOrders.All[i]; bool sel = i == PosOrders.Index;
            var b = new Button { Style = (Style)FindResource(sel ? "GoldButtonStyle" : "ActionButtonStyle"), Margin = new Thickness(0, 0, 6, 0), Padding = new Thickness(10, 3, 5, 3), MinHeight = 32 };
            var sp = new StackPanel { Orientation = Orientation.Horizontal };
            sp.Children.Add(Icons.Img("cart", 18, new Thickness(0, 0, 6, 0)));
            var lbl = new TextBlock { Text = TT("طلب ", "Order ") + (idx + 1) + (o.Cart.Count > 0 ? $"  ({o.Cart.Count})" : ""), VerticalAlignment = VerticalAlignment.Center }; Icons.FollowButton(lbl); sp.Children.Add(lbl);
            var x = new Button { Style = (Style)FindResource("IconButtonStyle"), Width = 22, Height = 22, Margin = new Thickness(6, 0, 0, 0), Content = Icons.Img("cross", 14), ToolTip = TT("إغلاق الطلب", "Close order") };
            x.Click += (_, e) => { e.Handled = true; CloseOrder(idx); };
            sp.Children.Add(x);
            b.Content = sp; b.Click += (_, _) => SwitchTo(idx);
            OrderTabs.Children.Add(b);
        }
        var add = new Button { Style = (Style)FindResource("GoldButtonStyle"), Content = Icons.Label("plus", TT("طلب جديد", "New order"), 18), Padding = new Thickness(12, 3, 12, 3), MinHeight = 32, Margin = new Thickness(6, 0, 0, 0), ToolTip = TT("فتح طلب بيع جديد بالتوازي", "Open another sale in parallel") };
        add.Click += (_, _) => { PosOrders.Current.Paid = PaidAmount.Text; PosOrders.Add(); SwitchTo(PosOrders.All.Count - 1); Barcode.Focus(); };
        OrderTabs.Children.Add(add);
    }

    void SwitchTo(int idx, bool saveCurrent = true)
    {
        if (saveCurrent) PosOrders.Current.Paid = PaidAmount.Text;
        PosOrders.Index = Math.Clamp(idx, 0, PosOrders.All.Count - 1);
        cart = PosOrders.Current.Cart;
        CartGrid.ItemsSource = cart; AddedItemsGrid.ItemsSource = cart;
        PaidAmount.Text = PosOrders.Current.Paid;
        RefreshCartViews();
        RebuildTabs();
        UpdatePlaceholders();
        Barcode.Focus();
    }

    void CloseOrder(int idx)
    {
        var o = PosOrders.All[idx];
        if (o.Cart.Count > 0 && LanguageManager.Box(TT("هذا الطلب يحتوي على أصناف. هل تريد إلغاءه؟", "This order has items. Cancel it?"), "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        PosOrders.RemoveAt(idx);
        SwitchTo(PosOrders.Index, false);
    }

    // ---------- سجل الطلبات ----------
    public sealed class HistRow { public long Id { get; set; } public string InvoiceNo { get; set; } = ""; public string Time { get; set; } = ""; public string Method { get; set; } = ""; public decimal Total { get; set; } }

    void HistoryToggle_Click(object s, RoutedEventArgs e)
    {
        bool show = HistoryGrid.Visibility != Visibility.Visible;
        HistoryGrid.Visibility = show ? Visibility.Visible : Visibility.Collapsed;
        HistoryArrow.RenderTransformOrigin = new Point(0.5, 0.5);
        HistoryArrow.RenderTransform = new System.Windows.Media.RotateTransform(show ? 180 : 0);
        if (show) LoadHistory();
        ApplyPosResponsiveLayout();
    }

    void LoadHistory()
    {
        try
        {
            using var db = new AppDbContext();
            var branch = Session.CurrentUser?.BranchId ?? 1;
            var q = db.Sales.AsNoTracking().Where(x => x.BranchId == branch && !x.IsReturn);
            if (!Session.IsManager) { var uid = Session.CurrentUser?.Id ?? 0; q = q.Where(x => x.UserId == uid); }
            var rows = q.OrderByDescending(x => x.CreatedAt).Take(100).ToList()
                .Select(x => new HistRow { Id = x.Id, InvoiceNo = x.InvoiceNo, Time = Fmt.DateTime12(x.CreatedAt), Method = x.PaymentMethod == "Cash" ? TT("نقدي", "Cash") : TT("بطاقة", "Card"), Total = x.Total }).ToList();
            HistoryGrid.ItemsSource = rows;
            HistoryTitle.Text = TT($"سجل الطلبات السابقة ({rows.Count})", $"Previous orders ({rows.Count})");
            if (HistoryGrid.Columns.Count >= 4)
            {
                HistoryGrid.Columns[0].Header = TT("رقم الفاتورة", "Invoice no.");
                HistoryGrid.Columns[1].Header = TT("الوقت", "Time");
                HistoryGrid.Columns[2].Header = TT("الدفع", "Payment");
                HistoryGrid.Columns[3].Header = TT("الإجمالي", "Total");
            }
        }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine(ex); }
    }

    (Sale sale, List<CartLine> lines)? LoadSale(long id)
    {
        using var db = new AppDbContext();
        var sale = db.Sales.AsNoTracking().FirstOrDefault(x => x.Id == id);
        if (sale == null) return null;
        var lines = (from i in db.SaleItems.AsNoTracking() where i.SaleId == id join p in db.Products.AsNoTracking() on i.ProductId equals p.Id
                     select new CartLine { ProductId = p.Id, Name = p.Name, Quantity = i.Quantity, UnitPrice = i.UnitPrice, IsWeighed = p.IsWeighed }).ToList();
        return (sale, lines);
    }

    void PrintSale_Click(object s, RoutedEventArgs e)
    {
        if ((s as Button)?.Tag is not HistRow r) return;
        var d = LoadSale(r.Id); if (d == null) return;
        PrintReceipt(d.Value.sale, d.Value.sale.PaymentMethod, d.Value.lines, null);
    }

    void ViewSale_Click(object s, RoutedEventArgs e)
    {
        if ((s as Button)?.Tag is not HistRow r) return;
        var d = LoadSale(r.Id); if (d == null) return;
        var sale = d.Value.sale; var lines = d.Value.lines;
        var grid = new DataGrid { AutoGenerateColumns = false, IsReadOnly = true, HeadersVisibility = DataGridHeadersVisibility.Column, Background = System.Windows.Media.Brushes.Transparent, BorderThickness = new Thickness(0), CanUserAddRows = false, ItemsSource = lines, MaxHeight = 320 };
        grid.Columns.Add(new DataGridTextColumn { Header = TT("الصنف", "Item"), Binding = new System.Windows.Data.Binding("Name"), Width = new DataGridLength(1, DataGridLengthUnitType.Star) });
        grid.Columns.Add(new DataGridTextColumn { Header = TT("الكمية", "Qty"), Binding = new System.Windows.Data.Binding("QtyText"), Width = 110 });
        grid.Columns.Add(new DataGridTextColumn { Header = TT("السعر", "Price"), Binding = new System.Windows.Data.Binding("UnitPrice") { StringFormat = "#,##0.##" }, Width = 100 });
        grid.Columns.Add(new DataGridTextColumn { Header = TT("الإجمالي", "Total"), Binding = new System.Windows.Data.Binding("LineTotal") { StringFormat = "#,##0.##" }, Width = 110 });
        var body = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        var invMeta = new TextBlock { Text = Fmt.DateTime12(sale.CreatedAt) + "   •   " + (sale.PaymentMethod == "Cash" ? TT("نقدي", "Cash") : TT("بطاقة", "Card")), Margin = new Thickness(0, 4, 0, 0) };
        invMeta.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        body.Children.Add(UiKit.Card(new StackPanel { Children = {
            new TextBlock { Text = TT("فاتورة رقم: ", "Invoice: ") + sale.InvoiceNo, FontWeight = FontWeights.Bold, FontSize = 16 },
            invMeta } }, 14, 0));
        body.Children.Add(UiKit.Card(grid, 4, 8));
        var modalGold = new System.Windows.Media.SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#EAB949")); modalGold.Freeze();
        body.Children.Add(UiKit.Card(UiKit.MetricRow("cash", TT("إجمالي الفاتورة", "Invoice total"), $"{sale.Total:#,##0.##} {LanguageManager.Currency}", modalGold), 14, 0));
        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 14, 0, 0), FlowDirection = FlowDirection.LeftToRight };
        Window? win = null;
        var closeB = new Button { Content = TT("إغلاق", "Close"), Style = (Style)FindResource("ActionButtonStyle"), MinWidth = 110, Height = 42 };
        closeB.Click += (_, _) => win!.DialogResult = false;
        var printB = new Button { Content = Icons.Label("print", TT("طبع الفاتورة", "Print invoice"), 20, null), Style = (Style)FindResource("GoldButtonStyle"), MinWidth = 150, Height = 42 };
        printB.Click += (_, _) => PrintReceipt(sale, sale.PaymentMethod, lines, null);
        btns.Children.Add(closeB); btns.Children.Add(printB); body.Children.Add(btns);
        win = UiKit.Shell(TT("تفاصيل الفاتورة", "Invoice details"), "report", 660, 100, body, Window.GetWindow(this));
        win.SizeToContent = SizeToContent.Height;
        win.ShowDialog();
    }

    void LoadReceiptLogo()
    {
        var path = AppSettingsStore.Load().ReceiptLogoPath;
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return;
        try
        {
            ReceiptLogo.Source = new BitmapImage(new Uri(path, UriKind.Absolute));
            ReceiptLogo.Visibility = Visibility.Visible;
        }
        catch { ReceiptLogo.Visibility = Visibility.Collapsed; }
    }

    void LoadWarehouses()
    {
        using var db = new AppDbContext();
        var branchId = Session.CurrentUser?.BranchId ?? 1;
        WarehouseBox.ItemsSource = db.Warehouses.AsNoTracking().Where(x => x.BranchId == branchId && x.IsActive).OrderBy(x => x.Name).ToList();
        if (WarehouseBox.Items.Count > 0) WarehouseBox.SelectedIndex = 0;
    }

    void Warehouse_Changed(object s, SelectionChangedEventArgs e)
    {
        if (WarehouseBox.SelectedValue is not int id) return;
        if (cart.Count > 0 && previousWarehouseId != 0 && previousWarehouseId != id)
        {
            cart.Clear();
            RefreshCartViews();
            LanguageManager.Box(LanguageManager.T("تم تغيير المخزن، وتم تفريغ الفاتورة الحالية لمنع البيع من مخزن مختلف."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
        }
        previousWarehouseId = id;
        var warehouseName = WarehouseBox.SelectedItem is Warehouse selectedWarehouse ? selectedWarehouse.Name : string.Empty;
        WarehouseStatus.Text = LanguageManager.IsArabic ? $"المخزن الحالي: {warehouseName}" : $"Current warehouse: {warehouseName}";
    }

    void Barcode_KeyDown(object s, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            e.Handled = true;
            Add();
        }
    }

    void Add_Click(object s, RoutedEventArgs e) => Add();

    void Qty_KeyDown(object s, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            e.Handled = true;
            Add();
        }
    }

    static bool ParseQty(string text, out decimal q)
    {
        var t = (text ?? "").Trim().Replace('٫', '.').Replace(',', '.').Replace('٠','0').Replace('١','1').Replace('٢','2').Replace('٣','3').Replace('٤','4').Replace('٥','5').Replace('٦','6').Replace('٧','7').Replace('٨','8').Replace('٩','9');
        return decimal.TryParse(t, System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out q);
    }

    decimal TryQty() => string.IsNullOrWhiteSpace(Qty.Text) ? 1m : (ParseQty(Qty.Text, out var q) && q > 0 ? q : 0m);

    static string NormalizeDigits(string text) =>
        (text ?? "").Trim()
            .Replace('٠', '0').Replace('١', '1').Replace('٢', '2').Replace('٣', '3').Replace('٤', '4')
            .Replace('٥', '5').Replace('٦', '6').Replace('٧', '7').Replace('٨', '8').Replace('٩', '9');

    void Add()
    {
        var text = NormalizeDigits(Barcode.Text);
        if (string.IsNullOrWhiteSpace(text))
        {
            LanguageManager.Box(LanguageManager.T("اكتب اسم الصنف أو الباركود أولاً."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
            Barcode.Focus();
            return;
        }
        if (WarehouseBox.SelectedValue is not int warehouseId)
        {
            LanguageManager.Box(LanguageManager.T("اختر المخزن أولاً."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }

        using var db = new AppDbContext();
        var p = db.Products.AsNoTracking().FirstOrDefault(x => x.IsActive && (x.Barcode == text || x.Name == text || x.Sku == text));
        decimal barcodeQty = 0;
        // المنتجات المباعة بالوزن:
        // 1) آخر 5 أرقام هي الجرامات (من 1 جم حتى 99.999 كجم — مثال 10 كيلو: 5000000010000 على كود 5000000000000)
        // 2) باركود الميزان القياسي EAN-13: أول 7 أرقام للصنف + 5 أرقام للجرامات + رقم فحص أخير (مثال: 2000105100006)
        // 3) التوافق مع صيغة آخر 3 أرقام للجرامات (001..999 جم)
        if (p == null && text.All(char.IsDigit) && text.Length > 3)
        {
            if (text.Length > 5 && int.TryParse(text[^5..], out var grams5) && grams5 > 0 && grams5 <= 99999)
            {
                var base5 = text[..^5];
                p = db.Products.AsNoTracking().FirstOrDefault(x => x.IsActive &&
                    (x.Barcode == base5 || x.Sku == base5 ||
                     (x.Barcode.Length == text.Length && x.Barcode.StartsWith(base5) && x.Barcode.EndsWith("00000")) ||
                     (x.Sku.Length == text.Length && x.Sku.StartsWith(base5) && x.Sku.EndsWith("00000"))));
                if (p != null) barcodeQty = grams5 / 1000m;
            }

            if (p == null && text.Length == 13 && int.TryParse(text[7..12], out var gramsEan) && gramsEan > 0 && gramsEan <= 99999)
            {
                var base7 = text[..7];
                var base7Zeros = base7 + "00000";
                p = db.Products.AsNoTracking().FirstOrDefault(x => x.IsActive &&
                    (x.Barcode == base7 || x.Sku == base7 ||
                     (x.Barcode.Length == 13 && x.Barcode.StartsWith(base7Zeros)) ||
                     (x.Sku.Length == 13 && x.Sku.StartsWith(base7Zeros))));
                if (p != null) barcodeQty = gramsEan / 1000m;
            }

            if (p == null && int.TryParse(text[^3..], out var grams3) && grams3 > 0 && grams3 <= 999)
            {
                var baseCode = text[..^3];
                p = db.Products.AsNoTracking().FirstOrDefault(x => x.IsActive &&
                    (x.Barcode == baseCode || x.Sku == baseCode ||
                     (x.Barcode.StartsWith(baseCode) && x.Barcode.EndsWith("000")) ||
                     (x.Sku.StartsWith(baseCode) && x.Sku.EndsWith("000"))));
                if (p != null) barcodeQty = grams3 / 1000m;
            }
        }
        if (p == null)
        {
            LanguageManager.Box(LanguageManager.T("المنتج غير موجود. اكتب الاسم أو الباركود كما هو مسجل في المنتجات."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            Barcode.Focus();
            Barcode.SelectAll();
            return;
        }

        var available = db.StockBalances.AsNoTracking().Where(x => x.WarehouseId == warehouseId && x.ProductId == p.Id).Select(x => (decimal?)x.Quantity).FirstOrDefault() ?? 0m;
        var wantedQty = barcodeQty > 0 ? barcodeQty : TryQty();
        if (wantedQty <= 0)
        {
            LanguageManager.Box(LanguageManager.IsArabic ? "أدخل كمية صحيحة." : "Enter a valid quantity.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            Qty.Focus(); Qty.SelectAll();
            return;
        }
        bool weighed = p.IsWeighed || barcodeQty > 0;
        if (!weighed && wantedQty != decimal.Truncate(wantedQty))
        {
            LanguageManager.Box(LanguageManager.IsArabic ? $"المنتج «{p.Name}» غير محدد كمنتج بالوزن، فالكمية لازم تكون رقم صحيح.\nلو بيتباع بالوزن، فعّل خانة (وزن) في بيانات المنتج." : $"«{p.Name}» is not marked as a weighed product, so the quantity must be a whole number.\nIf it is sold by weight, tick (Weight) in the product details.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            Qty.Focus(); Qty.SelectAll();
            return;
        }
        AddRow(new PosProductRow { Id=p.Id, Name=p.Name, Barcode=p.Barcode, SalePrice=p.SalePrice, AvailableQuantity=available, IsWeighed=weighed }, wantedQty);

        Barcode.Clear();
        Qty.Clear();
        PaidAmount.Clear();
        Barcode.Focus();
        UpdatePlaceholders();
    }

    void AddRow(PosProductRow row, decimal quantity)
    {
        if (quantity <= 0) return;
        var existing = cart.FirstOrDefault(x => x.ProductId == row.Id);
        var newQty = (existing?.Quantity ?? 0) + quantity;
        if (newQty > row.AvailableQuantity)
        {
            LanguageManager.Box($"{(LanguageManager.IsArabic ? "الكمية المطلوبة أكبر من المتاح في المخزن." : "Requested quantity exceeds available stock.")}\n{(LanguageManager.IsArabic ? "المتاح" : "Available")}: {row.AvailableQuantity:#,##0.##}", LanguageManager.T("المخزون"), MessageBoxButton.OK, MessageBoxImage.Warning);
            Barcode.Focus();
            Barcode.SelectAll();
            return;
        }

        if (existing != null) { existing.Quantity = newQty; existing.IsWeighed = existing.IsWeighed || row.IsWeighed; }
        else cart.Add(new CartLine
        {
            ProductId = row.Id,
            Name = row.Name,
            Quantity = quantity,
            UnitPrice = row.SalePrice,
            IsWeighed = row.IsWeighed
        });

        RefreshCartViews();
        if (AddedItemsGrid.Items.Count > 0)
        {
            AddedItemsGrid.SelectedIndex = AddedItemsGrid.Items.Count - 1;
            AddedItemsGrid.ScrollIntoView(AddedItemsGrid.SelectedItem);
        }
    }

    void AddedItemsGrid_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Delete) return;
        if (AddedItemsGrid.SelectedItem is not CartLine line) return;

        var answer = LanguageManager.Box($"{(LanguageManager.IsArabic ? "هل تريد حذف الصنف" : "Remove item")} «{line.Name}»?", LanguageManager.T("حذف الصنف"), MessageBoxButton.YesNo, MessageBoxImage.Question);
        if (answer != MessageBoxResult.Yes) return;

        cart.Remove(line);
        RefreshCartViews();
        e.Handled = true;
    }

    void RefreshCartViews()
    {
        CartGrid.Items.Refresh();
        AddedItemsGrid.Items.Refresh();
        UpdateTotal();
        UpdateEmptyState();
    }


    void AddedItemsGrid_MouseDoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (AddedItemsGrid.SelectedItem is not CartLine line) return;
        EditQuantity(line);
    }

    void EditQuantity(CartLine line)
    {
        if (WarehouseBox.SelectedValue is not int warehouseId) return;
        decimal available;
        using (var db = new AppDbContext())
        {
            available = db.StockBalances.AsNoTracking().Where(x => x.WarehouseId == warehouseId && x.ProductId == line.ProductId).Select(x => (decimal?)x.Quantity).FirstOrDefault() ?? 0m;
        }

        bool ar = LanguageManager.IsArabic;
        var res = UiKit.Prompt(ar ? "تعديل الكمية" : "Edit quantity", "edit",
            (ar ? "الصنف: " : "Product: ") + line.Name,
            Fmt.Qty(line.Quantity),
            (ar ? "المتاح في المخزن: " : "Available stock: ") + Fmt.Qty(available, line.IsWeighed),
            line.IsWeighed ? Fmt.Unit : "",
            t =>
            {
                if (!ParseQty(t, out var q) || q <= 0) return ar ? "أدخل كمية صحيحة." : "Enter a valid quantity.";
                if (!line.IsWeighed && q != decimal.Truncate(q)) return ar ? "الكمية لازم تكون رقم صحيح (المنتج مش محدد كمنتج بالوزن)." : "Quantity must be a whole number (product is not weighed).";
                if (q > available) return ar ? $"الكمية أكبر من المتاح ({Fmt.Qty(available)})." : $"Quantity exceeds available stock ({Fmt.Qty(available)}).";
                return null;
            });
        if (res == null || !ParseQty(res, out var newQ)) return;
        line.Quantity = newQ;
        RefreshCartViews();
    }

    public void ApplyLanguage()
    {
        FlowDirection = LanguageManager.Direction;
        var ar = LanguageManager.IsArabic;
        if (FindName("BarcodeHint") is TextBlock bh) bh.Text = ar ? "اكتب الباركود أو اسم المنتج..." : "Enter barcode or product name...";
        if (FindName("QtyHint") is TextBlock qh) qh.Text = ar ? "الكمية" : "Quantity";
        if (FindName("EmptyCartHint") is TextBlock eh) eh.Text = ar ? "لم تتم إضافة أي أصناف بعد\nاكتب اسم الصنف أو الباركود ثم اضغط «إضافة»" : "No items added yet\nEnter a product name or barcode, then press Add";
        PosTitle.Text = ar ? "الكاشير" : "Cashier";
        PosSubtitle.Text = ar ? "أضف الأصناف إلى الفاتورة ثم نفّذ عملية البيع من المخزون" : "Add items to the invoice, then complete the sale from inventory";
        WarehouseLabel.Text = ar ? "المخزن الذي سيتم البيع منه" : "Warehouse for this sale";
        AddButton.Content = ar ? "إضافة" : "Add";
        InvoiceTitle.Text = ar ? "الفاتورة الحالية" : "Current invoice";
        CashButtonLabel.Text = ar ? "دفع نقدي" : "Cash";
        CardButtonLabel.Text = ar ? "دفع بطاقة" : "Card";
        ClearButtonLabel.Text = ar ? "تفريغ" : "Clear";
        PaidLabel.Text = ar ? "المبلغ المدفوع (اختياري)" : "Paid amount (optional)";
        RemainingLabel.Text = ar ? "الباقي" : "Change";
        UpdatePaymentSummary(cart.Sum(x => x.LineTotal));
        Total.Text = ar ? $"الإجمالي: {cart.Sum(x => x.LineTotal):#,##0.##} ج.م" : $"Total: {cart.Sum(x => x.LineTotal):#,##0.##} EGP";
        RebuildTabs(); LoadHistory(); RefreshShiftStatus();
    }

    void UpdateEmptyState()
    {
        EmptyCartHint.Visibility = cart.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    void UpdateTotal()
    {
        var total = cart.Sum(x => x.LineTotal);
        Total.Text = LanguageManager.IsArabic ? $"الإجمالي: {total:#,##0.##} ج.م" : $"Total: {total:#,##0.##} EGP";
        UpdatePaymentSummary(total);
        StockWarning.Text = cart.Count == 0 ? "" : (LanguageManager.IsArabic ? "الكميات تُخصم من المخزون عند إتمام الدفع." : "Quantities are deducted from inventory when payment is completed.");
        StockWarning.Visibility = cart.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
    }


    void PaidAmount_TextChanged(object s, TextChangedEventArgs e)
    {
        UpdatePaymentSummary(cart.Sum(x => x.LineTotal));
    }

    void UpdatePaymentSummary(decimal total)
    {
        if (PaidAmount == null || RemainingAmount == null) return;
        if (string.IsNullOrWhiteSpace(PaidAmount.Text) || !ParseQty(PaidAmount.Text, out var paid))
        {
            RemainingLabel.Text = LanguageManager.IsArabic ? "الباقي" : "Change";
            RemainingAmount.Text = "—";
            return;
        }
        var difference = paid - total;
        if (difference >= 0)
        {
            RemainingLabel.Text = LanguageManager.IsArabic ? "الباقي" : "Change";
            RemainingAmount.Text = $"{difference:#,##0.##} {LanguageManager.Currency}";
        }
        else
        {
            RemainingLabel.Text = LanguageManager.IsArabic ? "المتبقي" : "Remaining";
            RemainingAmount.Text = $"{Math.Abs(difference):#,##0.##} {LanguageManager.Currency}";
        }
    }

    void RefreshShiftStatus()
    {
        using var db = new AppDbContext();
        var branchId = Session.CurrentUser?.BranchId ?? 1;
        var sh = ShiftService.OpenShift(db, branchId, Session.CurrentUser?.Id ?? 1);
        if (sh == null)
        {
            var last = db.Shifts.AsNoTracking().Where(x => x.BranchId == branchId).OrderByDescending(x => x.StartedAt).FirstOrDefault();
            ShiftLamp.Fill = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(239, 68, 68));
            ShiftLamp.ToolTip = TT("الشفت غير نشط", "Shift is closed");
            ShiftStatus.Text = last != null
                ? $"{TT("مغلق · بدأ", "Closed · Started")} {Fmt.DateTime12(last.StartedAt)} · {TT("أُغلق", "Closed")} {Fmt.DateTime12(last.ClosedAt ?? last.StartedAt)}"
                : TT("الشفت غير نشط", "Shift inactive");
            ShiftStatus.Foreground = (System.Windows.Media.Brush)FindResource("MutedTextBrush");
        }
        else
        {
            ShiftLamp.Fill = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(34, 197, 94));
            ShiftLamp.ToolTip = TT("الشفت نشط", "Shift active");
            ShiftStatus.Text = $"{TT("مفتوح منذ", "Open since")} {Fmt.DateTime12(sh.StartedAt)}";
            ShiftStatus.Foreground = (System.Windows.Media.Brush)FindResource("SuccessBrush");
        }
    }
    public void StartShiftFromShell() => StartShift_Click(null!, null!);
    public void CloseShiftFromShell() => CloseShift_Click(null!, null!);

    void StartShift_Click(object? s, RoutedEventArgs? e)
    {
        using (var checkDb = new AppDbContext())
        {
            if (ShiftService.OpenShift(checkDb, Session.CurrentUser?.BranchId ?? 1, Session.CurrentUser?.Id ?? 1) != null)
            {
                RefreshShiftStatus();
                LanguageManager.Box(TT("الشفت مفتوح بالفعل.", "A shift is already open."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
        }
        if (LanguageManager.Box("هل أنت متأكد من بدء شفت جديد؟", "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        using var db=new AppDbContext();
        ShiftService.Start(db,Session.CurrentUser?.BranchId??1,Session.CurrentUser?.Id??1);
        try
        {
            if (AutomaticLocalBackup.TryCreateForShiftOpen())
            {
                var backupPath = System.IO.Path.Combine(AppDataPaths.Root, "Backups", "CashierGold_Current.zip");
                CloudBackupUploader.RequestImmediateUpload(backupPath);
            }
        }
        catch { /* backup must never prevent a successfully opened shift */ }
        RefreshShiftStatus();
        LanguageManager.Box("تم بدء الشفت الجديد.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
    }
    void CloseShift_Click(object? s,RoutedEventArgs? e)
    {
        using var db=new AppDbContext();var sh=ShiftService.OpenShift(db,Session.CurrentUser?.BranchId??1,Session.CurrentUser?.Id??1);
        if(sh==null)
        {
            RefreshShiftStatus();
            LanguageManager.Box(TT("لا يوجد شفت مفتوح لتقفيله.", "There is no open shift to close."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }
        if (PosOrders.HasActive)
        {
            LanguageManager.Box(TT("لا يمكن تقفيل الشفت وهناك طلبات نشطة لم تُغلق. أكمل الدفع أو ألغِ الطلبات المفتوحة أولاً.", "Cannot close the shift while there are active orders. Complete payment or cancel open orders first."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }
        if (LanguageManager.Box("هل أنت متأكد من تقفيل الشفت؟", "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        ShiftService.Close(db,sh);
        // The close operation has been committed. Make a fresh local snapshot and request
        // an immediate cloud upload; failures remain queued and do not undo shift closing.
        try
        {
            if (AutomaticLocalBackup.TryCreateForShiftClose())
            {
                var backupPath = System.IO.Path.Combine(AppDataPaths.Root, "Backups", "CashierGold_Current.zip");
                CloudBackupUploader.RequestImmediateUpload(backupPath);
            }
        }
        catch { /* backup must never prevent a successfully closed shift */ }
        LanguageManager.Box("تم تقفيل الشفت بنجاح.","Cashier Gold",MessageBoxButton.OK,MessageBoxImage.Information);
        PosOrders.Reset(); SwitchTo(0, false);
        RefreshShiftStatus(); LoadHistory();
    }

    void Pay(string method)
    {
        if (cart.Count == 0) { LanguageManager.Box(LanguageManager.T("الفاتورة فارغة.")); return; }
        if (WarehouseBox.SelectedValue is not int warehouseId) { LanguageManager.Box(LanguageManager.T("اختر المخزن.")); return; }
        try
        {
            using var db = new AppDbContext();
            if(ShiftService.OpenShift(db,Session.CurrentUser?.BranchId??1,Session.CurrentUser?.Id??1)==null){LanguageManager.Box("ابدأ شفت جديد قبل تسجيل المبيعات.");return;}
            var branchId = Session.CurrentUser?.BranchId ?? 1;
            var userId = Session.CurrentUser?.Id ?? 1;
            var cartSnapshot = cart.ToList();
            decimal? paidSnapshot = !string.IsNullOrWhiteSpace(PaidAmount.Text) && ParseQty(PaidAmount.Text, out var paidNow) ? (decimal?)paidNow : null;
            var sale = new SaleService().CreateSale(db, branchId, warehouseId, userId, cartSnapshot.Select(x => (x.ProductId, x.Quantity)), method);

            if (PosOrders.All.Count > 1) { PosOrders.RemoveAt(PosOrders.Index); SwitchTo(PosOrders.Index, false); }
            else { Clear_Click(null!, null!); RebuildTabs(); }
            LoadHistory();

            // The sale is already committed. Printing is optional and must never cancel the sale.
            var printAnswer = LanguageManager.Box(
                LanguageManager.T("تم حفظ الفاتورة وخصم الكميات من المخزون بنجاح.\n\nهل أنت متأكد من طباعة هذه الفاتورة؟"),
                LanguageManager.T("طباعة الفاتورة"),
                MessageBoxButton.YesNo,
                MessageBoxImage.Question);
            if (printAnswer == MessageBoxResult.Yes)
                PrintReceipt(sale, method, cartSnapshot, paidSnapshot);

            // فتح درج الكاشير بعد قفل الفاتورة عبر زر الدفع سواء ضغط الكاشير نعم أو لا على رسالة الطباعة
            var receiptCfg = AppSettingsStore.Load().Receipt ?? new ReceiptSettings();
            if (receiptCfg.AutoOpenCashDrawer)
                PosHardwareService.OpenCashDrawer(receiptCfg.PrinterName);
        }
        catch (Exception ex) { LanguageManager.Box(ex.Message, LanguageManager.T("تعذر إتمام البيع"), MessageBoxButton.OK, MessageBoxImage.Error); }
    }

    void Page_PreviewKeyDown(object sender, KeyEventArgs e) { /* F5/F8 are handled at window level (GlobalKey) */ }

    Window? hookedWindow;
    void HookKeys()
    {
        Loaded += (_, _) =>
        {
            hookedWindow = Window.GetWindow(this);
            if (hookedWindow != null) { hookedWindow.PreviewKeyDown -= GlobalKey; hookedWindow.PreviewKeyDown += GlobalKey; }
            Dispatcher.BeginInvoke(() => Barcode.Focus(), System.Windows.Threading.DispatcherPriority.Input);
        };
        Unloaded += (_, _) => { if (hookedWindow != null) hookedWindow.PreviewKeyDown -= GlobalKey; hookedWindow = null; };
    }

    // F5 = دفع نقدي / F8 = دفع بطاقة: تعمل طالما صفحة الكاشير مفتوحة، بغض النظر عن مكان المؤشر.
    void GlobalKey(object sender, KeyEventArgs e)
    {
        if (!IsLoaded || !IsVisible || e.IsRepeat) return;
        if (sender is Window w && !w.IsActive) return;
        if (e.Key == Key.F5) { e.Handled = true; Pay("Cash"); }
        else if (e.Key == Key.F8) { e.Handled = true; Pay("Card"); }
    }

    void Cash_Click(object s, RoutedEventArgs e) => Pay("Cash");
    void Card_Click(object s, RoutedEventArgs e) => Pay("Card");

    void PrintReceipt(Sale sale, string method, List<CartLine> lines, decimal? paidAmount)
    {
        try
        {
            var settings = AppSettingsStore.Load();
            var r = settings.Receipt ?? new ReceiptSettings();
            var dialog = new System.Windows.Controls.PrintDialog();
            var resolvedQueue = PosHardwareService.ResolvePrintQueue(r.PrinterName);
            if (r.DirectPrintReceipt && resolvedQueue != null)
            {
                dialog.PrintQueue = resolvedQueue;
            }
            else
            {
                if (resolvedQueue != null) dialog.PrintQueue = resolvedQueue;
                if (dialog.ShowDialog() != true) return;
            }

            double mm = 96.0 / 25.4;
            var desiredWidth = r.PaperWidthMm * mm;
            var printableW = dialog.PrintableAreaWidth > 0 ? dialog.PrintableAreaWidth : desiredWidth;
            var printableH = dialog.PrintableAreaHeight > 0 ? dialog.PrintableAreaHeight : 1100;
            var pageW = Math.Max(180, Math.Min(desiredWidth, printableW));
            var doc = new System.Windows.Documents.FlowDocument
            {
                PageWidth = pageW,
                ColumnWidth = pageW,
                PageHeight = printableH,
                PagePadding = new Thickness(6),
                FlowDirection = LanguageManager.Direction,
                FontSize = r.FontSize
            };

            if (r.ShowLogo && !string.IsNullOrWhiteSpace(settings.ReceiptLogoPath) && File.Exists(settings.ReceiptLogoPath))
            {
                try
                {
                    var image = new System.Windows.Controls.Image { Height = 64, Stretch = System.Windows.Media.Stretch.Uniform, HorizontalAlignment = HorizontalAlignment.Center };
                    image.Source = new BitmapImage(new Uri(settings.ReceiptLogoPath, UriKind.Absolute));
                    doc.Blocks.Add(new System.Windows.Documents.BlockUIContainer(image) { Margin = new Thickness(0, 0, 0, 4) });
                }
                catch { }
            }

            AddReceiptParagraph(doc, r.StoreName, r.HeaderFontSize, true, TextAlignment.Center, 0, 2);
            if (!string.IsNullOrWhiteSpace(r.ReceiptTitle)) AddReceiptParagraph(doc, LanguageManager.TData(r.ReceiptTitle), r.FontSize + 2, true, TextAlignment.Center, 0, 1);
            if (!string.IsNullOrWhiteSpace(r.ReceiptSubtitle)) AddReceiptParagraph(doc, r.ReceiptSubtitle, r.FontSize - 1, false, TextAlignment.Center, 0, 3);

            if (r.ShowStoreInfo)
            {
                if (!string.IsNullOrWhiteSpace(r.StoreAddress)) AddReceiptParagraph(doc, r.StoreAddress, r.FontSize - 1, false, TextAlignment.Center, 0, 1, System.Windows.Media.Brushes.DimGray);
                if (!string.IsNullOrWhiteSpace(r.StorePhone)) AddReceiptParagraph(doc, r.StorePhone, r.FontSize - 1, false, TextAlignment.Center, 0, 2, System.Windows.Media.Brushes.DimGray);
            }
            if (!string.IsNullOrWhiteSpace(r.HeaderNote)) AddReceiptParagraph(doc, r.HeaderNote, r.FontSize, false, TextAlignment.Center, 0, 4);

            AddRule(doc, 6, 6);

            var infoRows = new List<(string label, string value)>();
            if (r.ShowInvoiceNumber) infoRows.Add((LanguageManager.TData(r.InvoiceNumberLabel), sale.InvoiceNo));
            if (r.ShowDateTime) infoRows.Add((LanguageManager.TData(r.DateTimeLabel), Fmt.DateTime12(sale.CreatedAt)));
            if (r.ShowUser) infoRows.Add((LanguageManager.TData(r.UserLabel), Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? ""));
            if (r.ShowCustomer) infoRows.Add((LanguageManager.TData(r.CustomerLabel), LanguageManager.TData("عميل نقدي")));
            if (r.ShowPaymentMethod) infoRows.Add((LanguageManager.TData(r.PaymentLabel), LanguageManager.TData(method == "Cash" ? "نقدي" : "بطاقة")));
            if (infoRows.Count > 0) doc.Blocks.Add(TwoColTable(infoRows, r.FontSize));

            AddRule(doc, 8, 6);

            var visibleColumns = new List<string>();
            if (r.ShowItemNumber) visibleColumns.Add(LanguageManager.TData("م"));
            visibleColumns.Add(LanguageManager.TData(r.ItemLabel));
            if (r.ShowQuantity) visibleColumns.Add(LanguageManager.TData(r.QuantityLabel));
            if (r.ShowUnitPrice) visibleColumns.Add(LanguageManager.TData(r.UnitPriceLabel));
            if (r.ShowLineTotal) visibleColumns.Add(LanguageManager.TData(r.LineTotalLabel));
            var table = new System.Windows.Documents.Table { CellSpacing = 0 };
            var rawWeights = new List<double>();
            if (r.ShowItemNumber) rawWeights.Add(26);
            rawWeights.Add(110);
            if (r.ShowQuantity) rawWeights.Add(42);
            if (r.ShowUnitPrice) rawWeights.Add(52);
            if (r.ShowLineTotal) rawWeights.Add(58);
            var contentW = Math.Max(150, pageW - 14);
            var weightSum = rawWeights.Sum();
            foreach (var w in rawWeights) table.Columns.Add(new System.Windows.Documents.TableColumn { Width = new GridLength(contentW * (w / weightSum)) });
            var group = new System.Windows.Documents.TableRowGroup();
            var header = new System.Windows.Documents.TableRow();
            foreach (var text in visibleColumns)
                header.Cells.Add(new System.Windows.Documents.TableCell(new System.Windows.Documents.Paragraph(new System.Windows.Documents.Run(text)))
                {
                    FontWeight = FontWeights.Bold, TextAlignment = TextAlignment.Center, Padding = new Thickness(2, 3, 2, 3),
                    BorderBrush = System.Windows.Media.Brushes.Black, BorderThickness = new Thickness(0, 0, 0, 1.2)
                });
            group.Rows.Add(header);
            int rowNo = 1;
            foreach (var line in lines)
            {
                var row = new System.Windows.Documents.TableRow();
                if (r.ShowItemNumber) row.Cells.Add(Cell(rowNo++.ToString(), TextAlignment.Center));
                row.Cells.Add(Cell(line.Name, TextAlignment.Right));
                if (r.ShowQuantity) row.Cells.Add(Cell(line.QtyText, TextAlignment.Center));
                if (r.ShowUnitPrice) row.Cells.Add(Cell(line.UnitPrice.ToString("#,##0.##"), TextAlignment.Center));
                if (r.ShowLineTotal) row.Cells.Add(Cell(line.LineTotal.ToString("#,##0.##"), TextAlignment.Center));
                group.Rows.Add(row);
            }
            table.RowGroups.Add(group);
            doc.Blocks.Add(table);

            AddRule(doc, 6, 6);
            var subtotal = sale.Subtotal;
            var totalRows = new List<(string label, string value)>();
            if (r.ShowSubtotal) totalRows.Add((LanguageManager.TData(r.SubtotalLabel), Money(subtotal, r.Currency)));
            if (r.ShowDiscount) totalRows.Add((LanguageManager.TData(r.DiscountLabel), Money(sale.Discount, r.Currency)));
            if (r.ShowTax) totalRows.Add((LanguageManager.TData(r.TaxLabel), Money(sale.Tax, r.Currency)));
            if (totalRows.Count > 0) doc.Blocks.Add(TwoColTable(totalRows, r.FontSize));

            if (r.ShowTotal)
            {
                var boxPara = new System.Windows.Documents.Paragraph(new System.Windows.Documents.Run($"{LanguageManager.TData(r.TotalLabel)}:  {Money(sale.Total, r.Currency)}"))
                {
                    FontSize = r.FontSize + 3, FontWeight = FontWeights.Bold, TextAlignment = TextAlignment.Center,
                    BorderBrush = System.Windows.Media.Brushes.Black, BorderThickness = new Thickness(1.2),
                    Padding = new Thickness(6, 4, 6, 4), Margin = new Thickness(0, 6, 0, 6)
                };
                doc.Blocks.Add(boxPara);
            }

            if (r.ShowPaidAmount && paidAmount.HasValue)
            {
                var paid = paidAmount.Value;
                var payRows = new List<(string label, string value)> { (LanguageManager.TData(r.PaidLabel), Money(paid, r.Currency)) };
                if (r.ShowChange)
                {
                    var diff = paid - sale.Total;
                    var label = diff >= 0 ? LanguageManager.TData(r.ChangeLabel) : (LanguageManager.IsArabic ? "المتبقي" : "Remaining");
                    payRows.Add((label, Money(Math.Abs(diff), r.Currency)));
                }
                doc.Blocks.Add(TwoColTable(payRows, r.FontSize));
            }

            if (r.ShowPaymentMethod)
                AddReceiptParagraph(doc, LanguageManager.TData(r.PaymentLabel) + ": " + LanguageManager.TData(method == "Cash" ? "دفع نقدي" : "دفع بطاقة"), r.FontSize, true, TextAlignment.Center, 6, 4);

            if (r.ShowBarcode)
            {
                AddRule(doc, 6, 4);
                var barcodeImage = BuildBarcodeImage(sale.InvoiceNo);
                if (barcodeImage != null)
                {
                    doc.Blocks.Add(new System.Windows.Documents.BlockUIContainer(new System.Windows.Controls.Image
                    {
                        Source = barcodeImage, Height = 46, Stretch = System.Windows.Media.Stretch.Uniform, HorizontalAlignment = HorizontalAlignment.Center
                    })
                    { Margin = new Thickness(0, 2, 0, 1) });
                    AddReceiptParagraph(doc, sale.InvoiceNo, r.FontSize - 1, false, TextAlignment.Center, 0, 4);
                }
                else
                {
                    // تعذّر توليد الباركود (مثلاً حرف غير مدعوم) — نكتفي بعرض الرقم بشكل واضح بدل تعطيل الطباعة.
                    var idPara = new System.Windows.Documents.Paragraph(new System.Windows.Documents.Run(SpacedOut(sale.InvoiceNo)))
                    {
                        FontFamily = new System.Windows.Media.FontFamily("Consolas"),
                        FontSize = r.FontSize, FontWeight = FontWeights.Bold, TextAlignment = TextAlignment.Center,
                        BorderBrush = System.Windows.Media.Brushes.Black, BorderThickness = new Thickness(1),
                        Padding = new Thickness(4, 3, 4, 3), Margin = new Thickness(10, 0, 10, 4)
                    };
                    doc.Blocks.Add(idPara);
                }
            }
            if (!string.IsNullOrWhiteSpace(r.FooterNote)) AddReceiptParagraph(doc, LanguageManager.TData(r.FooterNote), r.FontSize + 1, true, TextAlignment.Center, 4, 2);
            AddReceiptParagraph(doc, Fmt.DateTime12(DateTime.Now), r.FontSize - 2, false, TextAlignment.Center, 2, 0, System.Windows.Media.Brushes.DimGray);

            var paginator = ((System.Windows.Documents.IDocumentPaginatorSource)doc).DocumentPaginator;
            dialog.PrintDocument(paginator, string.IsNullOrWhiteSpace(r.StoreName) ? "Cashier Gold Invoice" : r.StoreName + " - Invoice");
        }
        catch (Exception ex)
        {
            LanguageManager.Box($"{LanguageManager.T("تعذر طباعة الفاتورة")}: {ex.Message}", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    static System.Windows.Documents.TableCell Cell(string text, TextAlignment alignment) =>
        new(new System.Windows.Documents.Paragraph(new System.Windows.Documents.Run(text))) { TextAlignment = alignment, Padding = new Thickness(2, 3, 2, 3) };

    static string Money(decimal value, string currency) => $"{value:#,##0.##} {LanguageManager.TData(currency)}";

    /// يفصل الحروف بمسافات رفيعة عشان الكتلة تبان أقرب لشريط باركود مطبوع (شكل فقط، مش باركود قابل للمسح) — يُستخدم فقط عند تعذّر توليد باركود حقيقي.
    static string SpacedOut(string s) => string.Join(" ", (s ?? "").ToCharArray());

    /// باركود Code128 حقيقي قابل للمسح الضوئي لرقم الفاتورة، عبر ZXing.Net (بدون أي تبعية لـ System.Drawing).
    static BitmapSource? BuildBarcodeImage(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        try
        {
            var writer = new ZXing.BarcodeWriterPixelData
            {
                Format = ZXing.BarcodeFormat.CODE_128,
                Options = new ZXing.Common.EncodingOptions { Width = 320, Height = 90, Margin = 4, PureBarcode = true }
            };
            var pixelData = writer.Write(text);
            var bitmap = BitmapSource.Create(pixelData.Width, pixelData.Height, 96, 96,
                System.Windows.Media.PixelFormats.Bgra32, null, pixelData.Pixels, pixelData.Width * 4);
            bitmap.Freeze();
            return bitmap;
        }
        catch { return null; }
    }

    static void AddReceiptParagraph(System.Windows.Documents.FlowDocument doc, string text, double size, bool bold, TextAlignment alignment, double top, double bottom, System.Windows.Media.Brush? foreground = null)
    {
        doc.Blocks.Add(new System.Windows.Documents.Paragraph(new System.Windows.Documents.Run(text ?? ""))
        {
            FontSize = size,
            FontWeight = bold ? FontWeights.Bold : FontWeights.Normal,
            TextAlignment = alignment,
            Margin = new Thickness(0, top, 0, bottom),
            Foreground = foreground ?? System.Windows.Media.Brushes.Black
        });
    }

    /// خط فاصل احترافي (حد أسود مصمت) بدل الشرطات المكتوبة كنص.
    static void AddRule(System.Windows.Documents.FlowDocument doc, double top, double bottom)
    {
        doc.Blocks.Add(new System.Windows.Documents.Paragraph
        {
            Margin = new Thickness(0, top, 0, bottom),
            BorderBrush = System.Windows.Media.Brushes.Black,
            BorderThickness = new Thickness(0, 0, 0, 1)
        });
    }

    /// جدول بعمودين بدون حدود لمحاذاة التسمية/القيمة بدقة بدل دمجهم في سطر نصي واحد.
    static System.Windows.Documents.Table TwoColTable(List<(string label, string value)> rows, double size)
    {
        var t = new System.Windows.Documents.Table { CellSpacing = 0 };
        t.Columns.Add(new System.Windows.Documents.TableColumn());
        t.Columns.Add(new System.Windows.Documents.TableColumn());
        var group = new System.Windows.Documents.TableRowGroup();
        foreach (var (label, value) in rows)
        {
            var row = new System.Windows.Documents.TableRow();
            row.Cells.Add(new System.Windows.Documents.TableCell(new System.Windows.Documents.Paragraph(new System.Windows.Documents.Run(label)) { FontSize = size, FontWeight = FontWeights.SemiBold, TextAlignment = TextAlignment.Right }) { Padding = new Thickness(2, 1, 2, 1) });
            row.Cells.Add(new System.Windows.Documents.TableCell(new System.Windows.Documents.Paragraph(new System.Windows.Documents.Run(value)) { FontSize = size, TextAlignment = TextAlignment.Left }) { Padding = new Thickness(2, 1, 2, 1) });
            group.Rows.Add(row);
        }
        t.RowGroups.Add(group);
        return t;
    }

    void Clear_Click(object? s, RoutedEventArgs? e)
    {
        cart.Clear();
        RefreshCartViews();
        Barcode.Clear();
        Qty.Clear();
        PaidAmount.Clear();
        Barcode.Focus();
        UpdatePlaceholders();
    }

    void Input_TextChanged(object s, TextChangedEventArgs e) { UpdatePlaceholders(); UpdateQtyUnit(); }

    void UpdateQtyUnit()
    {
        if (QtyUnit == null || Qty == null) return;
        QtyUnit.Text = Fmt.Unit;
        var t = Qty.Text ?? "";
        QtyUnit.Visibility = (t.Contains('.') || t.Contains(',') || t.Contains('٫')) ? Visibility.Visible : Visibility.Collapsed;
    }
    void Input_GotFocus(object s, RoutedEventArgs e) => UpdatePlaceholders();
    void Input_LostFocus(object s, RoutedEventArgs e) => UpdatePlaceholders();

    void UpdatePlaceholders()
    {
        PlaceholderService.RefreshAll(this);
    }

    public class PosProductRow
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";
        public string Barcode { get; set; } = "";
        public decimal SalePrice { get; set; }
        public decimal AvailableQuantity { get; set; }
        public bool IsWeighed { get; set; }
    }

    public class CartLine
    {
        public int ProductId { get; set; }
        public string Name { get; set; } = "";
        public decimal Quantity { get; set; }
        public decimal UnitPrice { get; set; }
        public bool IsWeighed { get; set; }
        public string QtyText => Fmt.Qty(Quantity, IsWeighed);
        public decimal LineTotal => Quantity * UnitPrice;
    }
}


public sealed class PosOrder
{
    public int No { get; set; }
    public System.Collections.ObjectModel.ObservableCollection<PosPage.CartLine> Cart { get; } = new();
    public string Paid { get; set; } = "";
}

/// <summary>Open sale orders kept in memory so they survive page navigation.</summary>
public static class PosOrders
{
    static int counter = 1;
    public static List<PosOrder> All { get; } = new() { new PosOrder { No = 1 } };
    public static int Index { get; set; }
    public static PosOrder Current => All[Math.Clamp(Index, 0, All.Count - 1)];
    public static bool HasActive => All.Any(o => o.Cart.Count > 0);
    public static void Add() { All.Add(new PosOrder { No = ++counter }); }
    public static void RemoveAt(int i)
    {
        if (i < 0 || i >= All.Count) return;
        All.RemoveAt(i);
        if (All.Count == 0) All.Add(new PosOrder { No = ++counter });
        Index = Math.Clamp(Index >= i && Index > 0 ? Index - 1 : Index, 0, All.Count - 1);
    }
    public static void Reset() { All.Clear(); counter = 1; All.Add(new PosOrder { No = 1 }); Index = 0; }
}
