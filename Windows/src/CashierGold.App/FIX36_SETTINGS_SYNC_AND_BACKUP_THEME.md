Cashier Gold FIX36 — Settings & Backup UI

Changes:
- Backup page now uses the application's DynamicResource theme brushes instead of fixed dark colors, so cards, text, borders, and the activity grid follow both light and dark themes.
- Settings & Sync page keeps the existing app shell and receipt-settings area unchanged, and adds a status dashboard for server connection, branch configuration, last operation, and sync status.
- Settings & Sync now records timestamped connection tests, sync attempts, and configuration saves to the local activity log at %LOCALAPPDATA%\\CashierGold\\settings-sync-activity.log.
- Dashboard status deliberately distinguishes configured server details from a connection that was actually tested; it does not claim connectivity before a successful test.

Validation:
- Both edited XAML files parsed as valid XML.
- A full .NET build could not be run in this environment because the dotnet SDK is unavailable. Build and run verification is still required on the Windows build machine.
- Google Drive automatic scheduling and cross-branch sync service behavior are not reimplemented by this UI-focused change; existing services remain in place.
