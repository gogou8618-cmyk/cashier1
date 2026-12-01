# Cashier Gold — FIX30 Sync Foundation

تم تجهيز أساس ربط الفروع ليعمل كالتالي:

- كل فرع يحتفظ بقاعدة SQLite محلية ويستمر Offline.
- كل عملية مزامنة تخرج في `SyncQueue` وتُرسل عند توفر الإنترنت.
- كل حدث يحمل CompanyCode + BranchCode + DeviceId.
- خادم المزامنة يخزن الأحداث ويعيدها للفروع الأخرى.
- تمت إضافة حماية بمفتاح `X-CashierGold-Key`.
- الخادم يدعم SQLite للتجربة، ويمكن تشغيله على SQL Server في الإنتاج عن طريق `Database:Provider=sqlserver` وConnection String.

## تشغيل الخادم لأول مرة

1. افتح `SyncServer/appsettings.json`.
2. غيّر:
   - `Company:Code`
   - `Company:Name`
   - `Security:SyncKey`
3. لا تستخدم القيمة الافتراضية لمفتاح المزامنة في الإنتاج.
4. شغّل `CashierGold.SyncServer` على VPS/Cloud Server.
5. اجعل الوصول للـ API عبر HTTPS.
6. في كل نسخة Cashier Gold افتح **الإعدادات والمزامنة** وأدخل:
   - رابط الخادم
   - كود الشركة
   - مفتاح المزامنة
   - كود الفرع
7. استخدم **اختبار الاتصال** ثم **مزامنة الآن**.

## إضافة فرع ثانٍ

من **الفروع** أنشئ:

- Code: `BR-002`
- Name: اسم الفرع
- Address: العنوان

يتم إنشاء مخزن للفرع تلقائياً، وتُضاف عملية Branch Upsert إلى SyncQueue حتى تصل إلى السيرفر والفروع الأخرى.

## SQL Server للإنتاج

ضع مثلاً:

```json
"Database": {
  "Provider": "sqlserver",
  "ConnectionStrings": {
    "Default": "Server=YOUR_SERVER;Database=CashierGoldSync;User Id=...;Password=...;TrustServerCertificate=True"
  }
}
```

ويجب تأمين السيرفر وHTTPS والنسخ الاحتياطي قبل الاستخدام الفعلي.
