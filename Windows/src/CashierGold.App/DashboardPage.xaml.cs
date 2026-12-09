using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.App;

public partial class DashboardPage : Page
{
    sealed record TopProduct(string Tag, string Name, string Quantity, double Percent);
    sealed record RecentInvoice(string Tag, string Invoice, string Date, string Total);
    sealed record LowStockRow(string Name, string Quantity, string Min);
    sealed record ActivityRow(string Text, string Time);

    bool filling;

    public DashboardPage()
    {
        InitializeComponent();
        FillMonths();
        LoadDashboard();
        Loaded += (_, _) => { ApplyResponsiveLayout(); BuildSalesChart(); };
    }

    void DashboardPage_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        ApplyResponsiveLayout();
        BuildSalesChart();
    }

    void ApplyResponsiveLayout()
    {
        double w = ActualWidth;
        if (w <= 0) return;

        KpiGrid.Columns = w < 620 ? 1 : (w < 1020 ? 2 : 4);
        ActionsGrid.Columns = w < 620 ? 1 : (w < 960 ? 2 : 4);

        bool stackStatus = w < 780;
        StatusRightCol.Width = stackStatus ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        Grid.SetRow(ShiftStatusCard, 0); Grid.SetColumn(ShiftStatusCard, 0); Grid.SetColumnSpan(ShiftStatusCard, stackStatus ? 2 : 1);
        ShiftStatusCard.Margin = stackStatus ? new Thickness(0, 0, 0, 8) : new Thickness(0, 0, 7, 0);
        Grid.SetRow(BranchStatusCard, stackStatus ? 1 : 0); Grid.SetColumn(BranchStatusCard, stackStatus ? 0 : 1); Grid.SetColumnSpan(BranchStatusCard, stackStatus ? 2 : 1);
        BranchStatusCard.Margin = stackStatus ? new Thickness(0) : new Thickness(7, 0, 0, 0);

        bool stackAnalytics = w < 1060;
        AnalyticsCol1.Width = stackAnalytics ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        AnalyticsCol2.Width = stackAnalytics ? new GridLength(0) : new GridLength(1.05, GridUnitType.Star);
        Grid.SetRow(SalesChartCard, 0); Grid.SetColumn(SalesChartCard, 0); Grid.SetColumnSpan(SalesChartCard, stackAnalytics ? 3 : 1);
        SalesChartCard.Margin = stackAnalytics ? new Thickness(5, 0, 5, 10) : new Thickness(5, 0, 7, 0);
        Grid.SetRow(TopProductsCard, stackAnalytics ? 1 : 0); Grid.SetColumn(TopProductsCard, stackAnalytics ? 0 : 1); Grid.SetColumnSpan(TopProductsCard, stackAnalytics ? 3 : 1);
        TopProductsCard.Margin = stackAnalytics ? new Thickness(5, 0, 5, 10) : new Thickness(0, 0, 7, 0);
        Grid.SetRow(RecentSalesCard, stackAnalytics ? 2 : 0); Grid.SetColumn(RecentSalesCard, stackAnalytics ? 0 : 2); Grid.SetColumnSpan(RecentSalesCard, stackAnalytics ? 3 : 1);
        RecentSalesCard.Margin = stackAnalytics ? new Thickness(5, 0, 5, 0) : new Thickness(0, 0, 5, 0);

        bool stackLower = w < 1020;
        LowerCol1.Width = stackLower ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        LowerCol2.Width = stackLower ? new GridLength(0) : new GridLength(1.15, GridUnitType.Star);
        Grid.SetRow(QuickActionsCard, 0); Grid.SetColumn(QuickActionsCard, 0); Grid.SetColumnSpan(QuickActionsCard, stackLower ? 3 : 1);
        QuickActionsCard.Margin = stackLower ? new Thickness(5, 0, 5, 10) : new Thickness(5, 0, 7, 0);
        Grid.SetRow(ActivitiesCard, stackLower ? 1 : 0); Grid.SetColumn(ActivitiesCard, stackLower ? 0 : 1); Grid.SetColumnSpan(ActivitiesCard, stackLower ? 3 : 1);
        ActivitiesCard.Margin = stackLower ? new Thickness(5, 0, 5, 10) : new Thickness(0, 0, 7, 0);
        Grid.SetRow(InventoryCard, stackLower ? 2 : 0); Grid.SetColumn(InventoryCard, stackLower ? 0 : 2); Grid.SetColumnSpan(InventoryCard, stackLower ? 3 : 1);
        InventoryCard.Margin = stackLower ? new Thickness(5, 0, 5, 0) : new Thickness(0, 0, 5, 0);
    }

    string T(string ar, string en) => LanguageManager.IsArabic ? ar : en;
    static CultureInfo Cul => LanguageManager.IsArabic ? CultureInfo.GetCultureInfo("ar-EG") : CultureInfo.GetCultureInfo("en-US");

    // ---------- months ----------
    void FillMonths()
    {
        filling = true;
        foreach (var box in new[] { SalesMonthBox, RecentMonthBox })
        {
            int keep = Math.Max(0, box.SelectedIndex);
            box.Items.Clear();
            for (int i = 0; i < 6; i++)
            {
                var m = new DateTime(DateTime.Today.Year, DateTime.Today.Month, 1).AddMonths(-i);
                box.Items.Add(new ComboBoxItem { Content = m.ToString("MMMM yyyy", Cul), Tag = m });
            }
            box.SelectedIndex = keep;
        }
        filling = false;
    }

    static DateTime SelectedMonth(ComboBox box) => (box.SelectedItem as ComboBoxItem)?.Tag is DateTime d ? d : new DateTime(DateTime.Today.Year, DateTime.Today.Month, 1);
    void Month_Changed(object s, SelectionChangedEventArgs e) { if (!filling && IsLoaded) BuildSalesChart(); }
    void RecentMonth_Changed(object s, SelectionChangedEventArgs e) { if (!filling) LoadRecent(); }

    static string Delta(decimal cur, decimal prev, out bool up)
    {
        up = cur >= prev;
        if (prev == 0) return cur == 0 ? "—" : "↑ +100%";
        var pct = (cur - prev) / prev * 100m;
        return (pct >= 0 ? "↑ +" : "↓ ") + pct.ToString("0.#") + "%";
    }

    void SetDelta(TextBlock tb, decimal cur, decimal prev, bool upIsGood)
    {
        tb.Text = Delta(cur, prev, out var up) + T("  عن أمس", "  vs yesterday");
        var good = cur == prev || (up == upIsGood);
        tb.Foreground = new SolidColorBrush(cur == prev ? Color.FromRgb(230, 237, 245) : good ? Color.FromRgb(99, 255, 208) : Color.FromRgb(255, 154, 165));
    }

    void LoadRecent()
    {
        try
        {
            using var db = new AppDbContext();
            var branchId = Session.CurrentUser?.BranchId;
            var m = SelectedMonth(RecentMonthBox);
            var from = m; var to = m.AddMonths(1);
            var q = db.Sales.AsNoTracking().Where(x => !x.IsReturn && x.CreatedAt >= from && x.CreatedAt < to);
            if (branchId.HasValue) q = q.Where(x => x.BranchId == branchId.Value);
            var rows = q.OrderByDescending(x => x.CreatedAt).Take(5).ToList()
                .Select((x, i) => new RecentInvoice((i + 1).ToString("000"), x.InvoiceNo, x.CreatedAt.ToString("yyyy-MM-dd"), x.Total.ToString("#,##0.##"))).ToList();
            RecentInvoices.ItemsSource = rows.Count > 0 ? rows : new List<RecentInvoice> { new("001", T("لا توجد فواتير", "No invoices"), "—", "0.00") };
        }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine(ex); RecentInvoices.ItemsSource = new[] { new RecentInvoice("001", T("لا توجد فواتير", "No invoices"), "—", "0.00") }; }
    }

    void LoadDashboard()
    {
        try
        {
            using var db = new AppDbContext();
            var today = DateTime.Today; var yesterday = today.AddDays(-1);
            var branchId = Session.CurrentUser?.BranchId;
            var salesQuery = db.Sales.AsNoTracking().Where(x => !x.IsReturn && x.CreatedAt >= yesterday);
            var returnsQuery = db.Sales.AsNoTracking().Where(x => x.IsReturn && x.OriginalSaleId != null && x.CreatedAt >= yesterday);
            var purchasesQuery = db.Purchases.AsNoTracking().Where(x => x.CreatedAt >= yesterday);
            var expensesQuery = db.Expenses.AsNoTracking().Where(x => x.CreatedAt >= yesterday);
            if (branchId.HasValue) { salesQuery = salesQuery.Where(x => x.BranchId == branchId.Value); purchasesQuery = purchasesQuery.Where(x => x.BranchId == branchId.Value); returnsQuery = returnsQuery.Where(x => x.BranchId == branchId.Value); expensesQuery = expensesQuery.Where(x => x.BranchId == branchId.Value); }
            var salesAll = salesQuery.ToList(); var returnsAll = returnsQuery.ToList(); var purAll = purchasesQuery.ToList(); var expAll = expensesQuery.ToList();
            var sales = salesAll.Where(x => x.CreatedAt >= today).ToList();
            var returnsToday = returnsAll.Where(x => x.CreatedAt >= today).ToList();
            var purchases = purAll.Where(x => x.CreatedAt >= today).ToList();
            var expenses = expAll.Where(x => x.CreatedAt >= today).ToList();
            var cur = LanguageManager.Currency;

            decimal sT = sales.Sum(x => x.Total) - returnsToday.Sum(x => x.Total), sY = salesAll.Where(x => x.CreatedAt < today).Sum(x => x.Total) - returnsAll.Where(x => x.CreatedAt < today).Sum(x => x.Total);
            decimal pT = purchases.Sum(x => x.Total), pY = purAll.Where(x => x.CreatedAt < today).Sum(x => x.Total);
            decimal eT = expenses.Sum(x => x.Amount), eY = expAll.Where(x => x.CreatedAt < today).Sum(x => x.Amount);
            decimal nT = sT - pT - eT, nY = sY - pY - eY;
            Sales.Text = $"{sT:#,##0.##} {cur}"; Purchases.Text = $"{pT:#,##0.##} {cur}"; Expenses.Text = $"{eT:#,##0.##} {cur}"; NetSales.Text = $"{nT:#,##0.##} {cur}";
            SetDelta(SalesDelta, sT, sY, true); SetDelta(PurchasesDelta, pT, pY, true); SetDelta(ExpensesDelta, eT, eY, false); SetDelta(NetDelta, nT, nY, true);
            Invoices.Text = sales.Count.ToString();

            // ---- inventory status (real; default threshold 3 matches Android/Web) ----
            var products = db.Products.AsNoTracking().Where(x => x.IsActive).ToList();
            var whIds = db.Warehouses.AsNoTracking().Where(w => !branchId.HasValue || w.BranchId == branchId.Value).Select(w => w.Id).ToList();
            var totals = db.StockBalances.AsNoTracking().Where(b => whIds.Contains(b.WarehouseId)).ToList().GroupBy(b => b.ProductId).ToDictionary(g => g.Key, g => g.Sum(b => b.Quantity));
            int inS = 0, lowS = 0, outS = 0;
            foreach (var p in products)
            {
                var q = totals.GetValueOrDefault(p.Id, 0m);
                var threshold = p.MinStock > 0 ? p.MinStock : 3m;
                if (q <= 0) outS++; else if (q <= threshold) lowS++; else inS++;
            }
            DrawDonut(inS, lowS, outS);
            int lowAlertCount = outS + lowS;
            Products.Text = products.Count.ToString(); Customers.Text = db.Customers.Count().ToString();
            StockValue.Text = products.Sum(p => totals.GetValueOrDefault(p.Id, 0m) * p.SalePrice).ToString("#,##0.##");
            LowStockList.ItemsSource = products
                .Select(p => new { p.Name, Q = totals.GetValueOrDefault(p.Id, 0m), Threshold = p.MinStock > 0 ? p.MinStock : 3m })
                .Where(x => x.Q <= x.Threshold).OrderBy(x => x.Q).Take(6)
                .Select(x => new LowStockRow(x.Name, x.Q.ToString("N0"), x.Threshold.ToString("N0"))).ToList();

            // ---- shift & branch status strip ----
            var shiftQ = db.Shifts.AsNoTracking();
            if (branchId.HasValue) shiftQ = shiftQ.Where(s => s.BranchId == branchId.Value);
            var latestShift = shiftQ.OrderByDescending(s => s.Status == "Open").ThenByDescending(s => s.StartedAt).FirstOrDefault();
            if (latestShift != null)
            {
                var shiftUser = db.Users.AsNoTracking().FirstOrDefault(u => u.Id == latestShift.UserId);
                var cashierName = !string.IsNullOrWhiteSpace(shiftUser?.DisplayName) ? shiftUser!.DisplayName : (shiftUser?.UserName ?? "—");
                bool isOpen = string.Equals(latestShift.Status, "Open", StringComparison.OrdinalIgnoreCase);
                ShiftStatusTitle.Text = isOpen
                    ? T($"حالة الشيفت: مفتوح · بدأ {Fmt.DateTime12(latestShift.StartedAt)}", $"Shift Status: Open · Started {Fmt.DateTime12(latestShift.StartedAt)}")
                    : T($"حالة الشيفت: مغلق · بدأ {Fmt.DateTime12(latestShift.StartedAt)} · أُغلق {Fmt.DateTime12(latestShift.ClosedAt ?? latestShift.StartedAt)}", $"Shift Status: Closed · Started {Fmt.DateTime12(latestShift.StartedAt)} · Closed {Fmt.DateTime12(latestShift.ClosedAt ?? latestShift.StartedAt)}");
                ShiftStatusTitle.Foreground = (Brush)FindResource(isOpen ? "SuccessBrush" : "GoldBrush");
                ShiftCashierText.Text = T($"الموظف: {cashierName}", $"Cashier: {cashierName}");
            }
            else
            {
                ShiftStatusTitle.Text = T("لا يوجد شيفت مسجل للفرع حتى الآن", "No shift recorded for this branch yet");
                ShiftStatusTitle.Foreground = (Brush)FindResource("MutedTextBrush");
                ShiftCashierText.Text = T($"الموظف الحالي: {Session.CurrentUser?.DisplayName ?? "—"}", $"Current user: {Session.CurrentUser?.DisplayName ?? "—"}");
            }

            var branchObj = branchId.HasValue
                ? db.Branches.AsNoTracking().FirstOrDefault(b => b.Id == branchId.Value)
                : db.Branches.AsNoTracking().FirstOrDefault();
            DashboardBranchText.Text = T($"الفرع الحالي: {branchObj?.Name ?? "—"}", $"Branch: {branchObj?.Name ?? "—"}");
            int pendingSync = db.SyncQueue.Count(x => !x.Synced);
            LastSyncHintText.Text = pendingSync > 0
                ? T($"حالة المزامنة: {pendingSync} عملية بانتظار المزامنة", $"Sync: {pendingSync} pending operations")
                : T("حالة المزامنة: متزامن بالكامل", "Sync: All changes synced");

            if (lowAlertCount > 0)
            {
                LowStockBadgeIcon.Source = Icons.Get("warn");
                LowStockBadgeText.Text = T($"تنبيهات المخزون: {lowAlertCount}", $"Stock alerts: {lowAlertCount}");
                LowStockBadgeText.Foreground = (Brush)FindResource("DangerBrush");
                LowStockBadgeBtn.BorderBrush = (Brush)FindResource("DangerBrush");
                LowStockBadgeBtn.Background = (Brush)FindResource("DangerSoftBrush");
            }
            else
            {
                LowStockBadgeIcon.Source = Icons.Get("check");
                LowStockBadgeText.Text = T("المخزون منتظم", "Stock healthy");
                LowStockBadgeText.Foreground = (Brush)FindResource("SuccessBrush");
                LowStockBadgeBtn.BorderBrush = (Brush)FindResource("SuccessBrush");
                LowStockBadgeBtn.Background = (Brush)FindResource("SuccessSoftBrush");
            }

            // ---- top products: last 30 days ----
            var since = today.AddDays(-30);
            var q30 = db.Sales.AsNoTracking().Where(x => !x.IsReturn && x.CreatedAt >= since);
            if (branchId.HasValue) q30 = q30.Where(x => x.BranchId == branchId.Value);
            var ids30 = q30.Select(x => x.Id).ToList();
            var itemRows = db.SaleItems.AsNoTracking().Where(x => ids30.Contains(x.SaleId)).ToList();
            var productMap = products.ToDictionary(x => x.Id, x => x.Name);
            var top = itemRows.GroupBy(x => x.ProductId).Select(g => new { Id = g.Key, Qty = g.Sum(x => x.Quantity) }).OrderByDescending(x => x.Qty).Take(5).ToList();
            var max = top.Count == 0 ? 1m : top.Max(x => x.Qty);
            TopProductsList.ItemsSource = top.Count == 0
                ? new[] { new TopProduct("1", T("لا توجد بيانات بعد", "No data yet"), "0", 0) }
                : top.Select((x, i) => new TopProduct((i + 1).ToString(), productMap.GetValueOrDefault(x.Id, T("صنف", "Product")), x.Qty.ToString("#,##0.##"), (double)(x.Qty / max * 100m))).ToArray();

            // ---- activities: sales + purchases + expenses + stock moves ----
            var acts = new List<(DateTime t, string text)>();
            acts.AddRange(sales.OrderByDescending(x => x.CreatedAt).Take(4).Select(x => (x.CreatedAt, $"{T("فاتورة بيع #", "Sale #")}{x.InvoiceNo}")));
            acts.AddRange(purchases.OrderByDescending(x => x.CreatedAt).Take(3).Select(x => (x.CreatedAt, $"{T("فاتورة مشتريات #", "Purchase #")}{x.InvoiceNo}")));
            acts.AddRange(expenses.OrderByDescending(x => x.CreatedAt).Take(3).Select(x => (x.CreatedAt, $"{T("مصروف: ", "Expense: ")}{x.Description}")));
            var rowsAct = acts.OrderByDescending(a => a.t).Take(6).Select(a => new ActivityRow(a.text, Fmt.Time12(a.t))).ToList();
            ActivityList.ItemsSource = rowsAct.Count > 0 ? rowsAct : new List<ActivityRow> { new(T("جاهز للعمل", "Ready to work"), Fmt.Time12(DateTime.Now)) };
            LoadRecent();
        }
        catch (Exception ex)
        {
            System.Diagnostics.Debug.WriteLine(ex);
            Sales.Text = "0.00"; Purchases.Text = "0.00"; Expenses.Text = "0.00"; Invoices.Text = "0"; Products.Text = "0"; Customers.Text = "0"; StockValue.Text = "0.00"; NetSales.Text = "0.00";
            TopProductsList.ItemsSource = new[] { new TopProduct("1", T("لا توجد بيانات بعد", "No data yet"), "0", 0) };
            RecentInvoices.ItemsSource = new[] { new RecentInvoice("001", T("لا توجد فواتير", "No invoices"), "—", "0.00") };
            LowStockList.ItemsSource = new[] { new LowStockRow(T("لا توجد أصناف منخفضة", "No low-stock items"), "—", "—") };
            ActivityList.ItemsSource = new[] { new ActivityRow(T("جاهز للعمل", "Ready to work"), Fmt.Time12(DateTime.Now)) };
        }
        ApplyTexts();
    }

    // ---------- donut ----------
    static Geometry Arc(double startDeg, double sweepDeg)
    {
        const double c = 60, r = 53;
        if (sweepDeg <= 0.01) return Geometry.Empty;
        if (sweepDeg >= 359.9) sweepDeg = 359.9;
        double a0 = (startDeg - 90) * Math.PI / 180, a1 = (startDeg + sweepDeg - 90) * Math.PI / 180;
        var sg = new StreamGeometry();
        using (var ctx = sg.Open())
        {
            ctx.BeginFigure(new Point(c + r * Math.Cos(a0), c + r * Math.Sin(a0)), false, false);
            ctx.ArcTo(new Point(c + r * Math.Cos(a1), c + r * Math.Sin(a1)), new Size(r, r), 0, sweepDeg > 180, SweepDirection.Clockwise, true, false);
        }
        sg.Freeze();
        return sg;
    }

    int dIn, dLow, dOut;
    void DrawDonut(int inS, int lowS, int outS)
    {
        dIn = inS; dLow = lowS; dOut = outS;
        int total = inS + lowS + outS;
        if (total == 0) { StockArcGreen.Data = StockArcYellow.Data = StockArcRed.Data = Geometry.Empty; StockPctText.Text = "—"; return; }
        double g = 360.0 * inS / total, y = 360.0 * lowS / total, rd = 360.0 * outS / total;
        StockArcGreen.Data = Arc(0, g); StockArcYellow.Data = Arc(g, y); StockArcRed.Data = Arc(g + y, rd);
        StockPctText.Text = $"{Math.Round(100.0 * inS / total)}%";
    }

    void RefreshDashboard_Click(object sender, RoutedEventArgs e)
    {
        LoadDashboard();
        BuildSalesChart();
    }

    void AddSale_Click(object sender, RoutedEventArgs e) => (Window.GetWindow(this) as MainWindow)?.OpenDashboardAction("sale");
    void AddPurchase_Click(object sender, RoutedEventArgs e) => (Window.GetWindow(this) as MainWindow)?.OpenDashboardAction("purchase");
    void AddExpense_Click(object sender, RoutedEventArgs e) => (Window.GetWindow(this) as MainWindow)?.OpenDashboardAction("expense");
    void AddProduct_Click(object sender, RoutedEventArgs e) => (Window.GetWindow(this) as MainWindow)?.OpenDashboardAction("product");
    void LowStockBadge_Click(object sender, RoutedEventArgs e) => (Window.GetWindow(this) as MainWindow)?.OpenDashboardAction("lowstock");
    void ReportsAction_Click(object sender, RoutedEventArgs e) => (Window.GetWindow(this) as MainWindow)?.OpenDashboardAction("reports");

    void ApplyTexts()
    {
        var ar = LanguageManager.IsArabic;
        DashboardTitle.Text = ar ? "الرئيسية" : "Dashboard";
        DashboardSubtitle.Text = ar ? "نظرة سريعة على أداء نشاطك اليوم" : "A quick view of your business performance today";
        LiveText.Text = ar ? "مباشر" : "LIVE";
        SalesLabel.Text = ar ? "إجمالي مبيعات اليوم" : "Today's Sales";
        PurchasesLabel.Text = ar ? "إجمالي مشتريات اليوم" : "Today's Purchases";
        ExpensesLabel.Text = ar ? "إجمالي مصروفات اليوم" : "Today's Expenses";
        NetSalesLabel.Text = ar ? "صافي اليوم" : "Today's Net";
        SalesOverviewTitle.Text = ar ? "نظرة عامة على المبيعات" : "Sales Overview";
        TopProductsTitle.Text = ar ? "أفضل المنتجات (آخر 30 يوم)" : "Top Products (30 days)";
        RecentSalesTitle.Text = ar ? "أحدث المبيعات" : "Recent Sales";
        InvoiceHeader.Text = ar ? "رقم الفاتورة" : "Invoice No.";
        DateHeader.Text = ar ? "التاريخ" : "Date";
        TotalHeader.Text = ar ? "الإجمالي" : "Total";
        QuickActionsTitle.Text = ar ? "إجراءات سريعة" : "Quick Actions";
        RecentActivitiesTitle.Text = ar ? "آخر النشاط" : "Recent Activities";
        InventoryStatusTitle.Text = ar ? "حالة المخزون" : "Inventory Status";
        int total = Math.Max(1, dIn + dLow + dOut);
        string P(int n) => $"{Math.Round(100.0 * n / total)}%";
        InStockText.Text = ar ? $"●  متوفر ({dIn})            {P(dIn)}" : $"●  In Stock ({dIn})            {P(dIn)}";
        LowStockText.Text = ar ? $"●  منخفض ({dLow})            {P(dLow)}" : $"●  Low Stock ({dLow})         {P(dLow)}";
        OutStockText.Text = ar ? $"●  نافد ({dOut})              {P(dOut)}" : $"●  Out of Stock ({dOut})      {P(dOut)}";
        AddSaleButtonText.Text = ar ? "إضافة مبيعات" : "Add Sale";
        AddPurchaseButtonText.Text = ar ? "إضافة مشتريات" : "Add Purchase";
        AddExpenseButtonText.Text = ar ? "إضافة مصروف" : "Add Expense";
        ReportsActionButtonText.Text = ar ? "التقارير" : "Reports";
        QA1.Text = ar ? "فاتورة جديدة" : "New invoice"; QA2.Text = ar ? "إضافة مشتريات" : "Add purchase";
        QA3.Text = ar ? "إضافة منتج" : "Add product"; QA4.Text = ar ? "عرض التقارير" : "View reports";
        FillMonths();
    }

    public void ApplyLanguage()
    {
        ApplyTexts();
        LoadDashboard();
        BuildSalesChart();
    }

    void BuildSalesChart()
    {
        if (SalesChart.ActualWidth < 120) return;
        var month = SelectedMonth(SalesMonthBox);
        int days = DateTime.DaysInMonth(month.Year, month.Month);
        var values = GetMonthValues(month, days);
        var width = Math.Max(120, SalesChart.ActualWidth - 16);
        var max = Math.Max(1m, values.Max());
        SalesChartBars.Children.Clear();
        SalesChartLabels.Children.Clear();
        double slot = width / days;
        for (int i = 0; i < days; i++)
        {
            var barHeight = values[i] <= 0 ? 3 : Math.Max(6, (double)(values[i] / max) * 165d);
            var col = new Grid { Width = slot, Height = 186, VerticalAlignment = VerticalAlignment.Bottom, Background = Brushes.Transparent };
            var bar = new Border { Height = barHeight, Width = Math.Max(2.5, slot - 3), CornerRadius = new CornerRadius(4, 4, 0, 0), Background = values[i] > 0 ? (Brush)FindResource("ChartBarBrush") : (Brush)FindResource("HairlineBrush"), VerticalAlignment = VerticalAlignment.Bottom };
            col.ToolTip = $"{new DateTime(month.Year, month.Month, i + 1):dd/MM/yyyy}: {values[i]:#,##0.##} {LanguageManager.Currency}";
            col.Children.Add(bar);
            SalesChartBars.Children.Add(col);
            SalesChartLabels.Children.Add(new TextBlock { Text = (i + 1).ToString(), FontSize = slot < 12 ? 7.5 : 8.5, Foreground = (Brush)FindResource("MutedTextBrush"), Width = slot, TextAlignment = TextAlignment.Center });
        }
    }

    decimal[] GetMonthValues(DateTime month, int days)
    {
        try
        {
            using var db = new AppDbContext();
            var to = month.AddMonths(1);
            var q = db.Sales.AsNoTracking().Where(x => x.CreatedAt >= month && x.CreatedAt < to && !x.IsReturn);
            var branchId = Session.CurrentUser?.BranchId;
            if (branchId.HasValue) q = q.Where(x => x.BranchId == branchId.Value);
            var rows = q.ToList();
            return Enumerable.Range(1, days).Select(d => rows.Where(x => x.CreatedAt.Day == d).Sum(x => x.Total)).ToArray();
        }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine(ex); return new decimal[days]; }
    }
}
