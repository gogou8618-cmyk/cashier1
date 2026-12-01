Cashier Gold - Official Sale Release 1.2.4

Final fixes in this package:
- Fixed the C# interpolation parser error in PosPage.xaml.cs caused by a conditional expression inside string interpolation.
- Fixed the same interpolation pattern in ReportsPage.xaml.cs.
- Kept the warehouse-aware POS flow and stock quantity validation.
- Kept the active navigation-section highlight.
- Kept light/dark theme resources and button states.
- Updated the main navigation branding to use a larger Cashier Gold mark.
- Rebuilt the application logo/icon from the transparent CG + crown artwork with no surrounding frame.
- SetupBootstrapper closes a running Cashier Gold process before replacing files and creates the desktop shortcut.
- The package is source-ready for the Windows build script; the final Windows EXE/Setup must be produced on Windows with the .NET 8 SDK.
