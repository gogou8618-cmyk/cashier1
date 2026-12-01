# FIX43 Branch isolation changes

- Main launcher preserves the existing `%LOCALAPPDATA%\CashierGold` production data folder.
- BR002 launcher uses `%LOCALAPPDATA%\CashierGold-BR002`.
- Startup log directory follows `AppDataPaths.Root`.
- EF model seed data no longer hardcodes MAIN into every new profile; startup initializer creates profile-appropriate defaults.
- BR002 startup forces its own `BranchCode` in settings.
- Sync stops on a branch-code mismatch instead of falling back to the first branch.
- Launcher checks the actual win-x64 publish folder.

Build/test note: this archive was source-reviewed and patched in the current environment. A Windows WPF/.NET build was not run here, so do not treat it as a compiled release until `Build-CashierGold.bat` completes successfully on Windows.

- Existing product sale price editing is read-only in BR002 and for non-owner roles; a main-profile owner price change is queued as a Product Upsert for sync. This is client-side enforcement; server-side authorization should be added before exposing the sync server to untrusted networks.
