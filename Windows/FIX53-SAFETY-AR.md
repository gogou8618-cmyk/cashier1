# FIX53 — فصل التجارب عن الأساسي

## ما الذي حدث
تجارب MAIN_TEST/BRTEST والأساسي كانت على نفس الخادم؛ فأحداث الفروع (مثل إيقاف فرع) من التجارب وصلت للأساسي.

## الإصلاحات
1. البرنامج لا يعدّل ولا يوقف فرعًا موجودًا محليًا بناءً على حدث مستلم (يُسجَّل في السجل فقط).
2. خادم تجارب منفصل: `CloudflareWorker\DEPLOY-TEST-WORKER.bat` (قاعدة وURL ومفتاح مختلفين).
3. `CloudflareWorker\WIPE-PRODUCTION-SERVER-DATA.bat` يفضّي الخادم الأساسي (يبقي OWNER_KEY).
4. `RESTORE-PRODUCTION-FROM-BACKUP.bat` يرجّع الأساسي من أحدث نسخة على سطح المكتب (يعيد تسمية الحالي ولا يحذفه).

## الترتيب
1) أغلق كل نوافذ البرنامج → RESTORE-PRODUCTION-FROM-BACKUP.bat
2) WIPE-PRODUCTION-SERVER-DATA.bat
3) DEPLOY-TEST-WORKER.bat ثم ضع رابط خادم التجارب في MAIN_TEST وBRTEST (مفتاح المالك الخاص به، وسجّل فرع BR-TEST عليه من جديد).
4) BUILD-FIX48-MEGA-TEST.bat لنسخة FIX53.
لم يُترجم الكود ولم تُجرَّب الملفات النصية على ويندوز هنا.
