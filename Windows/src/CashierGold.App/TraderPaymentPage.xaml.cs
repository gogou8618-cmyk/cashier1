using System.Windows; using System.Windows.Controls; using CashierGold.Core; using CashierGold.Infrastructure; using Microsoft.EntityFrameworkCore;
namespace CashierGold.App;
public partial class TraderPaymentPage:Page{
 public TraderPaymentPage(){InitializeComponent();Load();}
 void Load(){
  using var db=new AppDbContext();
  var branchId=Session.CurrentUser?.BranchId??1;
  var userId=Session.CurrentUser?.Id??0;
  var isOwner=Session.IsOwner;
  var users=db.Users.AsNoTracking().ToDictionary(x=>x.Id,x=>string.IsNullOrWhiteSpace(x.DisplayName)?x.UserName:x.DisplayName);
  var query=db.Expenses.Where(x=>x.BranchId==branchId&&x.Description.StartsWith("دفع فاتورة لتاجر:"));
  if(!isOwner){
   var openShift=ShiftService.OpenShift(db,branchId,userId);
   if(openShift==null){Grid.ItemsSource=Array.Empty<object>();return;}
   query=query.Where(x=>x.UserId==userId&&x.CreatedAt>=openShift.StartedAt);
  }
  Grid.ItemsSource=query.OrderByDescending(x=>x.CreatedAt).AsNoTracking().ToList().Select(x=>new { تفاصيل_العملية=x.Description, المبلغ=x.Amount, المستخدم=users.GetValueOrDefault(x.UserId,"غير معروف"), التاريخ_والوقت=Fmt.DateTime12(x.CreatedAt) }).ToList();
 }
 void Save_Click(object s,RoutedEventArgs e)
 {
  var branchId=Session.CurrentUser?.BranchId??1;
  var userId=Session.CurrentUser?.Id??1;
  if(!Session.IsOwner)
  {
   using var check=new AppDbContext();
   if(ShiftService.OpenShift(check,branchId,userId)==null){LanguageManager.Box(LanguageManager.T("ابدأ شفت جديد أولاً."));return;}
  }
  var name=TraderName.Text.Trim();
  if(string.IsNullOrWhiteSpace(name)){LanguageManager.Box(LanguageManager.T("اسم التاجر إجباري."));return;}
  if(!decimal.TryParse(Amount.Text,out var amount)||amount<=0){LanguageManager.Box(LanguageManager.T("أدخل مبلغاً صحيحاً."));return;}

  using var db=new AppDbContext();
  using var transaction=db.Database.BeginTransaction();
  try
  {
   var supplier=db.Suppliers.FirstOrDefault(x=>x.Name==name);
   if(supplier==null)
   {
    supplier=new Supplier{Name=name,CompanyName=Company.Text.Trim(),Phone=Phone.Text.Trim()};
    db.Suppliers.Add(supplier);
   }
   else
   {
    supplier.CompanyName=Company.Text.Trim();
    supplier.Phone=Phone.Text.Trim();
   }
   db.SaveChanges();

   var expense=new Expense{BranchId=branchId,UserId=userId,Description=$"دفع فاتورة لتاجر: {name} | {supplier.CompanyName}",Amount=amount};
   db.Expenses.Add(expense);
   supplier.Balance-=amount;
   db.SaveChanges();

   var code=db.Branches.FirstOrDefault(x=>x.Id==expense.BranchId)?.Code??"MAIN";
   var userRecord=db.Users.AsNoTracking().FirstOrDefault(x=>x.Id==userId);
   var userName=userRecord?.UserName??Session.CurrentUser?.UserName??"";
   var displayName=string.IsNullOrWhiteSpace(userRecord?.DisplayName)?userName:userRecord!.DisplayName;
   db.SyncQueue.Add(new SyncQueue{EntityType="Expense",EntityId=expense.Id,Operation="Create",Payload=System.Text.Json.JsonSerializer.Serialize(new{Expense=expense,BranchCode=code,UserName=userName,DisplayName=displayName,EmployeeName=displayName})});
   db.SaveChanges();
   transaction.Commit();

   TraderName.Clear();Company.Clear();Phone.Clear();Amount.Clear();Load();
   LanguageManager.Box(LanguageManager.T("تم تسجيل دفعة التاجر."));
  }
  catch(Exception ex)
  {
   transaction.Rollback();
   LanguageManager.Box(LanguageManager.T("تعذر تسجيل دفعة التاجر. لم يتم اعتماد أي تغيير.")+"\n\n"+(ex.InnerException?.Message??ex.Message));
  }
}
}
