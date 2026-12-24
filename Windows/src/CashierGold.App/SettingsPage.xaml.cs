using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using System.IO;
using System.Collections.ObjectModel;
using CashierGold.Core;
using CashierGold.Infrastructure;

namespace CashierGold.App;
public partial class SettingsPage:Page
{
 private readonly ObservableCollection<SyncActivityRow> syncActivity = new();
 private string SyncActivityPath => Path.Combine(AppDataPaths.Root, "settings-sync-activity.log");
 private sealed class SyncActivityRow
 {
  public string Timestamp { get; set; } = "";
  public string Operation { get; set; } = "";
  public string State { get; set; } = "";
  public string Details { get; set; } = "";
 }
 public SettingsPage(){InitializeComponent();SyncActivityGrid.ItemsSource=syncActivity;LoadSettings();LoadSyncActivity();RefreshSyncDashboard();Loaded+=(_,__)=>ApplyResponsiveLayout();}
 private void SettingsPage_SizeChanged(object sender, SizeChangedEventArgs e) => ApplyResponsiveLayout();
 private void ApplyResponsiveLayout()
 {
  var w = ActualWidth > 0 ? ActualWidth : SystemParameters.WorkArea.Width;
  SyncCardsGrid.Columns = w < 620 ? 1 : (w < 980 ? 2 : 4);

  bool stackSplit = w < 820;
  ReceiptCol0.Width = new GridLength(1, GridUnitType.Star);
  ReceiptCol1.Width = stackSplit ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
  Grid.SetRow(ReceiptStorePanel, 0); Grid.SetColumn(ReceiptStorePanel, 0);
  Grid.SetRow(ReceiptFieldsPanel, stackSplit ? 1 : 0); Grid.SetColumn(ReceiptFieldsPanel, stackSplit ? 0 : 1);
  ReceiptStorePanel.Margin = stackSplit ? new Thickness(0, 0, 0, 14) : new Thickness(0, 0, 8, 0);
  ReceiptFieldsPanel.Margin = stackSplit ? new Thickness(0) : new Thickness(8, 0, 0, 0);

  bool stackLabels = stackSplit ? w < 560 : w < 1080;
  LabelsCol0.Width = new GridLength(1, GridUnitType.Star);
  LabelsCol1.Width = stackLabels ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
  Grid.SetRow(LabelsLeftPanel, 0); Grid.SetColumn(LabelsLeftPanel, 0);
  Grid.SetRow(LabelsRightPanel, stackLabels ? 1 : 0); Grid.SetColumn(LabelsRightPanel, stackLabels ? 0 : 1);
  LabelsLeftPanel.Margin = stackLabels ? new Thickness(0, 0, 0, 8) : new Thickness(0, 0, 6, 0);
  LabelsRightPanel.Margin = stackLabels ? new Thickness(0) : new Thickness(6, 0, 0, 0);
 }
 void LoadSettings(){var s=AppSettingsStore.Load();ServerUrl.Text=s.ServerUrl;CompanyCode.Text=s.CompanyCode;SyncKey.Password=s.SyncKey;BranchCode.Text=s.BranchCode;DeviceId.Text=s.DeviceId;EnableMultiCashier.IsChecked=s.EnableMultiCashier;LogoPath.Text=s.ReceiptLogoPath;ThemeToggle.Content=ThemeManager.IsDark?(LanguageManager.IsArabic?LanguageManager.T("الوضع الفاتح"):"Light mode"):(LanguageManager.IsArabic?LanguageManager.T("الوضع الداكن"):"Dark mode");LoadReceipt(s.Receipt??new ReceiptSettings());}
 void LoadReceipt(ReceiptSettings r){
  var printers=PosHardwareService.GetInstalledPrinters();
  ReceiptPrinterCombo.Items.Clear();
  ReceiptPrinterCombo.Items.Add("");
  foreach(var p in printers) ReceiptPrinterCombo.Items.Add(p);
  ReceiptPrinterCombo.Text=r.PrinterName??"";
  DirectPrintReceiptCheck.IsChecked=r.DirectPrintReceipt;
  AutoOpenCashDrawerCheck.IsChecked=r.AutoOpenCashDrawer;
  ReceiptStoreName.Text=r.StoreName;ReceiptStoreAddress.Text=r.StoreAddress;ReceiptStorePhone.Text=r.StorePhone;ReceiptTitle.Text=r.ReceiptTitle;ReceiptSubtitle.Text=r.ReceiptSubtitle;ReceiptHeaderNote.Text=r.HeaderNote;ReceiptFooterNote.Text=r.FooterNote;ReceiptCurrency.Text=r.Currency;
  ShowLogo.IsChecked=r.ShowLogo;ShowStoreInfo.IsChecked=r.ShowStoreInfo;ShowInvoiceNumber.IsChecked=r.ShowInvoiceNumber;ShowDateTime.IsChecked=r.ShowDateTime;ShowUser.IsChecked=r.ShowUser;ShowCustomer.IsChecked=r.ShowCustomer;ShowPaymentMethod.IsChecked=r.ShowPaymentMethod;ShowPaidAmount.IsChecked=r.ShowPaidAmount;ShowChange.IsChecked=r.ShowChange;ShowBarcode.IsChecked=r.ShowBarcode;ShowItemNumber.IsChecked=r.ShowItemNumber;ShowQuantity.IsChecked=r.ShowQuantity;ShowUnitPrice.IsChecked=r.ShowUnitPrice;ShowLineTotal.IsChecked=r.ShowLineTotal;ShowSubtotal.IsChecked=r.ShowSubtotal;ShowDiscount.IsChecked=r.ShowDiscount;ShowTax.IsChecked=r.ShowTax;ShowTotal.IsChecked=r.ShowTotal;
  InvoiceNumberLabel.Text=r.InvoiceNumberLabel;DateTimeLabel.Text=r.DateTimeLabel;UserLabel.Text=r.UserLabel;CustomerLabel.Text=r.CustomerLabel;PaymentLabel.Text=r.PaymentLabel;ItemLabel.Text=r.ItemLabel;QuantityLabel.Text=r.QuantityLabel;UnitPriceLabel.Text=r.UnitPriceLabel;LineTotalLabel.Text=r.LineTotalLabel;SubtotalLabel.Text=r.SubtotalLabel;DiscountLabel.Text=r.DiscountLabel;TaxLabel.Text=r.TaxLabel;TotalLabel.Text=r.TotalLabel;PaidLabel.Text=r.PaidLabel;ChangeLabel.Text=r.ChangeLabel;
  PaperWidthMm.Text=r.PaperWidthMm.ToString(CultureInfo.InvariantCulture);ReceiptFontSize.Text=r.FontSize.ToString(CultureInfo.InvariantCulture);ReceiptHeaderFontSize.Text=r.HeaderFontSize.ToString(CultureInfo.InvariantCulture);
 }
 ReceiptSettings ReadReceipt(){
  var r=new ReceiptSettings{StoreName=ReceiptStoreName.Text.Trim(),StoreAddress=ReceiptStoreAddress.Text.Trim(),StorePhone=ReceiptStorePhone.Text.Trim(),ReceiptTitle=ReceiptTitle.Text.Trim(),ReceiptSubtitle=ReceiptSubtitle.Text.Trim(),HeaderNote=ReceiptHeaderNote.Text.Trim(),FooterNote=ReceiptFooterNote.Text.Trim(),Currency=string.IsNullOrWhiteSpace(ReceiptCurrency.Text)?"ج.م":ReceiptCurrency.Text.Trim(),
   PrinterName=(ReceiptPrinterCombo.Text??"").Trim(),DirectPrintReceipt=DirectPrintReceiptCheck.IsChecked==true,AutoOpenCashDrawer=AutoOpenCashDrawerCheck.IsChecked==true,
   ShowLogo=ShowLogo.IsChecked==true,ShowStoreInfo=ShowStoreInfo.IsChecked==true,ShowInvoiceNumber=ShowInvoiceNumber.IsChecked==true,ShowDateTime=ShowDateTime.IsChecked==true,ShowUser=ShowUser.IsChecked==true,ShowCustomer=ShowCustomer.IsChecked==true,ShowPaymentMethod=ShowPaymentMethod.IsChecked==true,ShowPaidAmount=ShowPaidAmount.IsChecked==true,ShowChange=ShowChange.IsChecked==true,ShowBarcode=ShowBarcode.IsChecked==true,ShowItemNumber=ShowItemNumber.IsChecked==true,ShowQuantity=ShowQuantity.IsChecked==true,ShowUnitPrice=ShowUnitPrice.IsChecked==true,ShowLineTotal=ShowLineTotal.IsChecked==true,ShowSubtotal=ShowSubtotal.IsChecked==true,ShowDiscount=ShowDiscount.IsChecked==true,ShowTax=ShowTax.IsChecked==true,ShowTotal=ShowTotal.IsChecked==true,
   InvoiceNumberLabel=InvoiceNumberLabel.Text.Trim(),DateTimeLabel=DateTimeLabel.Text.Trim(),UserLabel=UserLabel.Text.Trim(),CustomerLabel=CustomerLabel.Text.Trim(),PaymentLabel=PaymentLabel.Text.Trim(),ItemLabel=ItemLabel.Text.Trim(),QuantityLabel=QuantityLabel.Text.Trim(),UnitPriceLabel=UnitPriceLabel.Text.Trim(),LineTotalLabel=LineTotalLabel.Text.Trim(),SubtotalLabel=SubtotalLabel.Text.Trim(),DiscountLabel=DiscountLabel.Text.Trim(),TaxLabel=TaxLabel.Text.Trim(),TotalLabel=TotalLabel.Text.Trim(),PaidLabel=PaidLabel.Text.Trim(),ChangeLabel=ChangeLabel.Text.Trim()};
  if(!double.TryParse(PaperWidthMm.Text,NumberStyles.Float,CultureInfo.InvariantCulture,out var w)||w<48||w>120)w=80;if(!double.TryParse(ReceiptFontSize.Text,NumberStyles.Float,CultureInfo.InvariantCulture,out var f)||f<7||f>24)f=11;if(!double.TryParse(ReceiptHeaderFontSize.Text,NumberStyles.Float,CultureInfo.InvariantCulture,out var hf)||hf<10||hf>36)hf=18;r.PaperWidthMm=w;r.FontSize=f;r.HeaderFontSize=hf;return r;
 }
 // مراجعة خارجية خامسة: رابط خادم http:// غير مشفَّر كان يُحفظ بلا أي تحذير، وبيانات اعتماد
 // الفرع وكلمة المرور كانت هتتبعت بدون تشفير عبر الشبكة عند أول مزامنة. نرفض الحفظ هنا مبكرًا
 // (باستثناء localhost/127.0.0.1 للتطوير والاختبار المحلي) بدل ما ينتظر المستخدم فشل المزامنة
 // لاحقًا بدون سبب واضح.
 static bool IsInsecureNonLocalServerUrl(string url){
  if(string.IsNullOrWhiteSpace(url))return false;
  if(!url.TrimStart().StartsWith("http://",StringComparison.OrdinalIgnoreCase))return false;
  var hostPart=url.TrimStart().Substring("http://".Length);
  var hostOnly=hostPart.Split('/')[0].Split(':')[0];
  return !(hostOnly.Equals("localhost",StringComparison.OrdinalIgnoreCase)||hostOnly=="127.0.0.1"||hostOnly=="::1");
 }
 void Save_Click(object s,RoutedEventArgs e){
  var urlText=ServerUrl.Text.Trim();
  if(IsInsecureNonLocalServerUrl(urlText)){
   Status.Text=LanguageManager.IsArabic?LanguageManager.T("رابط الخادم يجب أن يبدأ بـ https:// لحماية كلمة المرور ومفتاح الفرع أثناء النقل عبر الشبكة."):"The server URL must start with https:// to protect your password and branch key in transit.";
   RecordSyncActivity("حفظ إعدادات الاتصال","فشل","تم رفض رابط خادم غير مشفَّر (http://) غير محلي.");
   return;
  }
  var x=AppSettingsStore.Load();x.ServerUrl=urlText;x.CompanyCode=string.IsNullOrWhiteSpace(CompanyCode.Text)?"MAIN":CompanyCode.Text.Trim().ToUpperInvariant();x.SyncKey=SyncKey.Password.Trim();x.BranchCode=BranchCode.Text.Trim().ToUpperInvariant();if(string.IsNullOrWhiteSpace(x.DeviceId))x.DeviceId=Environment.MachineName+"-"+Guid.NewGuid().ToString("N")[..8];DeviceId.Text=x.DeviceId;x.EnableMultiCashier=EnableMultiCashier.IsChecked==true;x.ReceiptLogoPath=LogoPath.Text.Trim();AppSettingsStore.Save(x);Status.Text=LanguageManager.IsArabic?LanguageManager.T("تم حفظ الإعدادات."):"Settings saved.";RecordSyncActivity("حفظ إعدادات الاتصال","نجاح","تم حفظ إعدادات الخادم والشركة والفرع على الجهاز.");RefreshSyncDashboard();}
 void SaveReceipt_Click(object s,RoutedEventArgs e){var x=AppSettingsStore.Load();x.Receipt=ReadReceipt();x.ReceiptLogoPath=LogoPath.Text.Trim();AppSettingsStore.Save(x);Status.Text=LanguageManager.T("تم حفظ تصميم وبيانات الفاتورة بنجاح.");}
 void TestDrawer_Click(object s,RoutedEventArgs e){var ok=PosHardwareService.OpenCashDrawer((ReceiptPrinterCombo.Text??"").Trim());Status.Text=ok?LanguageManager.T("تم إرسال أمر فتح درج الكاشير بنجاح."):LanguageManager.T("تعذر الوصول للطابعة الافتراضية أو طابعة الإيصالات المحددة.");}
 void ResetReceipt_Click(object s,RoutedEventArgs e){if(LanguageManager.Box(LanguageManager.T("هل أنت متأكد من إرجاع إعدادات الرسيت الافتراضية؟"),"Cashier Gold",MessageBoxButton.YesNo,MessageBoxImage.Question)!=MessageBoxResult.Yes)return;var x=AppSettingsStore.Load();x.Receipt=new ReceiptSettings();AppSettingsStore.Save(x);LoadReceipt(x.Receipt);Status.Text=LanguageManager.T("تم إرجاع إعدادات الرسيت الافتراضية.");}
 void BrowseLogo_Click(object s,RoutedEventArgs e){var d=new OpenFileDialog{Filter="Images|*.png;*.jpg;*.jpeg;*.bmp"};if(d.ShowDialog()==true){var dir=AppDataPaths.Root;Directory.CreateDirectory(dir);var target=Path.Combine(dir,"receipt-logo"+Path.GetExtension(d.FileName));File.Copy(d.FileName,target,true);LogoPath.Text=target;SaveReceipt_Click(s,e);}}
 void ImportKey_Click(object s,RoutedEventArgs e)
 {
  try
  {
   var dlg=new OpenFileDialog{Filter="Text files (*.txt)|*.txt|All files (*.*)|*.*",Title=LanguageManager.T("اختر ملف المفتاح (owner-key-new.txt)")};
   if(dlg.ShowDialog()!=true) return;
   var txt=File.ReadAllText(dlg.FileName);
   // بنشيل أي مسافات أو أسطر فاضية أو حروف غير مرئية ممكن تكون اتضافت بالغلط، ومنستخدمش Trim العادي لأنه ميشيلش كل أنواع المسافات الخفية
   var clean=new string(txt.Where(c=>!char.IsWhiteSpace(c)&&!char.IsControl(c)).ToArray());
   if(string.IsNullOrWhiteSpace(clean)){Status.Text=LanguageManager.T("الملف فاضي أو مفيهوش مفتاح صالح.");return;}
   SyncKey.Password=clean;
   Status.Text=LanguageManager.T("تم استيراد المفتاح من الملف مباشرة (")+clean.Length+LanguageManager.T(" حرف). دوس (حفظ) ثم (اختبار الاتصال).");
   RecordSyncActivity("استيراد مفتاح من ملف","نجاح","تم استيراد مفتاح طوله "+clean.Length+" حرف من "+dlg.FileName);
  }
  catch(Exception ex){Status.Text=ex.Message;RecordSyncActivity("استيراد مفتاح من ملف","فشل",ex.Message);}
 }
 void QuickLink_Click(object s,RoutedEventArgs e)
 {
  if(!BranchPairing.TryDecode(PairingCode.Text,out var d))
  {
   Status.Text=LanguageManager.IsArabic?LanguageManager.T("كود الربط مش صحيح أو ناقص. تأكد إنك نسخت الكود كامل من صفحة الفروع عند صاحب الشركة (لازم يبدأ بـ CGPAIR1:)."):"Invalid or incomplete pairing code.";
   RecordSyncActivity("ربط تلقائي","فشل","كود ربط غير صالح.");
   RefreshSyncDashboard();
   return;
  }
  ServerUrl.Text=d.Url;CompanyCode.Text=d.Company;SyncKey.Password=d.Key;BranchCode.Text=d.Branch;
  Save_Click(s,e);
  PairingCode.Text="";
  Status.Text=LanguageManager.IsArabic?LanguageManager.T("تم تعبئة وحفظ بيانات الفرع (")+d.Branch+(string.IsNullOrWhiteSpace(d.Name)?"":" - "+d.Name)+LanguageManager.T(") من كود الربط. جارٍ اختبار الاتصال…"):"Branch connection filled from pairing code. Testing connection…";
  RecordSyncActivity("ربط تلقائي","نجاح","تمت تعبئة الإعدادات من كود ربط لفرع "+d.Branch+".");
  Test_Click(s,e);
 }
 async void Test_Click(object s,RoutedEventArgs e)
 {
  if(string.IsNullOrWhiteSpace(ServerUrl.Text)){Status.Text=LanguageManager.IsArabic?LanguageManager.T("أدخل رابط الخادم أولاً."):"Enter the server URL first.";RecordSyncActivity("اختبار الاتصال","فشل","لم يتم إدخال رابط الخادم.");RefreshSyncDashboard();return;}
  try
  {
   using var h=new HttpClient{Timeout=TimeSpan.FromSeconds(5)};
   var r=await h.GetAsync(ServerUrl.Text.TrimEnd('/')+"/health");
   if(r.IsSuccessStatusCode){Status.Text=LanguageManager.IsArabic?LanguageManager.T("الاتصال بالخادم ناجح ✓"):"Server connection successful ✓";RecordSyncActivity("اختبار الاتصال","نجاح","استجاب الخادم لمسار /health برمز "+(int)r.StatusCode+".");}
   else{Status.Text=LanguageManager.IsArabic?LanguageManager.T("الخادم غير متاح."):"Server unavailable.";RecordSyncActivity("اختبار الاتصال","فشل","استجابة الخادم: HTTP "+(int)r.StatusCode+".");}
  }
  catch(Exception ex){Status.Text=LanguageManager.IsArabic?LanguageManager.T("تعذر الاتصال بالخادم. البرنامج سيستمر Offline."):"Unable to connect to the server. The app will continue offline.";RecordSyncActivity("اختبار الاتصال","فشل",ex.Message);}
  RefreshSyncDashboard();
 }
 async void Sync_Click(object s,RoutedEventArgs e)
 {
  Save_Click(s,e);
  SyncStateCardText.Text="جارٍ المزامنة…";SyncDetailCardText.Text="يتم تنفيذ طلب المزامنة الآن.";
  try
  {
   var r=await new SyncService().SyncAsync();
   Status.Text=LanguageManager.T(r.message);
   var msg=Convert.ToString(r.message)??"";
   var failed=msg.Contains("فشل",StringComparison.OrdinalIgnoreCase)||msg.Contains("تعذر",StringComparison.OrdinalIgnoreCase)||msg.Contains("error",StringComparison.OrdinalIgnoreCase)||msg.Contains("fail",StringComparison.OrdinalIgnoreCase);
   RecordSyncActivity("مزامنة الآن",failed?"فشل":"انتهت",msg);
  }
  catch(Exception ex){Status.Text=(LanguageManager.IsArabic?"فشلت المزامنة: ":"Sync failed: ")+ex.Message;RecordSyncActivity("مزامنة الآن","فشل",ex.Message);}
  RefreshSyncDashboard();
 }
 private void RecordSyncActivity(string operation,string state,string details)
 {
  try
  {
   var dir=Path.GetDirectoryName(SyncActivityPath)!;Directory.CreateDirectory(dir);
   var stamp=DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss",CultureInfo.InvariantCulture);
   var safe=(details??"").Replace("|","/").Replace("\r"," ").Replace("\n"," ");
   File.AppendAllText(SyncActivityPath,$"{stamp}|{operation}|{state}|{safe}{Environment.NewLine}");
  }catch{}
  LoadSyncActivity();
 }
 private void LoadSyncActivity()
 {
  try
  {
   syncActivity.Clear();
   if(!File.Exists(SyncActivityPath))return;
   foreach(var line in File.ReadLines(SyncActivityPath).TakeLast(100).Reverse())
   {
    var p=line.Split('|',4);if(p.Length<4)continue;
    syncActivity.Add(new SyncActivityRow{Timestamp=p[0],Operation=p[1],State=p[2],Details=p[3]});
   }
  }catch{}
 }
 private void RefreshSyncDashboard()
 {
  var s=AppSettingsStore.Load();
  var configured=!string.IsNullOrWhiteSpace(s.ServerUrl);
  ServerStateCardText.Text=configured?"لم يتم تأكيد الاتصال":"غير مهيأ";
  ServerDetailCardText.Text=configured?"آخر اختبار يحدد حالة الوصول الفعلية":"أدخل رابط الخادم ثم اختبر الاتصال";
  BranchStateCardText.Text=!string.IsNullOrWhiteSpace(s.CompanyCode)&&!string.IsNullOrWhiteSpace(s.BranchCode)?"بيانات الفرع موجودة":"غير مكتمل";
  BranchDetailCardText.Text=$"الشركة: {s.CompanyCode} | الفرع: {s.BranchCode}";
  var latest=syncActivity.FirstOrDefault();
  LastSyncCardText.Text=latest?.Timestamp??"لا توجد عملية مسجلة";
  LastSyncDetailCardText.Text=latest is null?"سيظهر وقت آخر محاولة ونتيجتها هنا":latest.Operation+" — "+latest.State;
  SyncStateCardText.Text=latest?.State??"في انتظار المزامنة";
  SyncDetailCardText.Text=latest?.Details??"لم يتم تسجيل عملية مزامنة بعد";
 }
 void Theme_Click(object s,RoutedEventArgs e){ThemeManager.Apply(!ThemeManager.IsDark);var settings=AppSettingsStore.Load();settings.DarkTheme=ThemeManager.IsDark;AppSettingsStore.Save(settings);ThemeToggle.Content=ThemeManager.IsDark?(LanguageManager.IsArabic?LanguageManager.T("الوضع الفاتح"):"Light mode"):(LanguageManager.IsArabic?LanguageManager.T("الوضع الداكن"):"Dark mode");}
}
