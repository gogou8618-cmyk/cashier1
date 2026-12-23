# نقل مفتاح توقيع أندرويد من GitHub Actions Cache إلى GitHub Secrets

## الخطر الحالي (بند 14، مراجعة خارجية رابعة موحَّدة)

ملف `.github/workflows/build-apk.yml` يفضّل فعليًا توقيع الـAPK بمفتاح محفوظ في GitHub Secrets
(`ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` /
`ANDROID_KEY_PASSWORD`) - لكن طالما هذه الأسرار غير مُعدَّة فعليًا في إعدادات المستودع، كل بناء
يرجع تلقائيًا لاستخدام نسخة من المفتاح محفوظة في **GitHub Actions Cache** بدلًا من Secrets.
الـCache أقل حماية من Secrets (مش مشفّر بنفس المستوى، وأي Workflow تاني بنفس المستودع نظريًا ممكن
يقرأه). الـworkflow بيطبع تحذيرًا واضحًا (`::warning::`) في كل مرة يحصل فيها هذا، لكن التحذير وحده
لا يحل المشكلة - لازم تُنقل المفاتيح فعليًا لـSecrets.

**هذا الملف تعليمات تُنفَّذ على جهازك الشخصي فقط، ولا يُطلب منك إرسال كلمة مرور المفتاح أو الملف
نفسه في أي محادثة مع أي مساعد ذكاء اصطناعي أو أي طرف آخر.** الهدف: نقل نفس المفتاح الموجود فعلًا
(بدون توليد مفتاح جديد إطلاقًا، لأن ده هيكسر تحديثات المستخدمين الحاليين) إلى GitHub Secrets.

## خطوات النقل (على جهازك، بصلاحية مالك/مدير المستودع على GitHub)

1. **حدد أين الملف الحقيقي للمفتاح (`release.keystore`) موجود فعليًا الآن.** غالبًا هو نفس الملف
   اللي استُخدم في أول Build ناجح قبل إعداد أي Secrets - إما محفوظ يدويًا عندك في مكان آمن، أو لسه
   موجود فقط داخل الـCache الخاص بـGitHub Actions لهذا المستودع.

   - لو عندك الملف محفوظ عندك فعلًا (نسخة احتياطية سابقة): انتقل للخطوة 2 مباشرة.
   - لو الملف موجود بس جوّا الـCache ومفيش نسخة عندك: أضف خطوة مؤقتة لملف الـworkflow ترفع
     محتويات `~/.cashiergold-signing/release.keystore` و`~/.cashiergold-signing/keystore.env`
     كـ(`actions/upload-artifact`) في تشغيلة واحدة تجريبية، نزّل الـartifact الناتج من واجهة
     GitHub Actions إلى جهازك، ثم **احذف هذه الخطوة المؤقتة من الـworkflow فورًا** بعد التنزيل (لا
     تتركها، ولا ترفع الملف لأي مكان عام).

2. **تأكد من بصمة الشهادة (SHA-256 fingerprint) قبل أي نقل**، عشان تقدر تقارنها بعد كده وتتأكد
   إن المستخدمين الحاليين هيقدروا يستلموا تحديثات عادي (نفس المفتاح بالظبط):

   ```bash
   keytool -list -v -keystore release.keystore -alias <الاسم المستعار الموجود في keystore.env>
   ```

   احفظ سطر `SHA256:` اللي هيظهر - هتقارنه تاني بعد كده.

3. **حوّل ملف الـkeystore لـbase64** (سطر واحد، بدون فواصل أسطر، عشان يتخزن كـSecret نصي):

   ```bash
   base64 -w0 release.keystore > release.keystore.b64.txt
   ```

4. **أضف 4 Secrets في إعدادات المستودع على GitHub** (Settings → Secrets and variables → Actions →
   New repository secret)، بنفس الأسماء اللي الـworkflow بيتوقعها بالظبط:

   | اسم الـSecret                | القيمة |
   |---|---|
   | `ANDROID_KEYSTORE_BASE64`     | محتوى `release.keystore.b64.txt` كامل |
   | `ANDROID_KEYSTORE_PASSWORD`   | نفس كلمة مرور الـkeystore الموجودة في `keystore.env` |
   | `ANDROID_KEY_ALIAS`           | نفس الاسم المستعار (alias) الموجود في `keystore.env` |
   | `ANDROID_KEY_PASSWORD`        | نفس كلمة مرور المفتاح (قد تكون نفس كلمة مرور الـkeystore) |

   ممكن تعمل ده بسرعة عن طريق GitHub CLI بدل الواجهة لو حابب (لازم تكون مسجّل دخول بصلاحية كافية):

   ```bash
   gh secret set ANDROID_KEYSTORE_BASE64 < release.keystore.b64.txt
   gh secret set ANDROID_KEYSTORE_PASSWORD --body "<كلمة مرور الـkeystore>"
   gh secret set ANDROID_KEY_ALIAS --body "<الاسم المستعار>"
   gh secret set ANDROID_KEY_PASSWORD --body "<كلمة مرور المفتاح>"
   ```

5. **احذف أي نسخة محلية من الملف ومن `release.keystore.b64.txt`** من جهازك بعد التأكد من نجاح
   الخطوة 4 (لا تتركهم على سطح المكتب أو في مجلد مؤقت).

6. **شغّل الـworkflow (Build APK) مرة تجريبية** وتأكد من السطر التالي **غير موجود** في اللوج
   (لو مش موجود يبقى بقى بيستخدم Secrets مش الـCache):

   ```
   ::warning::Signing with the release keystore cached under ~/.cashiergold-signing ...
   ```

7. **قارن بصمة الشهادة** (SHA-256 fingerprint) للـAPK الناتج من هذا البناء الجديد مع البصمة اللي
   سجّلتها في الخطوة 2:

   ```bash
   keytool -printcert -jarfile app-release.apk
   ```

   لازم تكون **نفس البصمة بالظبط**. لو مختلفة، **لا توزّع** هذا الـAPK - ده معناه حصل خطأ ما
   (مفتاح مختلف اتولّد بالغلط)، والمستخدمين الحاليين لن يقدروا يستلموا هذا الإصدار كتحديث عادي.

## بعد النقل

- الـCache المحلي تحت `~/.cashiergold-signing` هيفضل موجود كـfallback فقط لو الـSecrets اتشالت أو
  اتمسحت بالغلط لاحقًا - ده مقصود (نفس سلوك "لا تولّد مفتاح جديد أبدًا" الموجود أصلًا في الكود)،
  مش خطر إضافي، طالما Secrets هي المصدر المفعَّل فعليًا بعد النقل.
- لا حاجة لأي تعديل تاني في كود الـworkflow نفسه - هو أصلًا مُعَدّ يفضّل Secrets تلقائيًا بمجرد
  ما توجد.
