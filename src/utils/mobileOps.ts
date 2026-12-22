import { ApiError, createClient } from '../api';
import type { BranchStatus, MobileEvent, MobileEventsResponse } from '../types';
import { asRec, getStr } from './events';

type MobileClient = ReturnType<typeof createClient>;

export function filterRealBranches(rawBranches: BranchStatus[] | undefined | null): BranchStatus[] {
  const valid = (Array.isArray(rawBranches) ? rawBranches : []).filter((b) => !!b?.code);
  const real = valid.filter((b) => !/test/i.test(b.code || '') && !/test/i.test(b.name || ''));
  return real.length > 0 ? real : valid;
}

function isFallbackStatus(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 400 || err.status === 403 || err.status === 404);
}

function isShopPurchaseExpense(ev: MobileEvent): boolean {
  if (ev.entityType === 'ShopPurchase') return true;
  if (ev.entityType !== 'Expense') return false;
  const p = ev.payload || {};
  const exp = asRec(p.Expense) || asRec(p.expense);
  const cat = getStr(p, 'Category', 'category');
  const desc = getStr(exp, 'Description', 'description') || getStr(p, 'Description', 'description');
  return cat === 'ShopPurchase' || desc.startsWith('شراء منتج للمحل:');
}

function isTraderPaymentExpense(ev: MobileEvent): boolean {
  if (ev.entityType === 'TraderPayment') return true;
  if (ev.entityType !== 'Expense') return false;
  const p = ev.payload || {};
  const exp = asRec(p.Expense) || asRec(p.expense);
  const cat = getStr(p, 'Category', 'category');
  const desc = getStr(exp, 'Description', 'description') || getStr(p, 'Description', 'description');
  return cat === 'TraderPayment' || desc.startsWith('دفع فاتورة لتاجر:');
}

function dedupeAndSort(events: MobileEvent[]): MobileEvent[] {
  const seen = new Map<string, MobileEvent>();
  for (const ev of events) {
    if (ev?.eventId && !seen.has(ev.eventId)) {
      seen.set(ev.eventId, ev);
    }
  }
  return [...seen.values()].sort((a, b) => (b.id || 0) - (a.id || 0));
}

async function fetchPaginatedBranchOps(
  client: MobileClient,
  branchCode: string,
  type: string | undefined,
  opts?: { fromDate?: string; toDate?: string; fromTime?: string; toTime?: string; userName?: string; limit?: number }
): Promise<MobileEventsResponse> {
  const requestedLimit = opts?.limit ?? 300;
  // When caller asks for 1000+ (full catalog / full inventory / full ledger), paginate cleanly via cursor
  const targetMax = requestedLimit >= 1000 ? Math.max(requestedLimit, 10000) : requestedLimit;
  const pageSize = Math.min(targetMax, 1000);
  const all: MobileEvent[] = [];
  let beforeId: number | undefined;

  for (let page = 0; page < 50; page++) {
    const res = await client.mobileOperations(branchCode, type, {
      fromDate: opts?.fromDate,
      toDate: opts?.toDate,
      fromTime: opts?.fromTime,
      toTime: opts?.toTime,
      userName: opts?.userName,
      limit: pageSize,
      beforeId,
    });
    all.push(...res.events);
    // A page can legitimately come back with zero surviving events (eg. every raw row in
    // that server-side window was filtered out by type/date/user) while the server still has
    // more rows to examine further back (hasMore=true, nextBeforeId set). Stopping on an empty
    // page regardless of hasMore defeats the server's own hasMore/nextBeforeId bookkeeping, so
    // only stop once the server actually says there is nothing more to page through.
    if (!res.hasMore || !res.nextBeforeId || all.length >= targetMax) {
      return { branchCode: res.branchCode, events: all, hasMore: res.hasMore, nextBeforeId: res.nextBeforeId };
    }
    beforeId = res.nextBeforeId;
  }
  return { branchCode, events: all, hasMore: true, nextBeforeId: beforeId ?? null };
}

export async function fetchMobileOperationsCompat(
  client: MobileClient,
  branches: BranchStatus[],
  branchCode: string,
  type?: string,
  opts?: { fromDate?: string; toDate?: string; fromTime?: string; toTime?: string; userName?: string; limit?: number }
): Promise<MobileEventsResponse> {
  const target = (branchCode || 'ALL').trim();
  try {
    return await fetchPaginatedBranchOps(client, target, type, opts);
  } catch (err) {
    if (!isFallbackStatus(err)) throw err;
  }

  // No branch is registered yet (branches are now added only via the gold admin
  // account; there is no implicit "MAIN" branch), so there is nothing to query —
  // return an empty result instead of guessing a branch code that does not exist.
  if (target.toUpperCase() === 'ALL' && branches.length === 0) {
    return { branchCode: target, events: [] };
  }

  const branchCodes = target.toUpperCase() === 'ALL' ? branches.map((b) => b.code) : [target];

  if (type === 'Product') {
    for (const code of branchCodes) {
      try {
        return await fetchPaginatedBranchOps(client, code, 'Product', opts);
      } catch (err) {
        if (!isFallbackStatus(err)) throw err;
      }
    }
    return { branchCode: target, events: [] };
  }

  if (type === 'ShopPurchase' || type === 'TraderPayment') {
    const collected: MobileEvent[] = [];
    let anySucceeded = false;
    let lastErr: unknown = null;

    for (const code of branchCodes) {
      try {
        const res = await fetchPaginatedBranchOps(client, code, type, opts);
        collected.push(...res.events);
        anySucceeded = true;
        continue;
      } catch (err) {
        if (!isFallbackStatus(err)) throw err;
        lastErr = err;
      }

      try {
        const expRes = await fetchPaginatedBranchOps(client, code, 'Expense', opts);
        const filtered = expRes.events.filter(
          type === 'ShopPurchase' ? isShopPurchaseExpense : isTraderPaymentExpense
        );
        collected.push(...filtered);
        anySucceeded = true;
      } catch (err) {
        if (!isFallbackStatus(err)) throw err;
        lastErr = err;
      }
    }

    if (!anySucceeded && lastErr) throw lastErr;
    return { branchCode: target, events: dedupeAndSort(collected) };
  }

  if (!type) {
    const collected: MobileEvent[] = [];
    let anySucceeded = false;
    let lastErr: unknown = null;
    const perBranchTypes = ['Sale', 'Return', 'Purchase', 'PurchaseEdit', 'Expense', 'Shift', 'Transfer', 'StockAdjustment'];

    for (const code of branchCodes) {
      try {
        const res = await fetchPaginatedBranchOps(client, code, undefined, opts);
        collected.push(...res.events);
        anySucceeded = true;
        continue;
      } catch (err) {
        if (!isFallbackStatus(err)) throw err;
        lastErr = err;
      }

      const settled = await Promise.all(
        perBranchTypes.map(async (t) => {
          try {
            const res = await fetchPaginatedBranchOps(client, code, t, opts);
            anySucceeded = true;
            return res.events;
          } catch (err) {
            if (!isFallbackStatus(err) && t !== 'PurchaseEdit') throw err;
            lastErr = err;
            return [] as MobileEvent[];
          }
        })
      );
      for (const batch of settled) collected.push(...batch);
    }

    if (!anySucceeded && lastErr) throw lastErr;
    return { branchCode: target, events: dedupeAndSort(collected) };
  }

  const collected: MobileEvent[] = [];
  let anySucceeded = false;
  let lastErr: unknown = null;
  for (const code of branchCodes) {
    try {
      const res = await fetchPaginatedBranchOps(client, code, type, opts);
      collected.push(...res.events);
      anySucceeded = true;
    } catch (err) {
      if (!isFallbackStatus(err)) throw err;
      lastErr = err;
    }
  }
  if (!anySucceeded && lastErr) throw lastErr;
  return { branchCode: target, events: dedupeAndSort(collected) };
}
