using System.Windows; using System.Windows.Controls; using CashierGold.Core; using CashierGold.Infrastructure; using Microsoft.EntityFrameworkCore;
namespace CashierGold.App;
public partial class ShopPurchasePage:Page{
 public ShopPurchasePage(){InitializeComponent();Load();}
 void Load(){
  using var db=new AppDbContext();
  var branchId=Session.CurrentUser?.BranchId??1;
  var userId=Session.CurrentUser?.Id??0;
  var isOwner=Session.IsOwner;
  var users=db.Users.AsNoTracking().ToDictionary(x=>x.Id,x=>string.IsNullOrWhiteSpace(x.DisplayName)?x.UserName:x.DisplayName);
  var query=db.Expenses.Where(x=>x.BranchId==branchId&&x.Description.StartsWith("شراء منتج للمحل:"));
  if(!isOwner){
   var openShift=ShiftService.OpenShift(db,branchId,userId);
   if(openShift==null){Grid.ItemsSource=Array.Empty<object>();return;}
   query=query.Where(x=>x.UserId==userId&&x.CreatedAt>=openShift.StartedAt);
  }
  Grid.ItemsSource=query.OrderByDescending(x=>x.CreatedAt).AsNoTracking().ToList().Select(x=>new { الوصف=x.Description, المبلغ=x.Amount, المستخدم=users.GetValueOrDefault(x.UserId,"غير معروف"), التاريخ_والوقت=Fmt.DateTime12(x.CreatedAt) }).ToList();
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
  if(!decimal.TryParse(Amount.Text,out var amount)||amount<=0){LanguageManager.Box(LanguageManager.T("أدخل مبلغاً صحيحاً."));return;}
  var description=Description.Text.Trim();
  if(string.IsNullOrWhiteSpace(description)){LanguageManager.Box(LanguageManager.T("اكتب وصف الشراء."));return;}

  using var db=new AppDbContext();
  using var transaction=db.Database.BeginTransaction();
  try
  {
   var expense=new CashierGold.Core.Expense{BranchId=branchId,UserId=userId,Description="شراء منتج للمحل: "+description,Amount=amount};
   db.Expenses.Add(expense);
   db.SaveChanges();

   var code=db.Branches.FirstOrDefault(x=>x.Id==expense.BranchId)?.Code??"MAIN";
   var userRecord=db.Users.AsNoTracking().FirstOrDefault(x=>x.Id==userId);
   var userName=userRecord?.UserName??Session.CurrentUser?.UserName??"";
   var displayName=string.IsNullOrWhiteSpace(userRecord?.DisplayName)?userName:userRecord!.DisplayName;
   db.SyncQueue.Add(new SyncQueue{EntityType="Expense",EntityId=expense.Id,Operation="Create",Payload=System.Text.Json.JsonSerializer.Serialize(new{Expense=expense,BranchCode=code,UserName=userName,DisplayName=displayName,EmployeeName=displayName})});
   db.SaveChanges();
   transaction.Commit();

   Description.Clear();Amount.Clear();Load();
   LanguageManager.Box(LanguageManager.T("تم تسجيل شراء المنتج للمحل."));
  }
  catch(Exception ex)
  {
   transaction.Rollback();
   LanguageManager.Box(LanguageManager.T("تعذر تسجيل شراء المنتج للمحل. لم يتم اعتماد أي تغيير.")+"\n\n"+(ex.InnerException?.Message??ex.Message));
  }
}
}
