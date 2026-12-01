@echo off
setlocal
cd /d "%~dp0"
set "CASHIERGOLD_PROFILE=BR002"
set "APP=%~dp0publish\FIX48_MEGA_TEST\CashierGold.App.exe"
if not exist "%APP%" (
  echo Cashier Gold MEGA TEST build was not found:
  echo "%APP%"
  echo.
  echo Run BUILD-FIX48-MEGA-TEST.bat first. This launcher will not fall back to win-x64,
  echo because that could silently start a different build.
  pause
  exit /b 2
)
echo Starting Cashier Gold MEGA TEST for profile BR002.
echo Data root: %LOCALAPPDATA%\CashierGold-BR002
echo Remote backup prefix: CashierGold_BR002_
start "Cashier Gold MEGA TEST BR002" "%APP%"
endlocal
