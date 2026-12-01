# FIX39 — Safer sync pull and branch-local data boundaries

This update is a first hardening step, not a production-ready multi-branch release.

## Changes
- The client no longer advances `LastServerEventId` before a remote event is applied.
- If an event type is unsupported or its payload is incomplete, the client stops and leaves the persisted cursor unchanged instead of silently skipping the event.
- Branch upserts update an existing branch's name/address/active state and create a local warehouse for newly received branches.
- Shared product upserts now synchronize barcode, SKU, name, sale price, and active state. Purchase price and minimum-stock threshold remain local to each branch.
- Remote sale replay detection checks invoice number within the branch, not globally, since different branches can reuse invoice numbering.
- Remote sale import validates branch, warehouse, user, and every product before applying it, then uses a database transaction for sale items and stock movements.

## Important limits still remaining
- The app does not yet have a complete owner-only shared-price edit workflow. Product edit paths must be consolidated and protected, and every approved price change must enqueue a shared catalog event.
- Purchases, returns, transfers, expenses/vendor payments, shop purchases, deletes, branch heartbeat/online status, employee branch reassignment, and consolidated dashboards are not fully synchronized/implemented by this change.
- The current pull protocol is cursor-based; an unsupported event intentionally blocks later events until support is implemented. This is safer than data loss but must be addressed before live use.
- The server still requires secure deployment (HTTPS, strong secret, firewall, persistent storage, independent backups) and a multi-branch test plan.
- No build or two-branch runtime test is claimed. A .NET SDK was not available in the working environment during this edit.

## Suggested validation before production
1. Build the solution with the .NET 8 SDK.
2. Test duplicate push/retry and verify only acknowledged local queue rows become synced.
3. Test a product update from branch A, then confirm barcode/name/sale price in branch B without changing branch B stock or purchase price.
4. Test same invoice number on two branches.
5. Inject an unsupported event and verify the cursor does not advance past it.
6. Test interrupted sync and restore from a separate backup.
