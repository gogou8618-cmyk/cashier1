@echo off
setlocal
rem Keep the existing production data path: %LOCALAPPDATA%\CashierGold
set "CASHIERGOLD_PROFILE="
call "%~dp0RUN-PROFILE.bat"
