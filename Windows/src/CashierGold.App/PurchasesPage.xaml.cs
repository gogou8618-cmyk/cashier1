using System.Collections.ObjectModel; using System.Text.Json; using System.Windows; using System.Windows.Controls; using System.Windows.Input; using CashierGold.Core; using CashierGold.Infrastructure; using Microsoft.EntityFrameworkCore;
namespace CashierGold.App;
public partial class PurchasesPage:Page{
 readonly ObservableCollection<Row> rows=new();
 public PurchasesPage(){InitializeComponent();Grid.ItemsSource=rows;LoadHistory();}
 void Input_KeyDown(object s,KeyEventArgs e){if(e.Key==Key.Enter){e.Handled=true;AddRow();}}
 void AddRow(){var code=Barcode.Text.Trim();if(string.IsNullOrWhiteSpace(code)||!decimal.TryParse(Qty.Text,out var q)||q<=0){LanguageManager.Box("أدخل الباركود والكمية.");return;}using var db=new AppDbContext();var p=db.Products.FirstOrDefault(x=>x.IsActive&&(x.Barcode==code||x.Sku==code));if(p==null){LanguageManager.Box("المنتج غير موجود. استخدم إضافة منتج جديد أولاً.");return;}var old=rows.FirstOrDefault(x=>x.ProductId==p.Id);if(old==null)rows.Add(new Row{ProductId=p.Id,Barcode=p.Barcode,Name=p.Name,Quantity=q,UnitPrice=p.PurchasePrice});else old.Quantity+=q;Grid.Items.Refresh();Barcode.Clear();Qty.Clear();Barcode.Focus();}
 void Save_Click(object s,RoutedEventArgs e)
 {
  if(rows.Count==0){LanguageManager.Box("أضف منتجات إلى الفاتورة أولاً.");return;}
  if(rows.Any(r=>r.Quantity<=0 || r.UnitPrice<0)){LanguageManager.Box("راجع الكميات وأسعار الشراء؛ يجب ألا تكون الكمية صفرًا أو سالبة والسعر غير سالب.");return;}

  using var db=new AppDbContext();
  var branch=Session.CurrentUser?.BranchId??1;
  var userId=Session.CurrentUser?.Id??1;
  var warehouse=db.Warehouses.FirstOrDefault(x=>x.BranchId==branch&&x.IsActive);
  if(warehouse==null){LanguageManager.Box("لا يوجد مخزن نشط تابع لهذا الفرع. أنشئ مخزنًا للفرع أولاً.");return;}

  using var transaction=db.Database.BeginTransaction();
  try
  {
   var productIds=rows.Select(r=>r.ProductId).Distinct().ToList();
   var products=db.Products.Where(p=>p.IsActive&&productIds.Contains(p.Id)).ToDictionary(p=>p.Id);
   if(products.Count!=productIds.Count){LanguageManager.Box("يوجد منتج لم يعد موجودًا أو غير نشط. حدّث الفاتورة وحاول مرة أخرى.");return;}

   var purchaseTotal=rows.Sum(r=>decimal.Round(r.Quantity*r.UnitPrice,2,MidpointRounding.AwayFromZero));
   // B2: لاحقة عشوائية قصيرة لمنع تصادم رقم الفاتورة بين جهازين في نفس المللي ثانية بالظبط.
   var purchase=new Purchase{InvoiceNo=$"P-{DateTime.Now:yyyyMMddHHmmssfff}-{Random.Shared.Next(1000,9999)}",BranchId=branch,WarehouseId=warehouse.Id,UserId=userId,Total=purchaseTotal};
   db.Purchases.Add(purchase);
   db.SaveChanges();

   var inventory=new InventoryService();
   foreach(var row in rows)
   {
    var lineTotal=decimal.Round(row.Quantity*row.UnitPrice,2,MidpointRounding.AwayFromZero);
    db.PurchaseItems.Add(new PurchaseItem{PurchaseId=purchase.Id,ProductId=row.ProductId,Quantity=row.Quantity,UnitPrice=row.UnitPrice,Total=lineTotal});
    inventory.ApplyMovement(db,warehouse.Id,row.ProductId,row.Quantity,"Purchase",purchase.InvoiceNo,userId);
   }
   db.SaveChanges();

   var branchCode=db.Branches.FirstOrDefault(x=>x.Id==branch)?.Code??"MAIN";
   var purchaseItems=rows.Select(row=>
   {
    var product=products[row.ProductId];
    var lineTotal=decimal.Round(row.Quantity*row.UnitPrice,2,MidpointRounding.AwayFromZero);
    return new{Barcode=product.Barcode,Name=product.Name,Quantity=row.Quantity,UnitPrice=row.UnitPrice,Total=lineTotal};
   }).ToList();
   // WarehouseName أُضيفت هنا (حل معماري لبند B - مراجعة سابعة): حدث Purchase كان بيوصل للسيرفر
   // من غير اسم المخزن إطلاقًا (بس WarehouseId محلي رقمي بلا معنى عبر الأجهزة)، فالرصيد المركزي
   // الجديد (stock_ledger في الـWorker) ما كانش يقدر يتتبّع المشتريات. إضافة حقل نصي بس - مفيش
   // تغيير في الواجهة أو الشكل أو أي سلوك محلي.
   db.SyncQueue.Add(new SyncQueue{EntityType="Purchase",EntityId=purchase.Id,Operation="Create",Payload=JsonSerializer.Serialize(new{Purchase=purchase,BranchCode=branchCode,WarehouseName=warehouse.Name,Items=purchaseItems})});
   db.SaveChanges();
   transaction.Commit();

   rows.Clear();
   Grid.Items.Refresh();
   LanguageManager.Box("تم حفظ الفاتورة وتحديث كميات المخزن.");
   LoadHistory();
  }
  catch(Exception ex)
  {
   transaction.Rollback();
   LanguageManager.Box("تعذر حفظ فاتورة المشتريات. لم يتم اعتماد أي تغيير.\n\n"+(ex.InnerException?.Message??ex.Message),"Cashier Gold",MessageBoxButton.OK,MessageBoxImage.Error);
  }
 }
 void AddProduct_Click(object s,RoutedEventArgs e){
  var d=new ProductEditor();
  if(d.ShowDialog()!=true)return;
  try{
   using var db=new AppDbContext();
   using var transaction=db.Database.BeginTransaction();
   var product=d.Product;
   if(db.Products.Any(x=>x.Barcode==product.Barcode)){LanguageManager.Box("هذا الباركود مستخدم بالفعل.","Cashier Gold",MessageBoxButton.OK,MessageBoxImage.Warning);return;}
   var category=db.Categories.OrderBy(x=>x.Id).FirstOrDefault() ?? new Category{Name="عام",IsActive=true};
   if(category.Id==0) db.Categories.Add(category);
   var unit=db.Units.OrderBy(x=>x.Id).FirstOrDefault() ?? new Unit{Name="قطعة",Symbol="قطعة",IsActive=true};
   if(unit.Id==0) db.Units.Add(unit);
   db.SaveChanges();
   product.CategoryId=category.Id; product.UnitId=unit.Id;
   db.Products.Add(product);
   db.SaveChanges();
   if(!string.Equals(Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE"),"BR002",StringComparison.OrdinalIgnoreCase)){
    db.SyncQueue.Add(new SyncQueue{EntityType="Product",EntityId=product.Id,Operation="Upsert",Payload=SyncPayload.Product(product)});
    db.SaveChanges();
   }
   transaction.Commit();
   LanguageManager.Box("تمت إضافة المنتج بنجاح.","Cashier Gold",MessageBoxButton.OK,MessageBoxImage.Information);
  }catch(Exception ex){LanguageManager.Box("تعذر حفظ المنتج.\n\n"+(ex.InnerException?.Message??ex.Message),"Cashier Gold",MessageBoxButton.OK,MessageBoxImage.Error);}
 }

 public class Row{public int ProductId{get;set;}public string Barcode{get;set;}="";public string Name{get;set;}="";public decimal Quantity{get;set;}public decimal UnitPrice{get;set;}}
}