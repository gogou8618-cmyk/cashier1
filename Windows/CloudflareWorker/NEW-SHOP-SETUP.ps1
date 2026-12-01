#requires -Version 5
<#
  NEW-SHOP-SETUP.ps1
  سكريبت واحد يعمل كل خطوات تجهيز سيرفر مزامنة (Cloudflare Worker + D1) لمحل جديد تلقائيًا:
  تسجيل الدخول (لو لازم)، إنشاء قاعدة بيانات، تجهيز الجداول، توليد مفتاح صاحب المحل، والنشر.
  في الآخر بيطبعلك "رابط الخادم" و"مفتاح المزامنة" جاهزين تلصقهم في صفحة الإعدادات بالبرنامج.

  طريقة الاستخدام: افتح PowerShell في فولدر CloudflareWorker ودوس:
    .\NEW-SHOP-SETUP.ps1
#>

$ErrorActionPreference = "Continue"
if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) { $PSNativeCommandUseErrorActionPreference = $false }
Write-Host "=== Cashier Gold - إعداد سيرفر محل جديد ===" -ForegroundColor Cyan
Write-Host ""

# 1) اسم مميز للمحل (حروف/أرقام إنجليزي بس، بدون مسافات)
do {
    $shop = Read-Host "اكتب اسم مختصر للمحل بالإنجليزي (مثال: alamasa أو shop2، بدون مسافات)"
    $shop = $shop.Trim().ToLower() -replace '[^a-z0-9\-]', ''
} while ([string]::IsNullOrWhiteSpace($shop))

$workerName = "cashier-gold-$shop"
$dbName = "cashier-gold-db-$shop"
$targetDir = Join-Path $PSScriptRoot "..\CloudflareWorker-$shop"

if (Test-Path $targetDir) {
    Write-Host "⚠ الفولدر $targetDir موجود بالفعل. هيتم استخدامه كما هو." -ForegroundColor Yellow
} else {
    New-Item -ItemType Directory -Path $targetDir | Out-Null
    Copy-Item -Path (Join-Path $PSScriptRoot "src") -Destination $targetDir -Recurse
    Copy-Item -Path (Join-Path $PSScriptRoot "schema.sql") -Destination $targetDir
    Copy-Item -Path (Join-Path $PSScriptRoot "package.json") -Destination $targetDir -ErrorAction SilentlyContinue
}

Push-Location $targetDir
try {
    # 2) تسجيل الدخول لحساب Cloudflare (لو مسجل بالفعل، الأمر بيتجاهل ويكمل بسرعة)
    Write-Host ""
    Write-Host "1) تسجيل الدخول في Cloudflare (هيفتح المتصفح لو مش مسجل دخول بالفعل)..." -ForegroundColor Cyan
    npx wrangler login

    # 3) إنشاء قاعدة البيانات واستخراج الـ database_id تلقائيًا من المخرجات
    Write-Host ""
    Write-Host "2) إنشاء قاعدة بيانات المحل..." -ForegroundColor Cyan
    $createOutput = npx wrangler d1 create $dbName 2>&1 | Out-String
    Write-Host $createOutput
    $match = [regex]::Match($createOutput, '"?database_id"?\s*[:=]\s*"([0-9a-fA-F\-]{8,})"')
    if (-not $match.Success) {
        # غالبًا القاعدة كانت موجودة بالفعل من محاولة سابقة (الإنشاء بيرفض لو الاسم مكرر) — نجيب رقمها من القائمة بدل ما نفشل.
        Write-Host "القاعدة موجودة مسبقًا على الأغلب، جاري البحث عنها في قائمة قواعدك..." -ForegroundColor Yellow
        $listOutput = npx wrangler d1 list --json 2>&1 | Out-String
        try { $dbList = $listOutput | ConvertFrom-Json } catch { $dbList = $null }
        $existing = $dbList | Where-Object { $_.name -eq $dbName } | Select-Object -First 1
        if ($existing) {
            $match = [regex]::Match(($existing | ConvertTo-Json), '"uuid"\s*:\s*"([0-9a-fA-F\-]{8,})"')
            if (-not $match.Success) { $match = [regex]::Match(($existing | ConvertTo-Json), '"(?:database_id|id)"\s*:\s*"([0-9a-fA-F\-]{8,})"') }
        }
        if (-not $match.Success) {
            Write-Host "⚠ تعذّر إيجاد database_id تلقائيًا." -ForegroundColor Red
            Write-Host "افتح Cloudflare Dashboard يدويًا → Workers & Pages → D1 → ابحث عن قاعدة باسم '$dbName' وانسخ الـ Database ID، وحطه بنفسك في ملف wrangler.toml جوه هذا الفولدر مكان database_id، وشغّل السكريبت تاني." -ForegroundColor Yellow
            exit 1
        }
    }
    $dbId = $match.Groups[1].Value
    Write-Host "تم: database_id = $dbId" -ForegroundColor Green

    # 4) كتابة wrangler.toml جاهز بالقيم الصح
    $toml = @"
name = "$workerName"
main = "src/index.js"
compatibility_date = "2024-11-01"

[[d1_databases]]
binding = "DB"
database_name = "$dbName"
database_id = "$dbId"
"@
    Set-Content -Path (Join-Path $targetDir "wrangler.toml") -Value $toml -Encoding UTF8

    # 5) تجهيز الجداول
    Write-Host ""
    Write-Host "3) تجهيز جداول قاعدة البيانات..." -ForegroundColor Cyan
    npx wrangler d1 execute $dbName --remote --file=schema.sql

    # 6) توليد مفتاح صاحب المحل تلقائيًا وتسجيله كسر بدون أي كتابة يدوية
    Write-Host ""
    Write-Host "4) توليد مفتاح صاحب المحل (Owner Key)..." -ForegroundColor Cyan
    $bytes = New-Object byte[] 24
    $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
    $rng.GetBytes($bytes)
    $ownerKey = [Convert]::ToBase64String($bytes) -replace '[+/=]', ''
    $ownerKey = $ownerKey.Substring(0, [Math]::Min(28, $ownerKey.Length))
    $ownerKey | npx wrangler secret put OWNER_KEY

    # 6ب) مفتاح توقيع جلسات تطبيق الموبايل (JWT_SECRET) — سري داخلي، المستخدم لا يراه ولا يحتاج نسخه
    Write-Host ""
    Write-Host "4ب) تجهيز مفتاح جلسات تطبيق الموبايل..." -ForegroundColor Cyan
    $jwtBytes = New-Object byte[] 32
    $rng2 = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
    $rng2.GetBytes($jwtBytes)
    $jwtSecret = [Convert]::ToBase64String($jwtBytes)
    $jwtSecret | npx wrangler secret put JWT_SECRET

    # 7) النشر، واستخراج رابط الـ Worker من المخرجات
    Write-Host ""
    Write-Host "5) نشر السيرفر..." -ForegroundColor Cyan
    $deployOutput = npx wrangler deploy 2>&1 | Out-String
    Write-Host $deployOutput
    $urlMatch = [regex]::Match($deployOutput, 'https://[a-zA-Z0-9\.\-]+\.workers\.dev')
    $workerUrl = if ($urlMatch.Success) { $urlMatch.Value } else { "(شوف الرابط في المخرجات أعلاه)" }

    Write-Host ""
    Write-Host "=========================================" -ForegroundColor Green
    Write-Host " تم بنجاح! الصق القيم دي في صفحة الإعدادات بالبرنامج:" -ForegroundColor Green
    Write-Host "=========================================" -ForegroundColor Green
    Write-Host "رابط الخادم   : $workerUrl"
    Write-Host "مفتاح المزامنة (مفتاح المالك): $ownerKey"
    Write-Host ""
    Write-Host "⚠ احفظ مفتاح المزامنة ده في مكان آمن، مش هيتعرض تاني بعد غلق الشاشة دي." -ForegroundColor Yellow
}
finally {
    Pop-Location
}
