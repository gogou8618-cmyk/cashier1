using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using CashierGold.Core;
using CashierGold.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.App;

public sealed class BranchRow
{
    public string Name { get; set; } = "";
    public string Code { get; set; } = "";
    public string State { get; set; } = "";
    public string LastSync { get; set; } = "";
    public string Data { get; set; } = "";
    public bool CanSync { get; set; }
    public bool CanEdit { get; set; }
    public string SyncTip { get; set; } = "";
    public System.Windows.Media.Brush Led { get; set; } = BranchesPage.LedGray;
}
public sealed class PriceRow { public int Id { get; set; } public string Barcode { get; set; } = ""; public string Name { get; set; } = ""; public string OldPrice { get; set; } = ""; public string NewPrice { get; set; } = ""; public string Branch { get; set; } = ""; }
public sealed class LogRow
{
    public string Time { get; set; } = ""; public string Branch { get; set; } = ""; public string DirectionText { get; set; } = ""; public string Type { get; set; } = "";
    public int Count { get; set; } public string ResultText { get; set; } = ""; public string Detail { get; set; } = "";
}

public partial class BranchesPage : Page
{
    internal static readonly System.Windows.Media.Brush LedGreen = Led(0x22, 0xC5, 0x5E), LedRed = Led(0xEF, 0x44, 0x44), LedGray = Led(0x9C, 0xA3, 0xAF);
    static System.Windows.Media.Brush Led(byte r, byte g, byte b) { var br = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(r, g, b)); br.Freeze(); return br; }
    string _role = "";                       // owner | branch | legacy | ""
    bool _online;
    JsonElement? _status;                    // آخر استجابة /api/admin/status
    List<BranchRow> _rows = new();
    static string T(string s) => LanguageManager.T(s);
    // مدير النظام المحلي (gold) يملك إدارة كل الفروع؛ يقبل الخادم دور owner أو admin لمفتاح الإدارة المركزي.
    bool OwnerCanManage => Session.IsGoldAdmin && _online && (_role == "owner" || _role == "admin");
    // إدارة الفروع وإنشاؤها محصورة بحساب gold الأساسي فقط، بما يتوافق مع صلاحيات الخادم.
    bool AdminCanAddBranch => Session.IsGoldAdmin && _online && (_role == "owner" || _role == "admin");
    bool OwnerCanApprovePrices => Session.IsOwner && _online && (_role == "owner" || _role == "admin");

    public BranchesPage()
    {
        InitializeComponent();
        LoadSettingsToUi();
        LoadLocalBranches();
        LoadPendingAndLog();
        Loaded += async (_, __) => { ApplyResponsiveLayout(); await RefreshServerAsync(true); };
    }

    private void BranchesPage_SizeChanged(object sender, SizeChangedEventArgs e) => ApplyResponsiveLayout();

    private void ApplyResponsiveLayout()
    {
        var w = ActualWidth > 0 ? ActualWidth : SystemParameters.WorkArea.Width;

        bool stackHeader = w < 620;
        Grid.SetRow(SaveBtn, stackHeader ? 1 : 0);
        Grid.SetColumn(SaveBtn, stackHeader ? 0 : 1);
        SaveBtn.HorizontalAlignment = stackHeader ? HorizontalAlignment.Left : HorizontalAlignment.Right;

        bool stackTop = w < 980;
        BranchesTopCol0.Width = new GridLength(1, GridUnitType.Star);
        BranchesTopCol1.Width = stackTop ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        BranchesTopCol2.Width = stackTop ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        Grid.SetRow(BranchConnCard, 0); Grid.SetColumn(BranchConnCard, 0);
        Grid.SetRow(BranchSyncCard, stackTop ? 1 : 0); Grid.SetColumn(BranchSyncCard, stackTop ? 0 : 1);
        Grid.SetRow(BranchSharedCard, stackTop ? 2 : 0); Grid.SetColumn(BranchSharedCard, stackTop ? 0 : 2);
        BranchSyncCard.Margin = stackTop ? new Thickness(0, 0, 0, 14) : new Thickness(8, 0, 8, 14);

        bool stackSearch = w < 680;
        Grid.SetRow(SearchBox, stackSearch ? 1 : 0);
        Grid.SetColumn(SearchBox, stackSearch ? 0 : 1);
        Grid.SetColumnSpan(SearchBox, stackSearch ? 3 : 1);
        SearchBox.Margin = stackSearch ? new Thickness(0, 10, 0, 0) : new Thickness(12, 0, 12, 0);
        Grid.SetColumn(AddBranchBtn, 2);

        bool stackLogHeader = w < 640;
        Grid.SetRow(BranchLogActions, stackLogHeader ? 1 : 0);
        Grid.SetColumn(BranchLogActions, stackLogHeader ? 0 : 1);
        BranchLogActions.Margin = stackLogHeader ? new Thickness(0, 8, 0, 0) : new Thickness(0);

        bool stackBottom = w < 820;
        BranchesBottomCol0.Width = new GridLength(1, GridUnitType.Star);
        BranchesBottomCol1.Width = stackBottom ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        Grid.SetRow(BranchSvcCard, 0); Grid.SetColumn(BranchSvcCard, 0);
        Grid.SetRow(BranchSecCard, stackBottom ? 1 : 0); Grid.SetColumn(BranchSecCard, stackBottom ? 0 : 1);
        BranchSvcCard.Margin = stackBottom ? new Thickness(0, 0, 0, 14) : new Thickness(0, 0, 7, 14);
        BranchSecCard.Margin = stackBottom ? new Thickness(0, 0, 0, 14) : new Thickness(7, 0, 0, 14);
    }

    // ───────────── الإعدادات ─────────────
    static void Pick(ComboBox box, int value, int fallbackIndex)
    {
        foreach (ComboBoxItem it in box.Items) if (it.Tag?.ToString() == value.ToString()) { box.SelectedItem = it; return; }
        box.SelectedIndex = fallbackIndex;
    }
    static int PickedValue(ComboBox box, int fallback) => box.SelectedItem is ComboBoxItem it && int.TryParse(it.Tag?.ToString(), out var v) ? v : fallback;

    void LoadSettingsToUi()
    {
        var s = AppSettingsStore.Load();
        ServerUrlBox.Text = s.ServerUrl; KeyBox.Password = s.SyncKey; KeyPlain.Text = s.SyncKey;
        Pick(TimeoutCombo, s.TimeoutSeconds, 1); Pick(RetryCombo, s.RetryCount, 2); Pick(IntervalCombo, s.SyncIntervalMinutes, 0);
        AutoCheck.IsChecked = true; AutoCheck.IsEnabled = false; IntervalCombo.SelectedIndex = 0; IntervalCombo.IsEnabled = false; StartupCheck.IsChecked = s.SyncOnStartup; CloseCheck.IsChecked = s.SyncOnClose; NotifyCheck.IsChecked = s.NotifySyncStatus;
        LastOkText.Text = string.IsNullOrWhiteSpace(s.LastSuccessfulSync) ? T("آخر اتصال/مزامنة ناجحة: لم يحدث بعد") : T("آخر اتصال/مزامنة ناجحة: ") + s.LastSuccessfulSync;
        var canConfigure = Session.IsGoldAdmin;
        SaveBtn.IsEnabled = canConfigure;
        SaveBtn.Visibility = canConfigure ? Visibility.Visible : Visibility.Collapsed;
        AddBranchBtn.IsEnabled = AdminCanAddBranch;
        AddBranchBtn.Visibility = canConfigure ? Visibility.Visible : Visibility.Collapsed;
        TestBtn.Visibility = canConfigure ? Visibility.Visible : Visibility.Collapsed;
        SyncNowBtn.Visibility = canConfigure ? Visibility.Visible : Visibility.Collapsed;
        RetryFailedBtn.Visibility = canConfigure ? Visibility.Visible : Visibility.Collapsed;
        BranchActionsCol.Visibility = canConfigure ? Visibility.Visible : Visibility.Collapsed;
        PriceDecisionCol.Visibility = OwnerCanApprovePrices ? Visibility.Visible : Visibility.Collapsed;
        UpdateBranchAccessNote();
        foreach (var c in new Control[] { ServerUrlBox, KeyBox, KeyPlain, TimeoutCombo, RetryCombo, IntervalCombo, AutoCheck, StartupCheck, CloseCheck, NotifyCheck }) c.IsEnabled = canConfigure;
    }

    void ShowKey_Changed(object s, RoutedEventArgs e)
    {
        var show = ShowKeyBtn.IsChecked == true;
        if (show) { KeyPlain.Text = KeyBox.Password; KeyPlain.Visibility = Visibility.Visible; KeyBox.Visibility = Visibility.Collapsed; }
        else { KeyBox.Password = KeyPlain.Text; KeyBox.Visibility = Visibility.Visible; KeyPlain.Visibility = Visibility.Collapsed; }
    }
    string CurrentKey => ShowKeyBtn.IsChecked == true ? KeyPlain.Text.Trim() : KeyBox.Password.Trim();

    bool ReadUrl(out string url)
    {
        url = ServerUrlBox.Text.Trim().TrimEnd('/');
        if (url.Length == 0) return true;
        // Only https is accepted: this URL carries the sync key and, during login, the
        // account password. The check used to also accept a plain "http" scheme even
        // though the error message already told the user https was required — meaning a
        // server address typed or pasted as http:// would be silently accepted and every
        // login afterward would send the password unencrypted.
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || u.Scheme != "https") { LanguageManager.Box(T("عنوان الخادم غير صحيح. يجب أن يبدأ بـ https://")); return false; }
        return true;
    }

    void SaveSettings_Click(object s, RoutedEventArgs e)
    {
        if (!Session.IsGoldAdmin) { LanguageManager.Box(T("هذه الإعدادات متاحة لحساب مدير النظام الأساسي (gold) فقط.")); return; }
        if (!ReadUrl(out var url)) return;
        var x = AppSettingsStore.Load();
        x.ServerUrl = url; x.SyncKey = CurrentKey;
        x.TimeoutSeconds = PickedValue(TimeoutCombo, 8); x.RetryCount = PickedValue(RetryCombo, 2); x.SyncIntervalMinutes = PickedValue(IntervalCombo, 1);
        x.AutoSync = AutoCheck.IsChecked == true; x.SyncOnStartup = StartupCheck.IsChecked == true; x.SyncOnClose = CloseCheck.IsChecked == true; x.NotifySyncStatus = NotifyCheck.IsChecked == true;
        AppSettingsStore.Save(x);
        (Application.Current.MainWindow as MainWindow)?.ApplySyncSettings();
        SyncResultText.Text = T("تم حفظ الإعدادات.");
    }

    SyncSettings UiSettings()
    {
        var x = AppSettingsStore.Load();
        ReadUrl(out var url); x.ServerUrl = url; x.SyncKey = CurrentKey; x.TimeoutSeconds = PickedValue(TimeoutCombo, 8);
        return x;
    }

    void UpdateBranchAccessNote()
    {
        if (AdminCanAddBranch) BranchNote.Text = "";
        else if (!Session.IsGoldAdmin) BranchNote.Text = T("للعرض فقط — التحكم الكامل في الفروع وإعداداتها متاح لحساب مدير النظام (gold) فقط.");
        else if (!_online) BranchNote.Text = T("لإضافة فرع، اتصل بالخادم أولًا بمفتاح الإدارة المركزي.");
        else BranchNote.Text = T("مفتاح الإدارة الحالي لا يملك صلاحية إنشاء الفروع.");
    }

    void SetBadge(bool? ok, string text)
    {
        ConnBadgeText.Text = T(text);
        ConnLed.Fill = ok == true ? LedGreen : ok == false ? LedRed : LedGray;
        ConnBadge.Background = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromArgb(0x33, 0x88, 0x88, 0x88));
    }

    async void Test_Click(object s, RoutedEventArgs e)
    {
        TestBtn.IsEnabled = false; ConnMessage.Text = T("جارٍ اختبار الاتصال...");
        try { await RefreshServerAsync(false); }
        finally { TestBtn.IsEnabled = true; }
    }

    // يختبر الاتصال ثم (للمالك) يجلب حالة الخدمة وطلبات الأسعار. لا يرمي استثناءات.
    async Task RefreshServerAsync(bool silent)
    {
        try
        {
            var cfg = UiSettings();
            if (string.IsNullOrWhiteSpace(cfg.ServerUrl)) { _role = ""; _online = false; SetBadge(null, "غير مضبوط"); if (!silent) ConnMessage.Text = T("أدخل عنوان الخادم أولاً."); RenderService(); return; }
            var (ok, msg, role) = await CentralClient.TestAsync(cfg);
            _role = role; _online = ok;
            SaveBtn.IsEnabled = Session.IsGoldAdmin;
            SaveBtn.Visibility = Session.IsGoldAdmin ? Visibility.Visible : Visibility.Collapsed;
            AddBranchBtn.IsEnabled = AdminCanAddBranch;
            AddBranchBtn.Visibility = Session.IsGoldAdmin ? Visibility.Visible : Visibility.Collapsed;
            BranchActionsCol.Visibility = Session.IsGoldAdmin ? Visibility.Visible : Visibility.Collapsed;
            PriceDecisionCol.Visibility = OwnerCanApprovePrices ? Visibility.Visible : Visibility.Collapsed;
            UpdateBranchAccessNote();
            SetBadge(ok, ok ? "متصل" : "غير متصل");
            ConnMessage.Text = T(msg);
            if (ok) { var st = AppSettingsStore.Load(); st.LastSuccessfulSync = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"); AppSettingsStore.Save(st); LastOkText.Text = T("آخر اتصال/مزامنة ناجحة: ") + st.LastSuccessfulSync; }
            _status = null; PriceGrid.ItemsSource = null; PriceNote.Text = "";
            if (ok && (role == "owner" || role == "admin"))
            {
                var r = await CentralClient.SendAsync(HttpMethod.Get, "/api/admin/status", null, cfg);
                if (r.status == 200) _status = JsonDocument.Parse(r.body).RootElement.Clone();
                var p = await CentralClient.SendAsync(HttpMethod.Get, "/api/admin/prices?status=pending", null, cfg);
                if (p.status == 200) LoadPrices(JsonDocument.Parse(p.body).RootElement);
            }
            else PriceNote.Text = T(Session.IsOwner ? "اعتماد الأسعار يحتاج الاتصال بالخادم بمفتاح صاحب الشركة أو مدير النظام." : "عرض فقط — اعتماد الأسعار لصاحب الشركة أو مدير النظام فقط.");
            if (!Session.IsOwner && string.IsNullOrWhiteSpace(PriceNote.Text))
                PriceNote.Text = T("عرض فقط — اعتماد الأسعار متاح لصاحب الشركة أو مدير النظام فقط.");
            LoadLocalBranches(); RenderService(); LoadPendingAndLog();
        }
        catch (Exception ex) { ConnMessage.Text = ex.Message; }
    }
    async void RefreshServer_Click(object s, RoutedEventArgs e) => await RefreshServerAsync(false);

    async void SyncNow_Click(object s, RoutedEventArgs e)
    {
        if (!Session.IsAdmin) { LanguageManager.Box(T("التحكم في الفروع والمزامنة متاح لحساب مدير النظام (gold) فقط.")); return; }
        SyncNowBtn.IsEnabled = false; SyncResultText.Text = T("جارٍ المزامنة...");
        try
        {
            var r = await new SyncService().SyncAsync();
            SyncResultText.Text = T(r.message) + "  " + DateTime.Now.ToString("HH:mm:ss");
            LoadSettingsToUiTimeOnly(); LoadPendingAndLog(); LoadLocalBranches();
        }
        catch (Exception ex) { SyncResultText.Text = ex.Message; }
        finally { SyncNowBtn.IsEnabled = true; }
    }
    void LoadSettingsToUiTimeOnly() { var s = AppSettingsStore.Load(); LastOkText.Text = string.IsNullOrWhiteSpace(s.LastSuccessfulSync) ? T("آخر اتصال/مزامنة ناجحة: لم يحدث بعد") : T("آخر اتصال/مزامنة ناجحة: ") + s.LastSuccessfulSync; }

    // ───────────── الفروع ─────────────
    static string Str(JsonElement e, string name) => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind != JsonValueKind.Null ? (v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : v.ToString()) : "";
    static string LocalTime(string iso) => DateTime.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var d) ? d.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss") : "";

    void LoadLocalBranches()
    {
        var s = AppSettingsStore.Load();
        var rows = new Dictionary<string, BranchRow>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using var db = new AppDbContext();
            foreach (var b in db.Branches.AsNoTracking().OrderBy(x => x.Name).ToList())
                rows[b.Code] = new BranchRow { Name = b.Name + (b.IsActive ? "" : T(" (موقوف)")), Code = b.Code };
        }
        catch (Exception ex) { BranchNote.Text = ex.Message; }
        if (_status is JsonElement st && st.TryGetProperty("branches", out var arr))
            foreach (var b in arr.EnumerateArray())
            {
                var code = Str(b, "code"); if (code.Length == 0) continue;
                if (!rows.TryGetValue(code, out var row)) rows[code] = row = new BranchRow { Name = Str(b, "name"), Code = code };
                var active = b.TryGetProperty("active", out var a) && a.ValueKind == JsonValueKind.True;
                var online = b.TryGetProperty("online", out var o) && o.ValueKind == JsonValueKind.True;
                row.State = T(!active ? "موقوف" : online ? "متصل" : "غير متصل");
                row.Led = (active && online) ? LedGreen : LedRed;
                row.LastSync = LocalTime(Str(b, "last_sync_ok"));
                row.Data = $"{T("مستلم")}: {Str(b, "eventsReceived")} | {T("معلّق اعتماد")}: {Str(b, "heldEvents")} | {T("أخطاء 24س")}: {Str(b, "errors24h")}";
            }
        foreach (var row in rows.Values)
        {
            var isThis = string.Equals(row.Code, s.BranchCode, StringComparison.OrdinalIgnoreCase);
            if (isThis)
            {
                row.State = T(_online ? "متصل" : (string.IsNullOrWhiteSpace(s.ServerUrl) ? "غير مضبوط" : "غير متصل")) + T(" (هذا الجهاز)");
                row.LastSync = s.LastSuccessfulSync;
                row.Data = $"{T("منتظر للإرسال")}: {SyncPending.Total()}";
                row.Led = _online ? LedGreen : (string.IsNullOrWhiteSpace(s.ServerUrl) ? LedGray : LedRed);
                row.CanSync = Session.IsAdmin && !string.IsNullOrWhiteSpace(s.ServerUrl);
                row.SyncTip = T("مزامنة هذا الجهاز الآن");
            }
            else { row.CanSync = false; row.SyncTip = T("مزامنة هذا الفرع تتم من جهازه؛ هنا تظهر حالته وآخر مزامنة له."); }
            if (row.State.Length == 0) row.State = T("غير معروف");
            row.CanEdit = OwnerCanManage;
        }
        _rows = rows.Values.OrderBy(x => x.Code).ToList();
        ApplyFilter();
    }

    void ApplyFilter()
    {
        var q = SearchBox.Text.Trim();
        BranchGrid.ItemsSource = string.IsNullOrEmpty(q) ? _rows : _rows.Where(r => r.Name.Contains(q, StringComparison.OrdinalIgnoreCase) || r.Code.Contains(q, StringComparison.OrdinalIgnoreCase)).ToList();
    }
    void Search_Changed(object s, TextChangedEventArgs e) { if (BranchGrid != null) ApplyFilter(); }

    async void RowSync_Click(object s, RoutedEventArgs e)
    {
        if (!Session.IsAdmin) { LanguageManager.Box(T("التحكم في الفروع متاح لحساب مدير النظام (gold) فقط.")); return; }
        if (s is Button b) b.IsEnabled = false;
        try { var r = await new SyncService().SyncAsync(); BranchNote.Text = T(r.message) + "  " + DateTime.Now.ToString("HH:mm:ss"); LoadSettingsToUiTimeOnly(); LoadLocalBranches(); LoadPendingAndLog(); }
        catch (Exception ex) { BranchNote.Text = ex.Message; }
    }

    // نافذة زجاجية داكنة موحّدة
    Window MakeDialog(string title, double width, out StackPanel panel)
    {
        panel = new StackPanel { Margin = new Thickness(24, 18, 24, 20), FlowDirection = LanguageManager.Direction };
        var w = UiKit.Shell(T(title), "store", width, 100, panel, Window.GetWindow(this), darkGlass: true);
        var maxW = Math.Max(360, SystemParameters.WorkArea.Width - 28);
        w.SizeToContent = SizeToContent.Height;
        w.MinWidth = Math.Min(width, maxW);
        return w;
    }
    static TextBlock Lbl(string t)
    {
        var tb = new TextBlock { Text = LanguageManager.T(t), Margin = new Thickness(4, 8, 4, 3), FontWeight = FontWeights.SemiBold };
        tb.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        return tb;
    }

    /// <summary>يقترح كود فرع تلقائي (BR002, BR003, ...) بناءً على أعلى كود BR موجود محليًا، عشان صاحب الشركة متحتاجش يخترع كود بنفسه.</summary>
    string SuggestNextBranchCode()
    {
        int max = 0;
        try
        {
            using var db = new AppDbContext();
            // Existing shops retain the historical BR002-first sequence after MAIN;
            // a completely new shop starts its first branch at BR001.
            if (db.Branches.Any()) max = 1;
            foreach (var c in db.Branches.Select(x => x.Code).ToList())
            {
                var m = Regex.Match(c ?? "", @"^BR0*([0-9]+)$", RegexOptions.IgnoreCase);
                if (m.Success && int.TryParse(m.Groups[1].Value, out var n) && n > max) max = n;
            }
        }
        catch { }
        return "BR" + (max + 1).ToString("000");
    }

    /// <summary>حوار إظهار مفتاح الفرع بشكل احترافي: كود ربط سريع واحد يُنسخ ويُلصق في جهاز الفرع ليعمل كل حاجة تلقائيًا، + المفتاح الخام للربط اليدوي.</summary>
    void ShowKeyDialog(string code, string name, string key, string note)
    {
        var cfg = AppSettingsStore.Load();
        var pairing = BranchPairing.Encode(cfg.ServerUrl, cfg.CompanyCode, key, code, name);

        var body = new StackPanel { Margin = new Thickness(26, 16, 26, 0), FlowDirection = LanguageManager.Direction };
        var noteTb = new TextBlock { Text = T(note), TextWrapping = TextWrapping.Wrap, FontWeight = FontWeights.SemiBold };
        noteTb.SetResourceReference(TextBlock.ForegroundProperty, "TextBrush");
        body.Children.Add(noteTb);

        var step1Tb = new TextBlock { Text = T("① الطريقة السريعة (الأسهل): انسخ كود الربط ده، وفي جهاز الفرع افتح (الإعدادات) والصقه في خانة \"ربط سريع من فرع آخر\" واضغط \"ربط تلقائي\" — هيتملى كل حاجة ويتحفظ ويتختبر لوحده."), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 14, 0, 6), FontSize = 12 };
        step1Tb.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        body.Children.Add(step1Tb);
        var pairBox = new TextBox { Text = pairing, IsReadOnly = true, FlowDirection = FlowDirection.LeftToRight, TextWrapping = TextWrapping.Wrap, AcceptsReturn = true, Height = 76, FontSize = 11 };
        body.Children.Add(pairBox);
        var copyPair = UiKit.DialogButton(T("نسخ كود الربط السريع"), true);
        copyPair.Click += (_, __) => { try { Clipboard.SetText(pairing); } catch { } };

        var step2Tb = new TextBlock { Text = T("② أو يدويًا (لو حبيت تكتب البيانات بنفسك): المفتاح فقط"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 18, 0, 6), FontSize = 12 };
        step2Tb.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        body.Children.Add(step2Tb);
        var keyBox = new TextBox { Text = key, IsReadOnly = true, FlowDirection = FlowDirection.LeftToRight };
        body.Children.Add(keyBox);
        var copyKey = UiKit.DialogButton(T("نسخ المفتاح فقط"), false);
        copyKey.Click += (_, __) => { try { Clipboard.SetText(key); } catch { } };

        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 18, 0, 20), FlowDirection = FlowDirection.LeftToRight };
        btns.Children.Add(copyPair); btns.Children.Add(copyKey);
        body.Children.Add(btns);
        body.Children.Add(new TextBlock { Text = T("⚠ احفظ الكود/المفتاح ده في مكان آمن، لن يظهر مرة أخرى."), Foreground = new SolidColorBrush(Color.FromRgb(240, 180, 70)), FontSize = 12, Margin = new Thickness(0, 0, 0, 8), TextWrapping = TextWrapping.Wrap });

        var w = UiKit.Shell(T("مفتاح الفرع ") + code, "lock", 520, 100, body);
        var maxKeyW = Math.Max(360, SystemParameters.WorkArea.Width - 28);
        w.SizeToContent = SizeToContent.Height; w.MinWidth = Math.Min(520, maxKeyW); w.MaxWidth = Math.Min(560, maxKeyW);
        w.ShowDialog();
    }

    async void AddBranch_Click(object s, RoutedEventArgs e)
    {
        if (!AdminCanAddBranch) { LanguageManager.Box(T("إضافة الفروع متاحة لحساب مدير النظام فقط، بعد الاتصال بالخادم بمفتاح إدارة صالح.")); return; }

        var body = new StackPanel { Margin = new Thickness(26, 16, 26, 0), FlowDirection = LanguageManager.Direction };
        body.Children.Add(new TextBlock { Text = T("كود الفرع (اتولد تلقائي ويمكنك تعديله)"), FontWeight = FontWeights.SemiBold });
        var code = new TextBox { Text = SuggestNextBranchCode(), FlowDirection = FlowDirection.LeftToRight, HorizontalContentAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 4, 0, 0) };
        body.Children.Add(code);
        body.Children.Add(new TextBlock { Text = T("اسم الفرع"), FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 12, 0, 0) });
        var name = new TextBox { Tag = T("مثال: فرع المعادي"), Margin = new Thickness(0, 4, 0, 0) };
        body.Children.Add(name);
        body.Children.Add(new TextBlock { Text = T("العنوان (اختياري)"), FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 12, 0, 0) });
        var addr = new TextBox { Tag = T("عنوان الفرع"), Margin = new Thickness(0, 4, 0, 0) };
        body.Children.Add(addr);
        var err = new TextBlock { Foreground = new SolidColorBrush(Color.FromRgb(240, 90, 90)), Margin = new Thickness(0, 10, 0, 0), TextWrapping = TextWrapping.Wrap, Visibility = Visibility.Collapsed };
        body.Children.Add(err);

        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 18, 0, 20), FlowDirection = FlowDirection.LeftToRight };
        var ok = UiKit.DialogButton(T("إضافة"), true);
        var cancel = UiKit.DialogButton(T("إلغاء"), false); cancel.IsCancel = true;
        btns.Children.Add(ok); btns.Children.Add(cancel);
        body.Children.Add(btns);

        Window? w = null; bool done = false;
        ok.Click += (_, __) =>
        {
            if (string.IsNullOrWhiteSpace(code.Text) || string.IsNullOrWhiteSpace(name.Text)) { err.Text = T("الكود واسم الفرع مطلوبان."); err.Visibility = Visibility.Visible; return; }
            done = true; w!.DialogResult = true;
        };
        cancel.Click += (_, __) => { w!.DialogResult = false; };
        w = UiKit.Shell(T("إضافة فرع جديد"), "plus", 440, 100, body);
        w.SizeToContent = SizeToContent.Height; w.MinWidth = Math.Min(440, Math.Max(340, SystemParameters.WorkArea.Width - 28));
        w.Loaded += (_, __) => { name.Focus(); };
        w.ShowDialog();
        if (!done) return;

        var c = code.Text.Trim().ToUpperInvariant(); var n = name.Text.Trim();
        if (string.IsNullOrWhiteSpace(c) || string.IsNullOrWhiteSpace(n)) { LanguageManager.Box(T("الكود واسم الفرع مطلوبان.")); return; }
        try
        {
            using (var checkDb = new AppDbContext())
                if (checkDb.Branches.Any(x => x.Code == c)) { LanguageManager.Box(T("كود الفرع موجود مسبقًا.")); return; }

            // لا ننشئ سجلًا محليًا قبل تأكيد إنشاء الفرع على الخادم؛ حتى لا تظهر فروع محلية يتيمة عند فشل الطلب.
            await RefreshServerAsync(true);
            if (!AdminCanAddBranch)
            {
                LanguageManager.Box(T("تعذر إضافة الفرع. الإضافة متاحة لمدير النظام فقط، ويجب أن يكون الاتصال بمفتاح الإدارة المركزي ناجحًا."));
                return;
            }

            var remote = await CentralClient.SendAsync(HttpMethod.Post, "/api/admin/branches", new { code = c, name = n });
            if (remote.status != 200)
            {
                string error = remote.body;
                try { error = Str(JsonDocument.Parse(remote.body).RootElement, "error"); } catch { }
                LanguageManager.Box(T("لم يتم إنشاء الفرع على الخادم: ") + (string.IsNullOrWhiteSpace(error) ? remote.body : error) + $" (status={remote.status})");
                return;
            }

            var response = JsonDocument.Parse(remote.body).RootElement;
            var branchKey = Str(response, "key");
            try
            {
                using var db = new AppDbContext();
                using var tx = db.Database.BeginTransaction();
                var b = new Branch { Code = c, Name = n, Address = addr.Text.Trim(), IsActive = true };
                db.Branches.Add(b);
                db.SaveChanges();
                db.Warehouses.Add(new Warehouse { BranchId = b.Id, Name = T("مخزن ") + n, IsActive = true });
                var settings = AppSettingsStore.Load();
                if (string.IsNullOrWhiteSpace(settings.DeviceId))
                    settings.DeviceId = Environment.MachineName + "-" + Guid.NewGuid().ToString("N")[..8];
                var device = db.Devices.FirstOrDefault(d => d.DeviceId == settings.DeviceId);
                if (device == null)
                    db.Devices.Add(new DeviceInfo { DeviceId = settings.DeviceId, DeviceName = Environment.MachineName, BranchId = b.Id, RegisteredAt = DateTime.Now, IsActive = true });
                var admin = db.Users.FirstOrDefault(u => u.UserName == "gold");
                if (admin != null && admin.BranchId == null) admin.BranchId = b.Id;
                db.SyncQueue.Add(new SyncQueue { EntityType = "Branch", EntityId = b.Id, Operation = "Upsert", Payload = JsonSerializer.Serialize(b) });
                db.SaveChanges();
                tx.Commit();
                settings.BranchCode = c;
                AppSettingsStore.Save(settings);
                if (Session.IsGoldAdmin && Session.CurrentUser != null && Session.CurrentUser.BranchId == null)
                    Session.CurrentUser.BranchId = b.Id;
                (Application.Current.MainWindow as MainWindow)?.OnFirstBranchCreated();
            }
            catch (Exception localError)
            {
                // المفتاح يظهر للمستخدم حتى لو تعذر حفظ النسخة المحلية بعد نجاح الإنشاء المركزي.
                ShowKeyDialog(c, n, branchKey, "تم إنشاء الفرع على الخادم. احتفظ بكود الربط التالي:");
                LanguageManager.Box(T("تم إنشاء الفرع على الخادم، لكن تعذر حفظه محليًا: ") + localError.Message);
                return;
            }

            ShowKeyDialog(c, n, branchKey, "تم تسجيل الفرع على الخادم. انسخ كود الربط وضعه في جهاز الفرع:");
        }
        catch (Exception ex) { LanguageManager.Box(ex.Message); }
        await RefreshServerAsync(true);
    }

    async void RowEdit_Click(object s, RoutedEventArgs e)
    {
        if (!OwnerCanManage || s is not Button btn || btn.Tag is not string code) { LanguageManager.Box(T("إدارة إعدادات الفروع متاحة لمدير النظام (gold) عند الاتصال بمفتاح الإدارة المركزي.")); return; }
        Branch? local;
        using (var db = new AppDbContext()) local = db.Branches.AsNoTracking().FirstOrDefault(x => x.Code == code);
        var w = MakeDialog("إعدادات الفرع " + code, 500, out var p);
        var name = new TextBox { Text = local?.Name ?? code };
        var active = new CheckBox { Content = T("الفرع مفعّل"), IsChecked = local?.IsActive ?? true, Margin = new Thickness(4, 12, 4, 0), FontSize = 13.5, FontWeight = FontWeights.SemiBold };
        active.SetResourceReference(CheckBox.ForegroundProperty, "TextBrush");
        p.Children.Add(Lbl("كود الفرع (لا يتغير بعد الإنشاء لأنه يربط بيانات الفرع)")); p.Children.Add(new TextBox { Text = code, IsReadOnly = true, FlowDirection = FlowDirection.LeftToRight });
        p.Children.Add(Lbl("اسم الفرع")); p.Children.Add(name); p.Children.Add(active);
        var row = new WrapPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 16, 0, 0), FlowDirection = LanguageManager.Direction };
        var save = UiKit.DialogButton(T("حفظ"), true); save.Margin = new Thickness(0, 0, 8, 6);
        var rot = UiKit.DialogButton(T("تغيير مفتاح الفرع"), false); rot.Margin = new Thickness(0, 0, 8, 6);
        var test = UiKit.DialogButton(T("اختبار الاتصال"), false); test.Margin = new Thickness(0, 0, 0, 6);
        row.Children.Add(save); row.Children.Add(rot); row.Children.Add(test); p.Children.Add(row);
        var msg = new TextBlock { TextWrapping = TextWrapping.Wrap, Margin = new Thickness(4, 10, 4, 0) };
        msg.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        p.Children.Add(msg);
        save.Click += async (_, __) =>
        {
            var n = name.Text.Trim(); if (n.Length == 0) { msg.Text = T("الاسم مطلوب."); return; }
            try
            {
                using (var db = new AppDbContext())
                {
                    var b = db.Branches.FirstOrDefault(x => x.Code == code);
                    if (b != null) { b.Name = n; b.IsActive = active.IsChecked == true; db.SaveChanges(); db.SyncQueue.Add(new SyncQueue { EntityType = "Branch", EntityId = b.Id, Operation = "Upsert", Payload = JsonSerializer.Serialize(b) }); db.SaveChanges(); }
                }
                var r = await CentralClient.SendAsync(new HttpMethod("PATCH"), "/api/admin/branches/" + Uri.EscapeDataString(code), new { name = n, active = active.IsChecked == true });
                msg.Text = r.status == 200 ? T("تم الحفظ محليًا وعلى الخادم.") : T("تم الحفظ محليًا فقط، وتعذّر تحديث الخادم: ") + (r.status == 0 ? r.body : r.status.ToString());
            }
            catch (Exception ex) { msg.Text = ex.Message; }
        };
        rot.Click += async (_, __) =>
        {
            if (LanguageManager.Box(T("سيتوقف مفتاح هذا الفرع القديم فورًا حتى تضع المفتاح الجديد في برنامج الفرع. متابعة؟"), T("تأكيد"), MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
            var r = await CentralClient.SendAsync(HttpMethod.Post, $"/api/admin/branches/{Uri.EscapeDataString(code)}/rotate-key");
            if (r.status == 200) ShowKeyDialog(code, string.IsNullOrWhiteSpace(name.Text.Trim()) ? code : name.Text.Trim(), Str(JsonDocument.Parse(r.body).RootElement, "key"), "تم توليد مفتاح جديد. انسخ كود الربط وضعه في جهاز الفرع:");
            else msg.Text = T("فشل تغيير المفتاح: ") + (r.status == 0 ? r.body : r.status.ToString());
        };
        test.Click += async (_, __) =>
        {
            var r = await CentralClient.SendAsync(HttpMethod.Get, "/api/admin/status");
            if (r.status != 200) { msg.Text = T("تعذّر الاتصال بالخادم."); return; }
            foreach (var b in JsonDocument.Parse(r.body).RootElement.GetProperty("branches").EnumerateArray())
                if (Str(b, "code") == code) { msg.Text = (b.GetProperty("online").GetBoolean() ? T("الفرع متصل (آخر ظهور خلال 10 دقائق): ") : T("الفرع غير متصل. آخر ظهور: ")) + LocalTime(Str(b, "last_seen")); return; }
            msg.Text = T("الفرع غير مسجّل على الخادم.");
        };
        w.ShowDialog();
        await RefreshServerAsync(true);
    }

    // ───────────── الأسعار ─────────────
    void LoadPrices(JsonElement root)
    {
        var list = new List<PriceRow>();
        if (root.TryGetProperty("changes", out var arr))
            foreach (var c in arr.EnumerateArray())
                list.Add(new PriceRow { Id = int.TryParse(Str(c, "id"), out var id) ? id : 0, Barcode = Str(c, "barcode"), Name = Str(c, "name"), OldPrice = Str(c, "old_price").Length == 0 ? T("منتج جديد") : Str(c, "old_price"), NewPrice = Str(c, "new_price"), Branch = Str(c, "branch_code") });
        PriceGrid.ItemsSource = list;
        PriceNote.Text = list.Count == 0 ? T("لا توجد طلبات معلّقة.") : "";
    }
    async Task DecideAsync(object s, string verb)
    {
        if (!OwnerCanApprovePrices) { LanguageManager.Box(T("اعتماد الأسعار لصاحب الشركة أو مدير النظام فقط مع اتصال الخادم.")); return; }
        if (s is not Button b || b.Tag == null) return;
        var r = await CentralClient.SendAsync(HttpMethod.Post, $"/api/admin/prices/{b.Tag}/{verb}");
        if (r.status != 200) LanguageManager.Box(T("تعذّر تنفيذ القرار: ") + (r.status == 0 ? r.body : r.status.ToString()));
        await RefreshServerAsync(true);
    }
    async void Approve_Click(object s, RoutedEventArgs e) => await DecideAsync(s, "approve");
    async void Reject_Click(object s, RoutedEventArgs e) => await DecideAsync(s, "reject");

    // ───────────── السجل والمعلّق ─────────────
    static string DirText(string d) => LanguageManager.T(d switch { "send" => "إرسال", "receive" => "استقبال", "check" => "فحص", "retry" => "إعادة", "error" => "خطأ", _ => "معلومة" });
    static string ResText(string r) => LanguageManager.T(r switch { "ok" => "نجحت", "fail" => "فشلت", "retry" => "إعادة", _ => r });
    void LoadPendingAndLog()
    {
        var pend = SyncPending.Read(); PendingGrid.ItemsSource = pend;
        PendingText.Text = T("العناصر المنتظرة للإرسال: ") + pend.Sum(x => x.Count);
        LogGrid.ItemsSource = SyncLog.Read(300).Select(x => new LogRow { Time = x.Time, Branch = x.Branch, DirectionText = DirText(x.Direction), Type = x.Type, Count = x.Count, ResultText = ResText(x.Result), Detail = x.Detail }).ToList();
    }
    void RefreshLog_Click(object s, RoutedEventArgs e) => LoadPendingAndLog();
    async void RetryFailed_Click(object s, RoutedEventArgs e)
    {
        if (!Session.IsAdmin) { LanguageManager.Box(T("التحكم في الفروع متاح لحساب مدير النظام (gold) فقط.")); return; }
        try { var r = await new SyncService().SyncAsync(); SyncResultText.Text = T(r.message) + "  " + DateTime.Now.ToString("HH:mm:ss"); }
        catch (Exception ex) { SyncResultText.Text = ex.Message; }
        LoadSettingsToUiTimeOnly(); LoadPendingAndLog(); LoadLocalBranches();
    }

    // ───────────── الخدمة والاستهلاك ─────────────
    static string Bytes(double b) => b < 1024 ? $"{b:0} B" : b < 1048576 ? $"{b / 1024:0.0} KB" : $"{b / 1048576:0.00} MB";
    void RenderService()
    {
        SvcStatus.Text = T("حالة الخدمة المركزية: ") + T(_online ? "متصلة" : "غير متصلة");
        SvcBar.Value = 0;
        if (_status is not JsonElement st)
        {
            SvcBranches.Text = ""; SvcLastSync.Text = ""; SvcUsage.Text = ""; SvcBytes.Text = "";
            SvcNote.Text = T(_online ? "عدد الفروع والاستهلاك يظهران عند الاتصال بمفتاح صاحب الشركة." : "لا يوجد اتصال بالخادم.");
            return;
        }
        SvcBranches.Text = $"{T("الفروع المتصلة")}: {Str(st, "connected")} | {T("غير المتصلة")}: {Str(st, "disconnected")}";
        SvcLastSync.Text = T("آخر مزامنة عامة: ") + LocalTime(Str(st, "lastGeneralSync"));
        var today = st.GetProperty("usage").GetProperty("today"); var month = st.GetProperty("usage").GetProperty("month"); var lim = st.GetProperty("limits").GetProperty("requestsPerDay").GetDouble();
        var req = today.GetProperty("requests").GetDouble();
        SvcUsage.Text = $"{T("طلبات اليوم")}: {req:0} / {lim:0} ({req / lim * 100:0.0}%)";
        SvcBar.Value = Math.Min(100, req / lim * 100);
        SvcBytes.Text = $"{T("البيانات المتبادلة هذا الشهر")}: ↑ {Bytes(month.GetProperty("bytesIn").GetDouble())}  ↓ {Bytes(month.GetProperty("bytesOut").GetDouble())}";
        SvcNote.Text = T(Str(st, "note"));
    }
}
