# FIX48 MEGA test source — patch notes

This is a patch candidate based on `CashierGold_FIX48_MEGA_BACKUP_TEST_SOURCE.zip`.

## Corrected
- Fixed a remote object naming mismatch: the previous uploader staged a file named `.cgba.tmp` but then searched, restored, and retained only `.cgba`. The upload staging filename now ends in `.cgba`, matching MegaApiClient's uploaded filename and the filters used for download/retention.
- Persisted a single MEGA last-success timestamp for manual, automatic, retry, and shift-close uploads; retry throttling also loads the previous success timestamp after app restart.
- A failed manual upload now leaves a pending marker for retry; the local backup is retained.
- Backup settings now load on opening the page and local-auto/cloud-auto/schedule preferences affect automatic behavior.
- Shift close creates a fresh validated local snapshot and requests cloud upload only if snapshot creation succeeded; opening a shift no longer forces a cloud upload.
- Manual local backup validates the SQLite snapshot with `PRAGMA integrity_check` and cleans temporary snapshot/archive files on failure.
- Corrected stale Cloudflare/Worker wording and old startup docs that described this MEGA test source inaccurately.
- Added a Windows build script and an optional MEGA environment setup helper. The helper stores credentials in the current Windows user's environment; use a dedicated test MEGA account on a non-shared Windows account.

## Explicit limitations
- Not compiled in this environment because the .NET SDK/MSBuild are unavailable here.
- No live MEGA login, upload, retention, download, or restore was run.
- The metered-network checkbox is disabled; network-cost detection is not implemented in this source.
- This remains a test source candidate, not a production release.
