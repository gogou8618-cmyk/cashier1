# Cashier Gold — Security and deployment notes

These settings are required for a secure deployment. Keep all existing production secrets and backup keys; do not rotate them casually.

## Remote proxy

Set `ALLOWED_PROXY_HOSTS` on the Node server to a comma-separated list of exact, lowercase hostnames that the app is allowed to contact through `/api/remote-proxy`.

Example for the current Cashier Gold Worker deployment:

```text
ALLOWED_PROXY_HOSTS=cashier-gold-sync.abdulrahman-gold.workers.dev
```

Use the actual Worker hostname configured for the deployment. Do not include a scheme, path, wildcard, or port. The proxy now fails closed if the list is missing or the hostname is not listed. It accepts HTTPS only on the default port, rejects IP literals and private/reserved DNS results, and does not follow redirects. If another Worker hostname is used, add that exact hostname to the allowlist before using the proxy.

## Android network and backup behavior

The Android manifest disables Android Auto Backup and cleartext HTTP globally. Cloud Worker traffic must use HTTPS. Do not re-enable cleartext traffic globally to work around an HTTP endpoint; migrate that endpoint to HTTPS instead.

## Windows encrypted R2 archives

Two independent pieces of configuration are needed:

- On each Windows installation that uploads or restores a desktop archive, set the user-level environment variable `CASHIERGOLD_BACKUP_KEY` to Base64 encoding of exactly 32 random bytes. The same key must be preserved for that installation's backups and restores. Back up the key securely outside the machine; losing it makes those locally encrypted archives unrecoverable.
- On the Cloudflare Worker, bind the R2 bucket as `BACKUP_BUCKET` and configure a stable Worker secret `BACKUP_KEY` (at least 32 characters). Keep the secret stable; if it has ever been used for existing Worker-encrypted backup records, preserve it or provide the corresponding old key during a planned key rotation.

Example PowerShell command to create a new Windows archive key (run once only, and securely save the printed value):

```powershell
$key = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
[Environment]::SetEnvironmentVariable('CASHIERGOLD_BACKUP_KEY', $key, 'User')
$key
```

Do not run this command again on a machine that already has backups unless you intentionally migrate and retain the previous key.

## Android APK signing continuity

The release workflow no longer silently generates a replacement signing key. It first uses the configured GitHub Actions secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and optionally `ANDROID_KEY_PASSWORD`) or reuses the exact existing signing keystore cached for this repository. If neither is available, the workflow stops rather than producing an APK that cannot update the installed app.

**Important:** GitHub Actions cache is not a permanent key vault. Before distributing APKs broadly, preserve the exact keystore and passwords used by the already-distributed APK as GitHub Actions secrets. Do not create a new keystore and substitute it for the old one. The existing cache-based key must be recovered/exported securely before the cache is ever lost; this source change cannot recover a cache object that GitHub no longer retains.

## Verification boundary

A successful GitHub build and automated test suite do not prove production Cloudflare D1/R2 connectivity, successful real-world restore, multi-device branch synchronization, or installation/update behavior on physical Android devices. Those require deployment credentials and a real test device. Keep a local backup before any restore or schema migration.
