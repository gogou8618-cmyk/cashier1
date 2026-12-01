$ErrorActionPreference = 'Stop'
Write-Host ''
Write-Host 'Cashier Gold FIX48 - MEGA test setup' -ForegroundColor Yellow
Write-Host 'This stores the MEGA email/password in your Windows user environment for this test account.' -ForegroundColor Yellow
Write-Host 'Use a dedicated test MEGA account and do not run this on a shared Windows account.' -ForegroundColor Yellow
Write-Host ''

$email = Read-Host 'MEGA account email'
if ([string]::IsNullOrWhiteSpace($email)) { throw 'MEGA email is required.' }
$securePassword = Read-Host 'MEGA account password (input is hidden)' -AsSecureString
if ($securePassword.Length -eq 0) { throw 'MEGA password is required.' }
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try { $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }

$key = [Environment]::GetEnvironmentVariable('CASHIERGOLD_BACKUP_KEY', 'User')
if ([string]::IsNullOrWhiteSpace($key)) {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $key = [Convert]::ToBase64String($bytes)
    [Environment]::SetEnvironmentVariable('CASHIERGOLD_BACKUP_KEY', $key, 'User')
    Write-Host ''
    Write-Host 'NEW ENCRYPTION KEY (save it securely outside this computer):' -ForegroundColor Red
    Write-Host $key -ForegroundColor White
    Write-Host 'Do not lose this key; cloud backups cannot be decrypted without it.' -ForegroundColor Red
} else {
    try { $keyBytes = [Convert]::FromBase64String($key) }
    catch { throw 'The existing CASHIERGOLD_BACKUP_KEY is not valid Base64. Do not replace it unless you have confirmed it is not needed to restore existing backups.' }
    if ($keyBytes.Length -ne 32) { throw 'The existing CASHIERGOLD_BACKUP_KEY is not a 32-byte AES key. It was not changed.' }
    Write-Host 'Keeping the existing encryption key so older backups remain decryptable.' -ForegroundColor Green
}

[Environment]::SetEnvironmentVariable('CASHIERGOLD_MEGA_EMAIL', $email.Trim(), 'User')
[Environment]::SetEnvironmentVariable('CASHIERGOLD_MEGA_PASSWORD', $password, 'User')
$password = $null
Write-Host ''
Write-Host 'MEGA test settings saved for this Windows user.' -ForegroundColor Green
Write-Host 'Close every Cashier Gold window, then reopen the test app so it receives the updated environment.' -ForegroundColor Green
Write-Host 'Do not run cloud restore except against a disposable test profile/database.' -ForegroundColor Yellow
