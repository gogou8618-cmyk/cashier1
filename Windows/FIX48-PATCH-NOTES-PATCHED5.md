# PATCHED5 — MEGA environment-variable lookup fix

- Updated `CloudBackupUploader` to read MEGA email, password, and AES key from the current process environment first, then fall back to the Windows current-user environment variables.
- This addresses the observed case where the variables exist under Windows User environment settings but the launched app reports `backup is not configured`.
- No credential values or encryption keys are embedded in source or archive.
- Existing UI and data paths are unchanged.

## Validation

- Source-level replacement checked in this archive.
- A .NET 8 build and live MEGA upload could not be run in this environment; run `BUILD-FIX48-MEGA-TEST.bat` on the Windows test PC, then test upload.
- Keep the test isolated; do not restore over production or BR002 data.
