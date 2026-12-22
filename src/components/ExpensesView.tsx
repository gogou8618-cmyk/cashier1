import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, RefreshCw, Search, Wallet, X } from 'lucide-react';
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

type ExpenseCategoryKey = 'ShopPurchase' | 'TraderPayment' | 'General';

export const ExpensesView: React.FC<Props> = ({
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
  const [typeFilter, setTypeFilter] = useState<'ALL' | ExpenseCategoryKey>('ALL');
  const [userFilter, setUserFilter] = useState<string>('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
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
  const expenseRequestIdsRef = useRef<Map<string, string>>(new Map());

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
      const res = await fetchMobileOperationsCompat(client, validBranches, branchFilter || 'ALL', 'Expense', {
        fromDate: isOwner && fromDate ? fromDate : undefined,
        toDate: isOwner && toDate ? toDate : undefined,
        userName: isOwner && userFilter !== 'ALL' ? userFilter : undefined,
        limit: 600,
      });
      setEvents(res.events);
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر تحميل المصروفات', 'Failed to load expenses'));
    } finally {
      setLoading(false);
    }
  }, [client, branchFilter, formBranch, isOwner, fromDate, toDate, userFilter, english]);

  useEffect(() => {
    load();
  }, [load]);

  const branchNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) m.set(b.code.toUpperCase(), b.name || b.code);
    return m;
  }, [branches]);

  const allParsed = useMemo(() => {
    return events.map((ev) => {
      const p = ev.payload;
      const exp = asRec(p.Expense) || asRec(p.expense);
      const desc =
        getStr(exp, 'Description', 'description') ||
        getStr(p, 'Description', 'description', 'Name', 'name') ||
        '—';
      const rawCat = getStr(p, 'Category', 'category');
      let categoryKey: ExpenseCategoryKey = 'General';
      if (rawCat === 'ShopPurchase' || desc.startsWith('شراء منتج للمحل:')) {
        categoryKey = 'ShopPurchase';
      } else if (rawCat === 'TraderPayment' || desc.startsWith('دفع فاتورة لتاجر:')) {
        categoryKey = 'TraderPayment';
      }
      const amt = getNum(exp, 'Amount', 'amount') || getNum(p, 'Amount', 'amount', 'Total', 'total');
      const user =
        getStr(p, 'UserName', 'userName', 'EmployeeName', 'employeeName', 'CashierName', 'cashierName') ||
        session.displayName ||
        session.username ||
        '—';
      const createdAt = getStr(exp, 'CreatedAt', 'createdAt') || getStr(p, 'CreatedAt', 'createdAt') || ev.createdAt;
      return {
        id: ev.eventId,
        branchCode: ev.branchCode,
        categoryKey,
        description: desc,
        amount: amt,
        user,
        createdAt,
      };
    });
  }, [events, session.displayName, session.username]);

  const userOptions = useMemo(() => {
    const s = new Set<string>();
    for (const r of allParsed) {
      if (r.user && r.user !== '—') s.add(r.user.trim());
    }
    return [...s].sort();
  }, [allParsed]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allParsed.filter((r) => {
      if (typeFilter !== 'ALL' && r.categoryKey !== typeFilter) return false;
      if (isOwner && userFilter !== 'ALL' && r.user.trim().toLowerCase() !== userFilter.trim().toLowerCase()) return false;
      const day = (r.createdAt || '').slice(0, 10);
      if (isOwner && fromDate && day && day < fromDate) return false;
      if (isOwner && toDate && day && day > toDate) return false;
      if (!q) return true;
      return r.description.toLowerCase().includes(q) || r.user.toLowerCase().includes(q);
    });
  }, [allParsed, typeFilter, isOwner, userFilter, fromDate, toDate, search]);

  const totalAmount = useMemo(() => rows.reduce((a, b) => a + b.amount, 0), [rows]);

  const typeLabel = (k: ExpenseCategoryKey) => {
    if (k === 'ShopPurchase') return tr(english, 'شراء منتج للمحل', 'Shop Purchase');
    if (k === 'TraderPayment') return tr(english, 'دفع فاتورة لتاجر', 'Trader Payment');
    return tr(english, 'مصروف عام', 'General Expense');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetBranch = formBranch || selectedBranch || branches[0]?.code || '';
    const d = description.trim();
    const amt = Number(amount);
    if (!targetBranch) {
      setError(tr(english, 'لا يوجد فرع مسجل بعد. اطلب من حساب الإدارة (جولد) إضافة فرع أولاً.', 'No branch is registered yet. Ask the gold admin account to add a branch first.'));
      return;
    }
    if (!d) {
      setError(tr(english, 'اكتب وصف المصروف.', 'Enter expense description.'));
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setError(tr(english, 'أدخل مبلغاً صحيحاً.', 'Enter a valid amount.'));
      return;
    }
    setSubmitting(true);
    setError(null);
    setMessage(null);
    const expenseKey = JSON.stringify({ b: targetBranch, d, amt });
    try {
      const nowIso = new Date().toISOString();
      const staff = session.displayName || session.username;
      await client.createMobileOperation({
        requestId: getStableRequestId(expenseRequestIdsRef, expenseKey),
        branchCode: targetBranch,
        entityType: 'Expense',
        operation: 'Create',
        payload: {
          Expense: {
            Description: d,
            Amount: amt,
            CreatedAt: nowIso,
          },
          Description: d,
          Amount: amt,
          CreatedAt: nowIso,
          BranchCode: targetBranch,
          UserName: staff,
          EmployeeName: staff,
        },
      });
      clearStableRequestId(expenseRequestIdsRef, expenseKey);
      setMessage(tr(english, 'تم تسجيل المصروف ومزامنته مع الفرع.', 'Expense recorded and synced.'));
      setShowForm(false);
      setDescription('');
      setAmount('');
      await load();
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر تسجيل المصروف', 'Failed to record expense'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'سجل المصروفات', 'Expenses Log')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'السجل الموحد لشراء منتجات المحل ومدفوعات التجار والمصروفات العامة مع اسم المستخدم والوقت', 'Unified log combining shop purchases, trader payments & general expenses with user and time')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'إضافة مصروف', 'Add Expense')}
          </button>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="p-2.5 rounded-xl cursor-pointer btn-glass"
            style={{ color: 'var(--cyan)' }}
            title={tr(english, 'تحديث', 'Refresh')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {message && (
        <div
          className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2"
          style={{ borderColor: 'color-mix(in srgb, var(--status-online) 50%, transparent)', color: 'var(--status-online)' }}
        >
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="p-1.5 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0" aria-label={tr(english, 'إغلاق', 'Dismiss')}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div
          className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2"
          style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1.5 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0" aria-label={tr(english, 'إغلاق', 'Dismiss')}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Filters */}
      <div className={`rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-2 ${isOwner ? 'lg:grid-cols-6' : 'lg:grid-cols-3'} gap-3 items-end`}>
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع', 'Branch')}</label>
          <select
            value={branchFilter}
            onChange={(e) => {
              setBranchFilter(e.target.value);
              if (e.target.value !== 'ALL') onSelectBranch(e.target.value);
            }}
            className="w-full rounded-xl px-3 py-2 text-xs font-semibold outline-none glass-input"
          >
            <option value="ALL">{tr(english, 'كل الفروع', 'All branches')}</option>
            {branches.map((b) => (
              <option key={b.code} value={b.code}>
                {b.name || b.code}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'نوع العملية', 'Type')}</label>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'ALL' | ExpenseCategoryKey)}
            className="w-full rounded-xl px-3 py-2 text-xs font-semibold outline-none glass-input"
          >
            <option value="ALL">{tr(english, 'كل المصروفات', 'All types')}</option>
            <option value="ShopPurchase">{tr(english, 'شراء منتج للمحل', 'Shop Purchase')}</option>
            <option value="TraderPayment">{tr(english, 'دفع فاتورة لتاجر', 'Trader Payment')}</option>
            <option value="General">{tr(english, 'مصروف عام', 'General Expense')}</option>
          </select>
        </div>
        {isOwner && (
          <>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'المستخدم', 'User')}</label>
              <select
                value={userFilter}
                onChange={(e) => setUserFilter(e.target.value)}
                className="w-full rounded-xl px-3 py-2 text-xs font-semibold outline-none glass-input"
              >
                <option value="ALL">{tr(english, 'كل المستخدمين', 'All users')}</option>
                {userOptions.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'من تاريخ', 'From date')}</label>
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-full rounded-xl px-3 py-2 text-xs outline-none glass-input" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إلى تاريخ', 'To date')}</label>
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-full rounded-xl px-3 py-2 text-xs outline-none glass-input" />
            </div>
          </>
        )}
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'بحث بالوصف أو المستخدم', 'Search description or user')}</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr(english, 'بحث...', 'Search...')}
              className="w-full rounded-xl ps-8 pe-3 py-2 text-xs outline-none glass-input"
            />
          </div>
        </div>
      </div>

      {/* Totals */}
      <div className="grid grid-cols-2 gap-3.5">
        <div className="rounded-2xl p-4 border glass-card">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'عدد المعاملات', 'Entries')}
          </div>
          <div className="text-2xl font-black mt-1 tabular-nums" style={{ color: 'var(--cyan)' }}>
            {rows.length}
          </div>
        </div>
        <div className="rounded-2xl p-4 border glass-card-gold">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'إجمالي سجل المصروفات', 'Total Expenses Log')}
          </div>
          <div className="text-2xl font-black mt-1 tabular-nums" style={{ color: 'var(--status-error)' }}>
            {money(totalAmount)} {tr(english, 'ج.م', 'EGP')}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="rounded-2xl border glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'النوع', 'Type')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الوصف / البيان', 'Description')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'المبلغ', 'Amount')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'المستخدم', 'User')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                    {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد مصروفات مسجلة', 'No expenses recorded')}
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 px-4 font-bold whitespace-nowrap" style={{ color: r.categoryKey === 'TraderPayment' ? 'var(--gold)' : r.categoryKey === 'ShopPurchase' ? 'var(--cyan)' : 'var(--text-primary)' }}>
                      {typeLabel(r.categoryKey)}
                    </td>
                    <td className="py-3 px-4 font-bold" style={{ color: 'var(--text-primary)' }}>
                      {r.description}
                    </td>
                    <td className="py-3 px-4">{branchNameMap.get(r.branchCode.toUpperCase()) || r.branchCode}</td>
                    <td className="py-3 px-4 font-extrabold tabular-nums" style={{ color: 'var(--status-error)' }}>
                      {money(r.amount)} {tr(english, 'ج.م', 'EGP')}
                    </td>
                    <td className="py-3 px-4 font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {r.user}
                    </td>
                    <td className="py-3 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>
                      {formatDateTime12(r.createdAt, english)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Expense Overlay Modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowForm(false)}>
          <form
            onSubmit={submit}
            className="w-full max-w-md rounded-3xl p-6 border mobile-modal space-y-4"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 50%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <div className="flex items-center gap-2">
                <Wallet className="w-4 h-4" style={{ color: 'var(--gold)' }} />
                <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
                  {tr(english, 'إضافة مصروف', 'Add Expense')}
                </h3>
              </div>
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
              <select
                value={formBranch}
                onChange={(e) => setFormBranch(e.target.value)}
                className="w-full rounded-xl px-3.5 py-2.5 text-xs font-semibold outline-none glass-input"
              >
                {branches.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name || b.code}
                  </option>
                ))}
              </select>
              <input
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={tr(english, 'وصف المصروف (كهرباء، إيجار، صيانة...)', 'Expense description')}
                className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input"
              />
              <input
                required
                type="number"
                min="0.01"
                step="any"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={tr(english, 'المبلغ', 'Amount')}
                className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input tabular-nums"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss disabled:opacity-50"
            >
              {submitting ? tr(english, 'جاري الحفظ...', 'Saving...') : tr(english, 'حفظ المصروف', 'Save Expense')}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

