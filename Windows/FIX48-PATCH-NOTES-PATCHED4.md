# FIX48 PATCHED4 — test-launch safety and truthful MEGA status

- Added strict test launchers that only start `publish\FIX48_MEGA_TEST\CashierGold.App.exe`; they never silently fall back to the generic `win-x64` executable.
- Added isolated `MAIN_TEST` profile launcher so MEGA testing cannot accidentally point at the production `MAIN` database.
- Changed `RUN-BRANCH-002.bat` to route to the strict BR002 test launcher.
- Backup status now displays the persisted last verified upload timestamp, data root, and profile. It no longer shows "connectivity not tested" after a verified successful upload has been recorded. It clearly distinguishes last verified upload from a fresh live connection test.
- Kept the existing MEGA account variables and encryption key intact; no credentials or keys are embedded in source.
- Existing `RUN-BRANCH-MAIN.bat` remains the production MAIN launcher by design. Do not use it for isolated MEGA testing.

Validation performed here: archive contents and source/static checks only. The current environment has no `dotnet` command, so compile, Windows launch, and real MEGA upload/download/restore tests could not be run here. Do not treat this source package as a production release until those checks pass.
