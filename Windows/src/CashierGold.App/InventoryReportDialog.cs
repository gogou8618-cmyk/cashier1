using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using CashierGold.Core;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.App;

/// <summary>
/// تقرير "الجرد": لكل منتج في مخزن (مخازن) الفرع الحالي — الرصيد في بداية المدة المختارة،
/// حركة المدة (مبيعات/مرتجعات/مشتريات/تحويلات)، والرصيد الحالي (نهاية المدة لو المدة انتهت في الماضي).
/// </summary>
public static class InventoryReportDialog
{
    static string T2(string ar, string en) => LanguageManager.IsArabic ? ar : en;

    public sealed class Row
    {
        public string Barcode { get; set; } = "";
        public string Name { get; set; } = "";
        public string WarehouseName { get; set; } = "";
        public bool IsWeighed { get; set; }
        public decimal Opening { get; set; }
        public decimal Sold { get; set; }
        public decimal Returned { get; set; }
        public decimal Purchased { get; set; }
        public decimal TransferredIn { get; set; }
        public decimal TransferredOut { get; set; }
        public decimal Closing { get; set; }
        public string OpeningText => Fmt.Qty(Opening, IsWeighed);
        public string SoldText => Fmt.Qty(Sold, IsWeighed);
        public string ReturnedText => Fmt.Qty(Returned, IsWeighed);
        public string PurchasedText => Fmt.Qty(Purchased, IsWeighed);
        public string TransferredInText => Fmt.Qty(TransferredIn, IsWeighed);
        public string TransferredOutText => Fmt.Qty(TransferredOut, IsWeighed);
        public string ClosingText => Fmt.Qty(Closing, IsWeighed);
    }

    public static void Show(Window owner, DateTime from, DateTime toExclusive)
    {
        List<Row> rows;
        using (var db = new AppDbContext())
        {
            var bid = Session.CurrentUser?.BranchId ?? 1;
            var warehouseIds = db.Warehouses.AsNoTracking().Where(w => w.BranchId == bid).Select(w => w.Id).ToList();
            var products = db.Products.AsNoTracking().Where(p => p.IsActive).ToList();
            var balances = db.StockBalances.AsNoTracking().Where(b => warehouseIds.Contains(b.WarehouseId)).ToList();
            var warehouses = db.Warehouses.AsNoTracking().Where(w => warehouseIds.Contains(w.Id)).ToDictionary(w => w.Id, w => w.Name);
            var moves = db.StockMovements.AsNoTracking().Where(m => warehouseIds.Contains(m.WarehouseId)).ToList();

            rows = new List<Row>();
            foreach (var b in balances)
            {
                var p = products.FirstOrDefault(x => x.Id == b.ProductId);
                if (p == null) continue;
                var mine = moves.Where(m => m.WarehouseId == b.WarehouseId && m.ProductId == b.ProductId).ToList();
                var afterPeriod = mine.Where(m => m.CreatedAt >= toExclusive).Sum(m => m.Quantity);
                var withinPeriod = mine.Where(m => m.CreatedAt >= from && m.CreatedAt < toExclusive).ToList();
                var closingAtEnd = b.Quantity - afterPeriod;
                var opening = closingAtEnd - withinPeriod.Sum(m => m.Quantity);
                decimal Sum(params string[] types) => withinPeriod.Where(m => types.Contains(m.Type)).Sum(m => m.Quantity);
                rows.Add(new Row
                {
                    Barcode = p.Barcode, Name = p.Name, WarehouseName = warehouses.GetValueOrDefault(b.WarehouseId, ""), IsWeighed = p.IsWeighed,
                    Opening = opening,
                    Sold = -Sum("Sale", "RemoteSale"),
                    Returned = Sum("Return", "RemoteReturn"),
                    Purchased = Sum("Purchase", "PurchaseEdit"),
                    TransferredIn = Sum("TransferIn"),
                    TransferredOut = -Sum("TransferOut"),
                    Closing = closingAtEnd
                });
            }
            rows = rows.OrderBy(x => x.Name).ToList();
        }

        var grid = new DataGrid
        {
            AutoGenerateColumns = false, CanUserAddRows = false, CanUserDeleteRows = false, IsReadOnly = true,
            HeadersVisibility = DataGridHeadersVisibility.Column, Background = Brushes.Transparent, BorderThickness = new Thickness(0),
            ItemsSource = rows, MaxHeight = 460
        };
        grid.Columns.Add(new DataGridTextColumn { Header = T2("المنتج", "Product"), Binding = new System.Windows.Data.Binding("Name"), Width = new DataGridLength(1, DataGridLengthUnitType.Star) });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("المخزن", "Warehouse"), Binding = new System.Windows.Data.Binding("WarehouseName"), Width = 120 });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("أول المدة", "Opening"), Binding = new System.Windows.Data.Binding("OpeningText"), Width = 90 });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("مبيعات", "Sold"), Binding = new System.Windows.Data.Binding("SoldText"), Width = 90 });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("مرتجع", "Returned"), Binding = new System.Windows.Data.Binding("ReturnedText"), Width = 90 });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("مشتريات", "Purchased"), Binding = new System.Windows.Data.Binding("PurchasedText"), Width = 90 });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("تحويل وارد", "Transfer in"), Binding = new System.Windows.Data.Binding("TransferredInText"), Width = 90 });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("تحويل صادر", "Transfer out"), Binding = new System.Windows.Data.Binding("TransferredOutText"), Width = 90 });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("آخر المدة", "Closing"), Binding = new System.Windows.Data.Binding("ClosingText"), Width = 90 });

        var body = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        var note = new TextBlock
        {
            Text = $"{T2("من", "From")} {from:dd/MM/yyyy} {T2("إلى", "to")} {toExclusive.AddDays(-1):dd/MM/yyyy}",
            FontWeight = FontWeights.Bold, Margin = new Thickness(2, 0, 2, 10)
        };
        body.Children.Add(note);
        body.Children.Add(UiKit.Card(grid, 0, 8));

        Window? win = null;
        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Left, FlowDirection = FlowDirection.LeftToRight };
        var closeB = new Button { Content = T2("إغلاق", "Close"), Style = (Style)Application.Current.FindResource("ActionButtonStyle"), MinWidth = 110, Height = 42 };
        closeB.Click += (_, _) => win!.DialogResult = false;
        btns.Children.Add(closeB);
        var printB = new Button { Content = Icons.Label("print", T2("طباعة", "Print"), 20), Style = (Style)Application.Current.FindResource("GoldButtonStyle"), MinWidth = 140, Height = 42, Margin = new Thickness(8, 0, 0, 0) };
        printB.Click += (_, _) =>
        {
            var table = rows.Select(r => new[] { r.Name, r.WarehouseName, r.OpeningText, r.SoldText, r.ReturnedText, r.PurchasedText, r.TransferredInText, r.TransferredOutText, r.ClosingText });
            var header = new[] { T2("المنتج", "Product"), T2("المخزن", "Wh"), T2("أول المدة", "Opening"), T2("مبيعات", "Sold"), T2("مرتجع", "Returned"), T2("مشتريات", "Purchased"), T2("وارد", "In"), T2("صادر", "Out"), T2("آخر المدة", "Closing") };
            UiKit.PrintReport(T2("تقرير الجرد", "Inventory report"), $"{from:dd/MM/yyyy} - {toExclusive.AddDays(-1):dd/MM/yyyy}", Array.Empty<UiKit.ReportLine>(), table, header);
        };
        btns.Children.Add(printB);
        body.Children.Add(btns);

        win = UiKit.Shell(T2("تقرير الجرد", "Inventory report"), "report", 900, 100, body, owner, resizable: true);
        win.SizeToContent = SizeToContent.Height;
        win.ShowDialog();
    }
}
