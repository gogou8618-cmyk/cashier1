import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Eye, Plus, RefreshCw, Search, X } from 'lucide-react';
import { createClient } from '../api';
import { tr, trErrMessage } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { formatDateTime12, formatQty, getStr, money, parseSaleEvent, type ParsedSale } from '../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../utils/mobileOps';
import { isOwnerOrAdmin } from '../utils/permissions';
import { clearStableRequestId, getStableRequestId } from '../utils/idempotency';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

interface ReturnDraftLine {
  barcode: string;
  name: string;
  isWeighed: boolean;
  sold: number;
  returned: number;
  remaining: number;
  returnNow: string;
}

const roundQty = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;

const normalizeNumericInput = (raw: string): string =>
  raw
    .trim()
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٫،,]/g, '.');

function toComparableStamp(iso: string): string {
  if (!iso) return '';
  const naive = iso.trim().match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  if (naive) return `${naive[1]}T${naive[2]}`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const ReturnsView: React.FC<Props> = ({
  session,
  english,
  selectedBranch,
  onSelectBranch,
  onSessionUpdate,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const isOwner = isOwnerOrAdmin(session.role);

  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>(selectedBranch || 'ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [fromTime, setFromTime] = useState('');
  const [toTime, setToTime] = useState('');
  const [selectedUser, setSelectedUser] = useState('ALL');
  const [search, setSearch] = useState('');
  const [returnEvents, setReturnEvents] = useState<MobileEvent[]>([]);
  const [saleEvents, setSaleEvents] = useState<MobileEvent[]>([]);
  const [productEvents, setProductEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [detailReturn, setDetailReturn] = useState<ParsedSale | null>(null);

  // Return modal flow
  const [showForm, setShowForm] = useState(false);
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [selectedSale, setSelectedSale] = useState<ParsedSale | null>(null);
  const [draftLines, setDraftLines] = useState<ReturnDraftLine[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // A8 (third external review): without this, a retry after a successful return's response is
  // lost (timeout/dropped connection) would send a brand-new requestId and defeat the server's
  // dedup, double-applying the stock/refund. See utils/idempotency.ts.
  const returnRequestIdsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (selectedBranch) setBranchFilter(selectedBranch);
  }, [selectedBranch]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const st = await client.status();
      const validBranches = filterRealBranches(st.branches);
      setBranches(validBranches);
      const target = branchFilter || 'ALL';
      const [retRes, saleRes, prodRes] = await Promise.all([
        fetchMobileOperationsCompat(client, validBranches, target, 'Return', {
          fromDate: isOwner && fromDate ? fromDate : undefined,
          toDate: isOwner && toDate ? toDate : undefined,
          fromTime: isOwner && fromTime ? fromTime : undefined,
          toTime: isOwner && toTime ? toTime : undefined,
          userName: isOwner && selectedUser !== 'ALL' ? selectedUser : undefined,
          limit: 1000,
        }),
        fetchMobileOperationsCompat(client, validBranches, target, 'Sale', { limit: 1000 }),
        fetchMobileOperationsCompat(client, validBranches, target, 'Product', { limit: 1000 }),
      ]);
      setReturnEvents(retRes.events);
      setSaleEvents(saleRes.events);
      setProductEvents(prodRes.events);
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر تحميل المرتجعات', 'Failed to load returns'));
    } finally {
      setLoading(false);
    }
  }, [client, branchFilter, isOwner, fromDate, toDate, fromTime, toTime, selectedUser, english]);

  useEffect(() => {
    load();
  }, [load]);

  const branchNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) m.set(b.code.toUpperCase(), b.name || b.code);
    return m;
  }, [branches]);

  const weighedMap = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const ev of productEvents) {
      const p = ev.payload;
      const bc = getStr(p, 'Barcode', 'barcode');
      if (bc && !m.has(bc)) m.set(bc, Boolean(p.IsWeighed ?? p.isWeighed));
    }
    return m;
  }, [productEvents]);

  const allReturnsRaw = useMemo(() => returnEvents.map(parseSaleEvent), [returnEvents]);

  const userOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of allReturnsRaw) {
      if (r.cashier && r.cashier !== '—') set.add(r.cashier.trim());
    }
    return [...set].sort();
  }, [allReturnsRaw]);

  const parsedReturns = useMemo(() => {
    return allReturnsRaw.filter((r) => {
      if (isOwner) {
        const stamp = toComparableStamp(r.createdAt);
        const day = stamp.slice(0, 10);
        const hhmm = stamp.slice(11, 16);
        if (selectedUser !== 'ALL' && r.cashier.trim().toLowerCase() !== selectedUser.trim().toLowerCase()) return false;
        if (fromDate) {
          const fromBound = fromTime ? `${fromDate}T${fromTime}` : `${fromDate}T00:00`;
          if (stamp && stamp < fromBound) return false;
        } else if (fromTime && hhmm && hhmm < fromTime) {
          return false;
        }
        if (toDate) {
          const toBound = toTime ? `${toDate}T${toTime}` : `${toDate}T23:59`;
          if (stamp && stamp > toBound) return false;
        } else if (toTime && hhmm && hhmm > toTime) {
          return false;
        }
        void day;
      }
      if (!search.trim()) return true;
      const q = search.trim().toLowerCase();
      return (
        r.invoiceNo.toLowerCase().includes(q) ||
        r.originalInvoiceNo.toLowerCase().includes(q) ||
        r.cashier.toLowerCase().includes(q) ||
        r.items.some((i) => i.name.toLowerCase().includes(q) || i.barcode.toLowerCase().includes(q))
      );
    });
  }, [allReturnsRaw, isOwner, selectedUser, fromDate, toDate, fromTime, toTime, search]);

  const searchableSales = useMemo(() => {
    const q = invoiceSearch.trim().toLowerCase();
    return saleEvents
      .map(parseSaleEvent)
      .filter((s) => !s.isReturn)
      .filter((s) => !q || s.invoiceNo.toLowerCase().includes(q) || s.cashier.toLowerCase().includes(q))
      .slice(0, 200);
  }, [saleEvents, invoiceSearch]);

  const summaryStats = useMemo(() => {
    const grossSales = saleEvents
      .map(parseSaleEvent)
      .filter((s) => !s.isReturn)
      .filter((s) => {
        if (!isOwner) return true;
        const stamp = toComparableStamp(s.createdAt);
        if (fromDate && stamp && stamp < `${fromDate}T${fromTime || '00:00'}`) return false;
        if (toDate && stamp && stamp > `${toDate}T${toTime || '23:59'}`) return false;
        return true;
      })
      .reduce((acc, s) => acc + Math.abs(s.total), 0);
    const totalReturns = parsedReturns.reduce((acc, r) => acc + Math.abs(r.total), 0);
    const netAfterReturns = grossSales - totalReturns;
    return { grossSales, totalReturns, netAfterReturns, count: parsedReturns.length };
  }, [saleEvents, parsedReturns, isOwner, fromDate, toDate, fromTime, toTime]);

  const selectSaleForReturn = (sale: ParsedSale) => {
    setError(null);
    setPendingConfirm(false);
    setSelectedSale(sale);
    const targetInv = sale.invoiceNo.trim();
    const returnedByBarcode = new Map<string, number>();
    for (const r of allReturnsRaw) {
      if (r.originalInvoiceNo.trim() === targetInv && r.branchCode.toUpperCase() === sale.branchCode.toUpperCase()) {
        for (const it of r.items) {
          const bc = it.barcode.trim();
          if (!bc) continue;
          returnedByBarcode.set(bc, roundQty((returnedByBarcode.get(bc) || 0) + Math.abs(it.quantity)));
        }
      }
    }

    const soldByBarcode = new Map<string, { barcode: string; name: string; sold: number }>();
    for (const it of sale.items) {
      const bc = it.barcode.trim();
      if (!bc || !(it.quantity > 0)) continue;
      const cur = soldByBarcode.get(bc);
      if (cur) {
        cur.sold = roundQty(cur.sold + it.quantity);
      } else {
        soldByBarcode.set(bc, { barcode: bc, name: it.name || bc, sold: roundQty(it.quantity) });
      }
    }

    const rows: ReturnDraftLine[] = [...soldByBarcode.values()]
      .map((it) => {
        const already = returnedByBarcode.get(it.barcode) || 0;
        const remaining = roundQty(Math.max(0, it.sold - already));
        return {
          barcode: it.barcode,
          name: it.name,
          isWeighed: weighedMap.get(it.barcode) || false,
          sold: it.sold,
          returned: already,
          remaining,
          returnNow: '0',
        };
      })
      .filter((row) => row.remaining > 0);
    setDraftLines(rows);
    if (rows.length === 0) {
      setError(tr(english, 'كل أصناف هذه الفاتورة مرتجعة بالكامل.', 'All items in this invoice have already been returned.'));
    }
  };

  const validateReturnLines = (): Array<{ barcode: string; quantity: number }> | null => {
    if (!selectedSale) return null;
    const lines: Array<{ barcode: string; quantity: number }> = [];
    for (const row of draftLines) {
      const text = normalizeNumericInput(row.returnNow || '0');
      if (!text || text === '0') continue;
      const qty = roundQty(Number(text));
      if (!Number.isFinite(qty) || qty <= 0) {
        setError(tr(english, `كمية غير صحيحة للصنف: ${row.name}`, `Invalid quantity for: ${row.name}`));
        return null;
      }
      if (!row.isWeighed && !Number.isInteger(qty)) {
        setError(
          tr(
            english,
            `الصنف «${row.name}» غير موزون، فالكمية لازم تكون رقم صحيح.`,
            `«${row.name}» is not weighed; quantity must be a whole number.`
          )
        );
        return null;
      }
      if (qty > row.remaining + 1e-6) {
        setError(tr(english, `الكمية أكبر من المتاح للصنف: ${row.name}`, `Quantity exceeds available for: ${row.name}`));
        return null;
      }
      lines.push({ barcode: row.barcode, quantity: roundQty(Math.min(qty, row.remaining)) });
    }
    if (lines.length === 0) {
      setError(tr(english, 'حدد كمية مرتجع على الأقل.', 'Specify at least one return quantity.'));
      return null;
    }
    return lines;
  };

  const handleRequestConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const valid = validateReturnLines();
    if (!valid) return;
    setPendingConfirm(true);
  };

  const submitReturn = async () => {
    if (!selectedSale) return;
    const valid = validateReturnLines();
    if (!valid) {
      setPendingConfirm(false);
      return;
    }
    setSubmitting(true);
    setError(null);
    setMessage(null);
    const returnKey = JSON.stringify({ b: selectedSale.branchCode, inv: selectedSale.invoiceNo, items: valid });
    try {
      const res = await client.createMobileReturn({
        requestId: getStableRequestId(returnRequestIdsRef, returnKey),
        branchCode: selectedSale.branchCode,
        originalInvoiceNo: selectedSale.invoiceNo,
        items: valid,
      });
      clearStableRequestId(returnRequestIdsRef, returnKey);
      setMessage(
        tr(
          english,
          `تم تنفيذ المرتجع بنجاح. رقم مستند المرتجع: ${res.invoiceNo} (${money(res.total)} ج.م)`,
          `Return #${res.invoiceNo} completed (${money(res.total)} EGP)`
        )
      );
      setSelectedSale(null);
      setDraftLines([]);
      setPendingConfirm(false);
      setShowForm(false);
      await load();
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر تسجيل المرتجع', 'Return failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'المرتجعات وسجل المرتجعات', 'Returns & Returns Log')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {isOwner
              ? tr(english, 'سجل المرتجعات الكامل بالترتيب مع التصفية بالمستخدم والتاريخ والوقت', 'Full chronological returns log with user, date & time filters')
              : tr(english, 'يعرض مرتجعاتك في الشفت المفتوح الحالي فقط — وتختفي تلقائياً عند تقفيل الشفت', 'Shows only your returns for the current open shift — cleared automatically when shift closes')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setShowForm(true);
              setPendingConfirm(false);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'مرتجع مبيعات', 'Add Return')}
          </button>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="p-2.5 rounded-xl cursor-pointer btn-glass"
            style={{ color: 'var(--cyan)' }}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className={`rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-2 ${isOwner ? 'lg:grid-cols-6' : 'lg:grid-cols-2'} gap-3`}>
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع', 'Branch')}</label>
          <select
            value={branchFilter}
            onChange={(e) => {
              setBranchFilter(e.target.value);
              if (e.target.value !== 'ALL') onSelectBranch(e.target.value);
            }}
            className="w-full rounded-xl px-3.5 py-2 text-xs font-semibold outline-none glass-input"
          >
            <option value="ALL">{tr(english, 'كل الفروع', 'All branches')}</option>
            {branches.map((b) => (
              <option key={b.code} value={b.code}>{b.name || b.code}</option>
            ))}
          </select>
        </div>

        {isOwner && (
          <>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'المستخدم', 'User')}</label>
              <select
                value={selectedUser}
                onChange={(e) => setSelectedUser(e.target.value)}
                className="w-full rounded-xl px-3.5 py-2 text-xs font-semibold outline-none glass-input"
              >
                <option value="ALL">{tr(english, 'كل المستخدمين (بالترتيب)', 'All users (chronological)')}</option>
                {userOptions.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'من تاريخ', 'From date')}</label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-full rounded-xl px-3.5 py-2 text-xs outline-none glass-input"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'من وقت', 'From time')}</label>
              <input
                type="time"
                value={fromTime}
                onChange={(e) => setFromTime(e.target.value)}
                className="w-full rounded-xl px-3.5 py-2 text-xs outline-none glass-input"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إلى تاريخ', 'To date')}</label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full rounded-xl px-3.5 py-2 text-xs outline-none glass-input"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إلى وقت', 'To time')}</label>
              <input
                type="time"
                value={toTime}
                onChange={(e) => setToTime(e.target.value)}
                className="w-full rounded-xl px-3.5 py-2 text-xs outline-none glass-input"
              />
            </div>
          </>
        )}

        <div className={isOwner ? 'sm:col-span-2 lg:col-span-6' : ''}>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'بحث برقم المرتجع / الفاتورة / الصنف / الموظف', 'Search return / invoice / item / staff')}</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr(english, 'ابحث...', 'Search...')}
              className="w-full rounded-xl ps-9 pe-3.5 py-2 text-xs outline-none glass-input"
            />
          </div>
        </div>
      </div>

      {/* Net Sales after returns calculation */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-2xl p-4 border glass-card">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>{tr(english, 'عدد المرتجعات', 'Return Count')}</div>
          <div className="text-2xl font-black mt-1 tabular-nums" style={{ color: 'var(--cyan)' }}>{summaryStats.count}</div>
        </div>
        <div className="rounded-2xl p-4 border glass-card">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي المبيعات قبل الخصم', 'Gross Sales')}</div>
          <div className="text-2xl font-black mt-1 tabular-nums" style={{ color: 'var(--text-primary)' }}>{money(summaryStats.grossSales)}</div>
        </div>
        <div className="rounded-2xl p-4 border glass-card" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 40%, var(--border))' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي قيمة المرتجعات', 'Total Returns')}</div>
          <div className="text-2xl font-black mt-1 tabular-nums" style={{ color: 'var(--status-error)' }}>- {money(summaryStats.totalReturns)}</div>
        </div>
        <div className="rounded-2xl p-4 border glass-card-gold">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>{tr(english, 'صافي المبيعات بعد خصم المرتجعات', 'Net Sales After Returns')}</div>
          <div className="text-2xl font-black mt-1 tabular-nums" style={{ color: 'var(--gold)' }}>{money(summaryStats.netAfterReturns)} {tr(english, 'ج.م', 'EGP')}</div>
        </div>
      </div>

      {message && (
        <div className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-online) 50%, transparent)', color: 'var(--status-online)' }}>
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="p-1.5 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0" aria-label={tr(english, 'إغلاق', 'Dismiss')}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1.5 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0" aria-label={tr(english, 'إغلاق', 'Dismiss')}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Returns Log Table */}
      <div className="rounded-2xl border glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'رقم المرتجع', 'Return #')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الفاتورة الأصلية', 'Original Invoice')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الأصناف والكميات المرتجعة', 'Returned Items')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'قيمة المرتجع', 'Return Value')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'المستخدم', 'User')}</th>
                <th className="py-3.5 px-4 text-center font-bold">{tr(english, 'التفاصيل', 'Details')}</th>
              </tr>
            </thead>
            <tbody>
              {parsedReturns.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                    {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد مرتجعات مسجلة', 'No returns recorded')}
                  </td>
                </tr>
              ) : (
                parsedReturns.map((r) => (
                  <tr
                    key={r.eventId}
                    onClick={() => setDetailReturn(r)}
                    className="cursor-pointer"
                  >
                    <td className="py-3 px-4 font-bold font-mono" style={{ color: 'var(--status-error)' }}>{r.invoiceNo}</td>
                    <td className="py-3 px-4 font-mono font-semibold" style={{ color: 'var(--cyan)' }}>{r.originalInvoiceNo || '—'}</td>
                    <td className="py-3 px-4">{branchNameMap.get(r.branchCode.toUpperCase()) || r.branchCode}</td>
                    <td className="py-3 px-4" style={{ color: 'var(--text-primary)' }}>
                      {r.items.map((i) => `${i.name} (${formatQty(i.quantity, weighedMap.get(i.barcode), english)})`).join('، ') || '—'}
                    </td>
                    <td className="py-3 px-4 font-extrabold tabular-nums" style={{ color: 'var(--status-error)' }}>
                      - {money(Math.abs(r.total))} {tr(english, 'ج.م', 'EGP')}
                    </td>
                    <td className="py-3 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(r.createdAt, english)}</td>
                    <td className="py-3 px-4 font-semibold">{r.cashier}</td>
                    <td className="py-3 px-4 text-center">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setDetailReturn(r);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg cursor-pointer btn-glass"
                        style={{ color: 'var(--cyan)' }}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {tr(english, 'عرض', 'View')}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dedicated Return Overlay Modal with red X close button */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowForm(false)}>
          <div
            className="w-full max-w-3xl rounded-3xl p-6 border mobile-modal space-y-4 max-h-[90vh] overflow-y-auto"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
                {tr(english, 'إضافة مرتجع مبيعات', 'Add Sales Return')}
              </h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25"
                aria-label={tr(english, 'إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" style={{ color: 'var(--text-muted)' }} />
              <input
                type="text"
                value={invoiceSearch}
                onChange={(e) => setInvoiceSearch(e.target.value)}
                placeholder={tr(english, 'ابحث برقم الفاتورة الأصلية (مثال: INV-...) أو الكاشير', 'Search original invoice # or cashier')}
                className="w-full rounded-xl ps-9 pe-3.5 py-2.5 text-xs outline-none glass-input"
              />
            </div>

            <div className="max-h-56 overflow-y-auto rounded-xl glass-inset">
              <table className="w-full text-xs glass-table">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'رقم الفاتورة', 'Invoice #')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'التاريخ', 'Date')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الكاشير', 'Cashier')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الإجمالي', 'Total')}</th>
                  </tr>
                </thead>
                <tbody>
                  {searchableSales.length === 0 ? (
                    <tr><td colSpan={5} className="py-6 text-center" style={{ color: 'var(--text-muted)' }}>{tr(english, 'لا توجد فواتير بيع', 'No sales invoices')}</td></tr>
                  ) : (
                    searchableSales.map((s) => {
                      const active = selectedSale?.invoiceNo === s.invoiceNo && selectedSale.branchCode === s.branchCode;
                      return (
                        <tr
                          key={s.eventId}
                          onClick={() => selectSaleForReturn(s)}
                          className="cursor-pointer"
                          style={{
                            backgroundColor: active ? 'color-mix(in srgb, var(--gold) 14%, transparent)' : undefined,
                          }}
                        >
                          <td className="py-2.5 px-3 font-mono font-bold" style={{ color: 'var(--gold)' }}>{s.invoiceNo}</td>
                          <td className="py-2.5 px-3">{branchNameMap.get(s.branchCode.toUpperCase()) || s.branchCode}</td>
                          <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(s.createdAt, english)}</td>
                          <td className="py-2.5 px-3">{s.cashier}</td>
                          <td className="py-2.5 px-3 font-bold tabular-nums">{money(s.total)}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {selectedSale && draftLines.length > 0 && (
              <form onSubmit={handleRequestConfirm} className="rounded-xl p-4 glass-inset space-y-3" style={{ borderColor: 'color-mix(in srgb, var(--cyan) 38%, transparent)' }}>
                <div className="flex items-center justify-between">
                  <div className="text-xs font-extrabold" style={{ color: 'var(--cyan)' }}>
                    {tr(english, 'فاتورة', 'Invoice')} <span className="font-mono">{selectedSale.invoiceNo}</span> ({branchNameMap.get(selectedSale.branchCode.toUpperCase()) || selectedSale.branchCode})
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSale(null);
                      setDraftLines([]);
                      setPendingConfirm(false);
                    }}
                    className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25"
                    aria-label={tr(english, 'إلغاء تحديد الفاتورة', 'Deselect invoice')}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="rounded-xl overflow-x-auto border" style={{ borderColor: 'var(--hairline)' }}>
                  <table className="w-full text-xs glass-table">
                    <thead>
                      <tr style={{ color: 'var(--text-muted)' }}>
                        <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الصنف', 'Product')}</th>
                        <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'المباع', 'Sold')}</th>
                        <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'مرتجع سابقًا', 'Returned')}</th>
                        <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'المتاح للمرتجع', 'Remaining')}</th>
                        <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الكمية المرتجعة الآن', 'Return now')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {draftLines.map((row, idx) => (
                        <tr key={row.barcode}>
                          <td className="py-2.5 px-3 font-semibold">{row.name}</td>
                          <td className="py-2.5 px-3 tabular-nums">{formatQty(row.sold, row.isWeighed, english)}</td>
                          <td className="py-2.5 px-3 tabular-nums" style={{ color: 'var(--text-muted)' }}>{formatQty(row.returned, row.isWeighed, english)}</td>
                          <td className="py-2.5 px-3 font-extrabold tabular-nums" style={{ color: 'var(--cyan)' }}>{formatQty(row.remaining, row.isWeighed, english)}</td>
                          <td className="py-2.5 px-3">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={row.returnNow}
                              onChange={(e) => {
                                const v = e.target.value;
                                setPendingConfirm(false);
                                setDraftLines((prev) => prev.map((line, i) => (i === idx ? { ...line, returnNow: v } : line)));
                              }}
                              className="w-24 rounded-lg px-2.5 py-1.5 text-xs outline-none text-center font-extrabold glass-input tabular-nums"
                              style={{ color: 'var(--gold)' }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {!pendingConfirm ? (
                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
                  >
                    {tr(english, 'تنفيذ المرتجع', 'Confirm Return')}
                  </button>
                ) : (
                  <div className="p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', backgroundColor: 'color-mix(in srgb, var(--status-error) 10%, transparent)' }}>
                    <span style={{ color: 'var(--text-primary)' }}>
                      {tr(english, 'هل تريد تنفيذ هذا المرتجع؟ سيتم إعادة الكمية للمخزون وخصم المبلغ من شيفت اليوم.', 'Confirm return? Quantities will return to stock and deduct from shift cash.')}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setPendingConfirm(false)}
                        className="px-3.5 py-1.5 rounded-lg cursor-pointer btn-glass"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {tr(english, 'تراجع', 'Cancel')}
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={submitReturn}
                        className="inline-flex items-center gap-1 px-4 py-1.5 rounded-lg font-extrabold cursor-pointer disabled:opacity-50"
                        style={{ backgroundColor: 'var(--status-error)', color: '#fff' }}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {submitting ? tr(english, 'جاري التنفيذ...', 'Submitting...') : tr(english, 'تأكيد نهائي', 'Yes, Confirm Return')}
                      </button>
                    </div>
                  </div>
                )}
              </form>
            )}
          </div>
        </div>
      )}

      {/* Return Detail Modal */}
      {detailReturn && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setDetailReturn(null)}>
          <div
            className="w-full max-w-xl rounded-3xl p-6 border mobile-modal space-y-4"
            style={{ borderColor: 'color-mix(in srgb, var(--status-error) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3.5" style={{ borderColor: 'var(--hairline)' }}>
              <div>
                <h3 className="text-base font-extrabold" style={{ color: 'var(--status-error)' }}>
                  {tr(english, 'تفاصيل المرتجع', 'Return Details')} <span className="font-mono">#{detailReturn.invoiceNo}</span>
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {tr(english, 'مرتبط بالفاتورة الأصلية:', 'Original invoice:')} {detailReturn.originalInvoiceNo || '—'} · {formatDateTime12(detailReturn.createdAt, english)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailReturn(null)}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25"
                aria-label={tr(english, 'إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'المستخدم:', 'User:')} <strong style={{ color: 'var(--text-primary)' }}>{detailReturn.cashier}</strong> ·{' '}
              {tr(english, 'الفرع:', 'Branch:')} <strong style={{ color: 'var(--text-primary)' }}>{branchNameMap.get(detailReturn.branchCode.toUpperCase()) || detailReturn.branchCode}</strong>
            </div>
            <div className="rounded-xl overflow-hidden glass-inset">
              <table className="w-full text-xs glass-table">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الصنف', 'Item')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الكمية المرتجعة', 'Returned Qty')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'القيمة', 'Value')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detailReturn.items.map((item, idx) => (
                    <tr key={idx}>
                      <td className="py-2.5 px-3 font-mono">{item.barcode}</td>
                      <td className="py-2.5 px-3 font-medium">{item.name}</td>
                      <td className="py-2.5 px-3 font-bold tabular-nums">{formatQty(item.quantity, weighedMap.get(item.barcode), english)}</td>
                      <td className="py-2.5 px-3 font-extrabold tabular-nums" style={{ color: 'var(--status-error)' }}>{money(item.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-end text-base font-black tabular-nums" style={{ color: 'var(--status-error)' }}>
              {tr(english, 'إجمالي المرتجع:', 'Total Return:')} - {money(Math.abs(detailReturn.total))} {tr(english, 'ج.م', 'EGP')}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};


