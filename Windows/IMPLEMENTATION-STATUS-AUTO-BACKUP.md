# Cashier Gold FIX48 — backup implementation status

This status file describes the current FIX48 MEGA test source. Older Cloudflare Worker/R2 notes from earlier revisions do not describe the active provider in this archive.

## Present in source
- Rolling local backups with SQLite online backup API, archive validation, and current/previous rotation.
- Client-side AES-256-GCM encryption before MEGA upload.
- Upload verification by downloading the uploaded object and comparing SHA-256 before cloud retention pruning.
- Cloud file naming uses `.cgba`, matching the file filter used by restore and retention.
- Pending-upload marker and periodic retry after upload failures.
- Per-profile remote prefixes and a dedicated test folder `CashierGold-Backups-Test`.
- Persisted backup preferences; local/cloud automatic toggles and the selected cloud upload interval are respected.
- A fresh local snapshot and immediate upload request at shift close when cloud auto is enabled.
- Restore confirmation, local pre-restore safety archive, and database integrity validation.
- Backup UI authorization restricted to `gold` or Owner/Admin after login.

## Not verified
- No .NET SDK is available in the current editing environment; the WPF app was not compiled here.
- MEGA authentication and upload/download/retention/restore were not exercised against a real account.
- Metered-network detection is not implemented; the related UI checkbox is disabled in this test source.
- The package remains a test source, not a production-ready executable.

## Required secrets (Windows environment variables)
- `CASHIERGOLD_MEGA_EMAIL`
- `CASHIERGOLD_MEGA_PASSWORD`
- `CASHIERGOLD_BACKUP_KEY` (Base64 of 32 random bytes)
- Optional `CASHIERGOLD_PROFILE` for isolated profiles (e.g. `BR002`)

Never embed secrets in the source or executable. Use a disposable test database/profile for initial upload and restore drills.
