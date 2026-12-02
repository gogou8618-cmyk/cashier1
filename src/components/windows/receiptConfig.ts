export interface WindowsReceiptSettings {
  storeName: string;
  storeAddress: string;
  storePhone: string;
  receiptTitle: string;
  receiptSubtitle: string;
  headerNote: string;
  footerNote: string;
  currency: string;
  paperWidthMm: number;
  fontSize: number;
  headerFontSize: number;
  logoDataUrl: string;
  showLogo: boolean;
  showStoreInfo: boolean;
  showInvoiceNumber: boolean;
  showDateTime: boolean;
  showUser: boolean;
  showCustomer: boolean;
  showPaymentMethod: boolean;
  showPaidAmount: boolean;
  showChange: boolean;
  showBarcode: boolean;
  showItemNumber: boolean;
  showQuantity: boolean;
  showUnitPrice: boolean;
  showLineTotal: boolean;
  showSubtotal: boolean;
  showDiscount: boolean;
  showTax: boolean;
  showTotal: boolean;
  invoiceNumberLabel: string;
  dateTimeLabel: string;
  userLabel: string;
  customerLabel: string;
  paymentLabel: string;
  itemLabel: string;
  quantityLabel: string;
  unitPriceLabel: string;
  lineTotalLabel: string;
  subtotalLabel: string;
  discountLabel: string;
  taxLabel: string;
  totalLabel: string;
  paidLabel: string;
  changeLabel: string;
  printerName: string;
  directPrintReceipt: boolean;
  autoOpenCashDrawer: boolean;
  drawerBridgeUrl: string;
}

export const DEFAULT_RECEIPT_SETTINGS: WindowsReceiptSettings = {
  storeName: 'Cashier Gold',
  storeAddress: '',
  storePhone: '',
  receiptTitle: 'فاتورة مبيعات',
  receiptSubtitle: 'Sales Receipt',
  headerNote: '',
  footerNote: 'شكراً لزيارتكم',
  currency: 'ج.م',
  paperWidthMm: 80,
  fontSize: 12,
  headerFontSize: 16,
  logoDataUrl: '',
  showLogo: true,
  showStoreInfo: true,
  showInvoiceNumber: true,
  showDateTime: true,
  showUser: true,
  showCustomer: false,
  showPaymentMethod: true,
  showPaidAmount: true,
  showChange: true,
  showBarcode: false,
  showItemNumber: true,
  showQuantity: true,
  showUnitPrice: true,
  showLineTotal: true,
  showSubtotal: true,
  showDiscount: true,
  showTax: false,
  showTotal: true,
  invoiceNumberLabel: 'رقم الفاتورة',
  dateTimeLabel: 'التاريخ والوقت',
  userLabel: 'الكاشير',
  customerLabel: 'العميل',
  paymentLabel: 'طريقة الدفع',
  itemLabel: 'الصنف',
  quantityLabel: 'الكمية',
  unitPriceLabel: 'السعر',
  lineTotalLabel: 'الإجمالي',
  subtotalLabel: 'إجمالي الأصناف',
  discountLabel: 'الخصم',
  taxLabel: 'الضريبة',
  totalLabel: 'الإجمالي النهائي',
  paidLabel: 'المدفوع',
  changeLabel: 'الباقي',
  printerName: '',
  directPrintReceipt: true,
  autoOpenCashDrawer: true,
  drawerBridgeUrl: '',
};

const STORAGE_KEY = 'cg_win_receipt_settings_v1';

export function loadReceiptSettings(): WindowsReceiptSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_RECEIPT_SETTINGS };
    return { ...DEFAULT_RECEIPT_SETTINGS, ...(JSON.parse(raw) as Partial<WindowsReceiptSettings>) };
  } catch {
    return { ...DEFAULT_RECEIPT_SETTINGS };
  }
}

export function saveReceiptSettings(next: WindowsReceiptSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}
