import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, Plus, RefreshCw, Search, X } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { formatDateTime, money, parseSaleEvent, type ParsedSale } from '../utils/events';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

export const ReturnsView: React.FC<Props> = ({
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
  const [search, setSearch] = useState('');
  const [returnEvents, setReturnEvents] = useState<MobileEvent[]>([]);
  const [saleEvents, setSaleEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [detailReturn, setDetailReturn] = useState<ParsedSale | null>(null);

  // New return form
  const [showForm, setShowForm] = useState(false);
  const [formBranch, setFormBranch] = useState(selectedBranch || '');
  const [originalInvoiceNo, setOriginalInvoiceNo] = useState('');
  const [barcode, setBarcode] = useState('');
  const [qty, setQty] = useState('1');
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
      const target = branchFilter || 'ALL';
      const [retRes, saleRes] = await Promise.all([
        client.mobileOperations(target, 'Return', { fromDate: fromDate || undefined, toDate: toDate || undefined, limit: 500 }),
        client.mobileOperations(target, 'Sale', { fromDate: fromDate || undefined, toDate: toDate || undefined, limit: 500 }),
      ]);
      setReturnEvents(retRes.events);
      setSaleEvents(saleRes.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تحميل المرتجعات', 'Failed to load returns'));
    } finally {
      setLoading(false);
    }
  }, [client, branchFilter, fromDate, toDate, formBranch, english]);

  useEffect(() => {
    load();
  }, [load]);

  const branchNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) m.set(b.code.toUpperCase(), b.name || b.code);
    return m;
  }, [branches]);

  const parsedReturns = useMemo(() => {
    return returnEvents
      .map(parseSaleEvent)
      .filter((r) => {
        if (!search.trim()) return true;
        const q = search.trim().toLowerCase();
        return (
          r.invoiceNo.toLowerCase().includes(q) ||
          r.originalInvoiceNo.toLowerCase().includes(q) ||
          r.cashier.toLowerCase().includes(q) ||
          r.items.some((i) => i.name.toLowerCase().includes(q) || i.barcode.toLowerCase().includes(q))
        );
      });
  }, [returnEvents, search]);

  const summaryStats = useMemo(() => {
    const grossSales = saleEvents.map(parseSaleEvent).reduce((acc, s) => acc + Math.abs(s.total), 0);
    const totalReturns = parsedReturns.reduce((acc, r) => acc + Math.abs(r.total), 0);
    const netAfterReturns = grossSales - totalReturns;
    return { grossSales, totalReturns, netAfterReturns, count: parsedReturns.length };
  }, [saleEvents, parsedReturns]);

  const submitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formBranch) return;
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await client.createMobileReturn({
        requestId: crypto.randomUUID(),
        branchCode: formBranch,
        originalInvoiceNo: originalInvoiceNo.trim(),
        items: [{ barcode: barcode.trim(), quantity: Number(qty) || 1 }],
      });
      setMessage(
        tr(
          english,
          `تم تسجيل المرتجع #${res.invoiceNo} بقيمة ${money(res.total)} ج.م وخصمه من صافي المبيعات`,
          `Return #${res.invoiceNo} saved (${money(res.total)} EGP)`
        )
      );
      setOriginalInvoiceNo('');
      setBarcode('');
      setQty('1');
      setShowForm(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تسجيل المرتجع', 'Return failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'المرتجعات', 'Sales Returns')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'عرض جميع المرتجعات المرتبطة بالفواتير الأصلية وتحديث صافي المبيعات تلقائيًا', 'View all returns linked to original invoices and net sales impact')}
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
            {tr(english, 'مرتجع مبيعات', 'New return')}
          </button>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="p-2 rounded-xl border cursor-pointer glass-card"
            style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" style={{ borderColor: 'var(--border)' }}>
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
            {branches.map((b) => (
              <option key={b.code} value={b.code}>{b.name || b.code}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'من تاريخ', 'From')}</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full rounded-xl px-3 py-2 text-xs border outline-none"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          />
        </div>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إلى تاريخ', 'To')}</label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full rounded-xl px-3 py-2 text-xs border outline-none"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          />
        </div>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'بحث برقم المرتجع / الفاتورة / الموظف', 'Search return / invoice / staff')}</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr(english, 'ابحث...', 'Search...')}
              className="w-full rounded-xl ps-8 pe-3 py-2 text-xs border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
          </div>
        </div>
      </div>

      {/* Net Sales after returns calculation */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl p-4 border glass-card" style={{ borderColor: 'var(--border)' }}>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{tr(english, 'عدد المرتجعات', 'Return Count')}</div>
          <div className="text-xl font-bold mt-1" style={{ color: 'var(--cyan)' }}>{summaryStats.count}</div>
        </div>
        <div className="rounded-2xl p-4 border glass-card" style={{ borderColor: 'var(--border)' }}>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي المبيعات قبل الخصم', 'Gross Sales')}</div>
          <div className="text-xl font-bold mt-1" style={{ color: 'var(--text-primary)' }}>{money(summaryStats.grossSales)}</div>
        </div>
        <div className="rounded-2xl p-4 border glass-card" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 40%, transparent)' }}>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي قيمة المرتجعات', 'Total Returns')}</div>
          <div className="text-xl font-bold mt-1" style={{ color: 'var(--status-error)' }}>- {money(summaryStats.totalReturns)}</div>
        </div>
        <div className="rounded-2xl p-4 border glass-card" style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)' }}>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{tr(english, 'صافي المبيعات بعد خصم المرتجعات', 'Net Sales After Returns')}</div>
          <div className="text-xl font-bold mt-1" style={{ color: 'var(--gold)' }}>{money(summaryStats.netAfterReturns)} {tr(english, 'ج.م', 'EGP')}</div>
        </div>
      </div>

      {showForm && (
        <form onSubmit={submitReturn} className="rounded-2xl p-4 border glass-card space-y-3" style={{ borderColor: 'color-mix(in srgb, var(--gold) 40%, transparent)' }}>
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold" style={{ color: 'var(--gold)' }}>{tr(english, 'تنفيذ مرتجع مبيعات معتمد من الخادم', 'Submit Server-Verified Return')}</h3>
            <button type="button" onClick={() => setShowForm(false)} className="text-xs cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'إغلاق', 'Close')}
            </button>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'يتحقق الخادم من الفاتورة الأصلية والكمية المتبقية ويخصم القيمة من صافي المبيعات.', 'The server checks the original invoice and remaining quantity.')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <select
              value={formBranch}
              onChange={(e) => setFormBranch(e.target.value)}
              className="rounded-xl px-3 py-2.5 text-xs border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            >
              {branches.map((b) => (
                <option key={b.code} value={b.code}>{b.name || b.code}</option>
              ))}
            </select>
            <input
              type="text"
              required
              value={originalInvoiceNo}
              onChange={(e) => setOriginalInvoiceNo(e.target.value)}
              placeholder={tr(english, 'رقم الفاتورة الأصلية (مثال: INV-1007)', 'Original invoice #')}
              className="rounded-xl px-3 py-2.5 text-xs border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
            <input
              type="text"
              required
              value={barcode}
              onChange={(e) => setBarcode(e.target.value)}
              placeholder={tr(english, 'باركود الصنف', 'Item barcode')}
              className="rounded-xl px-3 py-2.5 text-xs border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
            <input
              type="number"
              min="1"
              step="any"
              required
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              placeholder={tr(english, 'الكمية المرتجعة', 'Return qty')}
              className="rounded-xl px-3 py-2.5 text-xs border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}
          >
            {submitting ? tr(english, 'جاري التنفيذ...', 'Submitting...') : tr(english, 'تنفيذ المرتجع', 'Submit Return')}
          </button>
        </form>
      )}

      {message && (
        <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-online)', color: 'var(--status-online)' }}>
          {message}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-error)', color: 'var(--status-error)' }}>
          {error}
        </div>
      )}

      {/* Returns Table */}
      <div className="rounded-2xl border glass-card overflow-hidden" style={{ borderColor: 'var(--border)' }}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                <th className="py-3 px-3 text-start">{tr(english, 'رقم المرتجع', 'Return #')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الفاتورة الأصلية', 'Original Invoice')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الأصناف والكميات المرتجعة', 'Returned Items')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'قيمة المرتجع', 'Return Value')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الموظف المنفذ', 'Employee')}</th>
                <th className="py-3 px-3 text-center">{tr(english, 'التفاصيل', 'Details')}</th>
              </tr>
            </thead>
            <tbody>
              {parsedReturns.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>
                    {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد مرتجعات مسجلة', 'No returns recorded')}
                  </td>
                </tr>
              ) : (
                parsedReturns.map((r) => (
                  <tr
                    key={r.eventId}
                    onClick={() => setDetailReturn(r)}
                    className="border-b cursor-pointer hover:bg-white/5"
                    style={{ borderColor: 'color-mix(in srgb, var(--border) 50%, transparent)' }}
                  >
                    <td className="py-3 px-3 font-bold font-mono" style={{ color: 'var(--status-error)' }}>{r.invoiceNo}</td>
                    <td className="py-3 px-3 font-mono font-semibold" style={{ color: 'var(--cyan)' }}>{r.originalInvoiceNo || '—'}</td>
                    <td className="py-3 px-3">{branchNameMap.get(r.branchCode.toUpperCase()) || r.branchCode}</td>
                    <td className="py-3 px-3" style={{ color: 'var(--text-primary)' }}>
                      {r.items.map((i) => `${i.name} (×${i.quantity})`).join('، ') || '—'}
                    </td>
                    <td className="py-3 px-3 font-bold" style={{ color: 'var(--status-error)' }}>
                      - {money(Math.abs(r.total))} {tr(english, 'ج.م', 'EGP')}
                    </td>
                    <td className="py-3 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime(r.createdAt)}</td>
                    <td className="py-3 px-3">{r.cashier}</td>
                    <td className="py-3 px-3 text-center">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setDetailReturn(r);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer"
                        style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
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

      {/* Return Detail Modal */}
      {detailReturn && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setDetailReturn(null)}>
          <div
            className="w-full max-w-xl rounded-2xl p-5 border glass-card space-y-4"
            style={{ borderColor: 'color-mix(in srgb, var(--status-error) 45%, transparent)', backgroundColor: 'var(--surface)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border)' }}>
              <div>
                <h3 className="text-base font-bold" style={{ color: 'var(--status-error)' }}>
                  {tr(english, 'تفاصيل المرتجع', 'Return Details')} #{detailReturn.invoiceNo}
                </h3>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {tr(english, 'مرتبط بالفاتورة الأصلية:', 'Original invoice:')} {detailReturn.originalInvoiceNo || '—'} · {formatDateTime(detailReturn.createdAt)}
                </p>
              </div>
              <button type="button" onClick={() => setDetailReturn(null)} className="p-1.5 rounded-lg cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'الموظف:', 'Employee:')} <strong style={{ color: 'var(--text-primary)' }}>{detailReturn.cashier}</strong> ·{' '}
              {tr(english, 'الفرع:', 'Branch:')} <strong style={{ color: 'var(--text-primary)' }}>{branchNameMap.get(detailReturn.branchCode.toUpperCase()) || detailReturn.branchCode}</strong>
            </div>
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                    <th className="py-2 px-3 text-start">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2 px-3 text-start">{tr(english, 'الصنف', 'Item')}</th>
                    <th className="py-2 px-3 text-start">{tr(english, 'الكمية المرتجعة', 'Returned Qty')}</th>
                    <th className="py-2 px-3 text-start">{tr(english, 'القيمة', 'Value')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detailReturn.items.map((item, idx) => (
                    <tr key={idx} className="border-b" style={{ borderColor: 'color-mix(in srgb, var(--border) 40%, transparent)' }}>
                      <td className="py-2 px-3 font-mono">{item.barcode}</td>
                      <td className="py-2 px-3">{item.name}</td>
                      <td className="py-2 px-3 font-bold">{item.quantity}</td>
                      <td className="py-2 px-3 font-bold" style={{ color: 'var(--status-error)' }}>{money(item.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-end text-base font-bold" style={{ color: 'var(--status-error)' }}>
              {tr(english, 'إجمالي المرتجع:', 'Total Return:')} - {money(Math.abs(detailReturn.total))} {tr(english, 'ج.م', 'EGP')}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
