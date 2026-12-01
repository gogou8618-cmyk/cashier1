# Cashier Gold Android App

This release adds `src/CashierGold.Mobile`, a .NET MAUI Android client for Cashier Gold.

## What is included
- Arabic RTL dashboard matching the Cashier Gold visual direction.
- Login screen with server URL, username, password and branch code.
- Dashboard KPIs: today's sales, today's invoices, product count and net sales.
- 7-day sales chart, recent invoices and top products.
- Uses the existing Cashier Gold Sync Server.
- Product creation on Windows is now queued for synchronization so the mobile projection can see new products.

## Build requirements
- Windows 10/11
- .NET 8 SDK
- Visual Studio 2022 with the .NET MAUI / Android workload, or the equivalent Android workload.

## Build
From the solution directory:
`dotnet build src/CashierGold.Mobile/CashierGold.Mobile.csproj -f net8.0-android`

To publish an APK, use the Android signing/publish flow in Visual Studio or:
`dotnet publish src/CashierGold.Mobile/CashierGold.Mobile.csproj -f net8.0-android -c Release`

## Server
The Sync Server now exposes:
- `/api/mobile/login`
- `/api/mobile/summary?branchCode=MAIN`

Default mobile credentials in this development release are `admin / admin`. Change `SyncServer/appsettings.json` before production deployment.

For a physical phone, enter the LAN IP of the PC/server running SyncServer, for example `http://192.168.1.20:5080`.
For the Android emulator, `http://10.0.2.2:5080` points to the host PC.
