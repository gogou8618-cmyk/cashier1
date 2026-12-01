using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace CashierGold.App;

public static class PlaceholderService
{
    public static readonly DependencyProperty PlaceholderProperty =
        DependencyProperty.RegisterAttached("Placeholder", typeof(string), typeof(PlaceholderService), new PropertyMetadata(string.Empty, OnPlaceholderChanged));

    public static readonly DependencyProperty EnableProperty =
        DependencyProperty.RegisterAttached("Enable", typeof(bool), typeof(PlaceholderService), new PropertyMetadata(false, OnEnableChanged));

    public static void SetPlaceholder(DependencyObject element, string value) => element.SetValue(PlaceholderProperty, value ?? string.Empty);
    public static string GetPlaceholder(DependencyObject element) => (string)element.GetValue(PlaceholderProperty);
    public static void SetEnable(DependencyObject element, bool value) => element.SetValue(EnableProperty, value);
    public static bool GetEnable(DependencyObject element) => (bool)element.GetValue(EnableProperty);

    static void OnEnableChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
    {
        if (e.NewValue is not true) return;

        if (d is TextBox tb)
        {
            tb.Loaded += Control_Loaded;
            tb.TextChanged += Control_TextChanged;
            Attach(tb, tb.Tag?.ToString());
        }
        else if (d is PasswordBox pb)
        {
            pb.Loaded += Control_Loaded;
            pb.PasswordChanged += Control_PasswordChanged;
            Attach(pb, pb.Tag?.ToString());
        }
    }

    static void OnPlaceholderChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
    {
        if (d is Control c && c.IsLoaded)
            Update(c);
    }

    static void Control_Loaded(object sender, RoutedEventArgs e)
    {
        if (sender is TextBox tb) Attach(tb, tb.Tag?.ToString());
        else if (sender is PasswordBox pb) Attach(pb, pb.Tag?.ToString());
    }

    static void Control_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (sender is TextBox tb) Update(tb);
    }

    static void Control_PasswordChanged(object sender, RoutedEventArgs e)
    {
        if (sender is PasswordBox pb) Update(pb);
    }

    static void Attach(Control control, string? placeholder)
    {
        if (control is TextBox tb && string.IsNullOrWhiteSpace(placeholder)) placeholder = FriendlyName(tb.Name);
        if (control is PasswordBox && string.IsNullOrWhiteSpace(placeholder)) placeholder = LanguageManager.IsArabic ? "أدخل كلمة المرور..." : "Enter password...";
        if (string.IsNullOrWhiteSpace(placeholder)) return;
        SetPlaceholder(control, placeholder);
        Update(control);
    }

    static void Update(Control control)
    {
        if (!control.IsLoaded) return;
        var placeholder = GetPlaceholder(control);
        if (control is TextBox tb)
        {
            var empty = string.IsNullOrEmpty(tb.Text);
            if (tb.Template.FindName("PART_Placeholder", tb) is TextBlock hint)
            {
                hint.Text = placeholder;
                hint.Language = tb.Language;
                hint.FlowDirection = LanguageManager.IsArabic ? FlowDirection.RightToLeft : FlowDirection.LeftToRight;
                hint.TextAlignment = LanguageManager.IsArabic ? TextAlignment.Right : TextAlignment.Left;
                hint.Visibility = empty && tb.IsVisible && tb.IsEnabled && !string.IsNullOrWhiteSpace(placeholder)
                    ? Visibility.Visible : Visibility.Collapsed;
            }
            return;
        }

        if (control is PasswordBox pb)
        {
            var empty = string.IsNullOrEmpty(pb.Password);
            if (pb.Template.FindName("PART_Placeholder", pb) is TextBlock hint)
            {
                hint.Text = placeholder;
                hint.Language = pb.Language;
                hint.FlowDirection = LanguageManager.IsArabic ? FlowDirection.RightToLeft : FlowDirection.LeftToRight;
                hint.TextAlignment = LanguageManager.IsArabic ? TextAlignment.Right : TextAlignment.Left;
                hint.Visibility = empty && pb.IsVisible && pb.IsEnabled && !string.IsNullOrWhiteSpace(placeholder)
                    ? Visibility.Visible : Visibility.Collapsed;
            }
        }
    }

    public static void RefreshAll(DependencyObject root)
    {
        if (root == null) return;
        if (root is TextBox tb) Attach(tb, tb.Tag?.ToString());
        else if (root is PasswordBox pb) Attach(pb, pb.Tag?.ToString());
        for (int i = 0; i < VisualTreeHelper.GetChildrenCount(root); i++)
            RefreshAll(VisualTreeHelper.GetChild(root, i));
    }

    static string FriendlyName(string name) => name switch
    {
        "Search" or "SearchBox" or "GlobalSearchBox" => LanguageManager.IsArabic ? "ابحث عن المنتجات أو العملاء أو الفواتير..." : "Search products, customers or invoices...",
        "Barcode" or "ProductCodeBox" => LanguageManager.IsArabic ? "اكتب الباركود أو اسم المنتج..." : "Enter barcode or product name...",
        "Qty" or "QtyBox" => LanguageManager.IsArabic ? "أدخل الكمية..." : "Enter quantity...",
        "Price" => LanguageManager.IsArabic ? "أدخل سعر الشراء..." : "Enter purchase price...",
        "CodeBox" or "BranchCode" => LanguageManager.IsArabic ? "أدخل الكود..." : "Enter code...",
        "NameBox" => LanguageManager.IsArabic ? "أدخل الاسم..." : "Enter name...",
        "AddressBox" => LanguageManager.IsArabic ? "أدخل العنوان..." : "Enter address...",
        "ServerUrl" => "https://...",
        _ => LanguageManager.IsArabic ? "أدخل البيانات..." : "Enter value..."
    };

    sealed class PasswordWatermarkAdorner : System.Windows.Documents.Adorner
    {
        readonly TextBlock watermark;
        public PasswordWatermarkAdorner(UIElement adornedElement, string text) : base(adornedElement)
        {
            IsHitTestVisible = false;
            var rtl = LanguageManager.IsArabic;
            watermark = new TextBlock
            {
                Text = text,
                Foreground = new SolidColorBrush(ThemeManager.IsDark ? Color.FromArgb(190, 170, 184, 199) : Color.FromArgb(190, 92, 108, 126)),
                FontFamily = new FontFamily("Segoe UI"),
                FontSize = 12,
                VerticalAlignment = VerticalAlignment.Center,
                HorizontalAlignment = HorizontalAlignment.Stretch,
                TextAlignment = rtl ? TextAlignment.Right : TextAlignment.Left,
                FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight,
                Margin = rtl ? new Thickness(12, 0, 12, 0) : new Thickness(12, 0, 12, 0),
                IsHitTestVisible = false,
                SnapsToDevicePixels = true
            };
            TextOptions.SetTextFormattingMode(watermark, TextFormattingMode.Ideal);
            TextOptions.SetTextRenderingMode(watermark, TextRenderingMode.ClearType);
            AddVisualChild(watermark);
        }
        protected override int VisualChildrenCount => 1;
        protected override Visual GetVisualChild(int index) => index == 0 ? watermark : throw new ArgumentOutOfRangeException(nameof(index));
        protected override Size MeasureOverride(Size constraint) { watermark.Measure(constraint); return constraint; }
        protected override Size ArrangeOverride(Size finalSize) { watermark.Arrange(new Rect(0, 0, finalSize.Width, finalSize.Height)); return finalSize; }
    }
}
