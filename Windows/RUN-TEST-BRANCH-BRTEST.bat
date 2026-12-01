@echo off
setlocal
cd /d "%~dp0"
rem Isolated TEST profile simulating a branch. Never uses MAIN, MAIN_TEST or BR002 data.
set "CASHIERGOLD_PROFILE=BRTEST"
set "APP=%~dp0publish\FIX48_MEGA_TEST\CashierGold.App.exe"
if not exist "%APP%" (
  echo Build was not found: "%APP%"
  echo Run BUILD-FIX48-MEGA-TEST.bat first.
  pause
  exit /b 2
)
echo Starting branch test profile BRTEST
echo Data root: %LOCALAPPDATA%\CashierGold-BRTEST
start "Cashier Gold BRTEST" "%APP%"
endlocal
