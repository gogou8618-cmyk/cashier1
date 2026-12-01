@echo off
setlocal
cd /d "%~dp0"
title Cashier Gold - Final Release 1.1.1

echo ==============================================
echo       CASHIER GOLD - FINAL RELEASE 1.1.1
echo ==============================================
echo.

dotnet --version >nul 2>&1
if errorlevel 1 (
  echo ERROR: .NET 8 SDK is not installed.
  echo Install .NET 8 SDK, then run this file again.
  pause
  exit /b 1
)

echo Building the application and standalone Setup.exe...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Build-CashierGold-Setup.ps1"
if errorlevel 1 (
  echo.
  echo BUILD FAILED.
  pause
  exit /b 1
)

echo.
echo ==============================================
echo BUILD SUCCESS

echo Installer:
echo %~dp0installer\output\CashierGold-Setup-1.1.1.exe
echo ==============================================
pause
