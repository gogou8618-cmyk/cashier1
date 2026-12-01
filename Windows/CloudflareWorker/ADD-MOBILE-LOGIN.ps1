#requires -Version 5
<#
  ADD-MOBILE-LOGIN.ps1
  سكريبت ترقية لمحل عنده سيرفر منشور بالفعل (مش محل جديد) — يضيف جداول تسجيل دخول تطبيق
  الموبايل (owner_users, refresh_tokens) لقاعدة البيانات الموجودة، ويولّد مفتاح توقيع الجلسات
  (JWT_SECRET)، وينشر نسخة الكود الجديدة (FIX82) اللي فيها /api/auth/login وغيرها.

  مهم جدًا قبل التشغيل: افتح فولدر السيرفر المنشور بتاعك (CloudflareWorker-<اسم المحل>) واستبدل
  فولدر src بالكامل بالنسخة الجديدة اللي جوه هذا الملف المضغوط، ثم انسخ هذا الملف (وschema.sql
  المحدّث لو حابب) لنفس الفولدر، وبعدين شغّل السكريبت من جوه الفولدر ده.

  طريقة الاستخدام: افتح PowerShell جوه فولدر السيرفر المنشور ودوس:
    .\ADD-MOBILE-LOGIN.ps1
#>

$ErrorActionPreference = "Continue"
if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) { $PSNativeCommandUseErrorActionPreference = $false }
Write-Host "=== Cashier Gold - ترقية: تفعيل تسجيل دخول تطبيق الموبايل ===" -ForegroundColor Cyan
Write-Host ""

if (-not (Test-Path (Join-Path $PSScriptRoot "src\index.js"))) {
    Write-Host "✗ مش لاقي src\index.js جوه الفولدر ده. شغّل السكريبت من جوه فولدر السيرفر المنشور (اللي فيه wrangler.toml)." -ForegroundColor Red
    exit 1
}
$indexContent = Get-Content (Join-Path $PSScriptRoot "src\index.js") -Raw
if ($indexContent -notmatch "FIX82") {
    Write-Host "⚠ تحذير: فولدر src اللي هنا لسه قديم (مفيهوش كود تسجيل الدخول الجديد)." -ForegroundColor Yellow
    Write-Host "  استبدل فولدر src بالكامل بالنسخة الجديدة من ملف المصدر اللي بعتهولك، وبعدين شغّل السكريبت تاني." -ForegroundColor Yellow
    exit 1
}

do {
    $url = Read-Host "الصق رابط السيرفر (Server URL) بتاع المحل ده (من صفحة الإعدادات في البرنامج)"
    $url = $url.Trim().TrimEnd('/')
} while ([string]::IsNullOrWhiteSpace($url))

$workerName = ([uri]$url).Host.Split('.')[0]
$slug = $workerName -replace '^cashier-gold-', ''
$dbName = "cashier-gold-db-$slug"
Write-Host ""
Write-Host "اسم السيرفر: $workerName — قاعدة البيانات: $dbName" -ForegroundColor Cyan

Push-Location $PSScriptRoot
try {
    Write-Host ""
    Write-Host "1) تسجيل الدخول في Cloudflare (هيتجاهل لو مسجل بالفعل)..." -ForegroundColor Cyan
    npx wrangler login 2>&1 | Out-String | Write-Host

    Write-Host ""
    Write-Host "2) إضافة جداول تسجيل الدخول الجديدة لقاعدة البيانات..." -ForegroundColor Cyan
    $migrationSql = @"
CREATE TABLE IF NOT EXISTS owner_users (
  username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, role TEXT NOT NULL,
  display_name TEXT, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT);
CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_hash TEXT PRIMARY KEY, username TEXT NOT NULL,
  created_at TEXT, expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_refresh_username ON refresh_tokens(username);
"@
    $migrationFile = Join-Path $PSScriptRoot "_mobile-login-migration.sql"
    Set-Content -Path $migrationFile -Value $migrationSql -Encoding UTF8
    npx wrangler d1 execute $dbName --remote --file=$migrationFile
    Remove-Item $migrationFile -ErrorAction SilentlyContinue

    Write-Host ""
    Write-Host "3) توليد مفتاح توقيع جلسات تطبيق الموبايل (JWT_SECRET)..." -ForegroundColor Cyan
    $jwtBytes = New-Object byte[] 32
    (New-Object System.Security.Cryptography.RNGCryptoServiceProvider).GetBytes($jwtBytes)
    $jwtSecret = [Convert]::ToBase64String($jwtBytes)
    # نفس أسلوب كتابة السر عن طريق ملف مؤقت بدون سطر جديد في الآخر (تجنبًا لمشكلة PowerShell
    # المعروفة اللي بتضيف سطر جديد تلقائي لو استخدمنا "|" العادي مع أمر خارجي).
    $secretFile = Join-Path $env:TEMP "cg-jwt-secret.txt"
    [System.IO.File]::WriteAllText($secretFile, $jwtSecret, (New-Object System.Text.UTF8Encoding($false)))
    cmd /c "npx wrangler secret put JWT_SECRET --name $workerName < `"$secretFile`"" 2>&1 | Out-String | Write-Host
    Remove-Item $secretFile -ErrorAction SilentlyContinue

    Write-Host ""
    Write-Host "4) نشر الكود الجديد (فيه /api/auth/login وباقي التعديلات)..." -ForegroundColor Cyan
    npx wrangler deploy 2>&1 | Out-String | Write-Host

    Write-Host ""
    Write-Host "5) فحص سريع..." -ForegroundColor Cyan
    try {
        $health = Invoke-RestMethod -Uri "$url/health" -Method GET -TimeoutSec 20
        if ($health.status -eq "ok") { Write-Host "✓ السيرفر شغال." -ForegroundColor Green }
    } catch { Write-Host "⚠ تعذّر فحص /health — تأكد من رابط السيرفر." -ForegroundColor Yellow }

    Write-Host ""
    Write-Host "=== تم ===" -ForegroundColor Green
    Write-Host "دلوقتي أي يوزر تضيفه أو تعدّله من صفحة (المستخدمون) في البرنامج بصلاحية (مالك) هيتفعّل" -ForegroundColor Cyan
    Write-Host "تلقائيًا للدخول من تطبيق الموبايل أول ما تعمل مزامنة من جهاز صاحب المحل." -ForegroundColor Cyan
}
finally { Pop-Location }
