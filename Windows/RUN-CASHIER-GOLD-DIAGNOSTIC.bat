@echo off
setlocal
set "EXE=%ProgramFiles%\Cashier Gold\CashierGold.App.exe"
echo ==============================================
echo Cashier Gold - Diagnostic Mode 1.2.3
echo ==============================================
echo.
if not exist "%EXE%" (
  echo ERROR: البرنامج غير موجود:
  echo %EXE%
  pause
  exit /b 1
)
echo تشغيل البرنامج من:
echo %EXE%
echo.
start "Cashier Gold Diagnostic" /wait "%EXE%"
echo.
echo Exit Code: %ERRORLEVEL%
echo.
echo Startup log:
echo %LOCALAPPDATA%\CashierGold\startup.log
echo.
if exist "%LOCALAPPDATA%\CashierGold\startup.log" type "%LOCALAPPDATA%\CashierGold\startup.log"
echo.
pause
