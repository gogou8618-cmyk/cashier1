@echo off
title Cashier Gold - Sync Server
cd /d "%~dp0SyncServer"
dotnet restore
if errorlevel 1 goto fail
dotnet publish -c Release -r win-x64 --self-contained true -o "%~dp0SyncServer\publish"
if errorlevel 1 goto fail
echo.
echo SYNC SERVER PUBLISHED SUCCESSFULLY
echo Run: SyncServer\publish\CashierGold.SyncServer.exe --urls http://0.0.0.0:5080
pause
exit /b 0
:fail
echo.
echo SYNC SERVER BUILD FAILED
pause
exit /b 1
