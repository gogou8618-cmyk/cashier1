using System.Windows;
using System.Windows.Controls;
using CashierGold.Infrastructure;
using CashierGold.Core;
namespace CashierGold.App;

public class ReturnLineRow
{
    public long SaleItemId { get; set; }
    public int ProductId { get; set; }
    public string ProductName { get; set; } = "";
    public bool IsWeighed { get; set; }
    public decimal Sold { get; set; }
    public decimal Returned { get; set; }
    public decimal Remaining => Sold - Returned;
    public string SoldQtyText => Fmt.Qty(Sold, IsWeighed);
    public string ReturnedQtyText => Fmt.Qty(Returned, IsWeighed);
    public string RemainingQtyText => Fmt.Qty(Remaining, IsWeighed);
    public string ReturnNowText { get; set; } = "0";
}

public partial class ReturnsPage : Page
{
    long? selectedSaleId;

    public sealed class ReturnSaleRow
    {
        public Sale Entity { get; init; } = new();
        public string InvoiceNo => Entity.InvoiceNo;
        public string DateText => Fmt.DateTime12(Entity.CreatedAt);
        public decimal Total => Entity.Total;
        public string PaymentLabel => Entity.PaymentMethod == "Cash"
            ? (LanguageManager.IsArabic ? "نقدي" : "Cash")
            : (LanguageManager.IsArabic ? "بطاقة" : "Card");
    }

    public ReturnsPage() { InitializeComponent(); Load_Click(this, new RoutedEventArgs()); }

    void Load_Click(object s, RoutedEventArgs e)
    {
        using var db = new AppDbContext();
        SalesGrid.ItemsSource = db.Sales.Where(x => !x.IsReturn).OrderByDescending(x => x.CreatedAt).Take(200).ToList()
            .Select(x => new ReturnSaleRow { Entity = x }).ToList();
        HideLines();
    }

    void Search_Click(object s, RoutedEventArgs e)
    {
        using var db = new AppDbContext();
        var q = InvoiceSearch.Text.Trim();
        SalesGrid.ItemsSource = db.Sales.Where(x => !x.IsReturn && (string.IsNullOrEmpty(q) || x.InvoiceNo.Contains(q))).OrderByDescending(x => x.CreatedAt).Take(200).ToList()
            .Select(x => new ReturnSaleRow { Entity = x }).ToList();
        HideLines();
    }

    void HideLines() { LinesCard.Visibility = Visibility.Collapsed; selectedSaleId = null; Status.Text = ""; }

    void SalesGrid_SelectionChanged(object s, SelectionChangedEventArgs e)
    {
        if (SalesGrid.SelectedItem is not ReturnSaleRow row) { HideLines(); return; }
        var sale = row.Entity;
        selectedSaleId = sale.Id;
        using var db = new AppDbContext();
        var products = db.Products.ToDictionary(p => p.Id);
        var rows = db.SaleItems.Where(x => x.SaleId == sale.Id)
            .ToList()
            .Where(x => x.Quantity > x.ReturnedQuantity)
            .Select(x => new ReturnLineRow
            {
                SaleItemId = x.Id,
                ProductId = x.ProductId,
                ProductName = products.TryGetValue(x.ProductId, out var p) ? p.Name : "-",
                IsWeighed = products.TryGetValue(x.ProductId, out var p2) && p2.IsWeighed,
                Sold = x.Quantity,
                Returned = x.ReturnedQuantity
            }).ToList();

        LinesTitle.Text = (LanguageManager.IsArabic ? "فاتورة " : "Invoice ") + sale.InvoiceNo;
        LinesGrid.ItemsSource = rows;
        LinesCard.Visibility = rows.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        Status.Text = rows.Count == 0 ? LanguageManager.T("كل أصناف هذه الفاتورة مرتجعة بالكامل.") : "";
    }

    void Cancel_Click(object s, RoutedEventArgs e) => HideLines();

    void Confirm_Click(object s, RoutedEventArgs e)
    {
        LinesGrid.CommitEdit(DataGridEditingUnit.Cell, true);
        LinesGrid.CommitEdit(DataGridEditingUnit.Row, true);
        if (selectedSaleId == null || LinesGrid.ItemsSource is not System.Collections.Generic.List<ReturnLineRow> rows) return;

        var lines = new System.Collections.Generic.List<(long, decimal)>();
        foreach (var row in rows)
        {
            var text = (row.ReturnNowText ?? "0").Trim().Replace('٫', '.').Replace(',', '.');
            if (string.IsNullOrEmpty(text) || text == "0") continue;
            if (!decimal.TryParse(text, System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out var qty) || qty <= 0)
            {
                Status.Text = LanguageManager.T($"كمية غير صحيحة للصنف: {row.ProductName}");
                return;
            }
            if (!row.IsWeighed && qty != decimal.Truncate(qty))
            {
                Status.Text = LanguageManager.IsArabic ? $"الصنف «{row.ProductName}» غير موزون، فالكمية لازم تكون رقم صحيح." : $"«{row.ProductName}» is not weighed; quantity must be a whole number.";
                return;
            }
            if (qty > row.Remaining)
            {
                Status.Text = LanguageManager.IsArabic ? $"الكمية أكبر من المتاح للصنف: {row.ProductName}" : $"Quantity exceeds available for: {row.ProductName}";
                return;
            }
            lines.Add((row.SaleItemId, qty));
        }

        if (lines.Count == 0) { Status.Text = LanguageManager.T("حدد كمية مرتجع على الأقل."); return; }

        var confirm = LanguageManager.Box(
            LanguageManager.T("هل تريد تنفيذ هذا المرتجع؟ سيتم إعادة الكمية للمخزون وخصم المبلغ من شيفت اليوم."),
            "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Question);
        if (confirm != MessageBoxResult.Yes) return;

        try
        {
            using var db = new AppDbContext();
            var user = Session.CurrentUser?.Id ?? 1;
            var ret = new ReturnService().CreateReturn(db, selectedSaleId.Value, lines, user);
            Status.Text = LanguageManager.IsArabic ? $"تم تنفيذ المرتجع بنجاح. رقم مستند المرتجع: {ret.InvoiceNo}" : $"Return completed. Reference: {ret.InvoiceNo}";
            HideLines();
            Load_Click(s, e);
        }
        catch (System.Exception ex)
        {
            Status.Text = ex.Message;
        }
    }
}
