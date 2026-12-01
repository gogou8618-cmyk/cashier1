@echo off
setlocal
title Cashier Gold - Build Setup
cd /d "%~dp0"
echo ==========================================
echo        CASHIER GOLD - BUILD
echo ==========================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Build-CashierGold-Setup.ps1"
if errorlevel 1 (
  echo.
  echo BUILD FAILED
  pause
  exit /b 1
) else (
  echo.
  echo BUILD COMPLETE
  pause
  exit /b 0
)
