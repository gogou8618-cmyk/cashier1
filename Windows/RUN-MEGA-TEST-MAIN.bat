@echo off
setlocal
cd /d "%~dp0"
rem A dedicated isolated test profile. Do NOT use the production MAIN launcher for backup tests.
set "CASHIERGOLD_PROFILE=MAIN_TEST"
set "APP=%~dp0publish\FIX48_MEGA_TEST\CashierGold.App.exe"
if not exist "%APP%" (
  echo Cashier Gold MEGA TEST build was not found:
  echo "%APP%"
  echo.
  echo Run BUILD-FIX48-MEGA-TEST.bat first. This launcher will not fall back to win-x64,
  echo because that could silently start a different build or production data.
  pause
  exit /b 2
)
echo Starting Cashier Gold MEGA TEST for isolated profile MAIN_TEST.
echo Data root: %LOCALAPPDATA%\CashierGold-MAIN_TEST
echo Remote backup prefix: CashierGold_MAIN_TEST_
start "Cashier Gold MEGA TEST MAIN_TEST" "%APP%"
endlocal
