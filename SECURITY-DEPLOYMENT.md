# Cashier Gold — Security and deployment notes

Keep all existing production secrets, MEGA credentials, and encryption keys. Do not rotate or regenerate them casually.

## Remote proxy

Set `ALLOWED_PROXY_HOSTS` on the Node server to a comma-separated list of exact, lowercase hostnames that the app is allowed to contact through `/api/remote-proxy`.

Example for the current Cashier Gold Worker deployment:

```text
ALLOWED_PROXY_HOSTS=cashier-gold-sync.abdulrahman-gold.workers.dev
```

Use the actual Worker hostname configured for the deployment. Do not include a scheme, path, wildcard, or port. The proxy fails closed if the list is missing or the hostname is not listed. It accepts HTTPS only on the default port, rejects IP literals and private/reserved DNS results, and does not follow redirects.

## Windows desktop backups — MEGA

The active Windows desktop backup provider is MEGA, not Cloudflare R2. The desktop creates and validates the local archive, encrypts it on the Windows machine with AES-256-GCM, then uploads only the encrypted payload to the existing MEGA backup folder. The uploader verifies the remote SHA-256 and keeps the two most recent verified cloud copies. The local rolling backups remain independent of MEGA availability.

Each Windows installation needs these user-level environment variables:

- `CASHIERGOLD_MEGA_EMAIL`: the current email address for the existing MEGA account.
- `CASHIERGOLD_MEGA_PASSWORD`: the password for that same account.
- `CASHIERGOLD_BACKUP_KEY`: Base64 encoding of exactly 32 random bytes, used to encrypt and decrypt the backup archive.

The same encryption key must be retained to restore existing backups. Do not generate a replacement key on a machine that already has backups. If an intentional key migration is performed, preserve the old key as `CASHIERGOLD_BACKUP_KEY_OLD` until all archives encrypted with it are no longer needed. The old key is a fallback for decrypting older archives; it is not a replacement for the current key.

The app reads process-level variables first and then the Windows user-level variables. Close and reopen Cashier Gold after changing them. A configured status only confirms that local settings are present; it does not prove MEGA authentication or upload connectivity. The manual upload must complete and report remote verification before treating the cloud backup as healthy.

Do not create a new MEGA account or a replacement folder as a troubleshooting step. Preserve the existing MEGA account and folder.

Cloudflare R2 is intentionally not used for Windows desktop backups. No `BACKUP_BUCKET` binding or Worker `BACKUP_KEY` is required for this MEGA desktop backup path. Cloudflare D1 stores live synchronization/authentication data; the Worker rejects new D1 backup snapshots, so D1 is not a backup provider and does not replace the Windows MEGA archive.

## Android network and backup behavior

The Android manifest disables Android Auto Backup and cleartext HTTP globally. Cloud Worker traffic must use HTTPS. Do not re-enable cleartext traffic globally to work around an HTTP endpoint; migrate that endpoint to HTTPS instead.

## Android APK signing continuity

The release workflow uses the configured GitHub Actions secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and optionally `ANDROID_KEY_PASSWORD`) or reuses the exact existing signing keystore cached for this repository. If neither is available, the workflow stops rather than silently generating a replacement key.

GitHub Actions cache is not a permanent key vault. Before distributing APKs broadly, preserve the exact keystore and passwords used by the already-distributed APK as GitHub Actions secrets. Do not create a new keystore and substitute it for the old one. Confirm the signing certificate fingerprint matches the currently installed/distributed app before relying on upgrade installation.

## Verification boundary

A successful GitHub build and automated test suite do not prove production Cloudflare D1 connectivity, successful real-world MEGA login/upload/download/decryption/restore, multi-device branch synchronization, or installation/update behavior on physical Windows and Android devices. Those require the real credentials and test devices. Keep a verified local backup before any restore or schema migration.
