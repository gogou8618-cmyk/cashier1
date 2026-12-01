using System.Windows;
using System.Windows.Controls;
using CashierGold.Core;
using CashierGold.Infrastructure;

namespace CashierGold.App;

// نفس نافذة "إضافة منتج" المستخدمة في المشتريات والمخزن.
// لا تحتوي على "الحد الأدنى" حسب المطلوب.
public class ProductEditor : Window
{
    public Product Product { get; }

    readonly TextBox name = new();
    readonly TextBox barcode = new();
    readonly TextBox sku = new();
    readonly TextBox purchase = new();
    readonly TextBox sale = new();
    readonly CheckBox weighed = new();

    public ProductEditor(Product? product = null)
    {
        Product = product ?? new Product { CategoryId = 1, UnitId = 1 };
        Title = LanguageManager.T(product == null ? "إضافة منتج جديد" : "تعديل المنتج");
        Width = 500;
        Height = 640;
        WindowStartupLocation = WindowStartupLocation.CenterOwner;
        FlowDirection = LanguageManager.Direction;

        var panel = new StackPanel { Margin = new Thickness(24, 16, 24, 20) };
        Add(panel, LanguageManager.T("اسم المنتج"), name, Product.Name);
        Add(panel, LanguageManager.T("الباركود"), barcode, Product.Barcode);
        Add(panel, LanguageManager.T("SKU / كود المنتج"), sku, Product.Sku);
        Add(panel, LanguageManager.T("سعر الشراء"), purchase, product == null ? "" : Fmt.Num(Product.PurchasePrice));
        Add(panel, LanguageManager.T("سعر البيع"), sale, product == null ? "" : Fmt.Num(Product.SalePrice));
        weighed.Content = LanguageManager.T("وزن") + "  (" + (LanguageManager.IsArabic ? "يُباع بالكيلو، والكمية في الكاشير تظهر بـ كجم" : "sold by weight (kg)") + ")";
        weighed.IsChecked = Product.IsWeighed; weighed.Margin = new Thickness(0, 10, 0, 2); weighed.FontSize = 14; weighed.FontWeight = FontWeights.SemiBold;
        panel.Children.Add(weighed);
        // The second branch may register a new product, but cannot change the unified
        // sale price of an existing product. Branch managers/cashiers cannot change it either.
        bool isBranch002 = string.Equals(Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE"), "BR002", StringComparison.OrdinalIgnoreCase);
        if (product != null && (!Session.IsOwner || isBranch002))
        {
            sale.IsReadOnly = true;
            sale.ToolTip = LanguageManager.IsArabic
                ? "تعديل سعر البيع الموحّد متاح لصاحب الشركة من الفرع الرئيسي فقط."
                : "Only the company owner on the main branch can change the unified sale price.";
        }

        // زر الحفظ يجب أن يظل واضحًا في الوضع الغامق حتى لو تغيّرت موارد الثيم.
        var save = new Button
        {
            Content = LanguageManager.T("حفظ"),
            Background = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(246, 185, 46)),
            Foreground = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(8, 17, 27)),
            BorderBrush = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(255, 217, 106)),
            BorderThickness = new Thickness(1.2),
            FontWeight = FontWeights.Bold,
            FontSize = 14,
            Height = 42,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            Margin = new Thickness(0, 12, 0, 0),
            Cursor = System.Windows.Input.Cursors.Hand
        };
        save.Content = Icons.Label("check", LanguageManager.T("حفظ"), 22, null);
        save.Click += (_, _) => Save();
        panel.Children.Add(save);
        UiKit.Chrome(this, Title, product == null ? "plus" : "edit", panel);
    }

    static void Add(StackPanel panel, string label, TextBox box, string value)
    {
        panel.Children.Add(new TextBlock { Text = label, Margin = new Thickness(0, 5, 0, 3) });
        box.Text = value;
        box.Tag = label;
        PlaceholderService.SetEnable(box, true);
        box.Margin = new Thickness(0, 0, 0, 4);
        panel.Children.Add(box);
    }

    void Save()
    {
        if (string.IsNullOrWhiteSpace(name.Text) || string.IsNullOrWhiteSpace(barcode.Text))
        {
            LanguageManager.Box("اسم المنتج والباركود مطلوبان.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        if (!decimal.TryParse(purchase.Text, out var purchasePrice) || purchasePrice < 0 ||
            !decimal.TryParse(sale.Text, out var salePrice) || salePrice < 0)
        {
            LanguageManager.Box("أدخل سعر الشراء وسعر البيع بشكل صحيح.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        Product.Name = name.Text.Trim();
        Product.Barcode = barcode.Text.Trim();
        Product.Sku = sku.Text.Trim();
        Product.PurchasePrice = purchasePrice;
        bool isBranch002 = string.Equals(Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE"), "BR002", StringComparison.OrdinalIgnoreCase);
        if (Product.Id == 0 || (Session.IsOwner && !isBranch002))
            Product.SalePrice = salePrice;
        Product.IsWeighed = weighed.IsChecked == true;
        Product.IsActive = true;
        DialogResult = true;
        Close();
    }
}
