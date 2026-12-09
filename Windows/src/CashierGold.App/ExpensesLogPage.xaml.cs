using System.Windows;
using System.Windows.Controls;
using CashierGold.Core;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.App;

public partial class ExpensesLogPage : Page
{
    private sealed class ExpenseLogRow
    {
        public string Kind { get; init; } = "GENERAL";
        public string CategoryLabel { get; init; } = "";
        public string Details { get; init; } = "";
        public decimal Amount { get; init; }
        public string AmountText { get; init; } = "";
        public int UserId { get; init; }
        public string UserLabel { get; init; } = "";
        public DateTime CreatedAt { get; init; }
        public string DateTimeText { get; init; } = "";
    }

    private sealed class UserOption
    {
        public int? UserId { get; init; }
        public string Label { get; init; } = "";
        public override string ToString() => Label;
    }

    private List<ExpenseLogRow> currentRows = new();
    private bool initializing = true;

    public ExpensesLogPage()
    {
        InitializeComponent();
        LoadUsers();
        initializing = false;
        LoadData();
    }

    public void ApplyLanguage()
    {
        bool ar = LanguageManager.IsArabic;
        FlowDirection = LanguageManager.Direction;
        PageTitle.Text = ar ? "سجل المصروفات" : "Expenses log";
        PageSubtitle.Text = ar
            ? "السجل الكامل لمشتريات المحل ودفع فواتير التجار والمصروفات العامة حسب المستخدم والتاريخ والوقت."
            : "Full log of shop purchases, trader payments, and general expenses by user, date, and time.";
        TotalLabel.Text = ar ? "إجمالي المصروفات" : "Total expenses";
        UserLbl.Text = ar ? "المستخدم" : "User";
        TypeLbl.Text = ar ? "نوع المصروف" : "Expense type";
        FromLbl.Text = ar ? "من تاريخ" : "From date";
        ToLbl.Text = ar ? "إلى تاريخ" : "To date";
        ShowAllBtn.Content = ar ? "عرض الكل" : "Show all";
        if (Grid.Columns.Count >= 5)
        {
            Grid.Columns[0].Header = ar ? "نوع المصروف" : "Expense type";
            Grid.Columns[1].Header = ar ? "التفاصيل" : "Details";
            Grid.Columns[2].Header = ar ? "المبلغ" : "Amount";
            Grid.Columns[3].Header = ar ? "المستخدم" : "User";
            Grid.Columns[4].Header = ar ? "التاريخ والوقت" : "Date & Time";
        }
        LoadUsers();
        LoadData();
    }

    private void LoadUsers()
    {
        initializing = true;
        var prevUser = (UserFilterBox.SelectedItem as UserOption)?.UserId;
        bool ar = LanguageManager.IsArabic;
        using var db = new AppDbContext();
        var branchId = Session.CurrentUser?.BranchId ?? 1;
        var users = db.Users.AsNoTracking()
            .Where(u => u.BranchId == null || u.BranchId == branchId)
            .OrderBy(u => u.UserName)
            .ToList();
        var options = new List<UserOption> { new() { UserId = null, Label = ar ? "كل المستخدمين" : "All users" } };
        foreach (var u in users)
        {
            var label = string.IsNullOrWhiteSpace(u.DisplayName) ? u.UserName : $"{u.DisplayName} ({u.UserName})";
            options.Add(new UserOption { UserId = u.Id, Label = label });
        }
        UserFilterBox.ItemsSource = options;
        UserFilterBox.SelectedItem = options.FirstOrDefault(o => o.UserId == prevUser) ?? options[0];
        initializing = false;
    }

    private void Filter_Changed(object sender, RoutedEventArgs e)
    {
        if (!initializing) LoadData();
    }

    private void Filter_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (!initializing) LoadData();
    }

    private void Search_Changed(object sender, TextChangedEventArgs e)
    {
        if (!initializing) LoadData();
    }

    private void ClearFilters_Click(object sender, RoutedEventArgs e)
    {
        initializing = true;
        if (UserFilterBox.Items.Count > 0) UserFilterBox.SelectedIndex = 0;
        if (TypeFilterBox.Items.Count > 0) TypeFilterBox.SelectedIndex = 0;
        FromDate.SelectedDate = null;
        ToDate.SelectedDate = null;
        SearchBox.Clear();
        initializing = false;
        LoadData();
    }

    private void LoadData()
    {
        if (!Session.IsOwner)
        {
            Grid.ItemsSource = Array.Empty<ExpenseLogRow>();
            TotalAmountText.Text = $"0 {LanguageManager.Currency}";
            return;
        }

        bool ar = LanguageManager.IsArabic;
        string cur = LanguageManager.Currency;
        using var db = new AppDbContext();
        var branchId = Session.CurrentUser?.BranchId ?? 1;
        var usersMap = db.Users.AsNoTracking().ToDictionary(
            x => x.Id,
            x => string.IsNullOrWhiteSpace(x.DisplayName) ? x.UserName : $"{x.DisplayName} ({x.UserName})"
        );

        var query = db.Expenses.AsNoTracking().Where(x => x.BranchId == branchId);
        if (UserFilterBox.SelectedItem is UserOption uo && uo.UserId.HasValue)
            query = query.Where(x => x.UserId == uo.UserId.Value);
        if (FromDate.SelectedDate.HasValue)
        {
            var start = FromDate.SelectedDate.Value.Date;
            query = query.Where(x => x.CreatedAt >= start);
        }
        if (ToDate.SelectedDate.HasValue)
        {
            var end = ToDate.SelectedDate.Value.Date.AddDays(1);
            query = query.Where(x => x.CreatedAt < end);
        }

        var selectedType = (TypeFilterBox.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "ALL";
        var search = (SearchBox.Text ?? "").Trim();

        var raw = query.OrderByDescending(x => x.CreatedAt).Take(1000).ToList();
        var rows = new List<ExpenseLogRow>(raw.Count);
        foreach (var item in raw)
        {
            string kind = "GENERAL";
            string details = item.Description ?? "";
            if (details.StartsWith("شراء منتج للمحل:", StringComparison.Ordinal))
            {
                kind = "SHOP";
                details = details["شراء منتج للمحل:".Length..].Trim();
            }
            else if (details.StartsWith("دفع فاتورة لتاجر:", StringComparison.Ordinal))
            {
                kind = "TRADER";
                details = details["دفع فاتورة لتاجر:".Length..].Trim();
            }

            if (selectedType != "ALL" && selectedType != kind) continue;

            var userLabel = usersMap.GetValueOrDefault(item.UserId, ar ? "غير معروف" : "Unknown");
            if (!string.IsNullOrEmpty(search))
            {
                bool hit = details.Contains(search, StringComparison.OrdinalIgnoreCase)
                    || userLabel.Contains(search, StringComparison.OrdinalIgnoreCase);
                if (!hit) continue;
            }

            string catLabel = kind switch
            {
                "SHOP" => ar ? "شراء منتج للمحل" : "Shop purchase",
                "TRADER" => ar ? "دفع فاتورة لتاجر" : "Trader payment",
                _ => ar ? "مصروف عام" : "General expense"
            };

            rows.Add(new ExpenseLogRow
            {
                Kind = kind,
                CategoryLabel = catLabel,
                Details = string.IsNullOrWhiteSpace(details) ? "-" : details,
                Amount = item.Amount,
                AmountText = $"{item.Amount:#,##0.##} {cur}",
                UserId = item.UserId,
                UserLabel = userLabel,
                CreatedAt = item.CreatedAt,
                DateTimeText = Fmt.DateTime12(item.CreatedAt)
            });
        }

        currentRows = rows;
        Grid.ItemsSource = currentRows;
        var sum = currentRows.Sum(r => r.Amount);
        TotalAmountText.Text = $"{sum:#,##0.##} {cur}";
    }

    private void Print_Click(object sender, RoutedEventArgs e)
    {
        bool ar = LanguageManager.IsArabic;
        string cur = LanguageManager.Currency;
        var total = currentRows.Sum(x => x.Amount);
        var subtitle = $"{(UserFilterBox.SelectedItem as UserOption)?.Label ?? ""} • {Fmt.DateTime12(DateTime.Now)}";
        var summary = new[]
        {
            new UiKit.ReportLine(ar ? "عدد العمليات" : "Transactions", currentRows.Count.ToString()),
            new UiKit.ReportLine(ar ? "إجمالي المصروفات" : "Total expenses", $"{total:#,##0.##} {cur}", true)
        };
        var headers = ar
            ? new[] { "النوع", "التفاصيل", "المبلغ", "المستخدم", "التاريخ والوقت" }
            : new[] { "Type", "Details", "Amount", "User", "Date & Time" };
        var table = currentRows.Select(r => new[] { r.CategoryLabel, r.Details, r.AmountText, r.UserLabel, r.DateTimeText });
        UiKit.PrintReport(ar ? "سجل المصروفات" : "Expenses log", subtitle, summary, table, headers);
    }
}
