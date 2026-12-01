# Cashier Gold 1.2.0 — Final Setup

## Build on Windows
1. Install .NET 8 SDK.
2. Install Inno Setup 6 (required by the .iss installer).
3. Open PowerShell in this folder.
4. Run `powershell -ExecutionPolicy Bypass -File .\scripts\Build-CashierGold-Setup.ps1`.
5. The application is published to `publish\win-x64`.
6. The final Inno Setup installer is `installer\output\CashierGold-Setup-1.2.0.exe`.

The application includes a Light/Dark theme switch in the main navigation and Settings.
