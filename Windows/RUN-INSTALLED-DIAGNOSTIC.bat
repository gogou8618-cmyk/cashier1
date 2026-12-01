@echo off
setlocal
 title Cashier Gold - Installed Diagnostic
set "EXE=%ProgramFiles%\Cashier Gold\CashierGold.App.exe"
echo Cashier Gold - Installed Diagnostic
echo.
if not exist "%EXE%" (
  echo ERROR: Installed EXE not found:
  echo %EXE%
  pause
  exit /b 1
)
echo Starting Cashier Gold directly...
echo.
"%EXE%"
echo.
echo Exit code: %ERRORLEVEL%
echo.
echo Startup log:
echo %LOCALAPPDATA%\CashierGold\startup.log
if exist "%LOCALAPPDATA%\CashierGold\startup.log" (
  echo ------------------------------------------
  type "%LOCALAPPDATA%\CashierGold\startup.log"
  echo ------------------------------------------
) else (
  echo No startup.log was created.
)
pause
