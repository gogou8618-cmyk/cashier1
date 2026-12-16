using System.Windows; using System.Windows.Controls; using CashierGold.Infrastructure; using Microsoft.EntityFrameworkCore;
namespace CashierGold.App;
public partial class SalesPage:Page{
 public SalesPage(){InitializeComponent();Load();}
 public void ApplyLanguage(){
  bool ar=LanguageManager.IsArabic;
  FlowDirection=LanguageManager.Direction;
  SalesPageTitle.Text=ar?"تقارير الشفتات":"Shift reports";
  SalesPageSubtitle.Text=ar?"شفتات الكاشير وأوقات البداية والنهاية وتقرير المصروفات والمبيعات.":"Cashier shifts, start/end times, expenses, and sales reports.";
  if(Grid.Columns.Count>=6){
   Grid.Columns[0].Header=ar?"اسم المستخدم":"Username";
   Grid.Columns[1].Header=ar?"التاريخ":"Date";
   Grid.Columns[2].Header=ar?"بدأ":"Started";
   Grid.Columns[3].Header=ar?"انتهى":"Ended";
   Grid.Columns[4].Header=ar?"الحالة":"Status";
   Grid.Columns[5].Header=ar?"التقرير":"Report";
  }
  Load();
 }
 void Load(){using var db=new AppDbContext();var currentUser=Session.CurrentUser;var currentBranchId=currentUser==null?1:currentUser.BranchId;var query=from s in db.Shifts.AsNoTracking() join u in db.Users.AsNoTracking() on s.UserId equals u.Id select new ShiftRow{Id=s.Id,BranchId=s.BranchId,UserId=s.UserId,UserName=u.UserName,DisplayName=u.DisplayName,StartedAt=s.StartedAt,ClosedAt=s.ClosedAt,Status=s.Status,CashSales=s.CashSales,CardSales=s.CardSales,TraderPayments=s.TraderPayments,ShopPurchases=s.ShopPurchases,GeneralExpenses=s.GeneralExpenses};if(!Session.IsOwner)query=query.Where(x=>x.BranchId==currentBranchId);Grid.ItemsSource=query.OrderByDescending(x=>x.StartedAt).ToList();}
 void Open_Click(object s,RoutedEventArgs e)
 {
  if((s as Button)?.Tag is not ShiftRow r)return;
  using var db=new AppDbContext();
  var currentSales=r.CashSales+r.CardSales;
  // Matches the Worker's authoritative NetAfterExpenses (index.js): cash+card sales
  // minus trader payments, shop purchases AND ordinary/general expenses.
  var totalExpenses=r.TraderPayments+r.ShopPurchases+r.GeneralExpenses;
  var actualCash = currentSales - totalExpenses;
  var day=r.StartedAt.Date;
  var branchId=r.BranchId;
  var previousShift=db.Shifts.AsNoTracking().Where(x=>x.UserId==r.UserId&&x.BranchId==branchId&&x.StartedAt<r.StartedAt).OrderByDescending(x=>x.StartedAt).FirstOrDefault();
  var previousSales=previousShift==null ? 0m : previousShift.CashSales + previousShift.CardSales;
  var previousActualCash=previousShift==null ? 0m : previousSales - previousShift.TraderPayments - previousShift.ShopPurchases - previousShift.GeneralExpenses;
  var change=previousActualCash==0m ? (actualCash>0m?100m:0m) : ((actualCash-previousActualCash)/previousActualCash)*100m;
  bool ar=LanguageManager.IsArabic; string cur=LanguageManager.Currency;
  var gold=new System.Windows.Media.SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString("#EAB949")); gold.Freeze(); var up=change>=0; 
  var panel=new StackPanel{Margin=new Thickness(22,16,22,18)};
  var headCard=new StackPanel();
  var hTitle=new TextBlock{Text=LanguageManager.T($"تقرير شفت {r.UserName}"),FontSize=24,FontWeight=FontWeights.Bold};
  hTitle.SetResourceReference(TextBlock.ForegroundProperty,"TextBrush");
  var hSub=new TextBlock{Text=$"{Fmt.DateTime12(r.StartedAt)}  —  {Fmt.DateTime12(r.ClosedAt)}",Margin=new Thickness(0,5,0,0)};
  hSub.SetResourceReference(TextBlock.ForegroundProperty,"MutedTextBrush");
  headCard.Children.Add(hTitle);
  headCard.Children.Add(hSub);
  panel.Children.Add(headCard);
  void M(string icon,string label,decimal v,bool strong=false){ panel.Children.Add(UiKit.Card(UiKit.MetricRow(icon,LanguageManager.T(label),$"{v:#,##0.##} {cur}",strong?gold:null),13,4)); }
  panel.Children.Add(new Border{Height=10});
  M("pay_cash","إجمالي البيع النقدي",r.CashSales);
  M("pay_card","إجمالي البيع بالبطاقة",r.CardSales);
  M("pay_cash","إجمالي المبيعات قبل خصم المصروفات",currentSales);
  M("expenses_log","دفع فاتورة لتاجر",r.TraderPayments);
  M("expenses_log","شراء منتج للمحل",r.ShopPurchases);
  M("expenses_log","مصروفات عامة",r.GeneralExpenses);
  M("expenses_log","إجمالي المصروفات",totalExpenses);
  M("shift_net","صافي الشفت بعد خصم المصروفات",actualCash,true);
  var cmp=new StackPanel();
  var cmpTitle=new TextBlock{Text=LanguageManager.T("مقارنة المبيعات مع آخر يوم بيع لنفس المستخدم"),FontSize=16,FontWeight=FontWeights.Bold};
  cmpTitle.SetResourceReference(TextBlock.ForegroundProperty,"TextBrush");
  var cmpSub=new TextBlock{Text=ar ? $"صافي الشفت اليوم: {actualCash:#,##0.##} ج.م   |   الشفت السابق: {previousActualCash:#,##0.##} ج.م" : $"Net shift today: {actualCash:#,##0.##} EGP   |   Previous shift: {previousActualCash:#,##0.##} EGP",FontSize=13,Margin=new Thickness(0,8,0,8),TextWrapping=TextWrapping.Wrap};
  cmpSub.SetResourceReference(TextBlock.ForegroundProperty,"MutedTextBrush");
  cmp.Children.Add(cmpTitle);
  cmp.Children.Add(cmpSub);
  var pctRow=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Center,Margin=new Thickness(0,2,0,6)};
  pctRow.Children.Add(Icons.Img(up?"up":"down",28,new Thickness(0,0,8,0)));
  pctRow.Children.Add(new TextBlock{Text=$"{Math.Abs(change):0.#}%",FontSize=30,FontWeight=FontWeights.Bold,Foreground=new System.Windows.Media.SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(up?"#35D48A":"#FF4F68")),VerticalAlignment=VerticalAlignment.Center});
  cmp.Children.Add(pctRow);
  cmp.Children.Add(new ProgressBar{Minimum=0,Maximum=(double)Math.Max(1m,Math.Max(previousActualCash,actualCash)),Value=(double)Math.Max(0m,actualCash),Height=12,Margin=new Thickness(0,4,0,0)});
  panel.Children.Add(UiKit.Card(cmp,14,8));
  Window? win=null;
  var btns=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Left,FlowDirection=FlowDirection.LeftToRight,Margin=new Thickness(0,10,0,0)};
  var close=new Button{Content=LanguageManager.T("إغلاق"),Style=(Style)Application.Current.FindResource("ActionButtonStyle"),MinWidth=120,Height=42};
  close.Click+=(_,__)=>win!.DialogResult=false;
  var print=new Button{Content=Icons.Label("print",ar?"طباعة التقرير":"Print report",20),Style=(Style)Application.Current.FindResource("GoldButtonStyle"),MinWidth=160,Height=42};
  print.Click+=(_,__)=>UiKit.PrintReport(ar?"تقرير الشفت":"Shift report",$"{r.UserName}  •  {Fmt.DateTime12(r.StartedAt)} - {Fmt.DateTime12(r.ClosedAt)}",new[]{
    new UiKit.ReportLine(LanguageManager.T("إجمالي البيع النقدي"),$"{r.CashSales:#,##0.##} {cur}"),
    new UiKit.ReportLine(LanguageManager.T("إجمالي البيع بالبطاقة"),$"{r.CardSales:#,##0.##} {cur}"),
    new UiKit.ReportLine(LanguageManager.T("إجمالي المبيعات قبل خصم المصروفات"),$"{currentSales:#,##0.##} {cur}"),
    new UiKit.ReportLine(LanguageManager.T("دفع فاتورة لتاجر"),$"{r.TraderPayments:#,##0.##} {cur}"),
    new UiKit.ReportLine(LanguageManager.T("شراء منتج للمحل"),$"{r.ShopPurchases:#,##0.##} {cur}"),
    new UiKit.ReportLine(LanguageManager.T("مصروفات عامة"),$"{r.GeneralExpenses:#,##0.##} {cur}"),
    new UiKit.ReportLine(LanguageManager.T("إجمالي المصروفات"),$"{totalExpenses:#,##0.##} {cur}"),
    new UiKit.ReportLine(LanguageManager.T("صافي الشفت بعد خصم المصروفات"),$"{actualCash:#,##0.##} {cur}",true),
    new UiKit.ReportLine(ar?"النقدية في الشفت السابق":"Previous shift cash",$"{previousActualCash:#,##0.##} {cur}"),
    new UiKit.ReportLine(ar?"نسبة التغير":"Change",$"{(up?"+":"-")}{Math.Abs(change):0.#}%",true)});
  btns.Children.Add(close); btns.Children.Add(print); panel.Children.Add(btns);
  var scroll=new ScrollViewer{VerticalScrollBarVisibility=ScrollBarVisibility.Auto,Content=panel};
  win=UiKit.Shell(LanguageManager.T("تقرير الشفت"),"report",700,700,scroll,Window.GetWindow(this));
  win.ShowDialog();
 }

 static void AddMetric(StackPanel panel,string label,decimal value)
 {
  var border=new Border{Background=(System.Windows.Media.Brush)Application.Current.FindResource("CardBrush"),BorderBrush=(System.Windows.Media.Brush)Application.Current.FindResource("BorderBrush"),BorderThickness=new Thickness(1),CornerRadius=new CornerRadius(10),Padding=new Thickness(14),Margin=new Thickness(0,5,0,5)};
  var grid=new System.Windows.Controls.Grid(); grid.ColumnDefinitions.Add(new ColumnDefinition()); grid.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});
  grid.Children.Add(new TextBlock{Text=LanguageManager.T(label),FontSize=15,Foreground=(System.Windows.Media.Brush)Application.Current.FindResource("MutedTextBrush")});
  var v=new TextBlock{Text=LanguageManager.IsArabic ? $"{value:#,##0.##} ج.م" : $"{value:#,##0.##} EGP",FontSize=18,FontWeight=FontWeights.Bold,Foreground=(System.Windows.Media.Brush)Application.Current.FindResource("TextBrush")}; System.Windows.Controls.Grid.SetColumn(v,1); grid.Children.Add(v); border.Child=grid; panel.Children.Add(border);
 }

 public class ShiftRow
 {
  public long Id{get;set;}public int BranchId{get;set;}public int UserId{get;set;}public string UserName{get;set;}="";public string DisplayName{get;set;}="";public DateTime StartedAt{get;set;}public DateTime? ClosedAt{get;set;}public string Status{get;set;}="";public decimal CashSales{get;set;}public decimal CardSales{get;set;}public decimal TraderPayments{get;set;}public decimal ShopPurchases{get;set;}public decimal GeneralExpenses{get;set;}
  public string DateOnlyText => StartedAt.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
  public string StartedText => Fmt.DateTime12(StartedAt);
  public string ClosedText => Fmt.DateTime12(ClosedAt);
  public string StatusText => string.Equals(Status, "Open", StringComparison.OrdinalIgnoreCase)
      ? (LanguageManager.IsArabic ? "مفتوح" : "Open")
      : (LanguageManager.IsArabic ? "مغلق" : "Closed");
 }
}