# Cashier Gold FIX40 — Sync server security hardening

This package is based on FIX39 and retains its safer pull cursor behavior. It adds server-side guardrails; it does not claim the complete multi-branch feature set is finished.

## Changes in FIX40
- Production startup refuses the known placeholder sync key and keys shorter than 32 characters.
- Production startup refuses the default mobile `admin` password hash.
- Push, pull, and company-info endpoints check that the company header matches the company configured on the server.
- Push batches are capped at 200 events and individual event payloads at 1 MB.
- Pull rejects negative cursors and invalid/oversized branch codes; response batch size is capped at 200.
- Existing FIX39 behavior is retained: the client only acknowledges events the server confirms, and stops without advancing its cursor when it encounters an event it cannot safely apply.

## Before hosting publicly
1. Back up the current branch database and keep the backup separate from the app folder.
2. In `SyncServer/appsettings.json` (or environment-specific configuration), set a unique company code, a random sync key of at least 32 characters, and a new mobile admin password hash. Never use the example credentials publicly.
3. Use HTTPS through a reverse proxy; do not expose a database port to the internet. Restrict firewall access to HTTPS and administer the host securely.
4. Configure persistent database storage and independent automated backups. Test restoring a backup before connecting live branches.
5. Keep each branch's `BranchCode` unique within the company. All branches use the same server URL, company code, and sync key.

## Existing branch data
- Do not replace the existing branch database with an empty database to apply this update.
- Extract and test this source in a separate folder. Back up the live database before installing any build.
- Server-side event storage is separate from the local POS database. A deployment needs a deliberate initial catalog/bootstrap plan so existing products are available on both branches without replaying or duplicating old sales.

## Still not complete — do not treat as production-ready
The following are not fully implemented end-to-end in this package: synchronization of purchases, returns, transfers, expenses, vendor payments, shop purchases and delete operations; a complete owner-only shared-price editing flow; employee reassignment between branches; branch heartbeat/online status; and consolidated company dashboards. An unsupported event deliberately blocks the pull cursor rather than being skipped, so those event types must be implemented before enabling them in live workflows.

## Validation status
The working environment did not have the .NET SDK available, so this archive has not been compiled or run against two real branches here. Build and multi-branch tests are still required before production deployment.
