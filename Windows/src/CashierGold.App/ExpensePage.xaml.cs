using System.Windows;
using System.Windows.Controls;
using CashierGold.Core;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;
namespace CashierGold.App;
public partial class ExpensePage : Page
{
    public ExpensePage() { InitializeComponent(); Load(); }
    void Load()
    {
        using var db = new AppDbContext();
        var branchId = Session.CurrentUser?.BranchId ?? 1;
        var users = db.Users.AsNoTracking().ToDictionary(x => x.Id, x => string.IsNullOrWhiteSpace(x.DisplayName) ? x.UserName : x.DisplayName);
        Grid.ItemsSource = db.Expenses.Where(x => x.BranchId == branchId && !x.Description.StartsWith("شراء منتج للمحل:") && !x.Description.StartsWith("دفع فاتورة لتاجر:"))
            .OrderByDescending(x => x.CreatedAt).AsNoTracking().ToList()
            .Select(x => new { وصف_المصروف = x.Description, المبلغ = x.Amount, المستخدم = users.GetValueOrDefault(x.UserId, "غير معروف"), التاريخ_والوقت = Fmt.DateTime12(x.CreatedAt) }).ToList();
    }
    void Save_Click(object sender, RoutedEventArgs e)
    {
        if (!decimal.TryParse(Amount.Text, out var amount) || amount <= 0) { LanguageManager.Box(LanguageManager.T("أدخل مبلغاً صحيحاً.")); return; }
        var description = Description.Text.Trim();
        if (string.IsNullOrWhiteSpace(description)) { LanguageManager.Box(LanguageManager.T("اكتب وصف المصروف.")); return; }

        var branchId = Session.CurrentUser?.BranchId ?? 1;
        var userId = Session.CurrentUser?.Id ?? 1;
        if (!Session.IsOwner)
        {
            using var check = new AppDbContext();
            if (ShiftService.OpenShift(check, branchId, userId) == null) { LanguageManager.Box(LanguageManager.T("ابدأ شفت جديد أولاً.")); return; }
        }

        using var db = new AppDbContext();
        using var transaction = db.Database.BeginTransaction();
        try
        {
            var expense = new Expense { BranchId = branchId, UserId = userId, Description = description, Amount = amount, CreatedAt = DateTime.Now };
            db.Expenses.Add(expense);
            db.SaveChanges();

            var code = db.Branches.FirstOrDefault(x => x.Id == expense.BranchId)?.Code ?? "MAIN";
            var userRecord = db.Users.AsNoTracking().FirstOrDefault(x => x.Id == userId);
            var userName = userRecord?.UserName ?? Session.CurrentUser?.UserName ?? "";
            var displayName = string.IsNullOrWhiteSpace(userRecord?.DisplayName) ? userName : userRecord!.DisplayName;
            db.SyncQueue.Add(new SyncQueue { EntityType = "Expense", EntityId = expense.Id, Operation = "Create", Payload = System.Text.Json.JsonSerializer.Serialize(new { Expense = expense, BranchCode = code, UserName = userName, DisplayName = displayName, EmployeeName = displayName }) });
            db.SaveChanges();
            transaction.Commit();

            Description.Clear();
            Amount.Clear();
            Load();
            LanguageManager.Box(LanguageManager.T("تم تسجيل المصروف."));
        }
        catch (Exception ex)
        {
            transaction.Rollback();
            LanguageManager.Box(LanguageManager.T("تعذر تسجيل المصروف. لم يتم اعتماد أي تغيير.") + "\n\n" + (ex.InnerException?.Message ?? ex.Message));
        }
    }
}
