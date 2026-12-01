@echo off
setlocal
set "APP="
for %%P in ("%~dp0publish\FIX48_MEGA_TEST\CashierGold.App.exe" "%~dp0publish\win-x64\CashierGold.App.exe" "%~dp0src\CashierGold.App\bin\Release\net8.0-windows\win-x64\publish\CashierGold.App.exe" "%~dp0src\CashierGold.App\bin\Release\net8.0-windows\CashierGold.App.exe" "%~dp0src\CashierGold.App\bin\Debug\net8.0-windows\CashierGold.App.exe" "%~dp0publish\CashierGold.App.exe" "%~dp0CashierGold.App.exe") do (
  if not defined APP if exist "%%~P" set "APP=%%~P"
)
if not defined APP (
  echo Cashier Gold executable was not found.
  echo Build/publish the updated project first, then put the EXE in this folder or its publish folder.
  pause
  exit /b 2
)
start "Cashier Gold %CASHIERGOLD_PROFILE%" "%APP%"
endlocal
