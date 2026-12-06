using System.Windows; using System.Windows.Controls; using CashierGold.Infrastructure; using Microsoft.EntityFrameworkCore;
namespace CashierGold.App; public partial class ReportsPage:Page { public ReportsPage(){InitializeComponent();From.SelectedDate=DateTime.Today;To.SelectedDate=DateTime.Today;
  try{
  using(var db=new AppDbContext()){var branchId=Session.CurrentUser?.BranchId;var q=db.Sales.AsNoTracking().AsQueryable();if(branchId.HasValue)q=q.Where(x=>x.BranchId==branchId.Value);var first=q.OrderBy(x=>x.CreatedAt).Select(x=>x.CreatedAt).FirstOrDefault();InvFrom.SelectedDate=first==default?DateTime.Today:first.Date;InvTo.SelectedDate=DateTime.Today;}
  }catch(Exception ex){System.Diagnostics.Debug.WriteLine(ex);InvFrom.SelectedDate=DateTime.Today;InvTo.SelectedDate=DateTime.Today;}
  Load();} void ReportsPage_SizeChanged(object s, SizeChangedEventArgs e) { SummaryGrid.Columns = ActualWidth < 680 ? 1 : 3; } void Load(){try{using var db=new AppDbContext();var f=From.SelectedDate?.Date??DateTime.Today;var t=(To.SelectedDate?.Date??f).AddDays(1);var branchId=Session.CurrentUser?.BranchId;var query=db.Sales.Where(x=>x.CreatedAt>=f&&x.CreatedAt<t&&!x.IsReturn);var retQuery=db.Sales.Where(x=>x.CreatedAt>=f&&x.CreatedAt<t&&x.IsReturn&&x.OriginalSaleId!=null);if(branchId.HasValue){query=query.Where(x=>x.BranchId==branchId.Value);retQuery=retQuery.Where(x=>x.BranchId==branchId.Value);}var vals=query.Select(x=>x.Total).ToList();var returned=retQuery.Select(x=>x.Total).ToList().Sum();var total=vals.Sum()-returned;Sales.Text=LanguageManager.IsArabic?$"{total:#,##0.##} ج.م":$"{total:#,##0.##} EGP";Invoices.Text=vals.Count.ToString();var average=vals.Count==0?0m:total/vals.Count;Average.Text=LanguageManager.IsArabic?$"{average:#,##0.##} ج.م":$"{average:#,##0.##} EGP";}catch(Exception ex){System.Diagnostics.Debug.WriteLine(ex);Sales.Text=LanguageManager.IsArabic?"0.00 ج.م":"0.00 EGP";Invoices.Text="0";Average.Text=LanguageManager.IsArabic?"0.00 ج.م":"0.00 EGP";}} void Load_Click(object s,RoutedEventArgs e)=>Load();
 void Print_Click(object s,RoutedEventArgs e){
  Load(); bool ar=LanguageManager.IsArabic; var f=From.SelectedDate?.Date??DateTime.Today; var t=To.SelectedDate?.Date??f;
  UiKit.PrintReport(ar?"تقرير المبيعات":"Sales report",$"{f:dd/MM/yyyy} - {t:dd/MM/yyyy}",new[]{
   new UiKit.ReportLine(ar?"إجمالي المبيعات":"Total sales",Sales.Text,true),
   new UiKit.ReportLine(ar?"عدد الفواتير":"Invoices",Invoices.Text),
   new UiKit.ReportLine(ar?"متوسط الفاتورة":"Average invoice",Average.Text)});
 }
 void InvShow_Click(object s,RoutedEventArgs e){
  var f=InvFrom.SelectedDate?.Date??DateTime.Today;
  var t=(InvTo.SelectedDate?.Date??f).AddDays(1);
  if(t<=f){LanguageManager.Box(LanguageManager.T("تأكد إن تاريخ \"إلى\" بعد تاريخ \"من\"."));return;}
  InventoryReportDialog.Show(Window.GetWindow(this),f,t);
 } }
