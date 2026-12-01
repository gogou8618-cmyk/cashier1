Cashier Gold 1.2.4 FIXED

Startup fixes in this package:
- Removed the duplicate implicit WPF Button style in App.xaml. The duplicate key could cause App.xaml to fail during WPF resource loading, making the desktop shortcut appear to do nothing.
- ThemeManager now replaces theme resources safely instead of attempting to overwrite a potentially frozen WPF resource.
- Dashboard SQLite decimal aggregation remains materialized in .NET.

Default first-run account: admin / admin

Build on Windows with .NET 8 SDK using Build-CashierGold.bat.
