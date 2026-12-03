using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using CashierGold.Core;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.App;

/// <summary>
/// "تقارير المخزن": يعرض منتجات مخزن (مخازن) الفرع الحالي فقط، مرتّبة من الأقل كمية للأكثر،
/// عشان صاحب المحل يلاحظ بسرعة إيه اللي قرب يخلص.
/// </summary>
public static class StockReportDialog
{
    static string T2(string ar, string en) => LanguageManager.IsArabic ? ar : en;

    public sealed class Row
    {
        public string Barcode { get; set; } = "";
        public string Name { get; set; } = "";
        public string WarehouseName { get; set; } = "";
        public decimal Quantity { get; set; }
        public decimal Threshold { get; set; } = 3m;
        public bool IsWeighed { get; set; }
        public bool IsLow => Quantity <= Threshold;
        public string QtyText => IsLow ? $"{Fmt.Qty(Quantity, IsWeighed)}  (≤ {Fmt.Qty(Threshold)})" : Fmt.Qty(Quantity, IsWeighed);
        public Brush QtyBrush => UiKit.Res(IsLow ? "DangerBrush" : "SuccessBrush");
    }

    public static void Show(Window owner)
    {
        List<Row> rows;
        using (var db = new AppDbContext())
        {
            var bid = Session.CurrentUser?.BranchId ?? 1;
            rows = (from b in db.StockBalances.AsNoTracking()
                    join p in db.Products.AsNoTracking() on b.ProductId equals p.Id
                    join w in db.Warehouses.AsNoTracking() on b.WarehouseId equals w.Id
                    where w.BranchId == bid && p.IsActive
                    select new Row
                    {
                        Barcode = p.Barcode,
                        Name = p.Name,
                        WarehouseName = w.Name,
                        Quantity = b.Quantity,
                        Threshold = p.MinStock > 0 ? p.MinStock : 3m,
                        IsWeighed = p.IsWeighed
                    })
                   .ToList()
                   .OrderBy(x => x.Quantity)
                   .ToList();
        }

        var grid = new DataGrid
        {
            AutoGenerateColumns = false, CanUserAddRows = false, CanUserDeleteRows = false, IsReadOnly = true,
            HeadersVisibility = DataGridHeadersVisibility.Column, Background = Brushes.Transparent, BorderThickness = new Thickness(0),
            ItemsSource = rows, MaxHeight = 460
        };
        grid.Columns.Add(new DataGridTextColumn { Header = T2("الباركود", "Barcode"), Binding = new System.Windows.Data.Binding("Barcode"), Width = 150 });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("المنتج", "Product"), Binding = new System.Windows.Data.Binding("Name"), Width = new DataGridLength(1, DataGridLengthUnitType.Star) });
        grid.Columns.Add(new DataGridTextColumn { Header = T2("المخزن", "Warehouse"), Binding = new System.Windows.Data.Binding("WarehouseName"), Width = 160 });

        var qtyFactory = new FrameworkElementFactory(typeof(TextBlock));
        qtyFactory.SetBinding(TextBlock.TextProperty, new System.Windows.Data.Binding("QtyText"));
        qtyFactory.SetBinding(TextBlock.ForegroundProperty, new System.Windows.Data.Binding("QtyBrush"));
        qtyFactory.SetValue(TextBlock.FontWeightProperty, FontWeights.Bold);
        grid.Columns.Add(new DataGridTemplateColumn
        {
            Header = T2("الكمية المتاحة", "Available qty"),
            Width = 155,
            CellTemplate = new DataTemplate { VisualTree = qtyFactory }
        });

        var body = new StackPanel { Margin = new Thickness(20, 16, 20, 18) };
        var note = new TextBlock
        {
            Text = T2("مرتّبة من الأقل كمية إلى الأكثر، عشان تلاحظ بسرعة إيه اللي قرب يخلص.", "Sorted from the lowest quantity to the highest, so you can spot what's about to run out."),
            TextWrapping = TextWrapping.Wrap, Margin = new Thickness(2, 0, 2, 10)
        };
        note.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        body.Children.Add(note);
        body.Children.Add(UiKit.Card(grid, 0, 8));

        Window? win = null;
        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Left, FlowDirection = FlowDirection.LeftToRight };
        var closeB = new Button { Content = T2("إغلاق", "Close"), Style = (Style)Application.Current.FindResource("ActionButtonStyle"), MinWidth = 110, Height = 42 };
        closeB.Click += (_, _) => win!.DialogResult = false;
        btns.Children.Add(closeB);
        body.Children.Add(btns);

        win = UiKit.Shell(T2("تقارير المخزن", "Stock reports"), "stock", 760, 100, body, owner, resizable: true);
        win.SizeToContent = SizeToContent.Height;
        win.ShowDialog();
    }
}
