using System.Windows;
using System.Windows.Input;
using System.Windows.Controls;
using CashierGold.Infrastructure;
using CashierGold.Core;

namespace CashierGold.App;

public partial class LoginWindow : Window
{
    public LoginWindow()
    {
        InitializeComponent();
        FitToScreen();
        LanguageManager.Load();
        ThemeManager.Apply(AppSettingsStore.Load().DarkTheme);
        LoginLanguageBox.SelectedIndex = LanguageManager.IsArabic ? 0 : 1;
        ApplyLanguage();
        UpdateThemeButton();
        UserName.Focus();
    }

    void FitToScreen()
    {
        try
        {
            var work = SystemParameters.WorkArea;
            if (work.Width <= 0 || work.Height <= 0) return;
            MinWidth = Math.Min(420, Math.Max(340, work.Width - 16));
            MinHeight = Math.Min(420, Math.Max(340, work.Height - 16));
            MaxWidth = work.Width;
            MaxHeight = work.Height;
            Width = Math.Max(MinWidth, Math.Min(Width, work.Width - 20));
            Height = Math.Max(MinHeight, Math.Min(Height, work.Height - 20));
        }
        catch { }
    }

    void LoginWindow_SizeChanged(object sender, SizeChangedEventArgs e)
    {
        double w = ActualWidth > 0 ? ActualWidth : Width;
        double h = ActualHeight > 0 ? ActualHeight : Height;
        bool narrow = w < 760;
        bool shortWin = h < 620;
        BrandColumn.Width = narrow ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        BrandCardBorder.Visibility = narrow ? Visibility.Collapsed : Visibility.Visible;
        LoginFormBorder.Margin = narrow ? new Thickness(0) : new Thickness(10, 0, 0, 0);
        LoginFormBorder.Padding = shortWin ? new Thickness(18) : new Thickness(24);
        BrandLogoBox.Width = shortWin ? 116 : 156;
        BrandLogoBox.Height = shortWin ? 116 : 156;
        LoginFooterTagline.Visibility = w < 760 ? Visibility.Collapsed : Visibility.Visible;
    }

    void Password_KeyDown(object s, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) Login();
    }

    void Login_Click(object s, RoutedEventArgs e) => Login();

    void Theme_Click(object s, RoutedEventArgs e)
    {
        ThemeManager.Apply(!ThemeManager.IsDark);
        var settings = AppSettingsStore.Load();
        settings.DarkTheme = ThemeManager.IsDark;
        AppSettingsStore.Save(settings);
        UpdateThemeButton();
    }

    void UpdateThemeButton()
    {
        LoginThemeButton.Content = new System.Windows.Controls.Image { Source = Icons.Get(ThemeManager.IsDark ? "sun" : "moon"), Width = 24, Height = 24 };
        LoginThemeButton.ToolTip = LanguageManager.T(ThemeManager.IsDark ? "الوضع الفاتح" : "الوضع الداكن");
    }

    void Close_Click(object s, RoutedEventArgs e) => Close();

    private void TitleBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ClickCount == 2) return;
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    void LoginLanguage_SelectionChanged(object s, System.Windows.Controls.SelectionChangedEventArgs e)
    {
        if (!IsInitialized || LoginLanguageBox.SelectedItem is not ComboBoxItem item || item.Tag is not string lang) return;
        LanguageManager.Set(lang);
        ApplyLanguage();
    }

    void ApplyLanguage()
    {
        var ar = LanguageManager.IsArabic;
        FlowDirection = LanguageManager.Direction;
        Title = ar ? "Cashier Gold - تسجيل الدخول" : "Cashier Gold - Login";
        LoginSubtitle.Text = ar ? "نظام إدارة المبيعات والمخازن" : "Sales & Inventory Management System";
        LoginTitle.Text = ar ? "تسجيل الدخول" : "Sign in";
        LoginHint.Text = ar ? "ادخل بيانات حسابك للمتابعة" : "Enter your account details to continue";
        WelcomeText.Text = ar ? "مرحباً بك" : "Welcome";
        SecureText.Text = ar ? "دخول آمن للنظام" : "Secure system access";
        LoginThemeTextButton.Content = ThemeManager.IsDark ? (ar ? "الوضع الفاتح" : "Light mode") : (ar ? "الوضع الداكن" : "Dark mode");
        UserNameLabel.Text = ar ? "اسم المستخدم" : "Username";
        PasswordLabel.Text = ar ? "كلمة المرور" : "Password";
        LoginButtonText.Text = ar ? "دخول إلى النظام" : "Sign in";
        if (LoginLanguageBox.Items.Count >= 2)
        {
            ((ComboBoxItem)LoginLanguageBox.Items[0]).Content = ar ? "العربية" : "Arabic";
            ((ComboBoxItem)LoginLanguageBox.Items[1]).Content = "English";
        }
        UserName.Tag = ar ? "أدخل اسم المستخدم" : "Enter username";
        Password.Tag = ar ? "أدخل كلمة المرور" : "Enter password";
        LanguageManager.ApplyToTree(this);
        FlowDirection = LanguageManager.Direction;
        PlaceholderService.RefreshAll(this);
        UpdateThemeButton();
    }

    bool _loggingIn;

    async void Login()
    {
        if (_loggingIn) return;
        ErrorText.Text = "";
        try
        {
            var name = UserName.Text.Trim();
            var password = Password.Password;
            if (string.IsNullOrWhiteSpace(name) || string.IsNullOrEmpty(password))
            {
                ErrorText.Text = LanguageManager.IsArabic ? "اسم المستخدم وكلمة المرور مطلوبان." : "Username and password are required.";
                return;
            }

            _loggingIn = true;
            LoginButton.IsEnabled = false;

            using var db = new AppDbContext();
            var localMatch = db.Users
                .ToList()
                .FirstOrDefault(x => string.Equals((x.UserName ?? "").Trim(), name, StringComparison.OrdinalIgnoreCase));

            var settings = AppSettingsStore.Load();
            var serverConfigured = !string.IsNullOrWhiteSpace(settings.ServerUrl) && !name.Equals("gold", StringComparison.OrdinalIgnoreCase);

            if (localMatch != null && localMatch.IsActive && PasswordSecurity.Verify(password, localMatch.PasswordHash))
            {
                if (!localMatch.PasswordHash.StartsWith("PBKDF2$", StringComparison.OrdinalIgnoreCase))
                {
                    localMatch.PasswordHash = PasswordSecurity.HashPassword(password);
                    db.SaveChanges();
                }

                // الحساب موجود محليًا وكلمة المرور صح، لكن ده وحده كان كافي يسمح بالدخول حتى لو
                // الحساب اتعطّل أو اتغيّرت صلاحيته من لوحة الإدارة بعدين — طول ما كلمة المرور
                // المحفوظة محليًا لسه هي نفسها، الجهاز كان أبدًا ما يرجع يسأل السيرفر تاني. ده
                // معناه تعطيل مستخدم مركزيًا كان ممكن ما ينفّذش فورًا على جهاز متصل بالإنترنت.
                // لو السيرفر متاح، نتأكد منه كمان قبل ما نكمّل الدخول؛ لو مش متاح (أوفلاين)
                // نكمّل بالنسخة المحلية زي ما كان معمول، عشان الشغل يفضل شغال من غير إنترنت.
                if (serverConfigured)
                {
                    var recheck = await CentralClient.TryRemoteLoginAsync(name, password, settings);
                    if (recheck.Reachable)
                    {
                        if (!recheck.Ok)
                        {
                            // السيرفر اتصل بنجاح ورفض الحساب صراحة (معطّل، أو كلمة مرور اتغيّرت
                            // هناك ولسه ما توصلش للجهاز ده). نعكس التعطيل محليًا كمان بدل ما
                            // نسيب الحساب شغّال محليًا وهو ملغي مركزيًا.
                            localMatch.IsActive = false;
                            db.SaveChanges();
                            ErrorText.Text = LanguageManager.IsArabic ? "اسم المستخدم أو كلمة المرور غير صحيحة." : "Invalid username or password.";
                            return;
                        }
                        ApplyRemoteUserToLocal(db, localMatch, name, password, recheck, settings);
                    }
                }

                Session.CurrentUser = localMatch;
                DialogResult = true;
                return;
            }

            if (serverConfigured)
            {
                var remote = await CentralClient.TryRemoteLoginAsync(name, password, settings);
                if (remote.Ok)
                {
                    localMatch = ApplyRemoteUserToLocal(db, localMatch, name, password, remote, settings);
                    Session.CurrentUser = localMatch;
                    DialogResult = true;
                    return;
                }
            }

            ErrorText.Text = LanguageManager.IsArabic ? "اسم المستخدم أو كلمة المرور غير صحيحة." : "Invalid username or password.";
        }
        catch (Exception ex)
        {
            ErrorText.Text = (LanguageManager.IsArabic ? "تعذر تسجيل الدخول: " : "Unable to sign in: ") + ex.Message;
        }
        finally
        {
            _loggingIn = false;
            LoginButton.IsEnabled = true;
        }
    }

    // يطبّق أحدث حالة معروفة من السيرفر (الصلاحية، الاسم الظاهر، الفرع) على نسخة المستخدم
    // المحلية — سواء كان login جديد بالكامل أو مجرد تأكيد لحساب نجح محليًا بالفعل. مُستخرجة في
    // دالة واحدة عشان تتستخدم في الحالتين من غير ما يتكرر نفس منطق تعيين الفرع والتحذير.
    static AppUser ApplyRemoteUserToLocal(AppDbContext db, AppUser? localMatch, string name, string password, CentralClient.RemoteLoginResult remote, SyncSettings settings)
    {
        // Map every real server role explicitly, and fail CLOSED to the least-privileged
        // local role (Cashier) for anything unrecognized (null, a typo, a future role the
        // desktop client doesn't know about yet) — never fail open to Owner, which would
        // silently grant full local access on an unexpected/garbled server response.
        var normalizedRole = (remote.Role ?? "").Trim().ToLowerInvariant() switch
        {
            "admin" => "Admin",
            "owner" => "Owner",
            "manager" => "Manager",
            "cashier" => "Cashier",
            _ => "Cashier"
        };

        var branches = db.Branches.ToList();
        var matchedAssignedBranch = !string.IsNullOrWhiteSpace(remote.BranchCode)
            ? branches.FirstOrDefault(b => string.Equals(b.Code, remote.BranchCode, StringComparison.OrdinalIgnoreCase))
            : null;
        // The server told us which branch this user is assigned to, but no local
        // branch with that code exists yet (eg. this branch hasn't synced down to
        // this device). Falling back silently to the device's own configured branch,
        // or to whichever branch happens to be first, used to attach the user to the
        // wrong branch with no indication to anyone that it happened — every sale,
        // shift and report they create afterward would silently land on the wrong
        // branch. Warn visibly instead, so the mismatch gets noticed and fixed
        // (branch sync, or correcting the server-side assignment) rather than
        // silently corrupting which branch this user's data belongs to.
        var assignedBranchMissingLocally = !string.IsNullOrWhiteSpace(remote.BranchCode) && matchedAssignedBranch == null;
        var branch = matchedAssignedBranch
            ?? branches.FirstOrDefault(b => string.Equals(b.Code, settings.BranchCode, StringComparison.OrdinalIgnoreCase))
            ?? branches.FirstOrDefault();
        if (assignedBranchMissingLocally)
        {
            var fallbackCode = branch?.Code ?? "-";
            SyncLog.Add(settings.BranchCode, "info", "Login", 0, "ok",
                $"تحذير: فرع المستخدم '{name}' المحدد من الخادم ('{remote.BranchCode}') غير موجود محليًا على هذا الجهاز بعد؛ تم ربطه مؤقتًا بالفرع '{fallbackCode}' حتى تتم مزامنة الفروع.");
            MessageBox.Show(
                LanguageManager.IsArabic
                    ? $"تنبيه: فرع هذا المستخدم ('{remote.BranchCode}') غير موجود على هذا الجهاز بعد. تم تسجيل الدخول مؤقتًا على فرع '{fallbackCode}' بدلًا منه. يُرجى مزامنة الفروع أو مراجعة فرع المستخدم من إعدادات صاحب الشركة."
                    : $"Warning: this user's assigned branch ('{remote.BranchCode}') does not exist on this device yet. You have been signed in to branch '{fallbackCode}' instead, for now. Please sync branches or review this user's branch assignment from the owner settings.",
                "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
        }

        var newHash = PasswordSecurity.HashPassword(password);
        if (localMatch != null)
        {
            localMatch.PasswordHash = newHash;
            localMatch.Role = normalizedRole;
            localMatch.DisplayName = string.IsNullOrWhiteSpace(remote.DisplayName) ? localMatch.UserName : remote.DisplayName!;
            localMatch.BranchId = branch?.Id ?? localMatch.BranchId ?? 1;
            localMatch.IsActive = true;
        }
        else
        {
            localMatch = new AppUser
            {
                UserName = name,
                PasswordHash = newHash,
                DisplayName = string.IsNullOrWhiteSpace(remote.DisplayName) ? name : remote.DisplayName!,
                Role = normalizedRole,
                BranchId = branch?.Id ?? 1,
                IsActive = true
            };
            db.Users.Add(localMatch);
        }
        db.SaveChanges();
        return localMatch;
    }
}
