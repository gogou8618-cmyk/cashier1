@echo off
setlocal
title Cashier Gold - Server Key Check
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0TEST-SERVER-KEY.ps1"
echo.
pause
