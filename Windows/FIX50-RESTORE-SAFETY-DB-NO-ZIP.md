# FIX50 – MEGA restore safety-copy lock workaround

This patch changes only the restore safety-copy stage in `src/CashierGold.App/BackupPage.xaml.cs`.

- The current database is copied through SQLite's backup API into a uniquely named standalone `.db` file.
- The safety database is checked with `PRAGMA integrity_check` before restore can continue.
- The restore path no longer reopens that safety database through `ZipFile.CreateEntryFromFile`, the operation associated with the reported Windows sharing violation.
- A validated `CashierGold_PreRestore_*.db` file is retained in the profile's `Backups` folder and is not deleted by the restore cleanup.
- If creation or validation fails, restore stops before replacing the current database and the incomplete safety file is cleaned up.

Build using `BUILD-FIX48-MEGA-TEST.bat`. Output remains `publish\\FIX48_MEGA_TEST`.

Important: this is a source patch. Build success must be confirmed on the user's machine. Test only with `CASHIERGOLD_PROFILE=MAIN_TEST` and preserve the external `CashierGold-MAIN_TEST-BEFORE-RESTORE` copy. Do not use production or BR002 data for the test.
