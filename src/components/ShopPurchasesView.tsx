import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, RefreshCw, Search, X } from 'lucide-react';
import { createClient } from '../api';
import { tr, trErrMessage } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { asRec, formatDateTime12, getNum, getStr, money } from '../utils/events';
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

export const ShopPurchasesView: React.FC<Props> = ({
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
  const [search, setSearch] = useState('');
  const [events, setEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [formBranch, setFormBranch] = useState(selectedBranch || '');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // A8: stable requestId across retries of the same submission - see utils/idempotency.ts.
  const shopPurchaseRequestIdsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (selectedBranch) {
      setBranchFilter(selectedBranch);
      setFormBranch(selectedBranch);
    }
  }, [selectedBranch]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const st = await client.status();
      const validBranches = filterRealBranches(st.branches);
      setBranches(validBranches);
      if (!formBranch && validBranches[0]?.code) setFormBranch(validBranches[0].code);
      const res = await fetchMobileOperationsCompat(client, validBranches, branchFilter || 'ALL', 'ShopPurchase', { limit: 400 });
      setEvents(res.events);
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر التحميل', 'Failed to load'));
    } finally {
      setLoading(false);
    }
  }, [client, branchFilter, formBranch, english]);

  useEffect(() => {
    load();
  }, [load]);

  const branchNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) m.set(b.code.toUpperCase(), b.name || b.code);
    return m;
  }, [branches]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events
      .map((ev) => {
        const p = ev.payload;
        const exp = asRec(p.Expense) || asRec(p.expense);
        const rawDesc =
          getStr(exp, 'Description', 'description') ||
          getStr(p, 'Description', 'description', 'ProductName', 'productName', 'Name', 'name') ||
          '—';
        const displayDesc = rawDesc.startsWith('شراء منتج للمحل:') ? rawDesc : `شراء منتج للمحل: ${rawDesc}`;
        const total = getNum(exp, 'Amount', 'amount') || getNum(p, 'Total', 'total', 'Amount', 'amount');
        const employee = getStr(p, 'UserName', 'userName', 'EmployeeName', 'employeeName') || session.displayName || session.username || '—';
        const createdAt = getStr(exp, 'CreatedAt', 'createdAt') || getStr(p, 'CreatedAt', 'createdAt') || ev.createdAt;
        return { id: ev.eventId, branchCode: ev.branchCode, description: displayDesc, amount: total, employee, createdAt };
      })
      .filter((r) => !q || r.description.toLowerCase().includes(q) || r.employee.toLowerCase().includes(q));
  }, [events, search, session.displayName, session.username]);

  const totalAmount = useMemo(() => rows.reduce((a, b) => a + b.amount, 0), [rows]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formBranch) return;
    const d = description.trim();
    const amt = Number(amount);
    if (!d) {
      setError(tr(english, 'اكتب وصف الشراء.', 'Enter purchase description.'));
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setError(tr(english, 'أدخل مبلغاً صحيحاً.', 'Enter a valid amount.'));
      return;
    }
    setSubmitting(true);
    setError(null);
    setMessage(null);
    const shopPurchaseKey = JSON.stringify({ b: formBranch, d, amt });
    try {
      const nowIso = new Date().toISOString();
      await client.createMobileOperation({
        requestId: getStableRequestId(shopPurchaseRequestIdsRef, shopPurchaseKey),
        branchCode: formBranch,
        entityType: 'ShopPurchase',
        operation: 'Create',
        payload: {
          ProductName: d,
          Description: `شراء منتج للمحل: ${d}`,
          Quantity: 1,
          Price: amt,
          Total: amt,
          Amount: amt,
          CreatedAt: nowIso,
          UserName: session.username,
          DisplayName: session.displayName,
        },
      });
      clearStableRequestId(shopPurchaseRequestIdsRef, shopPurchaseKey);
      setMessage(tr(english, 'تم تسجيل شراء المنتج للمحل.', 'Shop purchase recorded.'));
      setShowForm(false);
      setDescription('');
      setAmount('');
      await load();
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر التسجيل', 'Failed to record'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'شراء منتج للمحل', 'Shop Purchases')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {isOwner
              ? tr(english, 'مصروف دفعه الكاشير لشراء منتج أو احتياج للمحل، ويُحفظ كاملاً في سجل المصروفات.', 'Shop expense paid by staff; stored in full in Expenses Log.')
              : tr(english, 'معاملات الشفت الحالي فقط — تختفي تلقائياً بعد تقفيل الشفت وتبقى مسجلة لدى المالك.', 'Current open-shift transactions only — cleared automatically once the shift is closed.')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'شراء منتج للمحل', 'Add shop purchase')}
          </button>
          <button type="button" onClick={load} disabled={loading} className="p-2.5 rounded-xl cursor-pointer btn-glass" style={{ color: 'var(--cyan)' }}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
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
            {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'بحث بالوصف أو المستخدم', 'Search description or staff')}</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" style={{ color: 'var(--text-muted)' }} />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr(english, 'ابحث...', 'Search...')} className="w-full rounded-xl ps-9 pe-3.5 py-2 text-xs outline-none glass-input" />
          </div>
        </div>
        <div className="rounded-xl p-3 glass-inset text-end">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي مشتريات المحل', 'Total Shop Purchases')}</div>
          <div className="text-xl font-black mt-0.5 tabular-nums" style={{ color: 'var(--gold)' }}>{money(totalAmount)} {tr(english, 'ج.م', 'EGP')}</div>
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

      <div className="rounded-2xl border glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الوصف', 'Description')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'المبلغ', 'Amount')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'المستخدم', 'User')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr><td colSpan={5} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>{loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد عمليات مسجلة', 'No shop purchases')}</td></tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 px-4 font-bold" style={{ color: 'var(--text-primary)' }}>{r.description}</td>
                    <td className="py-3 px-4">{branchNameMap.get(r.branchCode.toUpperCase()) || r.branchCode}</td>
                    <td className="py-3 px-4 font-extrabold tabular-nums" style={{ color: 'var(--gold)' }}>{money(r.amount)} {tr(english, 'ج.م', 'EGP')}</td>
                    <td className="py-3 px-4 font-semibold">{r.employee}</td>
                    <td className="py-3 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(r.createdAt, english)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dedicated Overlay Modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowForm(false)}>
          <form
            onSubmit={submit}
            className="w-full max-w-md rounded-3xl p-6 border mobile-modal space-y-4"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 50%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>{tr(english, 'شراء منتج للمحل', 'Add Shop Purchase')}</h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25"
                aria-label={tr(english, 'إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <select value={formBranch} onChange={(e) => setFormBranch(e.target.value)} className="w-full rounded-xl px-3.5 py-2.5 text-xs font-semibold outline-none glass-input">
                {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
              </select>
              <input required value={description} onChange={(e) => setDescription(e.target.value)} placeholder={tr(english, 'وصف الشراء', 'Purchase description')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input" />
              <input required type="number" min="0.01" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={tr(english, 'المبلغ', 'Amount')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input tabular-nums" />
            </div>
            <button type="submit" disabled={submitting} className="w-full py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
              {submitting ? tr(english, 'جاري الحفظ...', 'Saving...') : tr(english, 'حفظ عملية شراء المنتج للمحل', 'Save Shop Purchase')}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

