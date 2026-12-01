using System.Collections.ObjectModel; using System.Text.Json; using System.Windows; using System.Windows.Controls; using System.Windows.Input; using CashierGold.Core; using CashierGold.Infrastructure; using Microsoft.EntityFrameworkCore;
namespace CashierGold.App;
public partial class PurchasesPage:Page{
 readonly ObservableCollection<Row> rows=new();
 public PurchasesPage(){InitializeComponent();Grid.ItemsSource=rows;LoadHistory();}
 void Input_KeyDown(object s,KeyEventArgs e){if(e.Key==Key.Enter){e.Handled=true;AddRow();}}
 void AddRow(){var code=Barcode.Text.Trim();if(string.IsNullOrWhiteSpace(code)||!decimal.TryParse(Qty.Text,out var q)||q<=0){LanguageManager.Box("أدخل الباركود والكمية.");return;}using var db=new AppDbContext();var p=db.Products.FirstOrDefault(x=>x.IsActive&&(x.Barcode==code||x.Sku==code));if(p==null){LanguageManager.Box("المنتج غير موجود. استخدم إضافة منتج جديد أولاً.");return;}var old=rows.FirstOrDefault(x=>x.ProductId==p.Id);if(old==null)rows.Add(new Row{ProductId=p.Id,Barcode=p.Barcode,Name=p.Name,Quantity=q,UnitPrice=p.PurchasePrice});else old.Quantity+=q;Grid.Items.Refresh();Barcode.Clear();Qty.Clear();Barcode.Focus();}
 void Save_Click(object s,RoutedEventArgs e){
  if(rows.Count==0){LanguageManager.Box("أضف منتجات إلى الفاتورة أولاً.");return;}
  if(rows.Any(r=>r.Quantity<=0 || r.UnitPrice<0)){LanguageManager.Box("راجع الكميات وأسعار الشراء؛ يجب ألا تكون الكمية صفرًا أو سالبة والسعر غير سالب.");return;}
  using var db=new AppDbContext();
  var branch=Session.CurrentUser?.BranchId??1;
  var wh=db.Warehouses.FirstOrDefault(x=>x.BranchId==branch)?.Id??1;
  var inv=new InventoryService();
  var purchaseTotal=rows.Sum(r=>decimal.Round(r.Quantity*r.UnitPrice,2,MidpointRounding.AwayFromZero));
  var purchase=new Purchase{InvoiceNo=$"P-{DateTime.Now:yyyyMMddHHmmssfff}",BranchId=branch,WarehouseId=wh,UserId=Session.CurrentUser?.Id??1,Total=purchaseTotal};
  db.Purchases.Add(purchase);db.SaveChanges();
  foreach(var r in rows){
   var lineTotal=decimal.Round(r.Quantity*r.UnitPrice,2,MidpointRounding.AwayFromZero);
   db.PurchaseItems.Add(new PurchaseItem{PurchaseId=purchase.Id,ProductId=r.ProductId,Quantity=r.Quantity,UnitPrice=r.UnitPrice,Total=lineTotal});
   inv.ApplyMovement(db,wh,r.ProductId,r.Quantity,"Purchase",purchase.InvoiceNo,Session.CurrentUser?.Id??1);
  }
  db.SaveChanges();
  var branchCode=db.Branches.FirstOrDefault(x=>x.Id==branch)?.Code??"MAIN";
  var purchaseItems=rows.Select(r=>{var product=db.Products.First(x=>x.Id==r.ProductId);var lineTotal=decimal.Round(r.Quantity*r.UnitPrice,2,MidpointRounding.AwayFromZero);return new{Barcode=product.Barcode,Name=product.Name,Quantity=r.Quantity,UnitPrice=r.UnitPrice,Total=lineTotal};}).ToList();
 db.SyncQueue.Add(new SyncQueue{EntityType="Purchase",EntityId=purchase.Id,Operation="Create",Payload=JsonSerializer.Serialize(new{Purchase=purchase,BranchCode=branchCode,Items=purchaseItems})});
 db.SaveChanges();rows.Clear();Grid.Items.Refresh();LanguageManager.Box("تم حفظ الفاتورة وتحديث كميات المخزن.");LoadHistory();}
 void AddProduct_Click(object s,RoutedEventArgs e){
  var d=new ProductEditor();
  if(d.ShowDialog()!=true)return;
  try{
   using var db=new AppDbContext();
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
   LanguageManager.Box("تمت إضافة المنتج بنجاح.","Cashier Gold",MessageBoxButton.OK,MessageBoxImage.Information);
  }catch(Exception ex){LanguageManager.Box("تعذر حفظ المنتج.\n\n"+(ex.InnerException?.Message??ex.Message),"Cashier Gold",MessageBoxButton.OK,MessageBoxImage.Error);}
 }

 public class Row{public int ProductId{get;set;}public string Barcode{get;set;}="";public string Name{get;set;}="";public decimal Quantity{get;set;}public decimal UnitPrice{get;set;}}
}