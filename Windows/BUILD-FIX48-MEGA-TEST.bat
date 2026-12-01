@echo off
setlocal
cd /d "%~dp0"
echo ================================================
echo Cashier Gold FIX48 - MEGA Backup Test Build
echo ================================================
where dotnet >nul 2>nul
if errorlevel 1 (
  echo ERROR: .NET SDK not found. Install the .NET 8 SDK, then run this file again.
  pause
  exit /b 1
)
dotnet --list-sdks | findstr /b "8." >nul
if errorlevel 1 (
  echo ERROR: .NET 8 SDK not found. Install .NET 8 SDK, then run this file again.
  pause
  exit /b 1
)
echo Restoring NuGet packages...
dotnet restore "src\CashierGold.App\CashierGold.App.csproj"
if errorlevel 1 goto failed
echo Publishing self-contained Windows x64 test build...
dotnet publish "src\CashierGold.App\CashierGold.App.csproj" -c Release -r win-x64 --self-contained true -o "publish\FIX48_MEGA_TEST"
if errorlevel 1 goto failed
echo.
echo SUCCESS: publish output is in publish\FIX48_MEGA_TEST
echo This is a test build. Complete the MEGA upload and restore test before production use.
pause
exit /b 0
:failed
echo.
echo BUILD FAILED. Copy the complete error output before closing this window.
pause
exit /b 1
