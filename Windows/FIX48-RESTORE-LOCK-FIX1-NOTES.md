Cashier Gold FIX48 — MEGA restore lock fix (test only)

Change:
- Restore no longer reuses the fixed Backups\pre-restore.tmp.db filename.
- Each restore attempt uses a unique temporary restore database and unique pre-restore safety database name.
- The current database is still backed up using SQLite BackupDatabase before restoring.
- Temporary files created by this invocation are cleaned up in finally; generated safety ZIP files are retained.
- settings.json is written to a unique temporary file and moved into place after extraction.

Build:
1. Run BUILD-FIX48-MEGA-TEST.bat on Windows with .NET 8 SDK.
2. Launch only with RUN-MEGA-TEST-MAIN.bat for MAIN_TEST data.
3. Confirm the app displays profile MAIN_TEST before attempting restore.

Safety:
- Test build/source only. Do not use production MAIN or BR002 launchers for this test.
- Keep the existing CashierGold-MAIN_TEST-BEFORE-RESTORE folder unchanged.
- This package was patched at source level in the current environment; a Windows .NET build and restore test have NOT been run here. Review build output before testing.
