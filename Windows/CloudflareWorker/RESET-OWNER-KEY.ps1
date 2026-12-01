#requires -Version 5
<#
  RESET-OWNER-KEY.ps1
  لو ضاع منك مفتاح صاحب الشركة (Owner Key) القديم، السكريبت ده بيولّد مفتاح جديد
  ويحطه على نفس السيرفر بتاعك على Cloudflare (بدون ما يأثر على أي فروع متسجلة قبل كده)،
  وبعدين بيتأكد بنفسه إن المفتاح الجديد ده شغال فعلاً على السيرفر قبل ما يديهولك،
  عشان نضمن إن مفيش مسافة أو حرف زيادة اتضاف بالغلط.

  طريقة الاستخدام: افتح PowerShell في أي مكان ودوس:
    .\RESET-OWNER-KEY.ps1
#>

$ErrorActionPreference = "Continue"
if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) { $PSNativeCommandUseErrorActionPreference = $false }
Write-Host "=== Cashier Gold - توليد مفتاح صاحب شركة جديد ===" -ForegroundColor Cyan
Write-Host ""

# 1) رابط الخادم (انسخه بالظبط من صفحة الإعدادات بالبرنامج، خانة "رابط الخادم")
do {
    $url = Read-Host "الصق رابط الخادم بالظبط من صفحة الإعدادات بالبرنامج (مثال: https://cashier-gold-myshop.xxxxx.workers.dev)"
    $url = $url.Trim()
} while ([string]::IsNullOrWhiteSpace($url))
$url = $url.TrimEnd('/')

$workerName = ""
try { $workerName = ([uri]$url).Host.Split('.')[0] } catch { }
if ([string]::IsNullOrWhiteSpace($workerName)) {
    Write-Host "⚠ الرابط ده مش شكله صح. اتأكد إنك ناسخ الرابط كامل من صفحة الإعدادات." -ForegroundColor Red
    exit 1
}
Write-Host "اسم السيرفر: $workerName" -ForegroundColor DarkGray

Write-Host ""
Write-Host "1) تسجيل الدخول في Cloudflare (هيفتح المتصفح لو مش مسجل دخول بالفعل)..." -ForegroundColor Cyan
npx wrangler login

Write-Host ""
Write-Host "2) توليد مفتاح جديد لصاحب الشركة..." -ForegroundColor Cyan
$bytes = New-Object byte[] 24
$rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
$rng.GetBytes($bytes)
$ownerKey = [Convert]::ToBase64String($bytes) -replace '[+/=]', ''
$ownerKey = $ownerKey.Substring(0, [Math]::Min(28, $ownerKey.Length))

Write-Host "3) تسجيل المفتاح على السيرفر '$workerName'..." -ForegroundColor Cyan
# بنكتب المفتاح في ملف مؤقت بدون أي سطر فاضي أو مسافة زيادة في الآخر، وبنبعته لـ wrangler بالظبط زي ما هو،
# عشان نتجنب مشكلة شائعة إن الأنابيب (|) في PowerShell بتضيف سطر جديد مخفي في آخر القيمة.
$keyFile = [System.IO.Path]::GetTempFileName()
try {
    [System.IO.File]::WriteAllText($keyFile, $ownerKey, (New-Object System.Text.UTF8Encoding($false)))
    $putOutput = cmd /c "npx wrangler secret put OWNER_KEY --name $workerName < `"$keyFile`"" 2>&1 | Out-String
    Write-Host $putOutput
} finally {
    Remove-Item $keyFile -ErrorAction SilentlyContinue
}

if ($putOutput -match "(?i)(not\s*found|couldn.t\s*find|no\s*worker|does\s*not\s*exist)") {
    Write-Host "⚠ يظهر إن السيرفر '$workerName' مش موجود بالاسم ده على حسابك. اتأكد من رابط الخادم وجرّب تاني." -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "4) التأكد إن المفتاح الجديد شغال فعلاً على السيرفر (اختبار مباشر)..." -ForegroundColor Cyan
Start-Sleep -Seconds 2
$verified = $false
try {
    $resp = Invoke-RestMethod -Uri "$url/api/whoami" -Headers @{ "X-CashierGold-Key" = $ownerKey } -Method GET -TimeoutSec 20
    if ($resp.role -eq "owner") { $verified = $true }
} catch { }

Write-Host ""
if ($verified) {
    Write-Host "=========================================" -ForegroundColor Green
    Write-Host " تم التأكيد: المفتاح الجديد شغال 100% كمفتاح صاحب الشركة على السيرفر." -ForegroundColor Green
    Write-Host "=========================================" -ForegroundColor Green
} else {
    Write-Host "=========================================" -ForegroundColor Yellow
    Write-Host " تم تسجيل المفتاح، لكن لم يتم تأكيد عمله تلقائيًا (ممكن يكون السيرفر محتاج وقت أطول ليصحى، أو في مشكلة إنترنت وقت الاختبار)." -ForegroundColor Yellow
    Write-Host " جرّب تحطه في البرنامج وتدوس (اختبار الاتصال) بنفسك." -ForegroundColor Yellow
    Write-Host "=========================================" -ForegroundColor Yellow
}
Write-Host "مفتاح المزامنة الجديد (مفتاح المالك): $ownerKey"
Write-Host ""
Write-Host "الصق المفتاح ده في صفحة الإعدادات بالبرنامج (في جهاز صاحب الشركة فقط) مكان (مفتاح المزامنة)، مع رابط الخادم وكود الشركة القديمين نفسهم، واحفظ." -ForegroundColor Yellow
Write-Host "⚠ احفظه في مكان آمن، مش هيتعرض تاني بعد غلق الشاشة دي." -ForegroundColor Yellow

# كمان بنحفظه في ملف نصي جنب السكريبت عشان تفتحه وتنسخ منه براحتك بدل ما تنسخ من الشاشة (لو الشاشة لفّت السطر ح تقص جزء من المفتاح بالغلط).
try {
    $outFile = Join-Path $PSScriptRoot "owner-key-new.txt"
    Set-Content -Path $outFile -Value $ownerKey -Encoding ASCII -NoNewline
    Write-Host "(تم حفظ نسخة من المفتاح في الملف: $outFile — افتحه وانسخ منه لو حابب، وامسحه بعد ما تخلص لأنه حساس)" -ForegroundColor DarkGray
} catch { }
