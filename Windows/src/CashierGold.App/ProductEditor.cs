using System.Windows;
using System.Windows.Controls;
using CashierGold.Core;
using CashierGold.Infrastructure;

namespace CashierGold.App;

// نافذة "إضافة / تعديل منتج" بنفس تصميم الشاشة الزجاجية الداكنة في المعاينة.
public class ProductEditor : Window
{
    public Product Product { get; }

    readonly TextBox barcode = new();
    readonly TextBox sku = new();
    readonly TextBox name = new();
    readonly TextBox purchase = new();
    readonly TextBox sale = new();
    readonly TextBox minStock = new();
    readonly CheckBox weighed = new();

    public ProductEditor(Product? product = null)
    {
        Product = product ?? new Product { CategoryId = 1, UnitId = 1, MinStock = 3m };
        bool ar = LanguageManager.IsArabic;
        Title = LanguageManager.T(product == null ? "إضافة منتج جديد" : "تعديل المنتج");
        Width = 520;
        MinWidth = 480;
        SizeToContent = SizeToContent.Height;
        Owner = UiKit.ActiveWindow() is { IsVisible: true } ow ? ow : null;
        WindowStartupLocation = Owner != null ? WindowStartupLocation.CenterOwner : WindowStartupLocation.CenterScreen;
        FlowDirection = LanguageManager.Direction;

        var panel = new StackPanel { Margin = new Thickness(26, 18, 26, 22), FlowDirection = LanguageManager.Direction };
        AddField(panel, ar ? "الباركود" : "Barcode", barcode, Product.Barcode);
        AddField(panel, "SKU", sku, Product.Sku, ltr: true);
        AddField(panel, ar ? "اسم المنتج" : "Product name", name, Product.Name);

        var row = new Grid { Margin = new Thickness(0, 6, 0, 2) };
        row.ColumnDefinitions.Add(new ColumnDefinition());
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) });
        row.ColumnDefinitions.Add(new ColumnDefinition());
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) });
        row.ColumnDefinitions.Add(new ColumnDefinition());

        var purchaseVal = product == null ? "0" : Fmt.Num(Product.PurchasePrice);
        var saleVal = product == null ? "0" : Fmt.Num(Product.SalePrice);
        var minVal = Product.MinStock > 0 ? Fmt.Num(Product.MinStock) : "3";

        var col0 = BuildCompactColumn(ar ? "سعر الشراء" : "Purchase price", purchase, purchaseVal);
        var col1 = BuildCompactColumn(ar ? "سعر البيع" : "Sale price", sale, saleVal);
        var col2 = BuildCompactColumn(ar ? "حد التنبيه" : "Alert limit", minStock, minVal);
        Grid.SetColumn(col0, 0);
        Grid.SetColumn(col1, 2);
        Grid.SetColumn(col2, 4);
        row.Children.Add(col0);
        row.Children.Add(col1);
        row.Children.Add(col2);
        panel.Children.Add(row);

        weighed.Content = ar ? "يباع بالوزن (كجم)" : "Sold by weight (kg)";
        weighed.IsChecked = Product.IsWeighed;
        weighed.Margin = new Thickness(4, 12, 4, 4);
        weighed.FontSize = 13.5;
        weighed.FontWeight = FontWeights.SemiBold;
        panel.Children.Add(weighed);

        // The second branch may register a new product, but cannot change the unified
        // sale price of an existing product. Branch managers/cashiers cannot change it either.
        bool isBranch002 = string.Equals(Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE"), "BR002", StringComparison.OrdinalIgnoreCase);
        if (product != null && (!Session.IsOwner || isBranch002))
        {
            sale.IsReadOnly = true;
            sale.ToolTip = ar
                ? "تعديل سعر البيع الموحّد متاح لصاحب الشركة من الفرع الرئيسي فقط."
                : "Only the company owner on the main branch can change the unified sale price.";
        }

        var btns = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 18, 0, 0),
            FlowDirection = LanguageManager.Direction
        };
        var save = UiKit.DialogButton(ar ? "حفظ" : "Save", true);
        save.Margin = new Thickness(0);
        save.Click += (_, _) => Save();

        var cancel = UiKit.DialogButton(ar ? "إلغاء" : "Cancel", false);
        cancel.IsCancel = true;
        cancel.Margin = ar ? new Thickness(0, 0, 10, 0) : new Thickness(10, 0, 0, 0);
        cancel.Click += (_, _) => { DialogResult = false; Close(); };

        btns.Children.Add(save);
        btns.Children.Add(cancel);
        panel.Children.Add(btns);

        UiKit.Chrome(this, Title, product == null ? "plus" : "edit", panel, darkGlass: true);
        Loaded += (_, _) => { (product == null ? barcode : name).Focus(); };
    }

    static void AddField(StackPanel panel, string label, TextBox box, string value, bool ltr = false)
    {
        var lbl = new TextBlock { Text = label, FontSize = 13, FontWeight = FontWeights.SemiBold, Margin = new Thickness(4, 6, 4, 3) };
        lbl.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        panel.Children.Add(lbl);
        box.Text = value;
        box.Tag = label;
        if (ltr) box.FlowDirection = FlowDirection.LeftToRight;
        PlaceholderService.SetEnable(box, true);
        box.Margin = new Thickness(0, 0, 0, 4);
        panel.Children.Add(box);
    }

    static StackPanel BuildCompactColumn(string label, TextBox box, string value)
    {
        var col = new StackPanel();
        var lbl = new TextBlock { Text = label, FontSize = 13, FontWeight = FontWeights.SemiBold, Margin = new Thickness(4, 0, 4, 3) };
        lbl.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        col.Children.Add(lbl);
        box.Text = value;
        box.Tag = label;
        box.HorizontalContentAlignment = HorizontalAlignment.Center;
        PlaceholderService.SetEnable(box, true);
        box.Margin = new Thickness(0);
        col.Children.Add(box);
        return col;
    }

    void Save()
    {
        if (string.IsNullOrWhiteSpace(name.Text) || string.IsNullOrWhiteSpace(barcode.Text))
        {
            LanguageManager.Box(LanguageManager.T("اسم المنتج والباركود مطلوبان."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        if (!decimal.TryParse(purchase.Text, out var purchasePrice) || purchasePrice < 0 ||
            !decimal.TryParse(sale.Text, out var salePrice) || salePrice < 0)
        {
            LanguageManager.Box(LanguageManager.T("أدخل سعر الشراء وسعر البيع بشكل صحيح."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        if (!decimal.TryParse(minStock.Text, out var alertLimit) || alertLimit < 0)
        {
            LanguageManager.Box(LanguageManager.IsArabic ? "أدخل حد التنبيه بشكل صحيح." : "Enter a valid alert limit.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        Product.Name = name.Text.Trim();
        Product.Barcode = barcode.Text.Trim();
        Product.Sku = sku.Text.Trim();
        Product.PurchasePrice = purchasePrice;
        bool isBranch002 = string.Equals(Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE"), "BR002", StringComparison.OrdinalIgnoreCase);
        if (Product.Id == 0 || (Session.IsOwner && !isBranch002))
            Product.SalePrice = salePrice;
        Product.MinStock = alertLimit;
        Product.IsWeighed = weighed.IsChecked == true;
        Product.IsActive = true;
        DialogResult = true;
        Close();
    }
}
