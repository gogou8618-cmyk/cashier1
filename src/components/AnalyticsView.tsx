import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { asRec, formatDateTime, getNum, getStr, money, parsePurchaseEvent, parseSaleEvent } from '../utils/events';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

type ReportTab = 'sales' | 'purchases' | 'expenses' | 'shifts' | 'branches';

export const AnalyticsView: React.FC<Props> = ({
  session,
  english,
  selectedBranch,
  onSelectBranch,
  onSessionUpdate,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>(selectedBranch || 'ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [tab, setTab] = useState<ReportTab>('sales');
  const [events, setEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (selectedBranch) setBranchFilter(selectedBranch);
  }, [selectedBranch]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const st = await client.status();
      setBranches(st.branches);
      const res = await client.mobileOperations(branchFilter || 'ALL', undefined, {
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        limit: 1000,
      });
      setEvents(res.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تحميل التقارير', 'Failed to load reports'));
    } finally {
      setLoading(false);
    }
  }, [client, branchFilter, fromDate, toDate, english]);

  useEffect(() => {
    load();
  }, [load]);

  const branchNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) m.set(b.code.toUpperCase(), b.name || b.code);
    return m;
  }, [branches]);

  const reportData = useMemo(() => {
    const sales = events.filter((e) => e.entityType === 'Sale').map(parseSaleEvent);
    const returns = events.filter((e) => e.entityType === 'Return').map(parseSaleEvent);
    const purchases = events.filter((e) => e.entityType === 'Purchase').map(parsePurchaseEvent);
    const expenses = events.filter((e) => ['Expense', 'ShopPurchase', 'TraderPayment'].includes(e.entityType));
    const shifts = events.filter((e) => e.entityType === 'Shift');

    const grossSales = sales.reduce((a, b) => a + Math.abs(b.total), 0);
    const totalReturns = returns.reduce((a, b) => a + Math.abs(b.total), 0);
    const netSales = grossSales - totalReturns;
    const totalPurchases = purchases.reduce((a, b) => a + b.total, 0);
    const totalExpenses = expenses.reduce((a, ev) => {
      const p = ev.payload;
      const exp = asRec(p.Expense) || asRec(p.expense);
      return a + (getNum(p, 'Total', 'total', 'Amount', 'amount') || getNum(exp, 'Amount', 'amount'));
    }, 0);

    return { sales, returns, purchases, expenses, shifts, grossSales, totalReturns, netSales, totalPurchases, totalExpenses };
  }, [events]);

  const maxBranchSales = Math.max(1, ...branches.map((b) => Math.max(0, b.totalSales ?? 0)));

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'التقارير التفصيلية', 'Comprehensive Reports')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'تقارير المبيعات والمشتريات والمصروفات والمرتجعات والشيفتات ومقارنة الفروع', 'Sales, purchases, expenses, net after returns, shifts & branch comparisons')}
          </p>
        </div>

        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="p-2.5 rounded-xl border cursor-pointer glass-card"
          style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Filters */}
      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-3 gap-3" style={{ borderColor: 'var(--border)' }}>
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
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'من تاريخ', 'From date')}</label>
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-full rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
        </div>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إلى تاريخ', 'To date')}</label>
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-full rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
        </div>
      </div>

      {/* Financial Totals */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[
          { label: tr(english, 'إجمالي المبيعات', 'Gross Sales'), val: money(reportData.grossSales), sub: `${reportData.sales.length} ${tr(english, 'فاتورة', 'inv')}`, color: 'var(--cyan)' },
          { label: tr(english, 'المرتجعات', 'Returns'), val: `- ${money(reportData.totalReturns)}`, sub: `${reportData.returns.length} ${tr(english, 'مرتجع', 'ret')}`, color: 'var(--status-error)' },
          { label: tr(english, 'صافي المبيعات بعد المرتجعات', 'Net Sales'), val: money(reportData.netSales), sub: tr(english, 'ج.م', 'EGP'), color: 'var(--gold)' },
          { label: tr(english, 'إجمالي المشتريات', 'Total Purchases'), val: money(reportData.totalPurchases), sub: `${reportData.purchases.length} ${tr(english, 'فاتورة', 'inv')}`, color: 'var(--text-primary)' },
          { label: tr(english, 'إجمالي المصروفات', 'Total Expenses'), val: money(reportData.totalExpenses), sub: `${reportData.expenses.length} ${tr(english, 'عملية', 'ops')}`, color: 'var(--status-error)' },
        ].map((card) => (
          <div key={card.label} className="rounded-2xl p-4 border glass-card" style={{ borderColor: 'var(--border)' }}>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{card.label}</div>
            <div className="text-lg font-bold mt-1" style={{ color: card.color }}>{card.val}</div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{card.sub}</div>
          </div>
        ))}
      </div>

      {error && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-error)', color: 'var(--status-error)' }}>{error}</div>}

      {/* Report Tabs */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            { id: 'sales', ar: 'تقارير المبيعات والمرتجعات', en: 'Sales & Returns' },
            { id: 'purchases', ar: 'تقارير المشتريات', en: 'Purchases' },
            { id: 'expenses', ar: 'تقارير المصروفات', en: 'Expenses' },
            { id: 'shifts', ar: 'تقارير الشيفتات', en: 'Shifts' },
            { id: 'branches', ar: 'مقارنة أداء الفروع', en: 'Branch Comparison' },
          ] as Array<{ id: ReportTab; ar: string; en: string }>
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className="px-4 py-2 rounded-xl text-xs font-bold border cursor-pointer transition-colors"
            style={{
              backgroundColor: tab === t.id ? 'color-mix(in srgb, var(--gold) 20%, transparent)' : 'transparent',
              borderColor: tab === t.id ? 'var(--gold)' : 'var(--border)',
              color: tab === t.id ? 'var(--gold)' : 'var(--text-muted)',
            }}
          >
            {english ? t.en : t.ar}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <div className="rounded-2xl border glass-card overflow-hidden" style={{ borderColor: 'var(--border)' }}>
        {tab === 'sales' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                  <th className="py-3 px-3 text-start">{tr(english, 'النوع', 'Type')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'رقم الفاتورة', 'Invoice #')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الموظف', 'Staff')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الدفع', 'Method')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الصافي', 'Amount')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'التاريخ', 'Date')}</th>
                </tr>
              </thead>
              <tbody>
                {[...reportData.sales, ...reportData.returns].map((s) => (
                  <tr key={s.eventId} className="border-b" style={{ borderColor: 'color-mix(in srgb, var(--border) 45%, transparent)' }}>
                    <td className="py-2.5 px-3 font-semibold" style={{ color: s.isReturn ? 'var(--status-error)' : 'var(--status-online)' }}>
                      {s.isReturn ? tr(english, 'مرتجع', 'Return') : tr(english, 'بيع', 'Sale')}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold">{s.invoiceNo}</td>
                    <td className="py-2.5 px-3">{branchNameMap.get(s.branchCode.toUpperCase()) || s.branchCode}</td>
                    <td className="py-2.5 px-3">{s.cashier}</td>
                    <td className="py-2.5 px-3">{s.paymentMethod}</td>
                    <td className="py-2.5 px-3 font-bold" style={{ color: s.isReturn ? 'var(--status-error)' : 'var(--gold)' }}>
                      {s.isReturn ? `- ${money(Math.abs(s.total))}` : money(s.total)}
                    </td>
                    <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime(s.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'purchases' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                  <th className="py-3 px-3 text-start">{tr(english, 'رقم الفاتورة', 'Invoice #')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'المورد', 'Supplier')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'عدد الأصناف', 'Items')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الإجمالي', 'Total')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'التاريخ', 'Date')}</th>
                </tr>
              </thead>
              <tbody>
                {reportData.purchases.map((p) => (
                  <tr key={p.eventId} className="border-b" style={{ borderColor: 'color-mix(in srgb, var(--border) 45%, transparent)' }}>
                    <td className="py-2.5 px-3 font-mono font-bold" style={{ color: 'var(--cyan)' }}>{p.invoiceNo}</td>
                    <td className="py-2.5 px-3">{p.supplierName}</td>
                    <td className="py-2.5 px-3">{branchNameMap.get(p.branchCode.toUpperCase()) || p.branchCode}</td>
                    <td className="py-2.5 px-3">{p.items.length}</td>
                    <td className="py-2.5 px-3 font-bold" style={{ color: 'var(--gold)' }}>{money(p.total)}</td>
                    <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime(p.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'expenses' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                  <th className="py-3 px-3 text-start">{tr(english, 'النوع', 'Type')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'البيان', 'Description')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'المبلغ', 'Amount')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'التاريخ', 'Date')}</th>
                </tr>
              </thead>
              <tbody>
                {reportData.expenses.map((ev) => {
                  const p = ev.payload;
                  const exp = asRec(p.Expense) || asRec(p.expense);
                  const desc =
                    getStr(p, 'ProductName', 'TraderName') ||
                    getStr(exp, 'Description', 'description') ||
                    ev.entityType;
                  const amt = getNum(p, 'Total', 'Amount') || getNum(exp, 'Amount', 'amount');
                  return (
                    <tr key={ev.eventId} className="border-b" style={{ borderColor: 'color-mix(in srgb, var(--border) 45%, transparent)' }}>
                      <td className="py-2.5 px-3 font-semibold" style={{ color: 'var(--cyan)' }}>{ev.entityType}</td>
                      <td className="py-2.5 px-3">{desc}</td>
                      <td className="py-2.5 px-3">{branchNameMap.get(ev.branchCode.toUpperCase()) || ev.branchCode}</td>
                      <td className="py-2.5 px-3 font-bold" style={{ color: 'var(--status-error)' }}>{money(amt)}</td>
                      <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime(ev.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'shifts' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                  <th className="py-3 px-3 text-start">{tr(english, 'الموظف', 'User')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الحالة', 'Status')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'البداية', 'Started')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'الإغلاق', 'Closed')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'نقدي', 'Cash')}</th>
                  <th className="py-3 px-3 text-start">{tr(english, 'بطاقة', 'Card')}</th>
                </tr>
              </thead>
              <tbody>
                {reportData.shifts.map((ev) => {
                  const p = ev.payload;
                  const sh = asRec(p.Shift) || asRec(p.shift) || p;
                  const st = getStr(sh, 'Status', 'status') || (ev.operation === 'Close' ? 'Closed' : 'Open');
                  const isOpen = st.toLowerCase() === 'open';
                  return (
                    <tr key={ev.eventId} className="border-b" style={{ borderColor: 'color-mix(in srgb, var(--border) 45%, transparent)' }}>
                      <td className="py-2.5 px-3 font-semibold">{getStr(p, 'UserName', 'userName') || '—'}</td>
                      <td className="py-2.5 px-3">{branchNameMap.get(ev.branchCode.toUpperCase()) || ev.branchCode}</td>
                      <td className="py-2.5 px-3 font-bold" style={{ color: isOpen ? 'var(--status-online)' : 'var(--text-muted)' }}>
                        {isOpen ? tr(english, 'مفتوح', 'Open') : tr(english, 'مغلق', 'Closed')}
                      </td>
                      <td className="py-2.5 px-3 font-mono">{formatDateTime(getStr(sh, 'StartedAt', 'startedAt') || ev.createdAt)}</td>
                      <td className="py-2.5 px-3 font-mono">{getStr(sh, 'ClosedAt', 'closedAt') ? formatDateTime(getStr(sh, 'ClosedAt', 'closedAt')) : '—'}</td>
                      <td className="py-2.5 px-3 font-bold" style={{ color: 'var(--status-online)' }}>{money(getNum(sh, 'CashSales', 'cashSales'))}</td>
                      <td className="py-2.5 px-3 font-bold" style={{ color: 'var(--cyan)' }}>{money(getNum(sh, 'CardSales', 'cardSales'))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'branches' && (
          <div className="p-4 space-y-3">
            {branches.map((b) => {
              const tot = Math.max(0, b.totalSales ?? 0);
              const pct = Math.max(4, Math.round((tot / maxBranchSales) * 100));
              return (
                <div key={b.code} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="font-bold">{b.name || b.code} ({b.code})</span>
                    <span className="font-bold" style={{ color: 'var(--gold)' }}>
                      {tr(english, 'اليوم:', 'Today:')} {money(b.todaySales ?? 0)} · {tr(english, 'الإجمالي:', 'Total:')} {money(tot)} {tr(english, 'ج.م', 'EGP')}
                    </span>
                  </div>
                  <div className="h-3 rounded-full overflow-hidden" style={{ backgroundColor: 'color-mix(in srgb, var(--border) 60%, transparent)' }}>
                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: 'linear-gradient(90deg, var(--cyan), var(--gold))' }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
