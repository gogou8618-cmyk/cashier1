import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, RefreshCw, Search } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { asRec, formatDateTime, getNum, getStr, money } from '../utils/events';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

export const TraderPaymentsView: React.FC<Props> = ({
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

  const [showForm, setShowForm] = useState(false);
  const [formBranch, setFormBranch] = useState(selectedBranch || '');
  const [traderName, setTraderName] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [amount, setAmount] = useState('');
  const [payStatus, setPayStatus] = useState('مدفوعة بالكامل');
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
      setBranches(st.branches);
      if (!formBranch && st.branches[0]?.code) setFormBranch(st.branches[0].code);
      const res = await client.mobileOperations(branchFilter || 'ALL', 'TraderPayment', { limit: 400 });
      setEvents(res.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر التحميل', 'Failed to load'));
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
        const trader =
          getStr(p, 'TraderName', 'traderName', 'SupplierName', 'supplierName') ||
          getStr(exp, 'Description', 'description').replace(/^دفع فاتورة لتاجر:\s*/, '') ||
          '—';
        const inv = getStr(p, 'InvoiceNo', 'invoiceNo') || '—';
        const amt = getNum(p, 'Amount', 'amount') || getNum(exp, 'Amount', 'amount');
        const status = getStr(p, 'PaymentStatus', 'paymentStatus', 'Status', 'status') || (english ? 'Paid' : 'مدفوعة بالكامل');
        const employee = getStr(p, 'EmployeeName', 'employeeName', 'UserName', 'userName') || session.displayName;
        const createdAt = getStr(p, 'CreatedAt', 'createdAt') || getStr(exp, 'CreatedAt', 'createdAt') || ev.createdAt;
        return { id: ev.eventId, branchCode: ev.branchCode, trader, inv, amt, status, employee, createdAt };
      })
      .filter((r) => !q || r.trader.toLowerCase().includes(q) || r.inv.toLowerCase().includes(q) || r.employee.toLowerCase().includes(q));
  }, [events, search, english, session.displayName]);

  const totalPaid = useMemo(() => rows.reduce((a, b) => a + b.amt, 0), [rows]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formBranch) return;
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: formBranch,
        entityType: 'TraderPayment',
        operation: 'Create',
        payload: {
          TraderName: traderName.trim(),
          InvoiceNo: invoiceNo.trim() || `TRD-${Date.now().toString().slice(-5)}`,
          Amount: Number(amount) || 0,
          PaymentStatus: payStatus,
          EmployeeName: session.displayName || session.username,
          CreatedAt: new Date().toISOString(),
        },
      });
      setMessage(tr(english, 'تم تسجيل دفعة التاجر بنجاح.', 'Trader payment recorded.'));
      setShowForm(false);
      setTraderName('');
      setInvoiceNo('');
      setAmount('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر التسجيل', 'Failed to record'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'دفع فاتورة لتاجر', 'Trader Payments')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'سجل سداد فواتير التجار والموردين مع المبلغ والتاريخ والموظف وحالة السداد', 'Trader invoices & payments with amount, timestamp, staff & settlement status')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer"
            style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'تسجيل دفعة لتاجر', 'Record trader payment')}
          </button>
          <button type="button" onClick={load} disabled={loading} className="p-2 rounded-xl border cursor-pointer glass-card" style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-3 gap-3 items-end" style={{ borderColor: 'var(--border)' }}>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع', 'Branch')}</label>
          <select
            value={branchFilter}
            onChange={(e) => {
              setBranchFilter(e.target.value);
              if (e.target.value !== 'ALL') onSelectBranch(e.target.value);
            }}
            className="w-full rounded-xl px-3 py-2 text-xs font-semibold border outline-none"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          >
            <option value="ALL">{tr(english, 'كل الفروع', 'All branches')}</option>
            {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'بحث بالتاجر أو رقم الفاتورة', 'Search trader or invoice')}</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--text-muted)' }} />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr(english, 'ابحث...', 'Search...')} className="w-full rounded-xl ps-8 pe-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
          </div>
        </div>
        <div className="text-end">
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي المدفوعات للتجار', 'Total Trader Payments')}</div>
          <div className="text-lg font-bold" style={{ color: 'var(--gold)' }}>{money(totalPaid)} {tr(english, 'ج.م', 'EGP')}</div>
        </div>
      </div>

      {showForm && (
        <form onSubmit={submit} className="rounded-2xl p-4 border glass-card space-y-3" style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)' }}>
          <h3 className="text-sm font-bold" style={{ color: 'var(--gold)' }}>{tr(english, 'تسجيل سداد فاتورة لتاجر', 'New Trader Payment')}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
            <select value={formBranch} onChange={(e) => setFormBranch(e.target.value)} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
              {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
            </select>
            <input required value={traderName} onChange={(e) => setTraderName(e.target.value)} placeholder={tr(english, 'اسم التاجر / المورد', 'Trader name')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            <input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder={tr(english, 'رقم الفاتورة', 'Invoice #')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            <input required type="number" min="1" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={tr(english, 'المبلغ', 'Amount')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            <select value={payStatus} onChange={(e) => setPayStatus(e.target.value)} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
              <option value="مدفوعة بالكامل">{tr(english, 'مدفوعة بالكامل', 'Paid in full')}</option>
              <option value="سداد جزئي">{tr(english, 'سداد جزئي', 'Partial payment')}</option>
            </select>
          </div>
          <button type="submit" disabled={submitting} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer" style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}>
            {tr(english, 'حفظ السداد', 'Save Payment')}
          </button>
        </form>
      )}

      {message && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-online)', color: 'var(--status-online)' }}>{message}</div>}
      {error && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-error)', color: 'var(--status-error)' }}>{error}</div>}

      <div className="rounded-2xl border glass-card overflow-hidden" style={{ borderColor: 'var(--border)' }}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                <th className="py-3 px-3 text-start">{tr(english, 'التاجر / المورد', 'Trader')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'رقم الفاتورة', 'Invoice #')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'المبلغ', 'Amount')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'حالة السداد', 'Status')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الموظف', 'Employee')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr><td colSpan={7} className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>{loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد مدفوعات مسجلة', 'No payments recorded')}</td></tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="border-b hover:bg-white/5" style={{ borderColor: 'color-mix(in srgb, var(--border) 50%, transparent)' }}>
                    <td className="py-3 px-3 font-bold" style={{ color: 'var(--text-primary)' }}>{r.trader}</td>
                    <td className="py-3 px-3 font-mono" style={{ color: 'var(--cyan)' }}>{r.inv}</td>
                    <td className="py-3 px-3">{branchNameMap.get(r.branchCode.toUpperCase()) || r.branchCode}</td>
                    <td className="py-3 px-3 font-bold" style={{ color: 'var(--gold)' }}>{money(r.amt)} {tr(english, 'ج.م', 'EGP')}</td>
                    <td className="py-3 px-3">
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold"
                        style={{
                          backgroundColor: r.status.includes('جزئي')
                            ? 'color-mix(in srgb, var(--gold) 18%, transparent)'
                            : 'color-mix(in srgb, var(--status-online) 18%, transparent)',
                          color: r.status.includes('جزئي') ? 'var(--gold)' : 'var(--status-online)',
                        }}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="py-3 px-3">{r.employee}</td>
                    <td className="py-3 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime(r.createdAt)}</td>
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
