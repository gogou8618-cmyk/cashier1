import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, RefreshCw, Search, Wallet } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { asRec, formatDateTime, getNum, getStr, money } from '../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../utils/mobileOps';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

export const ExpensesView: React.FC<Props> = ({
  session,
  english,
  selectedBranch,
  onSelectBranch,
  onSessionUpdate,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>(selectedBranch || 'ALL');
  const [search, setSearch] = useState('');
  const [events, setEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(true);
  const [formBranch, setFormBranch] = useState(selectedBranch || '');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [submitting, setSubmitting] = useState(false);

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
        limit: 400,
      });
      setEvents(res.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تحميل المصروفات', 'Failed to load expenses'));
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
      .filter((ev) => {
        const cat = getStr(ev.payload, 'Category', 'category');
        return cat !== 'ShopPurchase' && cat !== 'TraderPayment';
      })
      .map((ev) => {
        const p = ev.payload;
        const exp = asRec(p.Expense) || asRec(p.expense);
        const desc =
          getStr(exp, 'Description', 'description') ||
          getStr(p, 'Description', 'description', 'Name', 'name') ||
          '—';
        const amt = getNum(exp, 'Amount', 'amount') || getNum(p, 'Amount', 'amount', 'Total', 'total');
        const user =
          getStr(p, 'UserName', 'userName', 'EmployeeName', 'employeeName', 'CashierName', 'cashierName') ||
          session.displayName ||
          '—';
        const createdAt = getStr(exp, 'CreatedAt', 'createdAt') || getStr(p, 'CreatedAt', 'createdAt') || ev.createdAt;
        return {
          id: ev.eventId,
          branchCode: ev.branchCode,
          description: desc,
          amount: amt,
          user,
          createdAt,
        };
      })
      .filter((r) => !q || r.description.toLowerCase().includes(q) || r.user.toLowerCase().includes(q));
  }, [events, search, session.displayName]);

  const totalAmount = useMemo(() => rows.reduce((a, b) => a + b.amount, 0), [rows]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetBranch = formBranch || selectedBranch || branches[0]?.code || 'MAIN';
    const d = description.trim();
    const amt = Number(amount);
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
    try {
      const nowIso = new Date().toISOString();
      const staff = session.displayName || session.username;
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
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
      setMessage(tr(english, 'تم تسجيل المصروف ومزامنته مع الفرع.', 'Expense recorded and synced.'));
      setDescription('');
      setAmount('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تسجيل المصروف', 'Failed to record expense'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'المصروفات العامة', 'Expenses')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'تسجيل المصروفات العامة للفرع ومتابعة سجل المصروفات لحظياً', 'Record branch general expenses and monitor expense history')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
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

      {showForm && (
        <form onSubmit={submit} className="rounded-2xl p-5 border glass-card-gold space-y-3.5">
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4" style={{ color: 'var(--gold)' }} />
            <h3 className="text-sm font-extrabold" style={{ color: 'var(--gold)' }}>
              {tr(english, 'بيانات المصروف', 'Expense Details')}
            </h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <select
              value={formBranch}
              onChange={(e) => setFormBranch(e.target.value)}
              className="rounded-xl px-3.5 py-2.5 text-xs font-semibold outline-none glass-input"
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
              className="rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input"
            />
            <input
              required
              type="number"
              min="0.01"
              step="any"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={tr(english, 'المبلغ', 'Amount')}
              className="rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input tabular-nums"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss disabled:opacity-50"
            >
              {submitting ? tr(english, 'جاري الحفظ...', 'Saving...') : tr(english, 'حفظ المصروف', 'Save Expense')}
            </button>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold cursor-pointer btn-glass"
              style={{ color: 'var(--text-muted)' }}
            >
              {tr(english, 'إخفاء', 'Hide')}
            </button>
          </div>
        </form>
      )}

      {message && (
        <div
          className="p-3.5 rounded-2xl border text-xs font-semibold glass-card"
          style={{ borderColor: 'color-mix(in srgb, var(--status-online) 50%, transparent)', color: 'var(--status-online)' }}
        >
          {message}
        </div>
      )}
      {error && (
        <div
          className="p-3.5 rounded-2xl border text-xs font-semibold glass-card"
          style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}
        >
          {error}
        </div>
      )}

      {/* Filter & Totals */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 items-stretch">
        <div className="rounded-2xl p-4 border glass-card space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <select
              value={branchFilter}
              onChange={(e) => {
                setBranchFilter(e.target.value);
                if (e.target.value !== 'ALL') onSelectBranch(e.target.value);
              }}
              className="rounded-xl px-3 py-2 text-xs font-semibold outline-none glass-input"
            >
              <option value="ALL">{tr(english, 'كل الفروع', 'All branches')}</option>
              {branches.map((b) => (
                <option key={b.code} value={b.code}>
                  {b.name || b.code}
                </option>
              ))}
            </select>
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--text-muted)' }} />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tr(english, 'بحث بالوصف...', 'Search...')}
                className="w-full rounded-xl ps-8 pe-3 py-2 text-xs outline-none glass-input"
              />
            </div>
          </div>
        </div>
        <div className="rounded-2xl p-4 border glass-card">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'عدد المصروفات', 'Expense Entries')}
          </div>
          <div className="text-2xl font-black mt-1 tabular-nums" style={{ color: 'var(--cyan)' }}>
            {rows.length}
          </div>
        </div>
        <div className="rounded-2xl p-4 border glass-card-gold">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'إجمالي المصروفات', 'Total Expenses')}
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
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الوصف', 'Description')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'المبلغ', 'Amount')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'المستخدم', 'User')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                    {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد مصروفات مسجلة', 'No expenses recorded')}
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 px-4 font-bold" style={{ color: 'var(--text-primary)' }}>
                      {r.description}
                    </td>
                    <td className="py-3 px-4">{branchNameMap.get(r.branchCode.toUpperCase()) || r.branchCode}</td>
                    <td className="py-3 px-4 font-extrabold tabular-nums" style={{ color: 'var(--status-error)' }}>
                      {money(r.amount)} {tr(english, 'ج.م', 'EGP')}
                    </td>
                    <td className="py-3 px-4" style={{ color: 'var(--text-muted)' }}>
                      {r.user}
                    </td>
                    <td className="py-3 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>
                      {formatDateTime(r.createdAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
