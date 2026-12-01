FIX27 BUILD FIX

The FIX26 archive accidentally overwrote CashierGold.App.csproj with PowerShell script content, causing MSB4025 at line 1. FIX27 restores a valid WPF project file.

The Infrastructure project-reference build path is removed from the App build: the four Infrastructure .cs files are compiled directly into CashierGold.App, with the required EF Core packages added to the App project. This bypasses the recurring MSB3030 failure in CashierGold.Infrastructure.
