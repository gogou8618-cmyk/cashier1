# Cashier Gold — MEGA backup safety test

## Existing account and folder

- Reuse the already configured MEGA account and its existing folder.
- Existing folder: `CashierGold-Backups` (known folder handle: `bD4XRaYQ`).
- Do not create a new account or replacement folder.
- Do not delete older remote copies manually.
- Keep the existing `CASHIERGOLD_BACKUP_KEY`; older backups may depend on it.

## Safe test profiles

1. Use a disposable Windows profile such as `CASHIERGOLD_PROFILE=BR002` or a dedicated test profile.
2. Confirm that the application data root is the test profile before creating or restoring backups.
3. Test upload only after verifying that the existing MEGA folder is found.
4. Test restore only into the same disposable profile. Never use production MAIN for restore testing.

## Required regression checks

- A blank snapshot must not replace a data-bearing Current or Previous backup.
- A corrupt/empty Current archive must not overwrite a data-bearing Previous archive.
- Manual MEGA upload must create a fresh archive without rotating local backups when LocalAuto is disabled.
- Two uploads created within one second must receive distinct remote names.
- Retention must keep the exact newly uploaded and SHA-256-verified MEGA node.
- A settings-file failure during restore must roll back the database and settings together.

## Security and limitations

- Archives are encrypted locally with AES-256-GCM before upload.
- The exact uploaded object is downloaded and SHA-256 checked before retention cleanup.
- The uploader reuses the existing MEGA folder and refuses to create a replacement folder.
- D1 remains part of Worker login/synchronization. New D1 cloud backup snapshot writes are disabled; historical D1 records are retained and not deleted.
- A successful CI build does not prove a live MEGA connection. Live upload/download/restore verification must be performed against a disposable profile using the existing account.
