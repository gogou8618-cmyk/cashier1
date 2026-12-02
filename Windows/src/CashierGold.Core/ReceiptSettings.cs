namespace CashierGold.Core;

public sealed class ReceiptSettings
{
    // بيانات المحل والنصوص الرئيسية
    public string StoreName { get; set; } = "Cashier Gold";
    public string StoreAddress { get; set; } = "";
    public string StorePhone { get; set; } = "";
    public string ReceiptTitle { get; set; } = "فاتورة مبيعات";
    public string ReceiptSubtitle { get; set; } = "";
    public string HeaderNote { get; set; } = "";
    public string FooterNote { get; set; } = "شكراً لزيارتكم";
    public string Currency { get; set; } = "ج.م";

    // التحكم في ظهور أجزاء الفاتورة
    public bool ShowLogo { get; set; } = true;
    public bool ShowStoreInfo { get; set; } = true;
    public bool ShowInvoiceNumber { get; set; } = true;
    public bool ShowDateTime { get; set; } = true;
    public bool ShowUser { get; set; } = true;
    public bool ShowCustomer { get; set; } = false;
    public bool ShowPaymentMethod { get; set; } = true;
    public bool ShowPaidAmount { get; set; } = true;
    public bool ShowChange { get; set; } = true;
    public bool ShowBarcode { get; set; } = true;
    public bool ShowItemNumber { get; set; } = true;
    public bool ShowQuantity { get; set; } = true;
    public bool ShowUnitPrice { get; set; } = true;
    public bool ShowLineTotal { get; set; } = true;
    public bool ShowSubtotal { get; set; } = false;
    public bool ShowDiscount { get; set; } = false;
    public bool ShowTax { get; set; } = false;
    public bool ShowTotal { get; set; } = true;

    // أسماء الحقول المطبوعة - يمكن تغييرها من الإعدادات
    public string InvoiceNumberLabel { get; set; } = "رقم الفاتورة";
    public string DateTimeLabel { get; set; } = "التاريخ والوقت";
    public string UserLabel { get; set; } = "المستخدم";
    public string CustomerLabel { get; set; } = "العميل";
    public string PaymentLabel { get; set; } = "طريقة الدفع";
    public string ItemLabel { get; set; } = "الصنف";
    public string QuantityLabel { get; set; } = "الكمية";
    public string UnitPriceLabel { get; set; } = "سعر الوحدة";
    public string LineTotalLabel { get; set; } = "الإجمالي";
    public string SubtotalLabel { get; set; } = "إجمالي الأصناف";
    public string DiscountLabel { get; set; } = "الخصم";
    public string TaxLabel { get; set; } = "الضريبة";
    public string TotalLabel { get; set; } = "الإجمالي النهائي";
    public string PaidLabel { get; set; } = "المبلغ المدفوع";
    public string ChangeLabel { get; set; } = "الباقي";

    // شكل الطباعة
    public double PaperWidthMm { get; set; } = 80;
    public double FontSize { get; set; } = 11;
    public double HeaderFontSize { get; set; } = 18;

    // إعدادات طابعة الإيصالات ودرج الكاشير
    public string PrinterName { get; set; } = "";
    public bool DirectPrintReceipt { get; set; } = true;
    public bool AutoOpenCashDrawer { get; set; } = true;
}
