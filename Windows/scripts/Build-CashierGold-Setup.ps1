$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$project = Join-Path $root "src\CashierGold.App\CashierGold.App.csproj"
$out = Join-Path $root "publish\win-x64"
$defaultPublish = Join-Path $root "publish\app-stage-win-x64"
$exe = Join-Path $out "CashierGold.App.exe"
$installer = Join-Path $root "installer"
$setupProject = Join-Path $root "SetupBootstrapper\CashierGold.Setup.csproj"
$setupWork = Join-Path $root "SetupBootstrapper"
$setupPublish = Join-Path $root "SetupBootstrapper\bin\Release\net8.0-windows\win-x64\publish"
# F1 (third external review): this used to be a hardcoded "1.3.1" literal that drifted out of
# sync with the real app version (CashierGold.App.csproj's <Version>, which is the single source
# of truth and was already at 1.3.2, matching package.json/Android). A hardcoded literal here will
# always eventually go stale again at the next release, so read it from the .csproj instead.
$csprojContent = Get-Content $project -Raw
$versionMatch = [regex]::Match($csprojContent, "<Version>([^<]+)</Version>")
if (!$versionMatch.Success) { throw "Could not find <Version> in $project" }
$appVersion = $versionMatch.Groups[1].Value
$setup = Join-Path $installer "output\CashierGold-Setup-$appVersion.exe"
$payload = Join-Path $setupWork "payload.zip"

Write-Host "Building Cashier Gold..." -ForegroundColor Cyan
if (!(Test-Path $project)) { throw "Project file not found: $project" }
if (!(Test-Path $setupProject)) { throw "Setup project not found: $setupProject" }

$src = Join-Path $root "src"
Get-ChildItem $src -Directory -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq "bin" -or $_.Name -eq "obj" } |
    Sort-Object FullName -Descending |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

if (Test-Path $out) { Remove-Item $out -Recurse -Force }
if (Test-Path $defaultPublish) { Remove-Item $defaultPublish -Recurse -Force }
if (Test-Path $payload) { Remove-Item $payload -Force }
if (Test-Path $setupPublish) { Remove-Item $setupPublish -Recurse -Force }
New-Item -ItemType Directory -Path $out -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $installer "output") -Force | Out-Null
Get-ChildItem (Join-Path $installer "output") -Filter "*.exe" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

$coreProject = Join-Path $root "src\CashierGold.Core\CashierGold.Core.csproj"
foreach ($p in @($coreProject, $project)) {
    dotnet restore $p
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

dotnet build $coreProject -c Release --no-restore
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$coreDll = Join-Path $root "src\CashierGold.Core\bin\Release\net8.0\CashierGold.Core.dll"
if (!(Test-Path $coreDll)) { throw "Core build completed without producing: $coreDll" }

Write-Host "CORE BUILD SUCCESS" -ForegroundColor Green
Write-Host "Infrastructure source is compiled directly into CashierGold.App; no Infrastructure project build/copy step is used." -ForegroundColor DarkGray

dotnet publish $project -c Release -r win-x64 --self-contained true -p:BuildProjectReferences=true -p:PublishSingleFile=false -p:PublishTrimmed=false -p:PublishReadyToRun=false -o $defaultPublish
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

function Invoke-CodeSign {
    param([string]$TargetPath)
    $pfxPath = $env:WINDOWS_CERT_PFX_PATH
    if ([string]::IsNullOrWhiteSpace($pfxPath) -or !(Test-Path $pfxPath)) {
        # E3 (third external review): signing is entirely optional and was silently skipped here
        # with no visible trace anywhere in the build log or output - nothing afterward checked
        # whether the final exe/setup were actually signed before uploading them. Make the skip
        # loud instead of silent; this still does not fail the build when no cert is configured
        # (a deliberate choice for CI verification builds without a real code-signing cert), but
        # it is no longer possible to miss that an unsigned artifact was produced.
        Write-Host "WARNING: Skipping code signing for $TargetPath - WINDOWS_CERT_PFX_PATH is not set or the file does not exist. The build will continue and produce an UNSIGNED artifact." -ForegroundColor Yellow
        return
    }
    $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
    if ($null -eq $signtool) { throw "signtool.exe was not found under Windows Kits 10." }
    $signArgs = @("sign", "/fd", "SHA256", "/tr", "http://timestamp.digicert.com", "/td", "SHA256", "/f", $pfxPath)
    if (![string]::IsNullOrWhiteSpace($env:WINDOWS_CERT_PASSWORD)) {
        $signArgs += @("/p", $env:WINDOWS_CERT_PASSWORD)
    }
    $signArgs += $TargetPath
    & $signtool.FullName @signArgs
    if ($LASTEXITCODE -ne 0) { throw "Code signing failed for $TargetPath" }
}

if (!(Test-Path $defaultPublish)) { throw "Default publish folder was not created: $defaultPublish" }
Copy-Item (Join-Path $defaultPublish "*") $out -Recurse -Force
if (!(Test-Path $exe)) { throw "CashierGold.App.exe was not created." }
Copy-Item (Join-Path $root "src\CashierGold.App\Assets\cashier-gold.ico") (Join-Path $out "cashier-gold.ico") -Force
Invoke-CodeSign -TargetPath $exe
Write-Host "PUBLISH SUCCESS" -ForegroundColor Green

Compress-Archive -Path (Join-Path $out "*") -DestinationPath $payload -CompressionLevel Optimal -Force
if (!(Test-Path $payload)) { throw "Setup payload could not be created." }

dotnet restore $setupProject
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

dotnet publish $setupProject -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -o $setupPublish
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$builtSetup = Join-Path $setupPublish "CashierGold-Setup.exe"
if (!(Test-Path $builtSetup)) { throw "Standalone Setup.exe was not created." }
Copy-Item $builtSetup $setup -Force
Invoke-CodeSign -TargetPath $setup
Write-Host ""
Write-Host "SETUP SUCCESS" -ForegroundColor Green
Write-Host $setup -ForegroundColor Green

# E3: final, unmissable signing-status summary (Invoke-CodeSign already warns per-file above; this
# is a single clear line at the very end of the log that nothing downstream can accidentally miss).
try {
    $sig = Get-AuthenticodeSignature -FilePath $setup
    if ($sig.Status -eq "Valid") {
        Write-Host "Code signing: SIGNED ($($sig.SignerCertificate.Subject))" -ForegroundColor Green
    } else {
        Write-Host "Code signing: NOT SIGNED (status: $($sig.Status)). This installer is UNSIGNED and Windows SmartScreen may warn users on launch." -ForegroundColor Yellow
    }
} catch {
    Write-Host "Code signing: could not determine signature status ($($_.Exception.Message))" -ForegroundColor Yellow
}
