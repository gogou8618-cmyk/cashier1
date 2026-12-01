@echo off
setlocal
cd /d "%~dp0"
echo ============================================
echo Cashier Gold - Android Build
 echo ============================================
where dotnet >nul 2>&1
if errorlevel 1 (
  echo .NET SDK is not installed or not in PATH.
  echo Install .NET 8 SDK + .NET MAUI Android workload first.
  pause
  exit /b 1
)

dotnet build src\CashierGold.Mobile\CashierGold.Mobile.csproj -f net8.0-android -c Release
if errorlevel 1 (
  echo BUILD FAILED.
  pause
  exit /b 1
)

dotnet publish src\CashierGold.Mobile\CashierGold.Mobile.csproj -f net8.0-android -c Release
if errorlevel 1 (
  echo PUBLISH FAILED.
  pause
  exit /b 1
)

echo.
echo Android build completed.
echo Check src\CashierGold.Mobile\bin\Release\net8.0-android\ for the generated APK/package.
pause
