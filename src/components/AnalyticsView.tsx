import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Printer, RefreshCw, X } from 'lucide-react';
import { createClient } from '../api';
import { tr, trErrMessage } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import {
  asRec,
  extractItems,
  formatDateTime12,
  formatQty,
  getNum,
  getStr,
  latestPurchaseEvents,
  money,
  parsePurchaseEvent,
  parseSaleEvent,
} from '../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../utils/mobileOps';
import { triggerCleanPrint } from '../utils/posHardware';
import { DesktopIcon, type DesktopIconName } from './DesktopIcon';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

type ReportTab = 'sales' | 'inventory' | 'purchases' | 'expenses' | 'shifts' | 'branches';

interface MovementEntry {
  barcode: string;
  name: string;
  branchCode: string;
  kind: 'Sale' | 'Return' | 'Purchase' | 'TransferIn' | 'TransferOut' | 'Adjustment';
  delta: number;
  createdAt: string;
}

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
  const [allMovementEvents, setAllMovementEvents] = useState<MobileEvent[]>([]);
  const [productEvents, setProductEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [printOpen, setPrintOpen] = useState<'financial' | 'inventory' | null>(null);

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
      const [res, fullRes, prodRes] = await Promise.all([
        fetchMobileOperationsCompat(client, validBranches, target, undefined, {
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          limit: 1000,
        }),
        fromDate || toDate
          ? fetchMobileOperationsCompat(client, validBranches, target, undefined, { limit: 1000 })
          : Promise.resolve(null),
        fetchMobileOperationsCompat(client, validBranches, target, 'Product', { limit: 1000 }),
      ]);
      setEvents(res.events);
      setAllMovementEvents(fullRes ? fullRes.events : res.events);
      setProductEvents(prodRes.events);
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر تحميل التقارير', 'Failed to load reports'));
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

  const productMetaMap = useMemo(() => {
    const m = new Map<string, { name: string; isWeighed: boolean }>();
    for (const ev of productEvents) {
      const p = ev.payload;
      const bc = getStr(p, 'Barcode', 'barcode');
      if (bc && !m.has(bc)) {
        m.set(bc, {
          name: getStr(p, 'Name', 'name') || bc,
          isWeighed: Boolean(p.IsWeighed ?? p.isWeighed),
        });
      }
    }
    return m;
  }, [productEvents]);

  const reportData = useMemo(() => {
    const sales = events.filter((e) => e.entityType === 'Sale').map(parseSaleEvent).filter((s) => !s.isReturn);
    const returns = events.filter((e) => e.entityType === 'Return').map(parseSaleEvent);
    const purchases = latestPurchaseEvents(events).map(parsePurchaseEvent);
    const expenses = events.filter((e) => ['Expense', 'ShopPurchase', 'TraderPayment'].includes(e.entityType));
    const shifts = events.filter((e) => e.entityType === 'Shift');

    const grossSales = sales.reduce((a, b) => a + Math.abs(b.total), 0);
    const totalReturns = returns.reduce((a, b) => a + Math.abs(b.total), 0);
    const netSales = grossSales - totalReturns;
    const avgInvoice = sales.length === 0 ? 0 : netSales / sales.length;
    const totalPurchases = purchases.reduce((a, b) => a + b.total, 0);
    const totalExpenses = expenses.reduce((a, ev) => {
      const p = ev.payload;
      const exp = asRec(p.Expense) || asRec(p.expense);
      return a + (getNum(p, 'Total', 'total', 'Amount', 'amount') || getNum(exp, 'Amount', 'amount'));
    }, 0);

    return {
      sales,
      returns,
      purchases,
      expenses,
      shifts,
      grossSales,
      totalReturns,
      netSales,
      avgInvoice,
      totalPurchases,
      totalExpenses,
    };
  }, [events]);

  // Desktop InventoryReportDialog calculation (Opening / Sold / Returned / Purchased / TransferIn / TransferOut / Closing)
  const inventoryRows = useMemo(() => {
    const scopeUpper = branchFilter && branchFilter !== 'ALL' ? branchFilter.toUpperCase() : null;
    const moves: MovementEntry[] = [];
    const prodNames = new Map<string, string>();

    for (const [bc, meta] of productMetaMap.entries()) prodNames.set(bc, meta.name);

    for (const ev of allMovementEvents) {
      const p = ev.payload;
      const bc = ev.branchCode.toUpperCase();
      if (ev.entityType === 'Sale') {
        const sale = asRec(p.Sale) || asRec(p.sale) || p;
        const dt = getStr(sale, 'CreatedAt', 'createdAt') || ev.createdAt;
        for (const it of extractItems(p)) {
          if (!prodNames.has(it.barcode)) prodNames.set(it.barcode, it.name);
          moves.push({ barcode: it.barcode, name: it.name, branchCode: bc, kind: 'Sale', delta: -Math.abs(it.quantity), createdAt: dt });
        }
      } else if (ev.entityType === 'Return') {
        const sale = asRec(p.Sale) || asRec(p.sale) || p;
        const dt = getStr(sale, 'CreatedAt', 'createdAt') || ev.createdAt;
        for (const it of extractItems(p)) {
          if (!prodNames.has(it.barcode)) prodNames.set(it.barcode, it.name);
          moves.push({ barcode: it.barcode, name: it.name, branchCode: bc, kind: 'Return', delta: Math.abs(it.quantity), createdAt: dt });
        }
      } else if (ev.entityType === 'Purchase') {
        const pur = asRec(p.Purchase) || asRec(p.purchase) || p;
        const dt = getStr(pur, 'CreatedAt', 'createdAt') || ev.createdAt;
        for (const it of extractItems(p)) {
          if (!prodNames.has(it.barcode)) prodNames.set(it.barcode, it.name);
          moves.push({ barcode: it.barcode, name: it.name, branchCode: bc, kind: 'Purchase', delta: it.quantity, createdAt: dt });
        }
      } else if (ev.entityType === 'PurchaseEdit') {
        const dt = getStr(p, 'EditedAt', 'editedAt') || ev.createdAt;
        const adjustments = Array.isArray(p.Adjustments) ? p.Adjustments : [];
        for (const raw of adjustments) {
          const adjustment = asRec(raw);
          if (!adjustment) continue;
          const barcode = getStr(adjustment, 'Barcode', 'barcode');
          const delta = getNum(adjustment, 'Delta', 'delta');
          if (!barcode || delta === 0) continue;
          const name = getStr(adjustment, 'Name', 'name') || prodNames.get(barcode) || barcode;
          if (!prodNames.has(barcode)) prodNames.set(barcode, name);
          moves.push({ barcode, name, branchCode: bc, kind: 'Purchase', delta, createdAt: dt });
        }
      } else if (ev.entityType === 'Transfer') {
        const fromBc = (getStr(p, 'FromBranchCode', 'fromBranchCode') || bc).toUpperCase();
        const toBc = getStr(p, 'ToBranchCode', 'toBranchCode', 'DestinationBranchCode').toUpperCase();
        const dt = getStr(p, 'CreatedAt', 'createdAt') || ev.createdAt;
        for (const it of extractItems(p)) {
          if (!prodNames.has(it.barcode)) prodNames.set(it.barcode, it.name);
          moves.push({ barcode: it.barcode, name: it.name, branchCode: fromBc, kind: 'TransferOut', delta: -Math.abs(it.quantity), createdAt: dt });
          if (toBc) {
            moves.push({ barcode: it.barcode, name: it.name, branchCode: toBc, kind: 'TransferIn', delta: Math.abs(it.quantity), createdAt: dt });
          }
        }
      } else if (ev.entityType === 'StockAdjustment') {
        const barcode = getStr(p, 'Barcode', 'barcode');
        const delta = getNum(p, 'delta', 'Delta');
        moves.push({ barcode, name: prodNames.get(barcode) || barcode, branchCode: bc, kind: 'Adjustment', delta, createdAt: ev.createdAt });
      }
    }

    const fromBound = fromDate ? `${fromDate}T00:00:00` : '';
    const toExclusive = toDate ? `${toDate}T23:59:59.999` : '';

    const byBarcode = new Map<string, MovementEntry[]>();
    for (const mv of moves) {
      if (scopeUpper && mv.branchCode !== scopeUpper) continue;
      const arr = byBarcode.get(mv.barcode) || [];
      arr.push(mv);
      byBarcode.set(mv.barcode, arr);
    }

    const rows = [];
    for (const [barcode, meta] of productMetaMap.entries()) {
      const mine = byBarcode.get(barcode) || [];
      const currentQty = mine.reduce((a, b) => a + b.delta, 0);
      const afterPeriod = toExclusive
        ? mine.filter((m) => m.createdAt > toExclusive).reduce((a, b) => a + b.delta, 0)
        : 0;
      const withinPeriod = mine.filter((m) => {
        if (fromBound && m.createdAt < fromBound) return false;
        if (toExclusive && m.createdAt > toExclusive) return false;
        return true;
      });
      const closing = currentQty - afterPeriod;
      const opening = closing - withinPeriod.reduce((a, b) => a + b.delta, 0);
      const sumKind = (kind: MovementEntry['kind']) =>
        withinPeriod.filter((m) => m.kind === kind).reduce((a, b) => a + b.delta, 0);

      rows.push({
        barcode,
        name: meta.name,
        isWeighed: meta.isWeighed,
        opening,
        sold: -sumKind('Sale'),
        returned: sumKind('Return'),
        purchased: sumKind('Purchase'),
        transferredIn: sumKind('TransferIn'),
        transferredOut: -sumKind('TransferOut'),
        closing,
      });
    }

    return rows.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [allMovementEvents, productMetaMap, branchFilter, fromDate, toDate]);

  const maxBranchSales = Math.max(1, ...branches.map((b) => Math.max(0, b.totalSales ?? 0)));

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'التقارير التفصيلية', 'Comprehensive Reports')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'تقارير المبيعات والجرد والمشتريات والمصروفات والشيفتات ومقارنة الفروع', 'Sales, inventory report, purchases, expenses, shifts & branch comparisons')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPrintOpen(tab === 'inventory' ? 'inventory' : 'financial')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss whitespace-nowrap"
          >
            <Printer className="w-4 h-4" />
            {tab === 'inventory'
              ? tr(english, 'طباعة تقرير الجرد', 'Print Inventory Report')
              : tr(english, 'طباعة التقرير المالي', 'Print Report')}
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
      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-3 gap-3">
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
            {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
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
      </div>

      {/* Financial Totals */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3.5">
        {(
          [
            { label: tr(english, 'إجمالي المبيعات', 'Gross Sales'), val: money(reportData.grossSales), sub: `${reportData.sales.length} ${tr(english, 'فاتورة', 'inv')}`, color: 'var(--cyan)', icon: 'rep_total' as DesktopIconName },
            { label: tr(english, 'المرتجعات', 'Returns'), val: `- ${money(reportData.totalReturns)}`, sub: `${reportData.returns.length} ${tr(english, 'مرتجع', 'ret')}`, color: 'var(--status-error)', icon: 'returns' as DesktopIconName },
            { label: tr(english, 'صافي المبيعات', 'Net Sales'), val: money(reportData.netSales), sub: tr(english, 'ج.م', 'EGP'), color: 'var(--gold)', gold: true, icon: 'shift_net' as DesktopIconName },
            { label: tr(english, 'متوسط الفاتورة', 'Average Invoice'), val: money(reportData.avgInvoice), sub: tr(english, 'ج.م', 'EGP'), color: 'var(--status-online)', icon: 'rep_avg' as DesktopIconName },
            { label: tr(english, 'إجمالي المشتريات', 'Total Purchases'), val: money(reportData.totalPurchases), sub: `${reportData.purchases.length} ${tr(english, 'فاتورة', 'inv')}`, color: 'var(--text-primary)', icon: 'purchases' as DesktopIconName },
            { label: tr(english, 'إجمالي المصروفات', 'Total Expenses'), val: money(reportData.totalExpenses), sub: `${reportData.expenses.length} ${tr(english, 'عملية', 'ops')}`, color: 'var(--status-error)', icon: 'expense_log' as DesktopIconName },
          ]
        ).map((card) => (
          <div key={card.label} className={`rounded-2xl p-4 border ${card.gold ? 'glass-card-gold' : 'glass-card'}`}>
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>{card.label}</div>
              <DesktopIcon name={card.icon} size={16} />
            </div>
            <div className="text-lg font-extrabold mt-1 tabular-nums" style={{ color: card.color }}>{card.val}</div>
            <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>{card.sub}</div>
          </div>
        ))}
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl border text-xs glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Report Tabs */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            { id: 'sales', ar: 'تقارير المبيعات والمرتجعات', en: 'Sales & Returns' },
            { id: 'inventory', ar: 'تقرير الجرد', en: 'Inventory Report' },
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
            className={`px-4 py-2 rounded-xl text-xs font-bold cursor-pointer whitespace-nowrap ${
              tab === t.id ? 'btn-gold-gloss' : 'btn-glass'
            }`}
            style={tab === t.id ? undefined : { color: 'var(--text-muted)' }}
          >
            {english ? t.en : t.ar}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <div className="rounded-2xl border glass-card overflow-hidden">
        {tab === 'sales' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs glass-table">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'النوع', 'Type')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'رقم الفاتورة', 'Invoice #')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الموظف', 'Staff')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الدفع', 'Method')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الصافي', 'Amount')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'التاريخ', 'Date')}</th>
                </tr>
              </thead>
              <tbody>
                {[...reportData.sales, ...reportData.returns].map((s) => (
                  <tr key={s.eventId}>
                    <td className="py-2.5 px-3 font-bold" style={{ color: s.isReturn ? 'var(--status-error)' : 'var(--status-online)' }}>
                      {s.isReturn ? tr(english, 'مرتجع', 'Return') : tr(english, 'بيع', 'Sale')}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold">{s.invoiceNo}</td>
                    <td className="py-2.5 px-3">{branchNameMap.get(s.branchCode.toUpperCase()) || s.branchCode}</td>
                    <td className="py-2.5 px-3">{s.cashier}</td>
                    <td className="py-2.5 px-3">{s.paymentMethod}</td>
                    <td className="py-2.5 px-3 font-extrabold" style={{ color: s.isReturn ? 'var(--status-error)' : 'var(--gold)' }}>
                      {s.isReturn ? `- ${money(Math.abs(s.total))}` : money(s.total)}
                    </td>
                    <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(s.createdAt, english)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'inventory' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs glass-table">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'المنتج', 'Product')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'أول المدة', 'Opening')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'مبيعات', 'Sold')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'مرتجع', 'Returned')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'مشتريات', 'Purchased')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'تحويل وارد', 'Transfer in')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'تحويل صادر', 'Transfer out')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'آخر المدة', 'Closing')}</th>
                </tr>
              </thead>
              <tbody>
                {inventoryRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                      {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد بيانات جرد', 'No inventory movements')}
                    </td>
                  </tr>
                ) : (
                  inventoryRows.map((r) => (
                    <tr key={r.barcode}>
                      <td className="py-2.5 px-3 font-bold" style={{ color: 'var(--text-primary)' }}>
                        {r.name}
                        <div className="text-[10px] font-mono font-normal" style={{ color: 'var(--text-muted)' }}>{r.barcode}</div>
                      </td>
                      <td className="py-2.5 px-3">{formatQty(r.opening, r.isWeighed, english)}</td>
                      <td className="py-2.5 px-3" style={{ color: 'var(--status-error)' }}>{formatQty(r.sold, r.isWeighed, english)}</td>
                      <td className="py-2.5 px-3" style={{ color: 'var(--cyan)' }}>{formatQty(r.returned, r.isWeighed, english)}</td>
                      <td className="py-2.5 px-3" style={{ color: 'var(--status-online)' }}>{formatQty(r.purchased, r.isWeighed, english)}</td>
                      <td className="py-2.5 px-3">{formatQty(r.transferredIn, r.isWeighed, english)}</td>
                      <td className="py-2.5 px-3">{formatQty(r.transferredOut, r.isWeighed, english)}</td>
                      <td className="py-2.5 px-3 font-extrabold" style={{ color: 'var(--gold)' }}>{formatQty(r.closing, r.isWeighed, english)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'purchases' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs glass-table">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'رقم الفاتورة', 'Invoice #')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'عدد الأصناف', 'Items')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'إجمالي الكمية', 'Total Qty')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'التاريخ', 'Date')}</th>
                </tr>
              </thead>
              <tbody>
                {reportData.purchases.map((p) => (
                  <tr key={p.eventId}>
                    <td className="py-2.5 px-3 font-mono font-bold" style={{ color: 'var(--cyan)' }}>{p.invoiceNo}</td>
                    <td className="py-2.5 px-3">{branchNameMap.get(p.branchCode.toUpperCase()) || p.branchCode}</td>
                    <td className="py-2.5 px-3">{p.items.length}</td>
                    <td className="py-2.5 px-3 font-extrabold" style={{ color: 'var(--gold)' }}>{formatQty(p.totalQty)}</td>
                    <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(p.createdAt, english)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'expenses' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs glass-table">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'النوع', 'Type')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'البيان', 'Description')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'المبلغ', 'Amount')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'التاريخ', 'Date')}</th>
                </tr>
              </thead>
              <tbody>
                {reportData.expenses.map((ev) => {
                  const p = ev.payload;
                  const exp = asRec(p.Expense) || asRec(p.expense);
                  const desc =
                    getStr(exp, 'Description', 'description') ||
                    getStr(p, 'ProductName', 'TraderName', 'Description', 'description') ||
                    ev.entityType;
                  const cat = getStr(p, 'Category', 'category');
                  const typeLabel =
                    cat === 'ShopPurchase' || desc.startsWith('شراء منتج للمحل')
                      ? tr(english, 'شراء للمحل', 'Shop Purchase')
                      : cat === 'TraderPayment' || desc.startsWith('دفع فاتورة لتاجر')
                        ? tr(english, 'دفع لتاجر', 'Trader Payment')
                        : tr(english, 'مصروف', 'Expense');
                  const amt = getNum(exp, 'Amount', 'amount') || getNum(p, 'Total', 'Amount');
                  return (
                    <tr key={ev.eventId}>
                      <td className="py-2.5 px-3 font-bold" style={{ color: 'var(--cyan)' }}>{typeLabel}</td>
                      <td className="py-2.5 px-3">{desc}</td>
                      <td className="py-2.5 px-3">{branchNameMap.get(ev.branchCode.toUpperCase()) || ev.branchCode}</td>
                      <td className="py-2.5 px-3 font-extrabold" style={{ color: 'var(--status-error)' }}>{money(amt)}</td>
                      <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(ev.createdAt, english)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'shifts' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs glass-table">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الموظف', 'User')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الحالة', 'Status')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'البداية', 'Started')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الإغلاق', 'Closed')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'نقدي', 'Cash')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'بطاقة', 'Card')}</th>
                  <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'النقدية الفعلية', 'Actual Cash')}</th>
                </tr>
              </thead>
              <tbody>
                {reportData.shifts.map((ev) => {
                  const p = ev.payload;
                  const sh = asRec(p.Shift) || asRec(p.shift) || p;
                  const st = getStr(sh, 'Status', 'status') || (ev.operation === 'Close' ? 'Closed' : 'Open');
                  const isOpen = st.toLowerCase() === 'open';
                  const cash = getNum(sh, 'CashSales', 'cashSales');
                  const card = getNum(sh, 'CardSales', 'cardSales');
                  const trader = getNum(sh, 'TraderPayments', 'traderPayments');
                  const shop = getNum(sh, 'ShopPurchases', 'shopPurchases');
                  // Matches the server's authoritative NetAfterExpenses: also deduct
                  // general/ordinary expenses, not just trader payments and shop purchases.
                  const general = getNum(sh, 'GeneralExpenses', 'generalExpenses');
                  const actualCash = Math.max(0, (cash + card) - trader - shop - general);
                  return (
                    <tr key={ev.eventId}>
                      <td className="py-2.5 px-3 font-semibold">{getStr(p, 'UserName', 'userName') || '—'}</td>
                      <td className="py-2.5 px-3">{branchNameMap.get(ev.branchCode.toUpperCase()) || ev.branchCode}</td>
                      <td className="py-2.5 px-3 font-bold" style={{ color: isOpen ? 'var(--status-online)' : 'var(--text-muted)' }}>
                        {isOpen ? tr(english, 'مفتوح', 'Open') : tr(english, 'مغلق', 'Closed')}
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap">{formatDateTime12(getStr(sh, 'StartedAt', 'startedAt') || ev.createdAt, english)}</td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap">{getStr(sh, 'ClosedAt', 'closedAt') ? formatDateTime12(getStr(sh, 'ClosedAt', 'closedAt'), english) : '—'}</td>
                      <td className="py-2.5 px-3 font-bold" style={{ color: 'var(--status-online)' }}>{money(cash)}</td>
                      <td className="py-2.5 px-3 font-bold" style={{ color: 'var(--cyan)' }}>{money(card)}</td>
                      <td className="py-2.5 px-3 font-extrabold" style={{ color: 'var(--gold)' }}>{money(actualCash)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'branches' && (
          <div className="p-5 space-y-4">
            {branches.map((b) => {
              const tot = Math.max(0, b.totalSales ?? 0);
              const pct = Math.max(4, Math.round((tot / maxBranchSales) * 100));
              return (
                <div key={b.code} className="space-y-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="font-bold">{b.name || b.code} ({b.code})</span>
                    <span className="font-bold tabular-nums" style={{ color: 'var(--gold)' }}>
                      {tr(english, 'اليوم:', 'Today:')} {money(b.todaySales ?? 0)} · {tr(english, 'الإجمالي:', 'Total:')} {money(tot)} {tr(english, 'ج.م', 'EGP')}
                    </span>
                  </div>
                  <div className="h-3 rounded-full overflow-hidden glass-inset">
                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: 'linear-gradient(90deg, var(--cyan), var(--gold))' }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Solid Printable Report Modal */}
      {printOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setPrintOpen(null)}>
          <div className="w-full max-w-4xl rounded-3xl p-6 border mobile-modal cg-print-target space-y-4 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <div>
                <h3 className="text-lg font-extrabold" style={{ color: 'var(--gold)' }}>
                  {printOpen === 'inventory'
                    ? tr(english, 'تقرير الجرد التفصيلي', 'Detailed Inventory Report')
                    : tr(english, 'التقرير المالي الشامل', 'Financial Summary Report')}
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {branchFilter === 'ALL' ? tr(english, 'كل الفروع', 'All branches') : branchNameMap.get(branchFilter.toUpperCase()) || branchFilter} · {formatDateTime12(new Date().toISOString(), english)}
                </p>
              </div>
              <div className="flex items-center gap-2 cg-no-print">
                <button
                  type="button"
                  onClick={() => triggerCleanPrint(210)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
                >
                  <Printer className="w-4 h-4" />
                  <span>{tr(english, 'طباعة', 'Print')}</span>
                </button>
                <button type="button" onClick={() => setPrintOpen(null)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {printOpen === 'financial' ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3.5 rounded-2xl glass-inset">
                  <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي المبيعات', 'Gross Sales')}</div>
                  <div className="text-base font-extrabold mt-1" style={{ color: 'var(--cyan)' }}>{money(reportData.grossSales)}</div>
                </div>
                <div className="p-3.5 rounded-2xl glass-inset">
                  <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'المرتجعات', 'Returns')}</div>
                  <div className="text-base font-extrabold mt-1" style={{ color: 'var(--status-error)' }}>- {money(reportData.totalReturns)}</div>
                </div>
                <div className="p-3.5 rounded-2xl glass-inset">
                  <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'صافي المبيعات', 'Net Sales')}</div>
                  <div className="text-base font-extrabold mt-1" style={{ color: 'var(--gold)' }}>{money(reportData.netSales)}</div>
                </div>
                <div className="p-3.5 rounded-2xl glass-inset">
                  <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'المشتريات', 'Purchases')}</div>
                  <div className="text-base font-extrabold mt-1">{money(reportData.totalPurchases)}</div>
                </div>
                <div className="p-3.5 rounded-2xl glass-inset">
                  <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'المصروفات', 'Expenses')}</div>
                  <div className="text-base font-extrabold mt-1" style={{ color: 'var(--status-error)' }}>{money(reportData.totalExpenses)}</div>
                </div>
                <div className="p-3.5 rounded-2xl glass-inset">
                  <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'متوسط الفاتورة', 'Avg Invoice')}</div>
                  <div className="text-base font-extrabold mt-1" style={{ color: 'var(--status-online)' }}>{money(reportData.avgInvoice)}</div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl overflow-x-auto glass-inset">
                <table className="w-full text-xs glass-table">
                  <thead>
                    <tr style={{ color: 'var(--text-muted)' }}>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'المنتج', 'Product')}</th>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'أول', 'Open')}</th>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'بيع', 'Sold')}</th>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'مرتجع', 'Ret')}</th>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'شراء', 'Pur')}</th>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'آخر', 'Close')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventoryRows.map((r) => (
                      <tr key={r.barcode}>
                        <td className="py-2 px-3 font-bold">{r.name}</td>
                        <td className="py-2 px-3">{formatQty(r.opening, r.isWeighed, english)}</td>
                        <td className="py-2 px-3">{formatQty(r.sold, r.isWeighed, english)}</td>
                        <td className="py-2 px-3">{formatQty(r.returned, r.isWeighed, english)}</td>
                        <td className="py-2 px-3">{formatQty(r.purchased, r.isWeighed, english)}</td>
                        <td className="py-2 px-3 font-extrabold" style={{ color: 'var(--gold)' }}>{formatQty(r.closing, r.isWeighed, english)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

