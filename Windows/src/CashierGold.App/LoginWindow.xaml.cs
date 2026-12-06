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

    void Login()
    {
        ErrorText.Text = "";
        try
        {
            using var db = new AppDbContext();
            var name = UserName.Text.Trim();
            var password = Password.Password;
            var user = db.Users.FirstOrDefault(x => x.UserName == name && x.IsActive);

            if (user == null)
            {
                ErrorText.Text = LanguageManager.IsArabic ? "اسم المستخدم أو كلمة المرور غير صحيحة." : "Invalid username or password.";
                return;
            }

            if (!PasswordSecurity.Verify(password, user.PasswordHash))
            {
                ErrorText.Text = LanguageManager.IsArabic ? "اسم المستخدم أو كلمة المرور غير صحيحة." : "Invalid username or password.";
                return;
            }

            if (!user.PasswordHash.StartsWith("PBKDF2$", StringComparison.OrdinalIgnoreCase))
            {
                user.PasswordHash = PasswordSecurity.HashPassword(password);
                db.SaveChanges();
            }

            Session.CurrentUser = user;
            DialogResult = true;
        }
        catch (Exception ex)
        {
            ErrorText.Text = (LanguageManager.IsArabic ? "تعذر تسجيل الدخول: " : "Unable to sign in: ") + ex.Message;
        }
    }
}
