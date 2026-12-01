# FIX38 — Sync delivery acknowledgement hardening

## Changes
- The sync server now returns `acceptedEventIds` for events it has stored or already has, scoped to the configured company.
- The desktop client marks only queue rows whose event IDs were explicitly acknowledged by the server as synced.
- A successful HTTP status without a valid acknowledgement no longer clears the pending queue.
- Re-sending an already stored event is treated idempotently and acknowledged again.

## Important limits
This hardens the push/acknowledgement leg only. It does **not** mean every entity type is fully replicated. The current client apply path still implements only Branch Upsert, Product Upsert, and Sale Create. Purchases, transfers, returns, product edits/deletes, supplier payments, shop purchases, stock reconciliation, and full conflict resolution still need implementation and testing.

## Test plan
1. Run the SyncServer and configure the same Company Code and Sync Key on two test installs.
2. Disconnect branch A from the server, create a supported test operation, and confirm it remains pending.
3. Reconnect, sync, and confirm the server acknowledges the event and the queue row becomes synced.
4. Repeat the same push to confirm duplicate delivery is acknowledged without duplicate event storage.
5. Use an incorrect Company Code and verify the event is not acknowledged and remains pending.
6. Pull on branch B and confirm supported event application; inspect unsupported event types separately.
7. Build the full solution and run the two-branch test before production deployment.

The server must be deployed over HTTPS with a strong secret Sync Key; replace the sample key in appsettings before deployment.
