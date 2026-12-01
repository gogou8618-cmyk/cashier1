@echo off
setlocal
cd /d "%~dp0"
rem Runs the FIX52 build on REAL production data (profile CashierGold). Backs the data folder up first.
set "CASHIERGOLD_PROFILE="
set "APP=%~dp0publish\FIX48_MEGA_TEST\CashierGold.App.exe"
set "DATA=%LOCALAPPDATA%\CashierGold"
if not exist "%APP%" ( echo Build not found: "%APP%" & echo Run BUILD-FIX48-MEGA-TEST.bat first. & pause & exit /b 2 )
if not exist "%DATA%" ( echo Production data folder not found: "%DATA%" & pause & exit /b 3 )
tasklist /FI "IMAGENAME eq CashierGold.App.exe" | find /I "CashierGold.App.exe" >nul
if not errorlevel 1 ( echo Cashier Gold is still running. Close ALL Cashier Gold windows first. & pause & exit /b 4 )
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd_HHmmss"') do set "TS=%%i"
set "BK=%USERPROFILE%\Desktop\CashierGold_BACKUP_BEFORE_FIX52_%TS%"
echo Backing up production data to:
echo %BK%
robocopy "%DATA%" "%BK%" /E /R:1 /W:1 /NFL /NDL /NJH /NJS
if errorlevel 8 ( echo Backup FAILED. Not starting the program. & pause & exit /b 5 )
echo.
echo Backup done. Starting Cashier Gold on PRODUCTION data (profile: CashierGold).
start "Cashier Gold" "%APP%"
endlocal
