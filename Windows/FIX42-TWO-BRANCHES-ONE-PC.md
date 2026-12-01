# FIX43 — Isolated local branch instances on one PC

This package keeps the existing production installation on `%LOCALAPPDATA%\CashierGold` when started through `RUN-BRANCH-MAIN.bat` (the launcher intentionally clears `CASHIERGOLD_PROFILE`). The second test branch uses `%LOCALAPPDATA%\CashierGold-BR002` through `RUN-BRANCH-002.bat`. Database, settings, local backup files, OAuth tokens, receipt-logo copies, and startup logs use the selected profile data root.

## Important
- This is a corrected source package, not a prebuilt executable. Build/publish it on Windows with .NET 8 using `Build-CashierGold.bat`; the existing installed EXE will not gain these changes until rebuilt.
- The branch-002 profile is initialized as branch code `BR-002`. The sync service now stops if its configured branch code does not exist; it no longer silently falls back to the first branch.
- If an old BR002 test database contains the old default `MAIN` branch, it is relabeled only when no operational data exists. If operational data is detected, startup stops to protect it. Do not delete the database or copy the live MAIN database into BR002.
- Both local profiles can still be configured to use the same sync server/company/key, with branch codes `MAIN` and `BR-002`. Server availability and all sync entity types must be tested separately before real sales.
- Start with test products and sales only.
