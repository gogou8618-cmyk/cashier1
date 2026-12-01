using System.Windows; using System.Windows.Controls; using CashierGold.Core; using CashierGold.Infrastructure; using Microsoft.EntityFrameworkCore;
namespace CashierGold.App;
public class TransferRow { public string DateText { get; set; }=""; public string ProductName { get; set; }=""; public string QtyText { get; set; }=""; public string From { get; set; }=""; public string To { get; set; }=""; public string StatusText { get; set; }=""; }
public partial class TransfersPage:Page { public TransfersPage(){InitializeComponent();Load();} void Load(){using var db=new AppDbContext();var ws=db.Warehouses.AsNoTracking().OrderBy(x=>x.Name).ToList();From.ItemsSource=ws;To.ItemsSource=ws;From.SelectedIndex=0;To.SelectedIndex=ws.Count>1?1:0;
  var moves=db.StockMovements.Where(x=>x.Type.StartsWith("Transfer")).AsNoTracking().ToList();
  var productNames=db.Products.AsNoTracking().ToDictionary(p=>p.Id,p=>p.Name);
  var rows=new List<(DateTime sort,TransferRow row)>();
  foreach(var g in moves.GroupBy(x=>x.Reference))
  {
    var outRow=g.FirstOrDefault(x=>x.Type=="TransferOut");
    var inRow=g.FirstOrDefault(x=>x.Type=="TransferIn");
    var any=outRow??inRow; if(any==null) continue;
    var status = outRow!=null && inRow!=null ? LanguageManager.T("تم التحويل")
               : outRow!=null ? LanguageManager.T("بانتظار استلام الفرع الآخر")
               : LanguageManager.T("مستلم من فرع آخر");
    rows.Add((any.CreatedAt, new TransferRow{
      DateText=Fmt.DateTime12(any.CreatedAt),
      ProductName=productNames.TryGetValue(any.ProductId,out var nm)?nm:any.ProductId.ToString(),
      QtyText=Math.Abs(any.Quantity).ToString("#,##0.##"),
      From=any.FromLabel??"-",
      To=any.ToLabel??"-",
      StatusText=status
    }));
  }
  Grid.ItemsSource=rows.OrderByDescending(x=>x.sort).Select(x=>x.row).ToList();
 } void Transfer_Click(object s,RoutedEventArgs e){if(From.SelectedValue is not int from||To.SelectedValue is not int to||from==to){LanguageManager.Box(LanguageManager.T("اختر مخزنين مختلفين."));return;}if(!decimal.TryParse(Qty.Text,out var qty)||qty<=0){LanguageManager.Box(LanguageManager.T("الكمية غير صحيحة."));return;}using var db=new AppDbContext();var p=db.Products.FirstOrDefault(x=>x.Barcode==Barcode.Text.Trim());if(p==null){LanguageManager.Box(LanguageManager.T("المنتج غير موجود."));return;}try{
  var wFrom=db.Warehouses.First(x=>x.Id==from); var wTo=db.Warehouses.First(x=>x.Id==to);
  var uid=Session.CurrentUser?.Id??1;
  if(wFrom.BranchId!=wTo.BranchId){
   // تحويل بين فرعين: يُخصم من هنا ويُضاف في مخزن الفرع الآخر عبر المزامنة
   var bal=db.StockBalances.FirstOrDefault(x=>x.WarehouseId==from&&x.ProductId==p.Id)?.Quantity??0m;
   if(bal<qty){LanguageManager.Box(LanguageManager.T("الرصيد غير كافٍ في المخزن المحوَّل منه."));return;}
   var fromBranch=db.Branches.First(x=>x.Id==wFrom.BranchId); var toBranch=db.Branches.First(x=>x.Id==wTo.BranchId);
   var reference=$"TRF-OUT-{DateTime.Now:yyyyMMddHHmmssfff}";
   new InventoryService().ApplyMovement(db,from,p.Id,-qty,"TransferOut",reference,uid,$"{fromBranch.Name} - {wFrom.Name}",$"{toBranch.Name} - {wTo.Name}");
   db.SyncQueue.Add(new SyncQueue{EntityType="Transfer",EntityId=0,Operation="Create",Payload=System.Text.Json.JsonSerializer.Serialize(new{FromBranchCode=fromBranch.Code,FromWarehouseName=wFrom.Name,ToBranchCode=toBranch.Code,ToWarehouseName=wTo.Name,Barcode=p.Barcode,Name=p.Name,SalePrice=p.SalePrice,Quantity=qty,Reference=reference})});
   db.SaveChanges();Load();
   LanguageManager.Box(LanguageManager.IsArabic?$"تم خصم الكمية من مخزنك وإرسال التحويل إلى فرع «{toBranch.Name}». ستظهر في مخزنه عند مزامنته.":$"Quantity deducted and the transfer was sent to branch «{toBranch.Name}». It will appear in its stock on its next sync.");
   return;
  }
  new InventoryService().Transfer(db,from,to,p.Id,qty,uid);db.SaveChanges();Load();LanguageManager.Box(LanguageManager.T("تم التحويل بنجاح."));}catch(Exception ex){LanguageManager.Box(ex.Message);}} }