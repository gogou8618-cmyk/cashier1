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
            .Select(x => new { وصف_المصروف = x.Description, المبلغ = x.Amount, المستخدم = users.GetValueOrDefault(x.UserId, "غير معروف"), التاريخ_والوقت = x.CreatedAt.ToString("yyyy-MM-dd HH:mm:ss") }).ToList();
    }
    void Save_Click(object sender, RoutedEventArgs e)
    {
        if (!decimal.TryParse(Amount.Text, out var amount) || amount <= 0) { LanguageManager.Box(LanguageManager.T("أدخل مبلغاً صحيحاً.")); return; }
        var description = Description.Text.Trim();
        if (string.IsNullOrWhiteSpace(description)) { LanguageManager.Box(LanguageManager.T("اكتب وصف المصروف.")); return; }
        using (var check = new AppDbContext())
            if (ShiftService.OpenShift(check, Session.CurrentUser?.BranchId ?? 1, Session.CurrentUser?.Id ?? 1) == null) { LanguageManager.Box(LanguageManager.T("ابدأ شفت جديد أولاً.")); return; }
        using var db = new AppDbContext();
        var expense = new Expense { BranchId = Session.CurrentUser?.BranchId ?? 1, UserId = Session.CurrentUser?.Id ?? 1, Description = description, Amount = amount, CreatedAt = DateTime.Now };
        db.Expenses.Add(expense); db.SaveChanges();
        try { var code=db.Branches.FirstOrDefault(x=>x.Id==expense.BranchId)?.Code??"MAIN"; db.SyncQueue.Add(new SyncQueue{EntityType="Expense",EntityId=expense.Id,Operation="Create",Payload=System.Text.Json.JsonSerializer.Serialize(new{Expense=expense,BranchCode=code})}); db.SaveChanges(); } catch { } Description.Clear(); Amount.Clear(); Load(); LanguageManager.Box(LanguageManager.T("تم تسجيل المصروف."));
    }
}
