# FIX49 — Cloud restore safety-copy file lock

## Change
- Disables Microsoft.Data.Sqlite connection pooling for the restore validation, safety-copy, and restore-to-live connections.
- Validates the extracted backup and the safety database with `PRAGMA integrity_check`.
- The safety archive is created only after the SQLite connections used to create/validate the safety DB are disposed, with pooling disabled to prevent pooled handles from keeping the file locked.
- Keeps the safety ZIP and does not replace the live database if safety-copy validation fails.

## Important verification note
This is a source patch only. It has not been compiled or run in this environment because the .NET SDK is unavailable here. Build and test it before using it for restore. Do not retry restore with an unbuilt/unverified executable. Keep the existing `CashierGold-MAIN_TEST-BEFORE-RESTORE` folder unchanged.
