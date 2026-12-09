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

    public sealed class ReturnLogRow
    {
        public string InvoiceNo { get; init; } = "";
        public string OriginalInvoiceNo { get; init; } = "-";
        public string UserLabel { get; init; } = "";
        public decimal Total { get; init; }
        public string PaymentLabel { get; init; } = "";
        public string DateText { get; init; } = "";
    }

    private sealed class UserFilterItem
    {
        public int? UserId { get; init; }
        public string Label { get; init; } = "";
        public override string ToString() => Label;
    }

    private bool initializingFilters = true;

    public ReturnsPage()
    {
        InitializeComponent();
        SetupReturnFilters();
        Load_Click(this, new RoutedEventArgs());
    }

    void SetupReturnFilters()
    {
        initializingFilters = true;
        bool isOwner = Session.IsOwner;
        bool ar = LanguageManager.IsArabic;
        ReturnsOwnerFilterBar.Visibility = isOwner ? Visibility.Visible : Visibility.Collapsed;
        ReturnsLogSubtitle.Text = isOwner
            ? (ar ? "سجل كامل بكل المرتجعات مرتبًا حسب الوقت، مع الفلترة حسب المستخدم أو التاريخ والوقت." : "Full returns log ordered chronologically, with filters by user or date/time.")
            : (ar ? "يعرض مرتجعاتك المسجلة خلال الشفت المفتوح فقط ويختفي تلقائيًا عند تقفيل الشفت." : "Shows only your returns from the currently open shift and clears when the shift closes.");

        if (isOwner)
        {
            using var db = new AppDbContext();
            var branchId = Session.CurrentUser?.BranchId ?? 1;
            var list = new List<UserFilterItem> { new() { UserId = null, Label = ar ? "كل المستخدمين" : "All users" } };
            foreach (var u in db.Users.Where(u => u.BranchId == null || u.BranchId == branchId).OrderBy(u => u.UserName).ToList())
            {
                var label = string.IsNullOrWhiteSpace(u.DisplayName) ? u.UserName : $"{u.DisplayName} ({u.UserName})";
                list.Add(new UserFilterItem { UserId = u.Id, Label = label });
            }
            ReturnUserFilter.ItemsSource = list;
            ReturnUserFilter.SelectedIndex = 0;
        }
        initializingFilters = false;
    }

    void Load_Click(object s, RoutedEventArgs e)
    {
        using var db = new AppDbContext();
        var branchId = Session.CurrentUser?.BranchId ?? 1;
        SalesGrid.ItemsSource = db.Sales.Where(x => !x.IsReturn && x.BranchId == branchId).OrderByDescending(x => x.CreatedAt).Take(200).ToList()
            .Select(x => new ReturnSaleRow { Entity = x }).ToList();
        HideLines();
        LoadReturnsLog();
    }

    void Search_Click(object s, RoutedEventArgs e)
    {
        using var db = new AppDbContext();
        var q = InvoiceSearch.Text.Trim();
        var branchId = Session.CurrentUser?.BranchId ?? 1;
        SalesGrid.ItemsSource = db.Sales.Where(x => !x.IsReturn && x.BranchId == branchId && (string.IsNullOrEmpty(q) || x.InvoiceNo.Contains(q))).OrderByDescending(x => x.CreatedAt).Take(200).ToList()
            .Select(x => new ReturnSaleRow { Entity = x }).ToList();
        HideLines();
    }

    void ReturnFilter_Changed(object s, RoutedEventArgs e) { if (!initializingFilters) LoadReturnsLog(); }
    void ReturnFilter_Changed(object s, SelectionChangedEventArgs e) { if (!initializingFilters) LoadReturnsLog(); }
    void ApplyReturnFilter_Click(object s, RoutedEventArgs e) => LoadReturnsLog();
    void ClearReturnFilter_Click(object s, RoutedEventArgs e)
    {
        initializingFilters = true;
        if (ReturnUserFilter.Items.Count > 0) ReturnUserFilter.SelectedIndex = 0;
        ReturnFromDate.SelectedDate = null;
        ReturnToDate.SelectedDate = null;
        ReturnFromTime.Clear();
        ReturnToTime.Clear();
        initializingFilters = false;
        LoadReturnsLog();
    }

    static bool TryParseHm(string? raw, out TimeSpan ts)
    {
        ts = TimeSpan.Zero;
        if (string.IsNullOrWhiteSpace(raw)) return false;
        return TimeSpan.TryParseExact(raw.Trim(), new[] { @"hh\:mm", @"h\:mm", @"HH\:mm", @"H\:mm" }, System.Globalization.CultureInfo.InvariantCulture, out ts)
            || TimeSpan.TryParse(raw.Trim(), out ts);
    }

    void LoadReturnsLog()
    {
        bool ar = LanguageManager.IsArabic;
        bool isOwner = Session.IsOwner;
        int branchId = Session.CurrentUser?.BranchId ?? 1;
        int userId = Session.CurrentUser?.Id ?? 0;

        using var db = new AppDbContext();
        var usersMap = db.Users.ToDictionary(u => u.Id, u => string.IsNullOrWhiteSpace(u.DisplayName) ? u.UserName : u.DisplayName);

        IQueryable<Sale> query = db.Sales.Where(x => x.IsReturn && x.BranchId == branchId);
        if (!isOwner)
        {
            var openShift = ShiftService.OpenShift(db, branchId, userId);
            if (openShift == null)
            {
                ReturnsLogGrid.ItemsSource = Array.Empty<ReturnLogRow>();
                ReturnsLogEmptyNote.Text = ar ? "الشفت مغلق حاليًا — لا توجد مرتجعات معروضة للشفت المفتوح." : "Shift is currently closed — no open-shift returns to display.";
                ReturnsLogEmptyNote.Visibility = Visibility.Visible;
                return;
            }
            query = query.Where(x => x.UserId == userId && x.CreatedAt >= openShift.StartedAt);
        }
        else
        {
            if (ReturnUserFilter.SelectedItem is UserFilterItem ufi && ufi.UserId.HasValue)
                query = query.Where(x => x.UserId == ufi.UserId.Value);

            if (ReturnFromDate.SelectedDate.HasValue)
            {
                var start = ReturnFromDate.SelectedDate.Value.Date;
                if (TryParseHm(ReturnFromTime.Text, out var fts)) start = start.Add(fts);
                query = query.Where(x => x.CreatedAt >= start);
            }
            if (ReturnToDate.SelectedDate.HasValue)
            {
                var end = ReturnToDate.SelectedDate.Value.Date;
                end = TryParseHm(ReturnToTime.Text, out var tts) ? end.Add(tts).AddSeconds(59) : end.AddDays(1).AddTicks(-1);
                query = query.Where(x => x.CreatedAt <= end);
            }
        }

        var list = query.OrderByDescending(x => x.CreatedAt).Take(500).ToList();
        var origIds = list.Where(x => x.OriginalSaleId.HasValue).Select(x => x.OriginalSaleId!.Value).Distinct().ToList();
        var origMap = origIds.Count == 0
            ? new Dictionary<long, string>()
            : db.Sales.Where(x => origIds.Contains(x.Id)).ToDictionary(x => x.Id, x => x.InvoiceNo);

        var rows = list.Select(x => new ReturnLogRow
        {
            InvoiceNo = x.InvoiceNo,
            OriginalInvoiceNo = x.OriginalSaleId.HasValue && origMap.TryGetValue(x.OriginalSaleId.Value, out var oNo) ? oNo : "-",
            UserLabel = usersMap.GetValueOrDefault(x.UserId, ar ? "غير معروف" : "Unknown"),
            Total = x.Total,
            PaymentLabel = x.PaymentMethod == "Cash" ? (ar ? "نقدي" : "Cash") : (ar ? "بطاقة" : "Card"),
            DateText = Fmt.DateTime12(x.CreatedAt)
        }).ToList();

        ReturnsLogGrid.ItemsSource = rows;
        ReturnsLogEmptyNote.Visibility = rows.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        ReturnsLogEmptyNote.Text = rows.Count == 0
            ? (ar ? "لا توجد عمليات مرتجع مطابقة." : "No matching return transactions.")
            : "";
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
