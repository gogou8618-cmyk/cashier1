using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using System.Globalization;
using CashierGold.Infrastructure;

namespace CashierGold.App;

public partial class MainWindow : Window
{
    readonly DispatcherTimer syncTimer = new();
    readonly DispatcherTimer clockTimer = new();
    bool ownerUsersPushedThisSession = false; // FIX84: دفعة واحدة فقط لكل تشغيل للبرنامج، توفيرًا للطلبات
    Button? activeButton;
    bool isManualMaximized;
    bool? userSidebarPreference;
    Rect restoreBounds;

    public MainWindow()
    {
        InitializeComponent();
        FitToScreen(); // FIX76b: auto-fit the window to the actual screen instead of opening at a
                        // fixed 1600x950 that can be bigger than small/laptop screens and get clipped.
        LanguageManager.Load();
        ThemeManager.Apply(AppSettingsStore.Load().DarkTheme);
        UpdateThemeButtons();
        LanguageBox.SelectedIndex = LanguageManager.IsArabic ? 0 : 1;
        ApplyLanguage();
        HeaderUserName.Text = $"{Session.CurrentUser?.DisplayName ?? (LanguageManager.IsArabic ? "مدير النظام" : "System Administrator")} — {RoleName(Session.CurrentUser?.Role)}";
        ApplyPermissions();
        if (Session.IsGoldAdmin && Session.CurrentUser?.BranchId == null)
            Navigate(BranchesBtn, new BranchesPage(), LanguageManager.IsArabic ? "الفروع — إضافة الفرع الأول" : "Branches — Add first branch");
        else if (Session.Can("Home")) Navigate(HomeBtn, new DashboardPage(), LanguageManager.IsArabic ? "الرئيسية" : "Dashboard");
        else Navigate(PosBtn, new PosPage(), LanguageManager.IsArabic ? "الكاشير" : "Cashier");
        UpdateClock();
        clockTimer.Interval = TimeSpan.FromSeconds(1);
        clockTimer.Tick += (_, __) => UpdateClock();
        clockTimer.Start();

        syncTimer.Tick += async (_, __) => await SyncNow();
        ApplySyncSettings();
        Loaded += async (_, __) => { var cfg = AppSettingsStore.Load(); if (cfg.SyncOnStartup && !string.IsNullOrWhiteSpace(cfg.BranchCode)) await SyncNow(); };
        Closing += (_, __) =>
        {
            // مزامنة عند الإغلاق: محاولة قصيرة لا تمنع الإغلاق عند انقطاع الإنترنت.
            if (loggingOut) return;
            try
            {
                var cfg = AppSettingsStore.Load();
                if (cfg.SyncOnClose && !string.IsNullOrWhiteSpace(cfg.ServerUrl) && !string.IsNullOrWhiteSpace(cfg.BranchCode))
                    Task.Run(() => new SyncService().SyncAsync()).Wait(TimeSpan.FromSeconds(Math.Clamp(cfg.TimeoutSeconds, 3, 10)));
            }
            catch { }
        };
    }

    // FIX76b: make the window fit whatever screen it opens on, instead of always starting at a
    // fixed 1600x950 design size. On a smaller laptop/monitor that was bigger than the usable
    // screen area, so parts of the window were cut off and the user had to resize it by hand
    // every time. This runs once, before the window is first shown, and simply clamps the
    // startup size to the actual monitor's work area (the screen area that excludes the taskbar).
    void FitToScreen()
    {
        try
        {
            var work = SystemParameters.WorkArea;
            if (work.Width <= 0 || work.Height <= 0) return;

            MinWidth = Math.Min(640, Math.Max(420, work.Width - 16));
            MinHeight = Math.Min(480, Math.Max(360, work.Height - 16));
            MaxWidth = work.Width;
            MaxHeight = work.Height;

            if (work.Width <= 1366 || work.Height <= 780)
            {
                double rW = Math.Max(MinWidth, Math.Min(1180, work.Width - 48));
                double rH = Math.Max(MinHeight, Math.Min(720, work.Height - 48));
                restoreBounds = new Rect(work.Left + (work.Width - rW) / 2, work.Top + (work.Height - rH) / 2, rW, rH);
                Left = work.Left;
                Top = work.Top;
                Width = work.Width;
                Height = work.Height;
                isManualMaximized = true;
                MaximizeButton.Content = "❐";
            }
            else
            {
                double w = Math.Max(MinWidth, Math.Min(Width, work.Width));
                double h = Math.Max(MinHeight, Math.Min(Height, work.Height));
                Width = w;
                Height = h;
                restoreBounds = new Rect(work.Left + (work.Width - w) / 2, work.Top + (work.Height - h) / 2, w, h);
            }
        }
        catch
        {
        }
    }

    bool loggingOut;

    void SetSync(string text, bool ok)
    {
        SyncStatus.Text = text;
        SyncLed.Fill = new System.Windows.Media.SolidColorBrush(ok ? System.Windows.Media.Color.FromRgb(34, 197, 94) : System.Windows.Media.Color.FromRgb(239, 68, 68));
        SyncStatus.Foreground = SyncLed.Fill;
    }

    void UserChip_Click(object s, RoutedEventArgs e) { UpdateThemeButtons(); UserPopup.IsOpen = !UserPopup.IsOpen; }
    void PopupLogout_Click(object s, RoutedEventArgs e) { UserPopup.IsOpen = false; Logout_Click(s, e); }

    /// يطبّق إعدادات المزامنة (التكرار/التشغيل التلقائي) فورًا بدون إعادة تشغيل البرنامج.
    public void ApplySyncSettings()
    {
        var cfg = AppSettingsStore.Load();
        syncTimer.Stop();
        // Do not run branch synchronization before the first branch is registered.
        if (string.IsNullOrWhiteSpace(cfg.BranchCode)) return;
        // المزامنة التلقائية ثابتة: كل دقيقة في كل الفروع.
        syncTimer.Interval = TimeSpan.FromMinutes(1);
        syncTimer.Start();
    }

    static string RoleName(string? r) => LanguageManager.IsArabic ? r switch
    {
        "Owner" => "صاحب شركة", "Admin" => "مدير النظام", "Manager" => "مدير", "Cashier" => "كاشير", "Employee" => "كاشير", _ => r ?? ""
    } : r switch
    {
        "Owner" => "Owner", "Admin" => "System Admin", "Manager" => "Manager", "Cashier" => "Cashier", "Employee" => "Cashier", _ => r ?? ""
    };

    void ApplyPermissions()
    {
        bool firstBranchRequired = Session.IsGoldAdmin && Session.CurrentUser?.BranchId == null;
        HomeBtn.Visibility = !firstBranchRequired && Session.Can("Home") ? Visibility.Visible : Visibility.Collapsed;
        PosBtn.Visibility = !firstBranchRequired && Session.Can("POS") ? Visibility.Visible : Visibility.Collapsed;
        CashierFlyoutHost.Visibility = PosBtn.Visibility;
        StockBtn.Visibility = !firstBranchRequired && Session.Can("Stock") ? Visibility.Visible : Visibility.Collapsed;
        SalesBtn.Visibility = !firstBranchRequired && Session.Can("Sales") ? Visibility.Visible : Visibility.Collapsed;
        PurchasesBtn.Visibility = !firstBranchRequired && Session.Can("Purchases") ? Visibility.Visible : Visibility.Collapsed;
        TransfersBtn.Visibility = !firstBranchRequired && Session.Can("Transfers") ? Visibility.Visible : Visibility.Collapsed;
        BranchesBtn.Visibility = Session.Can("Branches") ? Visibility.Visible : Visibility.Collapsed;
        ReportsBtn.Visibility = !firstBranchRequired && Session.Can("Reports") ? Visibility.Visible : Visibility.Collapsed;
        UsersBtn.Visibility = !firstBranchRequired && Session.Can("Users") ? Visibility.Visible : Visibility.Collapsed;
        SettingsBtn.Visibility = Session.Can("Settings") ? Visibility.Visible : Visibility.Collapsed;
        BackupBtn.Visibility = Session.Can("Backup") ? Visibility.Visible : Visibility.Collapsed;
        ReturnsBtn.Visibility = !firstBranchRequired && Session.Can("Returns") ? Visibility.Visible : Visibility.Collapsed;
        ShopPurchaseBtn.Visibility = !firstBranchRequired && Session.Can("ShopPurchase") ? Visibility.Visible : Visibility.Collapsed;
        TraderPaymentBtn.Visibility = !firstBranchRequired && Session.Can("TraderPayment") ? Visibility.Visible : Visibility.Collapsed;
        ExpensesLogBtn.Visibility = !firstBranchRequired && Session.Can("ExpensesLog") ? Visibility.Visible : Visibility.Collapsed;
    }

    public void OnFirstBranchCreated()
    {
        using (var db = new AppDbContext())
        {
            var current = Session.CurrentUser;
            if (current != null)
            {
                var saved = db.Users.FirstOrDefault(x => x.Id == current.Id);
                if (saved != null) current.BranchId = saved.BranchId;
            }
        }
        ApplyPermissions();
        if (Session.Can("Home")) Navigate(HomeBtn, new DashboardPage(), LanguageManager.IsArabic ? "الرئيسية" : "Dashboard");
    }

    void Navigate(Button button, Page page, string title)
    {
        if (activeButton != null) activeButton.Tag = false;
        activeButton = button;
        activeButton.Tag = true;
        CurrentSectionText.Text = title;
        MainFrame.Navigate(page);
        page.FlowDirection = LanguageManager.Direction;
        LanguageManager.ApplyToTree(page);
        PlaceholderService.RefreshAll(page);
        if (page is PosPage pos) pos.ApplyLanguage();
        // The page template may not be built yet right after Navigate(); translate again once it is loaded.
        Dispatcher.BeginInvoke(new Action(() =>
        {
            LanguageManager.ApplyToTree(page);
            PlaceholderService.RefreshAll(page);
        }), System.Windows.Threading.DispatcherPriority.Loaded);
    }
    static bool RequireFeature(string feature)
    {
        if (Session.IsGoldAdmin && Session.CurrentUser?.BranchId == null && feature is not ("Branches" or "Settings" or "Backup"))
        {
            LanguageManager.Box(LanguageManager.T("أضف الفرع الأول من صفحة الفروع قبل استخدام صفحات التشغيل."));
            return false;
        }
        if (Session.Can(feature)) return true;
        LanguageManager.Box(LanguageManager.T("غير مصرح لك بفتح هذه الصفحة."));
        return false;
    }

    public void OpenDashboardAction(string action)
    {
        switch (action)
        {
            case "sale": if (RequireFeature("POS")) Navigate(PosBtn, new PosPage(), LanguageManager.IsArabic ? "الكاشير" : "Cashier"); break;
            case "purchase": if (RequireFeature("Purchases")) Navigate(PurchasesBtn, new PurchasesPage(), LanguageManager.IsArabic ? "المشتريات" : "Purchases"); break;
            case "expense": if (RequireFeature("ShopPurchase")) Navigate(ShopPurchaseBtn, new ExpensePage(), LanguageManager.IsArabic ? "إضافة مصروف" : "Add expense"); break;
            case "product": if (RequireFeature("Stock")) Navigate(StockBtn, new StockPage(), LanguageManager.IsArabic ? "المخزون" : "Inventory"); break;
            case "lowstock": if (RequireFeature("Stock")) Navigate(StockBtn, new StockPage(true), LanguageManager.IsArabic ? "المخزون" : "Inventory"); break;
            case "reports": if (RequireFeature("Reports")) Navigate(ReportsBtn, new ReportsPage(), LanguageManager.IsArabic ? "التقارير" : "Reports"); break;
        }
    }

    void Home_Click(object s, RoutedEventArgs e) { if (RequireFeature("Home")) Navigate(HomeBtn, new DashboardPage(), LanguageManager.IsArabic ? "الرئيسية" : "Dashboard"); }
    void POS_Click(object s, RoutedEventArgs e) { if (RequireFeature("POS")) Navigate(PosBtn, new PosPage(), LanguageManager.IsArabic ? "الكاشير" : "Cashier"); }
    void CashierFlyoutHost_MouseEnter(object s, System.Windows.Input.MouseEventArgs e) { if (Session.Can("POS")) CashierFlyout.IsOpen = true; }
    void CashierFlyoutHost_MouseLeave(object s, System.Windows.Input.MouseEventArgs e)
    {
        Dispatcher.BeginInvoke(new Action(() =>
        {
            if (!CashierFlyoutHost.IsMouseOver && !CashierFlyout.IsMouseOver) CashierFlyout.IsOpen = false;
        }), System.Windows.Threading.DispatcherPriority.Background);
    }
    void StartShiftFlyout_Click(object s, RoutedEventArgs e)
    {
        CashierFlyout.IsOpen = false;
        if (!RequireFeature("POS")) return;
        var pos = MainFrame.Content as PosPage ?? new PosPage();
        Navigate(PosBtn, pos, LanguageManager.IsArabic ? "الكاشير" : "Cashier");
        pos.StartShiftFromShell();
    }
    void CloseShiftFlyout_Click(object s, RoutedEventArgs e)
    {
        CashierFlyout.IsOpen = false;
        if (!RequireFeature("POS")) return;
        var pos = MainFrame.Content as PosPage ?? new PosPage();
        Navigate(PosBtn, pos, LanguageManager.IsArabic ? "الكاشير" : "Cashier");
        pos.CloseShiftFromShell();
    }
    void Stock_Click(object s, RoutedEventArgs e) { if (RequireFeature("Stock")) Navigate(StockBtn, new StockPage(), LanguageManager.IsArabic ? "المخزون" : "Inventory"); }
    void Sales_Click(object s, RoutedEventArgs e) { if (RequireFeature("Sales")) Navigate(SalesBtn, new SalesPage(), LanguageManager.IsArabic ? "المبيعات" : "Sales"); }
    void Returns_Click(object s, RoutedEventArgs e) { if (RequireFeature("Returns")) Navigate(ReturnsBtn, new ReturnsPage(), LanguageManager.IsArabic ? "المرتجعات" : "Returns"); }
    void Purchases_Click(object s, RoutedEventArgs e) { if (RequireFeature("Purchases")) Navigate(PurchasesBtn, new PurchasesPage(), LanguageManager.IsArabic ? "المشتريات" : "Purchases"); }
    void Transfers_Click(object s, RoutedEventArgs e) { if (RequireFeature("Transfers")) Navigate(TransfersBtn, new TransfersPage(), LanguageManager.IsArabic ? "التحويلات" : "Transfers"); }
    void Branches_Click(object s, RoutedEventArgs e) { if (RequireFeature("Branches")) Navigate(BranchesBtn, new BranchesPage(), LanguageManager.IsArabic ? "الفروع" : "Branches"); }
    void Reports_Click(object s, RoutedEventArgs e) { if (RequireFeature("Reports")) Navigate(ReportsBtn, new ReportsPage(), LanguageManager.IsArabic ? "التقارير" : "Reports"); }
    void Users_Click(object s, RoutedEventArgs e) { if (RequireFeature("Users")) Navigate(UsersBtn, new UsersPage(), LanguageManager.IsArabic ? "المستخدمون والصلاحيات" : "Users & Permissions"); }
    void Settings_Click(object s, RoutedEventArgs e) { if (RequireFeature("Settings")) Navigate(SettingsBtn, new SettingsPage(), LanguageManager.IsArabic ? "الإعدادات والمزامنة" : "Settings & Sync"); }
    void Backup_Click(object s, RoutedEventArgs e)
    {
        if (!Session.Can("Backup")) { LanguageManager.Box(LanguageManager.T("غير مصرح لك باستخدام النسخ الاحتياطي.")); return; }
        Navigate(BackupBtn, new BackupPage(), LanguageManager.IsArabic ? "النسخة الاحتياطية" : "Backup & Restore");
    }
    void ShopPurchase_Click(object s, RoutedEventArgs e) { if (RequireFeature("ShopPurchase")) Navigate(ShopPurchaseBtn, new ShopPurchasePage(), LanguageManager.IsArabic ? "شراء منتج للمحل" : "Shop purchase"); }
    void TraderPayment_Click(object s, RoutedEventArgs e) { if (RequireFeature("TraderPayment")) Navigate(TraderPaymentBtn, new TraderPaymentPage(), LanguageManager.IsArabic ? "دفع فاتورة لتاجر" : "Trader payment"); }
    void ExpensesLog_Click(object s, RoutedEventArgs e) { if (RequireFeature("ExpensesLog")) Navigate(ExpensesLogBtn, new ExpensesLogPage(), LanguageManager.IsArabic ? "سجل المصروفات" : "Expenses log"); }

    void UpdateClock()
    {
        // Always use the Windows computer local clock in 12-hour Arabic/English format.
        ClockText.Text = Fmt.Time12(DateTime.Now, includeSeconds: true);
    }

    async Task SyncNow()
    {
        var cfg0 = AppSettingsStore.Load();
        if (string.IsNullOrWhiteSpace(cfg0.ServerUrl)) return;
        try
        {
            var r = await new SyncService().SyncAsync();
            if (r.ok && !ownerUsersPushedThisSession)
            {
                // FIX84: أول مزامنة ناجحة في الجلسة تدفع كل حسابات (Owner/Admin) المحلية — بما فيها
                // حساب "gold" — للسيرفر المركزي، عشان تسجيل الدخول من تطبيق الموبايل يشتغل من غير
                // ما يحتاج المستخدم يعمل أي خطوة يدوية (فتح صفحة المستخدمين وحفظ الحساب مثلًا).
                // الراية دي ما بقتش تتحط true إلا لو الدفعة نجحت فعلًا لكل الحسابات — فلو فشلت
                // (مثلاً انقطاع شبكة مؤقت وقت إنشاء حساب جديد)، هتتعاد المحاولة في كل دورة
                // مزامنة لاحقة لحد ما تنجح، بدل ما حساب يفضل عالق محليًا بس للأبد.
                var pushedOk = await CentralClient.PushAllOwnerUsersAsync();
                ownerUsersPushedThisSession = pushedOk;
            }
            var stamp = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
            if (!cfg0.NotifySyncStatus) return;
            SetSync(r.ok ? $"Online | {r.message} | {stamp}" : $"Offline | {r.message} | {stamp}", r.ok);
        }
        catch (Exception ex)
        {
            SetSync($"Sync error | {ex.Message} | {DateTime.Now:yyyy-MM-dd HH:mm:ss}", false);
        }
    }

    void Logout_Click(object s, RoutedEventArgs e)
    {
        // Return to the login screen without terminating the application.
        loggingOut = true;
        syncTimer.Stop();
        clockTimer.Stop();
        Session.CurrentUser = null;
        var oldWindow = this;
        Application.Current.ShutdownMode = ShutdownMode.OnExplicitShutdown;
        Hide();
        var login = new LoginWindow();
        var ok = login.ShowDialog() == true;
        if (!ok)
        {
            Application.Current.Shutdown();
            return;
        }
        var next = new MainWindow();
        Application.Current.MainWindow = next;
        Application.Current.ShutdownMode = ShutdownMode.OnMainWindowClose;
        next.Show();
        oldWindow.Close();
    }


    private void TitleBar_MouseLeftButtonDown(object sender, System.Windows.Input.MouseButtonEventArgs e)
    {
        if (e.OriginalSource is DependencyObject origin)
        {
            var current = origin;
            while (current != null && current != sender)
            {
                if (current is Button) return;
                current = System.Windows.Media.VisualTreeHelper.GetParent(current);
            }
        }
        if (e.ClickCount == 2)
        {
            Maximize_Click(sender, e);
            return;
        }
        if (e.LeftButton == System.Windows.Input.MouseButtonState.Pressed)
            DragMove();
    }

    private void EnsureFooterLayout()
    {
        if (!IsLoaded) return;
        double w = ActualWidth > 0 ? ActualWidth : Width;
        double h = ActualHeight > 0 ? ActualHeight : Height;
        bool shortScreen = h <= 780;
        bool ultraShort = h < 620;
        bool narrowScreen = w < 980;
        double footerH = ultraShort ? 36 : (shortScreen ? 40 : 44);

        FooterRow.Height = new GridLength(footerH);
        ToolbarRow.Height = new GridLength(ultraShort ? 46 : (shortScreen ? 52 : 56));
        TopBarRow.Height = new GridLength(ultraShort ? 36 : (shortScreen ? 40 : 44));
        MainFrame.Margin = shortScreen || narrowScreen ? new Thickness(10, 8, 10, 8) : new Thickness(14, 12, 14, 14);
        ToolbarBorder.Padding = narrowScreen ? new Thickness(12, 0, 12, 0) : new Thickness(16, 0, 16, 0);
        HeaderUserName.MaxWidth = w < 860 ? 120 : 220;
        TitleBarSubtitle.Visibility = w < 780 ? Visibility.Collapsed : Visibility.Visible;
        FooterTagline.Visibility = w < 860 ? Visibility.Collapsed : Visibility.Visible;
        FooterAppName.Visibility = w < 720 ? Visibility.Collapsed : Visibility.Visible;

        if (userSidebarPreference == null)
        {
            bool autoShow = w >= 920;
            SidebarPanel.Visibility = autoShow ? Visibility.Visible : Visibility.Collapsed;
            SidebarColumn.Width = autoShow ? new GridLength(w < 1200 ? 206 : 240) : new GridLength(0);
        }
        else if (SidebarPanel.Visibility == Visibility.Visible)
        {
            SidebarColumn.Width = new GridLength(w < 1200 ? 206 : 240);
        }

        MainFooter.Visibility = Visibility.Visible;
        Grid.SetRow(MainFooter, 2);
        Grid.SetRowSpan(MainFooter, 1);
        MainFooter.Height = footerH;
        MainFooter.MinHeight = footerH;
        MainFooter.MaxHeight = footerH;
        MainFooter.VerticalAlignment = VerticalAlignment.Stretch;
        MainFooter.HorizontalAlignment = HorizontalAlignment.Stretch;
        MainFooter.Margin = new Thickness(0);
        Panel.SetZIndex(MainFooter, 1000000);
    }

    private void Window_Loaded(object sender, RoutedEventArgs e)
    {
        if (!isManualMaximized)
            restoreBounds = new Rect(Left, Top, Width, Height);
        EnsureFooterLayout();
    }

    private void Window_StateChanged(object? sender, EventArgs e)
    {
        EnsureFooterLayout();
    }

    private void Window_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        EnsureFooterLayout();
    }

    private void Minimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;

    private void Maximize_Click(object sender, RoutedEventArgs e)
    {
        var work = SystemParameters.WorkArea;
        if (!isManualMaximized)
        {
            restoreBounds = new Rect(Left, Top, Width, Height);
            WindowState = WindowState.Normal;
            Left = work.Left;
            Top = work.Top;
            Width = work.Width;
            Height = work.Height;
            isManualMaximized = true;
            MaximizeButton.Content = "❐";
        }
        else
        {
            WindowState = WindowState.Normal;
            Left = Math.Max(work.Left, restoreBounds.Left);
            Top = Math.Max(work.Top, restoreBounds.Top);
            Width = Math.Max(MinWidth, Math.Min(restoreBounds.Width, work.Width));
            Height = Math.Max(MinHeight, Math.Min(restoreBounds.Height, work.Height));
            MainFooter.Margin = new Thickness(0);
            isManualMaximized = false;
            MaximizeButton.Content = "□";
        }
        EnsureFooterLayout();
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    private void Menu_Click(object sender, RoutedEventArgs e)
    {
        bool showSidebar = SidebarPanel.Visibility != Visibility.Visible;
        userSidebarPreference = showSidebar;
        SidebarPanel.Visibility = showSidebar ? Visibility.Visible : Visibility.Collapsed;
        double w = ActualWidth > 0 ? ActualWidth : Width;
        SidebarColumn.Width = showSidebar ? new GridLength(w < 1200 ? 202 : 236) : new GridLength(0);
    }

    private void Theme_Click(object sender, RoutedEventArgs e)
    {
        ThemeManager.Apply(!ThemeManager.IsDark);
        var settings = AppSettingsStore.Load();
        settings.DarkTheme = ThemeManager.IsDark;
        AppSettingsStore.Save(settings);
        UpdateThemeButtons();
    }

    void UpdateThemeButtons()
    {
        var ar = LanguageManager.IsArabic;
        var text = ThemeManager.IsDark ? (ar ? "☀️  الوضع الفاتح" : "☀️  Light mode") : (ar ? "🌙  الوضع الداكن" : "🌙  Dark mode");
        ThemeBtn.Content = text;
        HeaderThemeBtn.Content = new Image { Source = Icons.Get(ThemeManager.IsDark ? "sun" : "moon"), Width = 24, Height = 24 };
        HeaderThemeBtn.ToolTip = ThemeManager.IsDark ? (ar ? "الوضع الفاتح" : "Light mode") : (ar ? "الوضع الداكن" : "Dark mode");
    }

    private void LanguageBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsInitialized || LanguageBox.SelectedItem is not ComboBoxItem item || item.Tag is not string lang) return;
        LanguageManager.Set(lang);
        ApplyLanguage();
        if (MainFrame.Content is FrameworkElement page)
        {
            page.FlowDirection = LanguageManager.Direction;
            LanguageManager.ApplyToTree(page);
            PlaceholderService.RefreshAll(page);
        }
        if (MainFrame.Content is PosPage pos) pos.ApplyLanguage();
        if (MainFrame.Content is DashboardPage dashboard) dashboard.ApplyLanguage();
        if (MainFrame.Content is StockPage stock) stock.ApplyLanguage();
        if (MainFrame.Content is SalesPage sales) sales.ApplyLanguage();
        if (MainFrame.Content is ExpensesLogPage expLog) expLog.ApplyLanguage();
        // Re-apply shell text after page-specific refreshes and keep navigation on the left.
        ApplyLanguage();
        UpdateClock();
    }

    static void SetNavText(Button button, string text)
    {
        if (button.Content is StackPanel sp)
        {
            var label = sp.Children.OfType<TextBlock>().LastOrDefault();
            if (label != null) label.Text = text;
        }
        else button.Content = text;
    }

    void ApplyLanguage()
    {
        var ar = LanguageManager.IsArabic;

        // Keep the shell LTR while placing navigation on the left, as in the selected design.
        FlowDirection = FlowDirection.LeftToRight;
        Grid.SetColumn(SidebarPanel, 1);
        Grid.SetColumn(WorkspacePanel, 0);
        WorkspacePanel.FlowDirection = FlowDirection.LeftToRight;
        SidebarPanel.FlowDirection = FlowDirection.RightToLeft;

        BrandSubtitle.Text = ar ? "نظام إدارة المبيعات والمخازن" : "Sales & Inventory Management";
        BrandSmall.Text = "Cashier Gold";
        BrandFooterSmall.Text = "Designed by Abdulrahman";
        TitleBarSubtitle.Text = ar ? "نظام إدارة الأعمال" : "Business Management System";
        FooterTagline.Text = ar ? "نظام متكامل لإدارة المبيعات والمخزون والعملاء والتقارير" : "Integrated sales, inventory, customers & reports";

        if (LanguageBox.Items.Count >= 2)
        {
            ((ComboBoxItem)LanguageBox.Items[0]).Content = ar ? "العربية" : "Arabic";
            ((ComboBoxItem)LanguageBox.Items[1]).Content = "English";
        }

        SetNavText(HomeBtn, ar ? "الرئيسية" : "Dashboard");
        SetNavText(PosBtn, ar ? "الكاشير" : "Cashier");
        SetNavText(StockBtn, ar ? "المخزن" : "Inventory");
        SetNavText(SalesBtn, ar ? "المبيعات" : "Sales");
        SetNavText(ReturnsBtn, ar ? "المرتجعات" : "Returns");
        SetNavText(PurchasesBtn, ar ? "المشتريات" : "Purchases");
        SetNavText(TransfersBtn, ar ? "التحويلات" : "Transfers");
        SetNavText(ShopPurchaseBtn, ar ? "شراء منتج للمحل" : "Shop purchase");
        SetNavText(TraderPaymentBtn, ar ? "دفع فاتورة لتاجر" : "Trader payment");
        SetNavText(ExpensesLogBtn, ar ? "سجل المصروفات" : "Expenses log");
        SetNavText(BranchesBtn, ar ? "الفروع" : "Branches");
        SetNavText(ReportsBtn, ar ? "التقارير" : "Reports");
        SetNavText(UsersBtn, ar ? "المستخدمون والصلاحيات" : "Users & Permissions");
        SetNavText(SettingsBtn, ar ? "الإعدادات والمزامنة" : "Settings & Sync");
        SetNavText(BackupBtn, ar ? "النسخة الاحتياطية" : "Backup & Restore");
        SetNavText(LogoutBtn, ar ? "تسجيل الخروج" : "Sign out"); FlyStartText.Text = ar ? "بدء شفت جديد" : "Start new shift"; FlyCloseText.Text = ar ? "تقفيل الشفت" : "Close shift"; PopupLogoutText.Text = ar ? "تسجيل الخروج" : "Sign out";
        BrandFooter.Text = "Designed by Abdulrahman";
        HeaderUserName.Text = $"{Session.CurrentUser?.DisplayName ?? (ar ? "مدير النظام" : "System Administrator")} — {RoleName(Session.CurrentUser?.Role)}";
        SectionSubtitle.Text = ar ? "إدارة أعمالك من مكان واحد" : "Manage your business from one place";
        SetSync(ar ? "متصل" : "Online", true);
        MenuButton.ToolTip = ar ? "القائمة" : "Menu";
        HeaderThemeBtn.ToolTip = ar ? "التبديل بين الوضع الداكن والفاتح" : "Switch between dark and light mode";

        UpdateThemeButtons();

        // Translate all static labels in every loaded shell/page. T() supports both directions.
        LanguageManager.ApplyToTree(this);

        // Restore the fixed shell directions after the generic tree pass.
        FlowDirection = FlowDirection.LeftToRight;
        WorkspacePanel.FlowDirection = FlowDirection.LeftToRight;
        SidebarPanel.FlowDirection = FlowDirection.RightToLeft;
        PlaceholderService.RefreshAll(this);

        if (MainFrame.Content is DependencyObject pageRoot)
        {
            if (pageRoot is FrameworkElement pageElement) pageElement.FlowDirection = LanguageManager.Direction;
            LanguageManager.ApplyToTree(pageRoot);
            if (MainFrame.Content is DashboardPage dashboard) dashboard.ApplyLanguage();
            if (MainFrame.Content is PosPage pos) pos.ApplyLanguage();
            if (MainFrame.Content is StockPage stockPage) stockPage.ApplyLanguage();
            if (MainFrame.Content is SalesPage salesPage) salesPage.ApplyLanguage();
            if (MainFrame.Content is ExpensesLogPage expLogPage) expLogPage.ApplyLanguage();
            // Page-specific text is authoritative; translate any remaining static elements after it.
            LanguageManager.ApplyToTree(pageRoot);
            PlaceholderService.RefreshAll(pageRoot);
            CurrentSectionText.Text = activeButton == HomeBtn ? (ar ? "الرئيسية" : "Dashboard")
                : activeButton == PosBtn ? (ar ? "الكاشير" : "Cashier")
                : activeButton == StockBtn ? (ar ? "المخزن" : "Inventory")
                : activeButton == SalesBtn ? (ar ? "المبيعات" : "Sales")
                : activeButton == ReturnsBtn ? (ar ? "المرتجعات" : "Returns")
                : activeButton == PurchasesBtn ? (ar ? "المشتريات" : "Purchases")
                : activeButton == TransfersBtn ? (ar ? "التحويلات" : "Transfers")
                : activeButton == ShopPurchaseBtn ? (ar ? "شراء منتج للمحل" : "Shop purchase")
                : activeButton == TraderPaymentBtn ? (ar ? "دفع فاتورة لتاجر" : "Trader payment")
                : activeButton == ExpensesLogBtn ? (ar ? "سجل المصروفات" : "Expenses log")
                : activeButton == BranchesBtn ? (ar ? "الفروع" : "Branches")
                : activeButton == ReportsBtn ? (ar ? "التقارير" : "Reports")
                : activeButton == UsersBtn ? (ar ? "المستخدمون والصلاحيات" : "Users & Permissions")
                : activeButton == SettingsBtn ? (ar ? "الإعدادات والمزامنة" : "Settings & Sync")
                : activeButton == BackupBtn ? (ar ? "النسخة الاحتياطية" : "Backup & Restore")
                : (ar ? "الرئيسية" : "Dashboard");
        }

    }
}
