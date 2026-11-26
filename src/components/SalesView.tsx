import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Eye, RefreshCw, Search, X } from 'lucide-react';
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
  onOpenReports: () => void;
}

export const SalesView: React.FC<Props> = ({
  session,
  english,
  selectedBranch,
  onSelectBranch,
  onSessionUpdate,
  onOpenReports,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>(selectedBranch || 'ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [payFilter, setPayFilter] = useState<'ALL' | 'Cash' | 'Card'>('ALL');
  const [search, setSearch] = useState('');
  const [events, setEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailSale, setDetailSale] = useState<ParsedSale | null>(null);

  useEffect(() => {
    if (selectedBranch) setBranchFilter(selectedBranch);
  }, [selectedBranch]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const st = await client.status();
      setBranches(st.branches);
      const target = branchFilter || 'ALL';
      const res = await client.mobileOperations(target, 'Sale', {
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        limit: 500,
      });
      setEvents(res.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تحميل المبيعات', 'Failed to load sales'));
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

  const parsedSales = useMemo(() => {
    return events
      .map(parseSaleEvent)
      .filter((s) => !s.isReturn)
      .filter((s) => {
        if (payFilter !== 'ALL' && s.paymentMethod.toLowerCase() !== payFilter.toLowerCase()) return false;
        if (!search.trim()) return true;
        const q = search.trim().toLowerCase();
        return (
          s.invoiceNo.toLowerCase().includes(q) ||
          s.cashier.toLowerCase().includes(q) ||
          s.items.some((i) => i.name.toLowerCase().includes(q) || i.barcode.toLowerCase().includes(q))
        );
      });
  }, [events, payFilter, search]);

  const totals = useMemo(() => {
    let gross = 0;
    let discount = 0;
    let cash = 0;
    let card = 0;
    for (const s of parsedSales) {
      gross += s.total;
      discount += s.discount;
      if (s.paymentMethod.toLowerCase().includes('card') || s.paymentMethod.includes('بطاق')) card += s.total;
      else cash += s.total;
    }
    return { count: parsedSales.length, gross, discount, cash, card };
  }, [parsedSales]);

  const payLabel = (method: string) => {
    const m = method.toLowerCase();
    if (m.includes('card') || m.includes('بطاق')) return english ? 'Card' : 'بطاقة';
    return english ? 'Cash' : 'نقدي';
  };

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'فواتير المبيعات', 'Sales Invoices')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'سجل الفواتير التفصيلي من الفروع مع الأصناف والخصومات وطرق الدفع', 'Detailed branch invoices with line items, discounts & payment methods')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenReports}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border cursor-pointer glass-card hover:opacity-90"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 50%, transparent)', color: 'var(--gold)' }}
          >
            <BarChart3 className="w-4 h-4" />
            {tr(english, 'فتح تقرير المبيعات', 'Open sales report')}
          </button>

          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="p-2 rounded-xl border cursor-pointer glass-card"
            style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
            title={tr(english, 'تحديث')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3" style={{ borderColor: 'var(--border)' }}>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'الفرع', 'Branch')}
          </label>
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
              <option key={b.code} value={b.code}>
                {b.name || b.code}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'من تاريخ', 'From date')}
          </label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full rounded-xl px-3 py-2 text-xs border outline-none"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          />
        </div>

        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'إلى تاريخ', 'To date')}
          </label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full rounded-xl px-3 py-2 text-xs border outline-none"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          />
        </div>

        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'طريقة الدفع', 'Payment method')}
          </label>
          <select
            value={payFilter}
            onChange={(e) => setPayFilter(e.target.value as 'ALL' | 'Cash' | 'Card')}
            className="w-full rounded-xl px-3 py-2 text-xs font-semibold border outline-none"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          >
            <option value="ALL">{tr(english, 'الكل (نقدي + بطاقة)', 'All methods')}</option>
            <option value="Cash">{tr(english, 'نقدي', 'Cash')}</option>
            <option value="Card">{tr(english, 'بطاقة', 'Card')}</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'بحث برقم الفاتورة / الكاشير / الصنف', 'Search invoice / cashier / item')}
          </label>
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

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[
          { label: tr(english, 'عدد الفواتير', 'Invoices'), val: String(totals.count), color: 'var(--cyan)' },
          { label: tr(english, 'إجمالي المبيعات', 'Gross Total'), val: `${money(totals.gross)}`, color: 'var(--gold)' },
          { label: tr(english, 'إجمالي الخصومات', 'Discounts'), val: `${money(totals.discount)}`, color: 'var(--status-error)' },
          { label: tr(english, 'مبيعات نقدي', 'Cash Sales'), val: `${money(totals.cash)}`, color: 'var(--status-online)' },
          { label: tr(english, 'مبيعات بطاقة', 'Card Sales'), val: `${money(totals.card)}`, color: 'var(--cyan)' },
        ].map((k) => (
          <div key={k.label} className="rounded-2xl p-3.5 border glass-card" style={{ borderColor: 'var(--border)' }}>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{k.label}</div>
            <div className="text-lg font-bold mt-1" style={{ color: k.color }}>{k.val}</div>
          </div>
        ))}
      </div>

      {error && (
        <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-error)', color: 'var(--status-error)' }}>
          {error}
        </div>
      )}

      {/* Invoices Table */}
      <div className="rounded-2xl border glass-card overflow-hidden" style={{ borderColor: 'var(--border)' }}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                <th className="py-3 px-3 text-start">{tr(english, 'رقم الفاتورة', 'Invoice #')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الكاشير', 'Cashier')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الأصناف', 'Items')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الخصم', 'Discount')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الدفع', 'Payment')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الإجمالي النهائي', 'Final Total')}</th>
                <th className="py-3 px-3 text-center">{tr(english, 'التفاصيل', 'Details')}</th>
              </tr>
            </thead>
            <tbody>
              {parsedSales.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>
                    {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد فواتير مطابقة', 'No matching invoices')}
                  </td>
                </tr>
              ) : (
                parsedSales.map((s) => (
                  <tr
                    key={s.eventId}
                    onClick={() => setDetailSale(s)}
                    className="border-b cursor-pointer hover:bg-white/5 transition-colors"
                    style={{ borderColor: 'color-mix(in srgb, var(--border) 50%, transparent)' }}
                  >
                    <td className="py-3 px-3 font-bold font-mono" style={{ color: 'var(--gold)' }}>
                      {s.invoiceNo}
                    </td>
                    <td className="py-3 px-3" style={{ color: 'var(--text-primary)' }}>
                      {branchNameMap.get(s.branchCode.toUpperCase()) || s.branchCode}
                    </td>
                    <td className="py-3 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>
                      {formatDateTime(s.createdAt)}
                    </td>
                    <td className="py-3 px-3" style={{ color: 'var(--text-primary)' }}>
                      {s.cashier}
                    </td>
                    <td className="py-3 px-3" style={{ color: 'var(--text-muted)' }}>
                      {s.items.length} ({s.items.reduce((a, b) => a + b.quantity, 0)})
                    </td>
                    <td className="py-3 px-3" style={{ color: s.discount > 0 ? 'var(--status-error)' : 'var(--text-muted)' }}>
                      {s.discount > 0 ? money(s.discount) : '0'}
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                        style={{
                          backgroundColor:
                            s.paymentMethod.toLowerCase().includes('card')
                              ? 'color-mix(in srgb, var(--cyan) 18%, transparent)'
                              : 'color-mix(in srgb, var(--status-online) 18%, transparent)',
                          color: s.paymentMethod.toLowerCase().includes('card') ? 'var(--cyan)' : 'var(--status-online)',
                        }}
                      >
                        {payLabel(s.paymentMethod)}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-bold" style={{ color: 'var(--text-primary)' }}>
                      {money(s.total)} {tr(english, 'ج.م', 'EGP')}
                    </td>
                    <td className="py-3 px-3 text-center">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setDetailSale(s);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer"
                        style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {tr(english, 'فتح', 'Open')}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Invoice Detail Modal */}
      {detailSale && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setDetailSale(null)}>
          <div
            className="w-full max-w-2xl rounded-2xl p-5 border glass-card space-y-4 max-h-[90vh] overflow-y-auto"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)', backgroundColor: 'var(--surface)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border)' }}>
              <div>
                <h3 className="text-lg font-bold" style={{ color: 'var(--gold)' }}>
                  {tr(english, 'تفاصيل الفاتورة', 'Invoice Details')} #{detailSale.invoiceNo}
                </h3>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {branchNameMap.get(detailSale.branchCode.toUpperCase()) || detailSale.branchCode} · {formatDateTime(detailSale.createdAt)}
                </p>
              </div>
              <button type="button" onClick={() => setDetailSale(null)} className="p-1.5 rounded-lg cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'الكاشير', 'Cashier')}</div>
                <div className="font-bold mt-0.5" style={{ color: 'var(--text-primary)' }}>{detailSale.cashier}</div>
              </div>
              <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'طريقة الدفع', 'Payment')}</div>
                <div className="font-bold mt-0.5" style={{ color: 'var(--cyan)' }}>{payLabel(detailSale.paymentMethod)}</div>
              </div>
              <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'تاريخ الفاتورة', 'Timestamp')}</div>
                <div className="font-bold font-mono mt-0.5" style={{ color: 'var(--text-primary)' }}>{formatDateTime(detailSale.createdAt)}</div>
              </div>
            </div>

            <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الصنف', 'Item')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الكمية', 'Qty')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'السعر', 'Price')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الإجمالي', 'Total')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detailSale.items.map((item, idx) => (
                    <tr key={`${item.barcode}-${idx}`} className="border-b" style={{ borderColor: 'color-mix(in srgb, var(--border) 45%, transparent)' }}>
                      <td className="py-2 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{item.barcode}</td>
                      <td className="py-2 px-3 font-medium" style={{ color: 'var(--text-primary)' }}>{item.name}</td>
                      <td className="py-2 px-3">{item.quantity}</td>
                      <td className="py-2 px-3">{money(item.unitPrice)}</td>
                      <td className="py-2 px-3 font-bold" style={{ color: 'var(--gold)' }}>{money(item.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap justify-between items-center gap-3 pt-2 border-t text-sm" style={{ borderColor: 'var(--border)' }}>
              <div className="space-y-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                <div>{tr(english, 'الإجمالي قبل الخصم:', 'Subtotal:')} <strong style={{ color: 'var(--text-primary)' }}>{money(detailSale.subtotal)}</strong></div>
                <div>{tr(english, 'الخصم:', 'Discount:')} <strong style={{ color: 'var(--status-error)' }}>{money(detailSale.discount)}</strong></div>
              </div>
              <div className="text-lg font-bold" style={{ color: 'var(--gold)' }}>
                {tr(english, 'الإجمالي النهائي:', 'Final Total:')} {money(detailSale.total)} {tr(english, 'ج.م', 'EGP')}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
