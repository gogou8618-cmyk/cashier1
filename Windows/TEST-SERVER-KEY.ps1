# Cashier Gold - read-only server key check
# This script only calls GET /api/whoami. It never prints or changes the saved key.

$ErrorActionPreference = "Stop"

try {
    $localAppData = [Environment]::GetFolderPath("LocalApplicationData")
    $profile = [Environment]::GetEnvironmentVariable("CASHIERGOLD_PROFILE")
    if ([string]::IsNullOrWhiteSpace($profile)) {
        $dataRoot = Join-Path $localAppData "CashierGold"
    }
    else {
        $safe = -join ($profile.Trim().ToCharArray() | Where-Object { [char]::IsLetterOrDigit($_) -or $_ -eq '-' -or $_ -eq '_' })
        if ([string]::IsNullOrWhiteSpace($safe)) { $safe = "TEST" }
        $dataRoot = Join-Path $localAppData ("CashierGold-" + $safe)
    }

    $settingsPath = Join-Path $dataRoot "settings.json"
    if (-not (Test-Path -LiteralPath $settingsPath -PathType Leaf)) {
        throw "ملف الإعدادات غير موجود: $settingsPath"
    }

    $settings = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
    $key = [string]$settings.SyncKey
    $company = [string]$settings.CompanyCode
    $device = [string]$settings.DeviceId
    $server = ([string]$settings.ServerUrl).TrimEnd('/')

    if ([string]::IsNullOrWhiteSpace($key)) { throw "مفتاح الاتصال غير موجود في الإعدادات المحلية." }
    if ([string]::IsNullOrWhiteSpace($server)) { throw "رابط الخادم غير مضبوط في الإعدادات المحلية." }

    Write-Host ""
    Write-Host "Cashier Gold - فحص صلاحية مفتاح الخادم" -ForegroundColor Cyan
    Write-Host "نوع الفحص: قراءة فقط (GET /api/whoami)"
    Write-Host "الشركة من الإعدادات: $company"
    Write-Host "جاري فحص المفتاح المحفوظ دون عرضه..."
    Write-Host ""

    $headers = @{
        "X-CashierGold-Key" = $key
        "X-CashierGold-Company" = $company
        "X-CashierGold-Device" = $device
    }

    $result = Invoke-RestMethod -Method Get -Uri ($server + "/api/whoami") -Headers $headers -TimeoutSec 20

    Write-Host "نجح التحقق من المفتاح." -ForegroundColor Green
    Write-Host "USER ROLE: $($result.userRole)"
    Write-Host "SESSION ROLE: $($result.sessionRole)"
    Write-Host "COMPANY: $($result.companyCode)"
    Write-Host "BRANCH: $($result.branchCode)"
    Write-Host ""
    Write-Host "لم يتم تعديل أي إعداد أو بيانات، ولم يتم تشغيل المزامنة."
}
catch {
    Write-Host ""
    Write-Host "فشل فحص صلاحية المفتاح." -ForegroundColor Red
    if ($_.Exception.Response) {
        try { Write-Host ("HTTP STATUS: " + [int]$_.Exception.Response.StatusCode) }
        catch { Write-Host $_.Exception.Message }
    }
    else {
        Write-Host $_.Exception.Message
    }
    Write-Host ""
    Write-Host "لم يتم تعديل أي إعداد أو بيانات، ولم يتم تشغيل المزامنة."
}
