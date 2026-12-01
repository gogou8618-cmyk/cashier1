Cashier Gold - FIX27 Business Update
====================================

Implemented from the requested specification:
- Sidebar reordered to: الرئيسية, الكاشير, المرتجعات, المخزن, المشتريات, التحويلات,
  شراء منتج للمحل, دفع فاتورة لتاجر, الفروع, المبيعات, التقارير,
  المستخدمون والصلاحيات, الإعدادات والمزامنة.
- Removed Products from the sidebar. Product creation/editing is now available from المخزن
  and from استلام فاتورة.
- Added cashier shift start/close workflow.
- Added closed-shift calculations: cash sales, card sales, trader payments, shop purchases.
- Cashier does not see the financial closing report; manager/owner can open it from تقارير الشفتات.
- Added شراء منتج للمحل.
- Added دفع فاتورة لتاجر with required trader name and optional company/phone.
- Changed المشتريات to استلام فاتورة; Enter adds barcode/quantity to the invoice and حفظ الفاتورة updates stock.
- Removed purchase-price input from receiving.
- Added product edit pencil in المخزن and removed the الحد الأدنى column from the stock screen.
- Added weighted barcode support: final 3 barcode digits are treated as grams when the base product code matches.
- Added soft-delete recycle button for users.
- Updated permissions to match the requested Cashier / Manager / Owner access.
- Fixed the bottom footer layout so it remains in the root bottom row when maximizing/full-screening.
- Preserved the existing gold/glass branding and logo.

Build note:
The supplied environment did not include the .NET SDK, so a full Release build could not be executed here.

## Final requested fixes
- Users & Permissions: replaced the user-delete icon with a trash-can icon (🗑).
- POS cash/card payment: after a successful sale, ask "هل أنت متأكد من طباعة هذه الفاتورة؟" with Yes/No. No keeps the completed sale without printing; Yes opens the Windows print dialog and prints a receipt containing payment method, items, quantities, prices, and total.
