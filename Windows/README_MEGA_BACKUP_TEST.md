# Cashier Gold FIX48 — MEGA backup test (patched)

## Safe test launch

1. Run `BUILD-FIX48-MEGA-TEST.bat` and wait for `publish\FIX48_MEGA_TEST\CashierGold.App.exe` to be created.
2. For the existing isolated branch test, run `RUN-MEGA-TEST-BRANCH-002.bat` (or `RUN-BRANCH-002.bat`). It uses `%LOCALAPPDATA%\CashierGold-BR002` and uploads files with the `CashierGold_BR002_` prefix.
3. To test a separate MAIN-like profile without touching production MAIN, run `RUN-MEGA-TEST-MAIN.bat`. It uses `%LOCALAPPDATA%\CashierGold-MAIN_TEST` and the `CashierGold_MAIN_TEST_` prefix.
4. Do not use `RUN-BRANCH-MAIN.bat` for isolated backup tests: it intentionally targets the existing production data root `%LOCALAPPDATA%\CashierGold`.
5. The test launchers intentionally refuse to fall back to `publish\win-x64` or another build. This prevents accidentally testing an old executable.

## MEGA configuration

`CONFIGURE-MEGA-TEST.bat` stores MEGA credentials and the 32-byte AES-256 key in the current Windows user's environment. These settings are shared by the user's processes; the local data root, last-upload status, pending queue, local backups, and remote file prefix are profile-specific. Do not delete or replace the existing encryption key while old backups may still be needed.

## What the status means

The Backup page now displays the last verified successful upload timestamp when available, instead of continuing to say "connectivity not tested" after a successful upload. This records the last verified upload; it does not claim that MEGA is reachable at this exact moment. Use **Upload backup to MEGA now** to perform a fresh live test. The uploader downloads the newly uploaded encrypted file and compares SHA-256 before treating it as verified or pruning older cloud backups.

## Safety and verification

- Local databases and backup paths are profile-specific through `CASHIERGOLD_PROFILE`.
- Cloud files are AES-256-GCM encrypted before upload and separated by profile prefix.
- Restore must only be tested against a disposable test profile. Never restore into production MAIN as part of this test.
- The current environment does not have the .NET SDK/MSBuild, so this source patch could not be compiled or tested against a live MEGA account here. Build and live upload verification are still required on the Windows machine.
