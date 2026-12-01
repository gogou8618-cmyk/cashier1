@echo off
setlocal
set "DATA=%LOCALAPPDATA%\CashierGold"
tasklist /FI "IMAGENAME eq CashierGold.App.exe" | find /I "CashierGold.App.exe" >nul
if not errorlevel 1 ( echo Close ALL Cashier Gold windows first. & pause & exit /b 4 )
set "BK="
for /f "delims=" %%d in ('dir /b /ad /o-n "%USERPROFILE%\Desktop\CashierGold_BACKUP_BEFORE_FIX52_*" 2^>nul') do if not defined BK set "BK=%USERPROFILE%\Desktop\%%d"
if not defined BK ( echo No backup folder found on Desktop. & pause & exit /b 2 )
echo Backup to restore: %BK%
echo Current data will be RENAMED (not deleted) then replaced by the backup.
set /p OK=Type YES to continue: 
if /I not "%OK%"=="YES" exit /b 1
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd_HHmmss"') do set "TS=%%i"
ren "%DATA%" "CashierGold_REPLACED_%TS%"
if errorlevel 1 ( echo Could not rename current data folder. & pause & exit /b 3 )
robocopy "%BK%" "%DATA%" /E /R:1 /W:1 /NFL /NDL /NJH /NJS
if errorlevel 8 ( echo Restore FAILED. Previous data is in %LOCALAPPDATA%\CashierGold_REPLACED_%TS% & pause & exit /b 5 )
echo Restored. The replaced data is kept at %LOCALAPPDATA%\CashierGold_REPLACED_%TS%
pause
