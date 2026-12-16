import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, Printer, RefreshCw, Search, TrendingDown, TrendingUp, X } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { asRec, formatDateTime12, getNum, getStr, money, parseSaleEvent, type ParsedSale } from '../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../utils/mobileOps';
import { triggerCleanPrint } from '../utils/posHardware';
import { DesktopIcon, type DesktopIconName } from './DesktopIcon';
import { loadReceiptSettings } from './windows/receiptConfig';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
  onOpenReports: () => void;
}

interface ParsedShift {
  key: string;
  eventId: string;
  branchCode: string;
  userName: string;
  displayName: string;
  startedAt: string;
  closedAt: string;
  status: string;
  cashSales: number;
  cardSales: number;
  traderPayments: number;
  shopPurchases: number;
  generalExpenses: number;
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
  const [subTab, setSubTab] = useState<'shifts' | 'invoices'>('shifts');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [payFilter, setPayFilter] = useState<'ALL' | 'Cash' | 'Card'>('ALL');
  const [search, setSearch] = useState('');
  const [events, setEvents] = useState<MobileEvent[]>([]);
  const [shiftEvents, setShiftEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailSale, setDetailSale] = useState<ParsedSale | null>(null);
  const [detailShift, setDetailShift] = useState<ParsedShift | null>(null);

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
      const [saleRes, shRes] = await Promise.all([
        fetchMobileOperationsCompat(client, validBranches, target, 'Sale', {
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          limit: 500,
        }),
        fetchMobileOperationsCompat(client, validBranches, target, 'Shift', {
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          limit: 500,
        }),
      ]);
      setEvents(saleRes.events);
      setShiftEvents(shRes.events);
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

  const parsedShifts = useMemo(() => {
    // Merge Start + Close shift events per (branch + user + startedAt prefix) keeping latest state
    const map = new Map<string, ParsedShift>();
    const orderedAsc = [...shiftEvents].reverse();
    for (const ev of orderedAsc) {
      const p = ev.payload;
      const sh = asRec(p.Shift) || asRec(p.shift) || p;
      const userName = getStr(p, 'UserName', 'userName') || getStr(sh, 'UserName', 'userName') || '—';
      const displayName = getStr(p, 'DisplayName', 'displayName') || userName;
      const startedAt = getStr(sh, 'StartedAt', 'startedAt') || ev.createdAt;
      const closedAt = getStr(sh, 'ClosedAt', 'closedAt');
      const status = getStr(sh, 'Status', 'status') || (ev.operation === 'Close' ? 'Closed' : 'Open');
      const shiftId = getStr(sh, 'Id', 'id');
      const dedupKey = shiftId
        ? `${ev.branchCode.toUpperCase()}:${shiftId}`
        : `${ev.branchCode.toUpperCase()}:${userName.toLowerCase()}:${startedAt.slice(0, 19)}`;

      const existing = map.get(dedupKey);
      const cashSales = getNum(sh, 'CashSales', 'cashSales') || existing?.cashSales || 0;
      const cardSales = getNum(sh, 'CardSales', 'cardSales') || existing?.cardSales || 0;
      const traderPayments = getNum(sh, 'TraderPayments', 'traderPayments') || existing?.traderPayments || 0;
      const shopPurchases = getNum(sh, 'ShopPurchases', 'shopPurchases') || existing?.shopPurchases || 0;
      // "GeneralExpenses" on the Shift entity holds ordinary/general expenses only
      // (trader payments and shop purchases are tracked separately above), matching
      // the server's authoritative NetAfterExpenses calculation.
      const generalExpenses = getNum(sh, 'GeneralExpenses', 'generalExpenses') || existing?.generalExpenses || 0;

      map.set(dedupKey, {
        key: dedupKey,
        eventId: ev.eventId,
        branchCode: ev.branchCode,
        userName,
        displayName,
        startedAt: existing?.startedAt || startedAt,
        closedAt: closedAt || existing?.closedAt || '',
        status,
        cashSales,
        cardSales,
        traderPayments,
        shopPurchases,
        generalExpenses,
      });
    }
    const q = search.trim().toLowerCase();
    return [...map.values()]
      .filter((s) => !q || s.userName.toLowerCase().includes(q) || s.displayName.toLowerCase().includes(q))
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  }, [shiftEvents, search]);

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

  // Matches the server's authoritative NetAfterExpenses (Windows/CloudflareWorker/src/index.js):
  // cash+card sales minus trader payments, shop purchases AND general/ordinary expenses.
  const shiftComparison = useMemo(() => {
    if (!detailShift) return null;
    const totalSales = detailShift.cashSales + detailShift.cardSales;
    const totalExpenses = detailShift.traderPayments + detailShift.shopPurchases + detailShift.generalExpenses;
    const actualCash = totalSales - totalExpenses;
    const prev = parsedShifts
      .filter(
        (x) =>
          x.userName.toLowerCase() === detailShift.userName.toLowerCase() &&
          x.branchCode.toUpperCase() === detailShift.branchCode.toUpperCase() &&
          x.startedAt < detailShift.startedAt
      )
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0];
    const previousActualCash = prev
      ? (prev.cashSales + prev.cardSales) - prev.traderPayments - prev.shopPurchases - prev.generalExpenses
      : 0;
    const change =
      previousActualCash === 0
        ? actualCash > 0
          ? 100
          : 0
        : ((actualCash - previousActualCash) / previousActualCash) * 100;
    return { totalSales, totalExpenses, actualCash, previousActualCash, change, up: change >= 0 };
  }, [detailShift, parsedShifts]);

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {subTab === 'shifts'
              ? tr(english, 'تقارير الشفتات', 'Shift Reports')
              : tr(english, 'فواتير المبيعات', 'Sales Invoices')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {subTab === 'shifts'
              ? tr(english, 'مطابق لتقارير الشفتات في الكمبيوتر: النقدية الفعلية بعد خصم التجار ومشتريات المحل ونسبة التغير', 'Matches desktop Shifts report: Actual cash after expenses & shift comparison')
              : tr(english, 'سجل الفواتير التفصيلي من الفروع مع الأصناف والخصومات وطرق الدفع', 'Detailed branch invoices with line items, discounts & payment methods')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border p-1 glass-card">
            <button
              type="button"
              onClick={() => setSubTab('shifts')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap transition-all ${
                subTab === 'shifts' ? 'btn-gold-gloss' : 'hover:opacity-90'
              }`}
              style={subTab === 'shifts' ? undefined : { color: 'var(--text-muted)' }}
            >
              <DesktopIcon name="shift_timer" size={14} />
              {tr(english, 'تقارير الشفتات', 'Shift Reports')}
            </button>
            <button
              type="button"
              onClick={() => setSubTab('invoices')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap transition-all ${
                subTab === 'invoices' ? 'btn-gold-gloss' : 'hover:opacity-90'
              }`}
              style={subTab === 'invoices' ? undefined : { color: 'var(--text-muted)' }}
            >
              <DesktopIcon name="receipt_list" size={14} />
              {tr(english, 'فواتير المبيعات', 'Sales Invoices')}
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenReports}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass whitespace-nowrap"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))', color: 'var(--gold)' }}
          >
            <DesktopIcon name="analytics_wave" size={15} />
            {tr(english, 'فتح التقارير', 'Open reports')}
          </button>

          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="p-2.5 rounded-xl cursor-pointer btn-glass"
            style={{ color: 'var(--cyan)' }}
            title={tr(english, 'تحديث')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'الفرع', 'Branch')}
          </label>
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
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'من تاريخ', 'From date')}
          </label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full rounded-xl px-3 py-2 text-xs outline-none glass-input"
          />
        </div>

        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'إلى تاريخ', 'To date')}
          </label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full rounded-xl px-3 py-2 text-xs outline-none glass-input"
          />
        </div>

        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'طريقة الدفع', 'Payment method')}
          </label>
          <select
            value={payFilter}
            onChange={(e) => setPayFilter(e.target.value as 'ALL' | 'Cash' | 'Card')}
            disabled={subTab === 'shifts'}
            className="w-full rounded-xl px-3 py-2 text-xs font-semibold outline-none glass-input disabled:opacity-45"
          >
            <option value="ALL">{tr(english, 'الكل (نقدي + بطاقة)', 'All methods')}</option>
            <option value="Cash">{tr(english, 'نقدي', 'Cash')}</option>
            <option value="Card">{tr(english, 'بطاقة', 'Card')}</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
            {subTab === 'shifts'
              ? tr(english, 'بحث باسم المستخدم', 'Search username')
              : tr(english, 'بحث برقم الفاتورة / الكاشير / الصنف', 'Search invoice / cashier / item')}
          </label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr(english, 'ابحث...', 'Search...')}
              className="w-full rounded-xl ps-8 pe-3 py-2 text-xs outline-none glass-input"
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl border text-xs glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {subTab === 'shifts' ? (
        <div className="rounded-2xl border glass-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start glass-table">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'المستخدم', 'User')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الحالة', 'Status')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'وقت الفتح', 'Started')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'وقت الإغلاق', 'Closed')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'البيع النقدي', 'Cash')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'البطاقة', 'Card')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'النقدية الفعلية', 'Actual Cash')}</th>
                  <th className="py-3.5 px-3 text-center font-bold">{tr(english, 'تقرير الشفت', 'Report')}</th>
                </tr>
              </thead>
              <tbody>
                {parsedShifts.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                      {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد شفتات مسجلة', 'No shifts recorded')}
                    </td>
                  </tr>
                ) : (
                  parsedShifts.map((sh) => {
                    const isOpen = sh.status.toLowerCase() === 'open';
                    const actualCash = (sh.cashSales + sh.cardSales) - sh.traderPayments - sh.shopPurchases - sh.generalExpenses;
                    return (
                      <tr key={sh.key} onClick={() => setDetailShift(sh)} className="cursor-pointer">
                        <td className="py-3 px-3 font-bold" style={{ color: 'var(--text-primary)' }}>{sh.userName}</td>
                        <td className="py-3 px-3">{branchNameMap.get(sh.branchCode.toUpperCase()) || sh.branchCode}</td>
                        <td className="py-3 px-3 font-bold" style={{ color: isOpen ? 'var(--status-online)' : 'var(--text-muted)' }}>
                          {isOpen ? tr(english, 'مفتوح', 'Open') : tr(english, 'مغلق', 'Closed')}
                        </td>
                        <td className="py-3 px-3 font-mono whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(sh.startedAt, english)}</td>
                        <td className="py-3 px-3 font-mono whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                          {sh.closedAt ? formatDateTime12(sh.closedAt, english) : tr(english, 'مفتوح', 'Open')}
                        </td>
                        <td className="py-3 px-3 font-semibold" style={{ color: 'var(--status-online)' }}>{money(sh.cashSales)}</td>
                        <td className="py-3 px-3 font-semibold" style={{ color: 'var(--cyan)' }}>{money(sh.cardSales)}</td>
                        <td className="py-3 px-3 font-extrabold" style={{ color: 'var(--gold)' }}>{money(actualCash)} {tr(english, 'ج.م', 'EGP')}</td>
                        <td className="py-3 px-3 text-center">
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setDetailShift(sh);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg cursor-pointer btn-glass"
                            style={{ color: 'var(--gold)' }}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {tr(english, 'عرض', 'Open')}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3.5">
            {(
              [
                { label: tr(english, 'عدد الفواتير', 'Invoices'), val: String(totals.count), color: 'var(--cyan)', icon: 'rep_count' as DesktopIconName },
                { label: tr(english, 'إجمالي المبيعات', 'Gross Total'), val: `${money(totals.gross)}`, color: 'var(--gold)', icon: 'kpi_sales' as DesktopIconName },
                { label: tr(english, 'إجمالي الخصومات', 'Discounts'), val: `${money(totals.discount)}`, color: 'var(--status-error)', icon: 'kpi_exp' as DesktopIconName },
                { label: tr(english, 'مبيعات نقدي', 'Cash Sales'), val: `${money(totals.cash)}`, color: 'var(--status-online)', icon: 'pay_cash' as DesktopIconName },
                { label: tr(english, 'مبيعات بطاقة', 'Card Sales'), val: `${money(totals.card)}`, color: 'var(--cyan)', icon: 'pay_card' as DesktopIconName },
              ]
            ).map((k) => (
              <div key={k.label} className="rounded-2xl p-4 border glass-card flex items-start justify-between gap-2">
                <div>
                  <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>{k.label}</div>
                  <div className="text-xl font-extrabold mt-1 tabular-nums" style={{ color: k.color }}>{k.val}</div>
                </div>
                <div className="w-9 h-9 rounded-xl glass-inset flex items-center justify-center shrink-0">
                  <DesktopIcon name={k.icon} size={18} />
                </div>
              </div>
            ))}
          </div>

          {/* Invoices Table */}
          <div className="rounded-2xl border glass-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-start glass-table">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'رقم الفاتورة', 'Invoice #')}</th>
                    <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                    <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
                    <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الكاشير', 'Cashier')}</th>
                    <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الأصناف', 'Items')}</th>
                    <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الخصم', 'Discount')}</th>
                    <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الدفع', 'Payment')}</th>
                    <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الإجمالي النهائي', 'Final Total')}</th>
                    <th className="py-3.5 px-3 text-center font-bold">{tr(english, 'التفاصيل', 'Details')}</th>
                  </tr>
                </thead>
                <tbody>
                  {parsedSales.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                        {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد فواتير مطابقة', 'No matching invoices')}
                      </td>
                    </tr>
                  ) : (
                    parsedSales.map((s) => (
                      <tr key={s.eventId} onClick={() => setDetailSale(s)} className="cursor-pointer">
                        <td className="py-3 px-3 font-bold font-mono" style={{ color: 'var(--gold)' }}>{s.invoiceNo}</td>
                        <td className="py-3 px-3" style={{ color: 'var(--text-primary)' }}>
                          {branchNameMap.get(s.branchCode.toUpperCase()) || s.branchCode}
                        </td>
                        <td className="py-3 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>
                          {formatDateTime12(s.createdAt, english)}
                        </td>
                        <td className="py-3 px-3" style={{ color: 'var(--text-primary)' }}>{s.cashier}</td>
                        <td className="py-3 px-3" style={{ color: 'var(--text-muted)' }}>
                          {s.items.length} ({s.items.reduce((a, b) => a + b.quantity, 0)})
                        </td>
                        <td className="py-3 px-3" style={{ color: s.discount > 0 ? 'var(--status-error)' : 'var(--text-muted)' }}>
                          {s.discount > 0 ? money(s.discount) : '0'}
                        </td>
                        <td className="py-3 px-3 font-bold" style={{ color: s.paymentMethod.toLowerCase().includes('card') ? 'var(--cyan)' : 'var(--status-online)' }}>
                          {payLabel(s.paymentMethod)}
                        </td>
                        <td className="py-3 px-3 font-extrabold" style={{ color: 'var(--text-primary)' }}>
                          {money(s.total)} {tr(english, 'ج.م', 'EGP')}
                        </td>
                        <td className="py-3 px-3 text-center">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setDetailSale(s);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg cursor-pointer btn-glass"
                              style={{ color: 'var(--cyan)' }}
                            >
                              <Eye className="w-3.5 h-3.5" />
                              {tr(english, 'فتح', 'Open')}
                            </button>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setDetailSale(s);
                                const cfg = loadReceiptSettings();
                                setTimeout(() => triggerCleanPrint(cfg.paperWidthMm), 120);
                              }}
                              className="p-1.5 rounded-lg cursor-pointer btn-glass"
                              style={{ color: 'var(--gold)' }}
                              title={tr(english, 'طباعة الفاتورة', 'Print invoice')}
                            >
                              <Printer className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Shift Report Modal (Solid Mobile Modal + Print Action) */}
      {detailShift && shiftComparison && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setDetailShift(null)}>
          <div
            className="w-full max-w-xl rounded-3xl p-6 border mobile-modal cg-print-target space-y-4 max-h-[90vh] overflow-y-auto"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <div>
                <h3 className="text-lg font-extrabold" style={{ color: 'var(--text-primary)' }}>
                  {tr(english, `تقرير شفت ${detailShift.userName}`, `Shift Report: ${detailShift.userName}`)}
                </h3>
                <p className="text-xs font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {branchNameMap.get(detailShift.branchCode.toUpperCase()) || detailShift.branchCode} · {formatDateTime12(detailShift.startedAt, english)} —{' '}
                  {detailShift.closedAt ? formatDateTime12(detailShift.closedAt, english) : tr(english, 'مفتوح', 'Open')}
                </p>
              </div>
              <div className="flex items-center gap-1.5 cg-no-print">
                <button
                  type="button"
                  onClick={() => triggerCleanPrint(210)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{tr(english, 'طباعة', 'Print')}</span>
                </button>
                <button type="button" onClick={() => setDetailShift(null)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              {(
                [
                  { label: tr(english, 'إجمالي البيع النقدي', 'Total Cash Sales'), value: detailShift.cashSales, strong: false, icon: 'pay_cash' as DesktopIconName },
                  { label: tr(english, 'إجمالي البيع بالبطاقة', 'Total Card Sales'), value: detailShift.cardSales, strong: false, icon: 'pay_card' as DesktopIconName },
                  { label: tr(english, 'إجمالي المبيعات قبل خصم المصروفات', 'Total Sales Before Expenses'), value: shiftComparison.totalSales, strong: false, icon: 'pay_cash' as DesktopIconName },
                  { label: tr(english, 'دفع فاتورة لتاجر', 'Trader Payments'), value: detailShift.traderPayments, strong: false, icon: 'trader_bill' as DesktopIconName },
                  { label: tr(english, 'شراء منتج للمحل', 'Shop Purchases'), value: detailShift.shopPurchases, strong: false, icon: 'shop_cost' as DesktopIconName },
                  { label: tr(english, 'مصروفات عامة', 'General Expenses'), value: detailShift.generalExpenses, strong: false, icon: 'expense_log' as DesktopIconName },
                  { label: tr(english, 'إجمالي المصروفات', 'Total Expenses'), value: shiftComparison.totalExpenses, strong: false, icon: 'expense_log' as DesktopIconName },
                  {
                    label: tr(english, 'صافي الشفت بعد خصم المصروفات', 'Net Shift After Expenses'),
                    value: shiftComparison.actualCash,
                    strong: true,
                    icon: 'shift_net' as DesktopIconName,
                  },
                ]
              ).map((row) => (
                <div
                  key={row.label}
                  className={`p-3.5 rounded-2xl flex items-center justify-between gap-2 ${row.strong ? 'glass-card-gold border' : 'glass-inset'}`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <DesktopIcon name={row.icon} size={18} />
                    <span style={{ color: row.strong ? 'var(--text-primary)' : 'var(--text-muted)', fontWeight: row.strong ? 700 : 500 }}>
                      {row.label}
                    </span>
                  </div>
                  <span className="text-sm font-extrabold tabular-nums shrink-0" style={{ color: row.strong ? 'var(--gold)' : 'var(--text-primary)' }}>
                    {money(row.value)} {tr(english, 'ج.م', 'EGP')}
                  </span>
                </div>
              ))}
            </div>

            {/* Shift-to-shift comparison */}
            <div className="p-4 rounded-2xl glass-inset space-y-2.5">
              <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                {tr(english, 'مقارنة المبيعات مع آخر يوم بيع لنفس المستخدم', "Comparison with User's Previous Shift")}
              </div>
              <div className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {tr(
                  english,
                  `النقدية الفعلية اليوم: ${money(shiftComparison.actualCash)} ج.م  ·  في الشفت السابق: ${money(shiftComparison.previousActualCash)} ج.م`,
                  `Actual cash today: ${money(shiftComparison.actualCash)} EGP  ·  Previous shift: ${money(shiftComparison.previousActualCash)} EGP`
                )}
              </div>
              <div className="flex items-center justify-center gap-2 py-1">
                {shiftComparison.up ? (
                  <TrendingUp className="w-6 h-6" style={{ color: 'var(--status-online)' }} />
                ) : (
                  <TrendingDown className="w-6 h-6" style={{ color: 'var(--status-error)' }} />
                )}
                <span className="text-2xl font-extrabold tabular-nums" style={{ color: shiftComparison.up ? 'var(--status-online)' : 'var(--status-error)' }}>
                  {Math.abs(shiftComparison.change).toFixed(1)}%
                </span>
              </div>
              <div className="h-2.5 rounded-full overflow-hidden glass-inset">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.min(100, Math.round((shiftComparison.actualCash / Math.max(1, Math.max(shiftComparison.previousActualCash, shiftComparison.actualCash))) * 100))}%`,
                    backgroundColor: shiftComparison.up ? 'var(--status-online)' : 'var(--status-error)',
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Invoice Detail Modal (Solid Mobile Modal + Print Invoice) */}
      {detailSale && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setDetailSale(null)}>
          <div
            className="w-full max-w-2xl rounded-3xl p-6 border mobile-modal cg-print-target space-y-4 max-h-[90vh] overflow-y-auto"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <div>
                <h3 className="text-lg font-extrabold" style={{ color: 'var(--gold)' }}>
                  {tr(english, 'تفاصيل الفاتورة', 'Invoice Details')} #{detailSale.invoiceNo}
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {branchNameMap.get(detailSale.branchCode.toUpperCase()) || detailSale.branchCode} · {formatDateTime12(detailSale.createdAt, english)}
                </p>
              </div>
              <div className="flex items-center gap-1.5 cg-no-print">
                <button
                  type="button"
                  onClick={() => triggerCleanPrint(loadReceiptSettings().paperWidthMm)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{tr(english, 'طباعة الفاتورة', 'Print Invoice')}</span>
                </button>
                <button type="button" onClick={() => setDetailSale(null)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-2xl glass-inset">
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'الكاشير', 'Cashier')}</div>
                <div className="font-bold mt-0.5" style={{ color: 'var(--text-primary)' }}>{detailSale.cashier}</div>
              </div>
              <div className="p-3 rounded-2xl glass-inset">
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'طريقة الدفع', 'Payment')}</div>
                <div className="font-bold mt-0.5" style={{ color: 'var(--cyan)' }}>{payLabel(detailSale.paymentMethod)}</div>
              </div>
              <div className="p-3 rounded-2xl glass-inset">
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'تاريخ الفاتورة', 'Timestamp')}</div>
                <div className="font-bold font-mono mt-0.5" style={{ color: 'var(--text-primary)' }}>{formatDateTime12(detailSale.createdAt, english)}</div>
              </div>
            </div>

            <div className="rounded-2xl glass-inset overflow-hidden">
              <table className="w-full text-xs glass-table">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الصنف', 'Item')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الكمية', 'Qty')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'السعر', 'Price')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الإجمالي', 'Total')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detailSale.items.map((item, idx) => (
                    <tr key={`${item.barcode}-${idx}`}>
                      <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{item.barcode}</td>
                      <td className="py-2.5 px-3 font-semibold" style={{ color: 'var(--text-primary)' }}>{item.name}</td>
                      <td className="py-2.5 px-3">{item.quantity}</td>
                      <td className="py-2.5 px-3">{money(item.unitPrice)}</td>
                      <td className="py-2.5 px-3 font-bold" style={{ color: 'var(--gold)' }}>{money(item.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap justify-between items-center gap-3 pt-3 border-t text-sm" style={{ borderColor: 'var(--hairline)' }}>
              <div className="space-y-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                <div>{tr(english, 'الإجمالي قبل الخصم:', 'Subtotal:')} <strong style={{ color: 'var(--text-primary)' }}>{money(detailSale.subtotal)}</strong></div>
                <div>{tr(english, 'الخصم:', 'Discount:')} <strong style={{ color: 'var(--status-error)' }}>{money(detailSale.discount)}</strong></div>
              </div>
              <div className="text-lg font-extrabold tabular-nums" style={{ color: 'var(--gold)' }}>
                {tr(english, 'الإجمالي النهائي:', 'Final Total:')} {money(detailSale.total)} {tr(english, 'ج.م', 'EGP')}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

