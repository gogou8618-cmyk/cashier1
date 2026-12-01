# Cashier Gold FIX48 — MEGA backup test source

This archive is the current **source-only backup test candidate**. It is not a production installer or verified executable. The Windows WPF project must be built and tested with the .NET 8 SDK on Windows.

## Backup functionality in this revision
- Rolling local current/previous backups using SQLite's online backup API.
- SQLite integrity validation for automatic snapshots.
- MEGA cloud backup through the .NET `MegaApiClient` library (MEGAcmd is not required).
- AES-256-GCM encryption before upload and SHA-256 verification by downloading the uploaded encrypted object.
- Per-profile remote naming and retention of the latest two verified encrypted backups.
- Retry marker for failed uploads and cloud upload request on shift close.
- Backup settings persist and the local/cloud automatic toggles and cloud schedule affect automatic backup behavior.
- Backup/restore tools remain restricted to signed-in `gold` or Owner/Admin users.

## Build
Run `BUILD-FIX48-MEGA-TEST.bat` on Windows with .NET 8 SDK installed. Output: `publish\FIX48_MEGA_TEST`.

## Configuration
Run `CONFIGURE-MEGA-TEST.bat` to configure the MEGA email/password and generate a key if no key exists. The script stores the password in the current Windows user environment; use a dedicated test MEGA account on a non-shared Windows account. The key must be saved separately in a secure place. `CASHIERGOLD_PROFILE` is optional and isolates test profiles (unset = MAIN, `BR002` = second test profile).

Do not use a real shop database for initial upload/restore testing. Do not consider this package production-ready until the Windows build, MEGA upload verification, retention, and restore tests pass. The unmetered-network option is disabled because metered-network detection is not implemented in this test build.
