import type { MutableRefObject } from 'react';

// Returns a requestId that stays STABLE across retries of the same logical submission (same
// key), and only issues a fresh crypto.randomUUID() once a genuinely different submission (a
// different key) comes along. Mirrors the pattern already used for purchase-invoice quantity
// edits (purchaseEditRequestIdsRef in PurchasesView.tsx): without this, a retry after a
// successful save's HTTP response is lost in transit (timeout, dropped connection, app
// backgrounded) would mint a brand-new requestId every attempt, defeating the server's own
// requestId-based idempotency/dedup and creating a genuine duplicate record (a second expense,
// a second return, a second shop purchase, etc.) instead of safely re-affirming the first one.
//
// Call this once per submit attempt, right before sending the request, with a key built from
// the user-editable fields that define "the same submission" (amounts, items, branch, notes...),
// NOT from anything regenerated every call such as `new Date().toISOString()`. Call
// clearStableRequestId(ref, key) after a definite success or when the user discards the draft,
// so a later, intentionally-new submission with the same field values still gets its own id.
export function getStableRequestId(ref: MutableRefObject<Map<string, string>>, key: string): string {
  let id = ref.current.get(key);
  if (!id) {
    id = crypto.randomUUID();
    ref.current.set(key, id);
  }
  return id;
}

export function clearStableRequestId(ref: MutableRefObject<Map<string, string>>, key: string): void {
  ref.current.delete(key);
}
