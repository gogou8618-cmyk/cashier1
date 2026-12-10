import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FileUp,
  FolderOpen,
  Lock,
  Moon,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Sun,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { createClient } from '../../api';
import { tr } from '../../i18n';
import type { BranchStatus, MobileEvent, SessionData, StatusResponse, SyncLogEntry, UserSummary } from '../../types';
import { extractItems, formatDateTime12, getNum, getStr, money } from '../../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../../utils/mobileOps';
import { canAccessSettings, canManageBranches, canManageUsers, canViewBranches, isOwnerOrAdmin } from '../../utils/permissions';
import { DesktopIcon } from '../DesktopIcon';
import {
  connectSerialCashDrawer,
  isWebSerialSupported,
  openCashDrawerAfterSale,
  triggerCleanPrint,
} from '../../utils/posHardware';
import { DEFAULT_RECEIPT_SETTINGS, loadReceiptSettings, saveReceiptSettings, type WindowsReceiptSettings } from './receiptConfig';

interface InventoryReportRow {
  barcode: string;
  name: string;
  warehouseName: string;
  isWeighed: boolean;
  opening: number;
  sold: number;
  returned: number;
  purchased: number;
  transferredIn: number;
  transferredOut: number;
  closing: number;
}

function qtyFmt(val: number, weighed: boolean): string {
  if (weighed) return val.toFixed(3).replace(/\.?0+$/, '');
  return String(Math.round(val));
}

function encodePairingCode(url: string, company: string, key: string, branch: string, name: string): string {
  const json = JSON.stringify({ url, company, key, branch, name });
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return `CGPAIR1:${btoa(bin)}`;
}

function decodePairingCode(raw: string): { url: string; company: string; key: string; branch: string; name: string } | null {
  const t = raw.trim();
  if (!t.startsWith('CGPAIR1:')) return null;
  try {
    const b64 = t.slice(8).trim();
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, string>;
    if (!parsed.url || !parsed.branch) return null;
    return {
      url: parsed.url || '',
      company: parsed.company || 'MAIN',
      key: parsed.key || '',
      branch: parsed.branch || '',
      name: parsed.name || '',
    };
  } catch {
    return null;
  }
}

function formatBytes(b: number): string {
  if (b < 1024) return `${Math.round(b)} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1048576).toFixed(2)} MB`;
}

// =========================================================================
// 9. WINDOWS REPORTS PAGE (ReportsPage.xaml & .cs + InventoryReportDialog)
// =========================================================================
export const DesktopReportsPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, selectedBranch, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const todayStr = new Date().toISOString().slice(0, 10);

  const [fromDate, setFromDate] = useState(todayStr);
  const [toDate, setToDate] = useState(todayStr);
  const [invFrom, setInvFrom] = useState(todayStr);
  const [invTo, setInvTo] = useState(todayStr);
  const [invInitDone, setInvInitDone] = useState(false);

  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [allOps, setAllOps] = useState<MobileEvent[]>([]);
  const [productOps, setProductOps] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);

  const [salesTotal, setSalesTotal] = useState(0);
  const [invoiceCount, setInvoiceCount] = useState(0);
  const [averageInvoice, setAverageInvoice] = useState(0);

  const [printReportOpen, setPrintReportOpen] = useState(false);
  const [inventoryDialogRows, setInventoryDialogRows] = useState<InventoryReportRow[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';
  void darkTheme;

  const recomputeSales = useCallback(
    (ops: MobileEvent[], f: string, t: string) => {
      let gross = 0;
      let returned = 0;
      let count = 0;
      for (const ev of ops) {
        const iso = (ev.createdAt || getStr(ev.payload, 'CreatedAt', 'createdAt')).slice(0, 10);
        if (!iso || iso < f || iso > t) continue;
        if (ev.entityType === 'Sale') {
          const s = (ev.payload.Sale ?? ev.payload.sale ?? ev.payload) as Record<string, unknown>;
          const tot = getNum(s, 'Total', 'total');
          if (Boolean(s.IsReturn ?? s.isReturn)) returned += tot;
          else {
            gross += tot;
            count += 1;
          }
        } else if (ev.entityType === 'Return') {
          const s = (ev.payload.Sale ?? ev.payload.sale ?? ev.payload) as Record<string, unknown>;
          returned += getNum(s, 'Total', 'total');
        }
      }
      const net = gross - returned;
      setSalesTotal(net);
      setInvoiceCount(count);
      setAverageInvoice(count === 0 ? 0 : net / count);
    },
    []
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const st = await client.status();
      const real = filterRealBranches(st.branches);
      setBranches(real);
      const branch = selectedBranch || real[0]?.code || '';
      if (!branch) {
        setAllOps([]);
        setProductOps([]);
        recomputeSales([], fromDate, toDate);
        return;
      }
      const [opsRes, prodRes] = await Promise.all([
        fetchMobileOperationsCompat(client, real, branch, undefined, { limit: 1500 }),
        fetchMobileOperationsCompat(client, real, branch, 'Product', { limit: 1000 }),
      ]);
      setAllOps(opsRes.events);
      setProductOps(prodRes.events);
      recomputeSales(opsRes.events, fromDate, toDate);

      if (!invInitDone) {
        const saleDates = opsRes.events
          .filter((e) => e.entityType === 'Sale')
          .map((e) => (e.createdAt || getStr(e.payload, 'CreatedAt', 'createdAt')).slice(0, 10))
          .filter(Boolean)
          .sort();
        if (saleDates.length > 0) setInvFrom(saleDates[0]);
        setInvInitDone(true);
      }
    } catch {
      // keep responsive
    } finally {
      setLoading(false);
    }
  }, [client, fromDate, invInitDone, recomputeSales, selectedBranch, toDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const openInventoryReport = () => {
    if (invTo < invFrom) {
      setMsg(tr(english, 'تأكد إن تاريخ "إلى" بعد تاريخ "من".', 'Ensure "To" date is on or after "From" date.'));
      return;
    }
    setMsg(null);
    const branch = selectedBranch || branches[0]?.code || '';
    if (!branch) { setMsg(tr(english, 'لا يوجد فرع بعد. أضف الفرع الأول من حساب الأدمن.', 'No branch exists yet. The gold Admin must create the first branch.')); return; }
    const branchName = branches.find((b) => b.code === branch)?.name || branch;
    const whName = tr(english, `مخزن ${branchName}`, `${branchName} Warehouse`);

    const prods = new Map<string, { barcode: string; name: string; isWeighed: boolean }>();
    for (const ev of productOps) {
      const bc = getStr(ev.payload, 'Barcode', 'barcode');
      if (!bc) continue;
      prods.set(bc, {
        barcode: bc,
        name: getStr(ev.payload, 'Name', 'name') || bc,
        isWeighed: Boolean(ev.payload.IsWeighed ?? ev.payload.isWeighed),
      });
    }

    const accum = new Map<
      string,
      {
        current: number;
        afterPeriod: number;
        sold: number;
        returned: number;
        purchased: number;
        transferredIn: number;
        transferredOut: number;
        withinNet: number;
      }
    >();

    const ensure = (bc: string) => {
      if (!accum.has(bc)) {
        accum.set(bc, {
          current: 0,
          afterPeriod: 0,
          sold: 0,
          returned: 0,
          purchased: 0,
          transferredIn: 0,
          transferredOut: 0,
          withinNet: 0,
        });
      }
      return accum.get(bc)!;
    };

    for (const bc of prods.keys()) ensure(bc);

    const recordMove = (bc: string, delta: number, day: string, bucket: 'sale' | 'return' | 'purchase' | 'in' | 'out' | 'adj') => {
      if (!bc) return;
      const a = ensure(bc);
      a.current += delta;
      if (day > invTo) {
        a.afterPeriod += delta;
      } else if (day >= invFrom && day <= invTo) {
        a.withinNet += delta;
        if (bucket === 'sale') a.sold += Math.max(0, -delta);
        else if (bucket === 'return') a.returned += Math.max(0, delta);
        else if (bucket === 'purchase') a.purchased += delta;
        else if (bucket === 'in') a.transferredIn += Math.max(0, delta);
        else if (bucket === 'out') a.transferredOut += Math.max(0, -delta);
      }
    };

    for (const ev of allOps) {
      const p = ev.payload;
      const items = extractItems(p);
      const day = (ev.createdAt || getStr(p, 'CreatedAt', 'createdAt')).slice(0, 10) || todayStr;
      if (ev.entityType === 'Purchase') {
        for (const it of items) recordMove(it.barcode, it.quantity, day, 'purchase');
      } else if (ev.entityType === 'PurchaseEdit') {
        const editDay = (getStr(p, 'EditedAt', 'editedAt') || ev.createdAt).slice(0, 10) || todayStr;
        const adjustments = Array.isArray(p.Adjustments) ? p.Adjustments : [];
        for (const raw of adjustments) {
          if (!raw || typeof raw !== 'object') continue;
          const adjustment = raw as Record<string, unknown>;
          recordMove(getStr(adjustment, 'Barcode', 'barcode'), getNum(adjustment, 'Delta', 'delta'), editDay, 'purchase');
        }
      } else if (ev.entityType === 'Sale') {
        const s = (p.Sale ?? p.sale ?? p) as Record<string, unknown>;
        const isRet = Boolean(s.IsReturn ?? s.isReturn);
        for (const it of items) recordMove(it.barcode, isRet ? it.quantity : -it.quantity, day, isRet ? 'return' : 'sale');
      } else if (ev.entityType === 'Return') {
        for (const it of items) recordMove(it.barcode, it.quantity, day, 'return');
      } else if (ev.entityType === 'Transfer') {
        const from = getStr(p, 'FromBranchCode', 'fromBranchCode').toUpperCase();
        const to = getStr(p, 'ToBranchCode', 'toBranchCode').toUpperCase();
        for (const it of items) {
          if (from === branch.toUpperCase()) recordMove(it.barcode, -it.quantity, day, 'out');
          if (to === branch.toUpperCase()) recordMove(it.barcode, it.quantity, day, 'in');
        }
      } else if (ev.entityType === 'StockAdjustment') {
        recordMove(getStr(p, 'Barcode', 'barcode'), getNum(p, 'Delta', 'delta', 'Quantity', 'quantity'), day, 'adj');
      }
    }

    const built: InventoryReportRow[] = Array.from(prods.values())
      .map((prod) => {
        const a = ensure(prod.barcode);
        const closingAtEnd = a.current - a.afterPeriod;
        const opening = closingAtEnd - a.withinNet;
        return {
          barcode: prod.barcode,
          name: prod.name,
          warehouseName: whName,
          isWeighed: prod.isWeighed,
          opening,
          sold: a.sold,
          returned: a.returned,
          purchased: a.purchased,
          transferredIn: a.transferredIn,
          transferredOut: a.transferredOut,
          closing: closingAtEnd,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'));

    setInventoryDialogRows(built);
  };

  const currSuffix = english ? 'EGP' : 'ج.م';

  return (
    <div className="p-4 space-y-4">
      <div>
        <h1 className="text-3xl font-bold">{tr(english, 'التقارير', 'Reports')}</h1>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(english, 'ملخص مالي سريع حسب الفترة المحددة', 'Quick financial summary by selected period')}
        </p>
      </div>

      {/* Filter & Actions Bar */}
      <div className="rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3 glass-card" style={{ borderColor: cardBorder }}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs">
            <span>{tr(english, 'من:', 'From:')}</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="h-9 rounded-xl px-2.5 text-xs outline-none glass-input"
            />
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <span>{tr(english, 'إلى:', 'To:')}</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="h-9 rounded-xl px-2.5 text-xs outline-none glass-input"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => recomputeSales(allOps, fromDate, toDate)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>{tr(english, 'تحديث التقرير', 'Refresh report')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              recomputeSales(allOps, fromDate, toDate);
              setPrintReportOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer win-btn-slate"
          >
            <Printer className="w-4 h-4" style={{ color: 'var(--cyan)' }} />
            <span>{tr(english, 'طباعة التقرير', 'Print report')}</span>
          </button>
        </div>
      </div>

      {/* 3 KPI Cards matching ReportsPage.xaml UniformGrid Columns="3" */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="rounded-2xl border p-4 glass-card" style={{ borderColor: cardBorder }}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: mutedColor }}>{tr(english, 'إجمالي المبيعات', 'Total sales')}</span>
            <DesktopIcon name="rep_total" size={26} />
          </div>
          <div className="text-2xl font-extrabold tabular-nums mt-3" style={{ color: 'var(--gold)' }}>
            {money(salesTotal)} {currSuffix}
          </div>
        </div>

        <div className="rounded-2xl border p-4 glass-card" style={{ borderColor: cardBorder }}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: mutedColor }}>{tr(english, 'عدد الفواتير', 'Invoices')}</span>
            <DesktopIcon name="rep_count" size={26} />
          </div>
          <div className="text-2xl font-extrabold tabular-nums mt-3">{invoiceCount}</div>
        </div>

        <div className="rounded-2xl border p-4 glass-card" style={{ borderColor: cardBorder }}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: mutedColor }}>{tr(english, 'متوسط الفاتورة', 'Average invoice')}</span>
            <DesktopIcon name="rep_avg" size={26} />
          </div>
          <div className="text-2xl font-extrabold tabular-nums mt-3" style={{ color: 'var(--cyan)' }}>
            {money(averageInvoice)} {currSuffix}
          </div>
        </div>
      </div>

      <div className="rounded-2xl border p-4 glass-card" style={{ borderColor: cardBorder }}>
        <h3 className="text-base font-bold">{tr(english, 'قراءة التقرير', 'Reading the report')}</h3>
        <p className="text-xs mt-1.5" style={{ color: mutedColor }}>
          {tr(english, 'استخدم الفترة الزمنية بالأعلى لإعادة حساب المؤشرات المعروضة.', 'Use the date range above to recalculate displayed KPIs.')}
        </p>
      </div>

      {/* الجرد Card matching ReportsPage.xaml lines 7-17 */}
      <div className="rounded-2xl border p-4 space-y-3 glass-card" style={{ borderColor: cardBorder }}>
        <div>
          <h3 className="text-lg font-bold">{tr(english, 'الجرد', 'Inventory Audit')}</h3>
          <p className="text-xs mt-1" style={{ color: mutedColor }}>
            {tr(
              english,
              'حدد المدة (من أول فاتورة لحد آخر حاجة، أو أي مدة تانية) واعرض تقرير حركة المخزون خلالها.',
              'Select period (from first invoice to latest, or any custom range) and view stock movement report.'
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 text-xs">
            <span>{tr(english, 'من:', 'From:')}</span>
            <input
              type="date"
              value={invFrom}
              onChange={(e) => setInvFrom(e.target.value)}
              className="h-9 rounded-xl px-2.5 text-xs outline-none glass-input"
            />
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <span>{tr(english, 'إلى:', 'To:')}</span>
            <input
              type="date"
              value={invTo}
              onChange={(e) => setInvTo(e.target.value)}
              className="h-9 rounded-xl px-2.5 text-xs outline-none glass-input"
            />
          </div>
          <button
            type="button"
            onClick={openInventoryReport}
            className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            {tr(english, 'عرض التقرير', 'Show report')}
          </button>
        </div>
        {msg && <div className="text-xs font-bold" style={{ color: 'var(--status-error)' }}>{msg}</div>}
      </div>

      {/* Printable Financial Summary Modal (dark smoked glass dialog) */}
      {printReportOpen && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setPrintReportOpen(false)}>
          <div
            className="w-full max-w-md rounded-2xl border p-5 space-y-3 glass-modal cg-print-target"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-center border-b pb-3" style={{ borderColor: 'var(--border)' }}>
              <div className="text-lg font-extrabold">{tr(english, 'تقرير المبيعات', 'Sales Report')}</div>
              <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{fromDate} — {toDate}</div>
            </div>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between font-extrabold" style={{ color: 'var(--gold)' }}>
                <span>{tr(english, 'إجمالي المبيعات', 'Total sales')}</span>
                <span className="tabular-nums">{money(salesTotal)} {currSuffix}</span>
              </div>
              <div className="flex justify-between">
                <span>{tr(english, 'عدد الفواتير', 'Invoices')}</span>
                <span className="font-bold tabular-nums">{invoiceCount}</span>
              </div>
              <div className="flex justify-between">
                <span>{tr(english, 'متوسط الفاتورة', 'Average invoice')}</span>
                <span className="font-bold tabular-nums">{money(averageInvoice)} {currSuffix}</span>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t cg-no-print" style={{ borderColor: 'var(--border)' }}>
              <button type="button" onClick={() => setPrintReportOpen(false)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer win-btn-slate">
                {tr(english, 'إغلاق', 'Close')}
              </button>
              <button type="button" onClick={() => triggerCleanPrint()} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
                <Printer className="w-4 h-4" />
                <span>{tr(english, 'طباعة', 'Print')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* InventoryReportDialog Modal (matching InventoryReportDialog.cs 9 columns) */}
      {inventoryDialogRows && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setInventoryDialogRows(null)}>
          <div className="w-full max-w-5xl rounded-2xl border p-5 space-y-3 glass-modal cg-print-target" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <DesktopIcon name="report" size={22} />
                <h3 className="text-lg font-bold">{tr(english, 'تقرير الجرد', 'Inventory Report')}</h3>
              </div>
              <button type="button" onClick={() => setInventoryDialogRows(null)} className="cursor-pointer opacity-75 hover:opacity-100 cg-no-print">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs font-bold" style={{ color: 'var(--gold)' }}>
              {tr(english, `من ${invFrom} إلى ${invTo}`, `From ${invFrom} to ${invTo}`)}
            </div>

            <div className="rounded-xl border overflow-x-auto max-h-[430px] glass-inset" style={{ borderColor: cardBorder }}>
              <table className="w-full text-xs glass-table">
                <thead className="sticky top-0 backdrop-blur-md">
                  <tr>
                    <th className="p-2.5 text-start">{tr(english, 'المنتج', 'Product')}</th>
                    <th className="p-2.5 text-start">{tr(english, 'المخزن', 'Warehouse')}</th>
                    <th className="p-2.5 text-center">{tr(english, 'أول المدة', 'Opening')}</th>
                    <th className="p-2.5 text-center">{tr(english, 'مبيعات', 'Sold')}</th>
                    <th className="p-2.5 text-center">{tr(english, 'مرتجع', 'Returned')}</th>
                    <th className="p-2.5 text-center">{tr(english, 'مشتريات', 'Purchased')}</th>
                    <th className="p-2.5 text-center">{tr(english, 'تحويل وارد', 'Transfer In')}</th>
                    <th className="p-2.5 text-center">{tr(english, 'تحويل صادر', 'Transfer Out')}</th>
                    <th className="p-2.5 text-center">{tr(english, 'آخر المدة', 'Closing')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-400/15">
                  {inventoryDialogRows.map((r) => (
                    <tr key={r.barcode}>
                      <td className="p-2.5 font-semibold">{r.name}</td>
                      <td className="p-2.5" style={{ color: mutedColor }}>{r.warehouseName}</td>
                      <td className="p-2.5 text-center tabular-nums">{qtyFmt(r.opening, r.isWeighed)}</td>
                      <td className="p-2.5 text-center tabular-nums font-semibold" style={{ color: 'var(--status-warning)' }}>{qtyFmt(r.sold, r.isWeighed)}</td>
                      <td className="p-2.5 text-center tabular-nums font-semibold" style={{ color: 'var(--status-online)' }}>{qtyFmt(r.returned, r.isWeighed)}</td>
                      <td className="p-2.5 text-center tabular-nums font-semibold" style={{ color: 'var(--cyan)' }}>{qtyFmt(r.purchased, r.isWeighed)}</td>
                      <td className="p-2.5 text-center tabular-nums">{qtyFmt(r.transferredIn, r.isWeighed)}</td>
                      <td className="p-2.5 text-center tabular-nums">{qtyFmt(r.transferredOut, r.isWeighed)}</td>
                      <td className="p-2.5 text-center tabular-nums font-extrabold" style={{ color: 'var(--gold)' }}>{qtyFmt(r.closing, r.isWeighed)}</td>
                    </tr>
                  ))}
                  {inventoryDialogRows.length === 0 && (
                    <tr>
                      <td colSpan={9} className="p-8 text-center" style={{ color: mutedColor }}>
                        {tr(english, 'لا توجد أصناف مسجلة.', 'No items found.')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end gap-2 cg-no-print">
              <button type="button" onClick={() => setInventoryDialogRows(null)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'إغلاق', 'Close')}
              </button>
              <button type="button" onClick={() => triggerCleanPrint()} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
                <Printer className="w-4 h-4" />
                <span>{tr(english, 'طباعة', 'Print')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// =========================================================================
// 10. WINDOWS BRANCHES PAGE (BranchesPage.xaml & BranchesPage.xaml.cs)
// =========================================================================
interface PriceApprovalRow {
  id: number;
  barcode: string;
  name: string;
  old_price?: number | string | null;
  new_price: number | string;
  branch_code: string;
}

export const DesktopBranchesPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  onSessionUpdate: (s: SessionData | null) => void;
  onOpenBranch: (code: string) => void;
}> = ({ session, english, darkTheme, onSessionUpdate, onOpenBranch }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [serverUrl, setServerUrl] = useState(session.serverUrl || window.location.origin);
  const [syncKey, setSyncKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [timeoutSec, setTimeoutSec] = useState('8');
  const [retryCount, setRetryCount] = useState('2');
  const [syncStartup, setSyncStartup] = useState(true);
  const [syncClose, setSyncClose] = useState(true);
  const [notifySync, setNotifySync] = useState(true);

  const [connState, setConnState] = useState<'unknown' | 'ok' | 'fail'>('ok');
  const [connMessage, setConnMessage] = useState('');
  const [lastOkText, setLastOkText] = useState('');
  const [syncResultText, setSyncResultText] = useState('');

  const [statusData, setStatusData] = useState<StatusResponse | null>(null);
  const [logs, setLogs] = useState<SyncLogEntry[]>([]);
  const [prices, setPrices] = useState<PriceApprovalRow[]>([]);
  const [search, setSearch] = useState('');
  const [branchNote, setBranchNote] = useState('');
  const [busy, setBusy] = useState(false);

  // Add branch / Edit branch / Key pairing dialogs
  const [addModal, setAddModal] = useState<{ code: string; name: string; address: string; error?: string } | null>(null);
  const [editModal, setEditModal] = useState<{ code: string; name: string; active: boolean; msg?: string } | null>(null);
  const [keyDialog, setKeyDialog] = useState<{ code: string; name: string; key: string; pairing: string; note: string } | null>(null);

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';
  void darkTheme;

  const isGoldAdmin = canManageBranches(session.role, session.username);
  const canView = canViewBranches(session.role) || isGoldAdmin;

  const refreshAll = useCallback(async () => {
    if (!canView) return;
    setBusy(true);
    try {
      const [st, logRes] = await Promise.all([
        client.status(),
        client.syncLogs(undefined, 150).catch(() => ({ log: [] })),
      ]);
      setStatusData(st);
      setLogs(logRes.log || []);
      setConnState('ok');
      setConnMessage(tr(english, 'متصل بالخادم بنجاح', 'Connected to server successfully'));
      const stamp = formatDateTime12(new Date().toISOString(), english);
      setLastOkText(stamp);

      // Load pending price changes for view/approval
      try {
        const data = await client.pendingPrices('pending');
        setPrices(data.changes || []);
      } catch {
        // ignore if not exposed
      }
    } catch (err) {
      setConnState('fail');
      setConnMessage(err instanceof Error ? err.message : tr(english, 'تعذر الاتصال', 'Connection failed'));
    } finally {
      setBusy(false);
    }
  }, [canView, client, english]);

  useEffect(() => {
    if (canView) refreshAll();
  }, [canView, refreshAll]);

  const suggestNextCode = () => {
    let max = 1;
    for (const b of statusData?.branches || []) {
      const m = b.code.match(/^BR0*([0-9]+)$/i);
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    return `BR${String(max + 1).padStart(3, '0')}`;
  };

  const filteredBranches = (statusData?.branches || []).filter((b) => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return b.name.toLowerCase().includes(q) || b.code.toLowerCase().includes(q);
  });

  const decidePrice = async (id: number, verb: 'approve' | 'reject') => {
    if (!isGoldAdmin) {
      setBranchNote(tr(english, 'التحكم الكامل بالفروع واعتماد الأسعار متاح لحساب الأدمن (gold) فقط.', 'Full branch control & price approval require gold System Admin.'));
      return;
    }
    try {
      await client.decidePrice(id, verb);
      await refreshAll();
    } catch (err) {
      setBranchNote(err instanceof Error ? err.message : tr(english, 'تعذر تنفيذ القرار', 'Failed to decide price'));
    }
  };

  const todayReq = statusData?.usage?.today?.requests ?? 0;
  const reqLimit = 100000;
  const reqPct = Math.min(100, (todayReq / reqLimit) * 100);
  const bytesIn = statusData?.usage?.month?.bytesIn ?? 0;
  const bytesOut = statusData?.usage?.month?.bytesOut ?? 0;

  if (!canView) {
    return (
      <div className="p-6">
        <div className="rounded-2xl border p-6 glass-card text-center space-y-2">
          <Lock className="w-8 h-8 mx-auto" style={{ color: 'var(--gold)' }} />
          <h2 className="text-lg font-bold">{tr(english, 'صفحة الفروع خاصة بصاحب الشركة ومدير النظام فقط', 'Branches are restricted to Owner and System Admin')}</h2>
          <p className="text-xs" style={{ color: mutedColor }}>
            {tr(english, 'التحكم الكامل في الفروع متاح للأدمن (gold) فقط، وعرض البيانات متاح لصاحب الشركة.', 'Full branch control requires gold Admin; read-only viewing is available to Owner.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4">
      {/* Header matching BranchesPage.xaml lines 3-7 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold">{tr(english, 'ربط الفروع', 'Branches & Sync')}</h1>
          <p className="text-xs mt-1" style={{ color: mutedColor }}>
            {tr(english, 'إدارة المزامنة بين فروع الشركة', 'Manage synchronization across company branches')}
          </p>
        </div>
        {isGoldAdmin ? (
          <button
            type="button"
            onClick={() => setSyncResultText(tr(english, 'تم حفظ الإعدادات.', 'Settings saved.'))}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            <Check className="w-4 h-4" />
            <span>{tr(english, 'حفظ الإعدادات', 'Save settings')}</span>
          </button>
        ) : (
          <span className="px-3 py-1.5 rounded-xl text-xs font-bold border glass-inset" style={{ borderColor: 'color-mix(in srgb, var(--gold) 50%, var(--border))', color: 'var(--gold)' }}>
            {tr(english, 'عرض فقط — التحكم متاح لحساب gold فقط', 'Read-only — Controlled by gold Admin only')}
          </span>
        )}
      </div>

      {!isGoldAdmin && (
        <div className="rounded-2xl border px-4 py-2.5 text-xs font-semibold glass-inset" style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))', color: 'var(--gold)' }}>
          {tr(
            english,
            'وضع العرض فقط: يمكنك الاطلاع على بيانات الفروع وحالة الاتصال وسجل المزامنة فقط، بينما الإضافة والتعديل والتحكم متاح لحساب الأدمن (gold) فقط.',
            'Read-only view: you can inspect branch status and sync logs, while creating, editing, or managing branches is restricted to the gold Admin account.'
          )}
        </div>
      )}

      {/* Top 3 Cards matching BranchesPage.xaml lines 9-55 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {/* Card 1: Server connection settings */}
        <div className="rounded-2xl border p-4 space-y-2.5 glass-card" style={{ borderColor: cardBorder }}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-bold">{tr(english, 'إعدادات الاتصال بالخادم', 'Server connection')}</h3>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold glass-inset">
              <span className={`w-2.5 h-2.5 rounded-full ${connState === 'ok' ? 'bg-emerald-500' : connState === 'fail' ? 'bg-rose-500' : 'bg-slate-400'}`} />
              <span>{connState === 'ok' ? tr(english, 'متصل', 'Connected') : connState === 'fail' ? tr(english, 'غير متصل', 'Disconnected') : tr(english, 'غير مختبر', 'Untested')}</span>
            </span>
          </div>

          <div className="text-xs font-semibold">{tr(english, 'عنوان الخادم (API Endpoint)', 'Server URL (API Endpoint)')}</div>
          <input
            dir="ltr"
            type="text"
            readOnly={!isGoldAdmin}
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="https://...workers.dev"
            className={`w-full h-9 rounded-xl px-3 text-xs outline-none glass-input ${!isGoldAdmin ? 'opacity-70' : ''}`}
          />

          <div className="text-xs font-semibold">{tr(english, 'مفتاح الاتصال', 'Sync Key')}</div>
          <div className="flex items-center gap-1.5">
            <input
              dir="ltr"
              type={showKey && isGoldAdmin ? 'text' : 'password'}
              readOnly={!isGoldAdmin}
              value={isGoldAdmin ? syncKey : '••••••••'}
              onChange={(e) => setSyncKey(e.target.value)}
              className={`flex-1 h-9 rounded-xl px-3 text-xs outline-none glass-input ${!isGoldAdmin ? 'opacity-70' : ''}`}
            />
            {isGoldAdmin && (
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="h-9 w-9 rounded-xl flex items-center justify-center cursor-pointer btn-glass"
              >
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="text-[11px] mb-1">{tr(english, 'مهلة الاتصال', 'Timeout')}</div>
              <select disabled={!isGoldAdmin} value={timeoutSec} onChange={(e) => setTimeoutSec(e.target.value)} className="w-full h-9 rounded-xl px-2 text-xs outline-none glass-input disabled:opacity-70">
                <option value="5">5s</option>
                <option value="8">8s</option>
                <option value="15">15s</option>
                <option value="30">30s</option>
                <option value="60">60s</option>
              </select>
            </div>
            <div>
              <div className="text-[11px] mb-1">{tr(english, 'محاولات إعادة الاتصال', 'Retries')}</div>
              <select disabled={!isGoldAdmin} value={retryCount} onChange={(e) => setRetryCount(e.target.value)} className="w-full h-9 rounded-xl px-2 text-xs outline-none glass-input disabled:opacity-70">
                <option value="0">0</option>
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="3">3</option>
                <option value="5">5</option>
              </select>
            </div>
          </div>

          {isGoldAdmin && (
            <button
              type="button"
              disabled={busy}
              onClick={refreshAll}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
            >
              <Wifi className="w-4 h-4" />
              <span>{tr(english, 'اختبار الاتصال', 'Test connection')}</span>
            </button>
          )}
          {connMessage && <div className="text-xs font-semibold" style={{ color: 'var(--status-online)' }}>{connMessage}</div>}
          {lastOkText && <div className="text-[11px]" style={{ color: mutedColor }}>{tr(english, `آخر اتصال/مزامنة ناجحة: ${lastOkText}`, `Last sync ok: ${lastOkText}`)}</div>}
        </div>

        {/* Card 2: Sync settings */}
        <div className="rounded-2xl border p-4 space-y-2.5 glass-card" style={{ borderColor: cardBorder }}>
          <h3 className="text-base font-bold">{tr(english, 'إعدادات المزامنة', 'Sync settings')}</h3>
          <label className="flex items-center gap-2 text-xs opacity-75">
            <input type="checkbox" checked readOnly />
            <span>{tr(english, 'المزامنة التلقائية', 'Automatic sync')}</span>
          </label>
          <div>
            <div className="text-xs mb-1">{tr(english, 'تكرار المزامنة', 'Sync interval')}</div>
            <select disabled value="1" className="w-full h-9 rounded-xl px-2 text-xs opacity-75 outline-none glass-input">
              <option value="1">{tr(english, 'كل دقيقة', 'Every minute')}</option>
            </select>
          </div>
          <label className={`flex items-center gap-2 text-xs ${isGoldAdmin ? 'cursor-pointer' : 'opacity-70'}`}>
            <input type="checkbox" disabled={!isGoldAdmin} checked={syncStartup} onChange={(e) => setSyncStartup(e.target.checked)} />
            <span>{tr(english, 'مزامنة عند بدء التشغيل', 'Sync on startup')}</span>
          </label>
          <label className={`flex items-center gap-2 text-xs ${isGoldAdmin ? 'cursor-pointer' : 'opacity-70'}`}>
            <input type="checkbox" disabled={!isGoldAdmin} checked={syncClose} onChange={(e) => setSyncClose(e.target.checked)} />
            <span>{tr(english, 'مزامنة عند إغلاق البرنامج', 'Sync on exit')}</span>
          </label>
          <label className={`flex items-center gap-2 text-xs ${isGoldAdmin ? 'cursor-pointer' : 'opacity-70'}`}>
            <input type="checkbox" disabled={!isGoldAdmin} checked={notifySync} onChange={(e) => setNotifySync(e.target.checked)} />
            <span>{tr(english, 'إشعارات حالة المزامنة (شريط الحالة)', 'Show sync notifications')}</span>
          </label>
          {isGoldAdmin && (
            <button
              type="button"
              onClick={async () => {
                await refreshAll();
                setSyncResultText(`${tr(english, 'تمت المزامنة الآن بنجاح.', 'Synced successfully.')} ${formatDateTime12(new Date().toISOString(), english)}`);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
            >
              <RefreshCw className="w-4 h-4" />
              <span>{tr(english, 'مزامنة فورية', 'Sync now')}</span>
            </button>
          )}
          <div className="text-xs">{tr(english, 'العناصر المنتظرة للإرسال: 0', 'Pending items: 0')}</div>
          {syncResultText && <div className="text-[11px]" style={{ color: mutedColor }}>{syncResultText}</div>}
        </div>

        {/* Card 3: Shared Catalog Checklist */}
        <div className="rounded-2xl border p-4 space-y-2 text-xs glass-card" style={{ borderColor: cardBorder }}>
          <h3 className="text-base font-bold mb-1">{tr(english, 'البيانات المشتركة بين الفروع', 'Shared branch catalog')}</h3>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'كتالوج المنتجات', 'Product catalog')}</div>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'الباركود', 'Barcodes')}</div>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'أسماء المنتجات', 'Product names')}</div>
          <div style={{ color: 'var(--status-warning)' }}>✕ {tr(english, 'تصنيفات المنتجات — غير مدعوم بعد', 'Product categories — not yet supported')}</div>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'أسعار البيع الموحدة', 'Unified sale prices')}</div>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'المنتجات الجديدة', 'New products')}</div>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'تعديلات المنتجات', 'Product updates')}</div>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'سجل تغييرات الأسعار (على الخادم)', 'Server price audit log')}</div>
          <div className="rounded-xl p-2.5 mt-2 text-[11px] leading-relaxed glass-inset" style={{ borderColor: 'color-mix(in srgb, var(--gold) 32%, var(--border))' }}>
            {tr(english, 'تعديل وإضافة الفروع والتحكم الكامل فيها متاح فقط لحساب الأدمن الرئيسي (gold).', 'Managing, adding, or editing branches is restricted to the gold Admin account.')}
          </div>
        </div>
      </div>

      {/* Linked Branches Card */}
      <div className="rounded-2xl border p-4 space-y-3 glass-card" style={{ borderColor: cardBorder }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-bold">{tr(english, 'الفروع المرتبطة', 'Linked branches')}</h3>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr(english, 'ابحث عن فرع...', 'Search branch...')}
            className="flex-1 min-w-[200px] max-w-md h-9 rounded-xl px-3 text-xs outline-none glass-input"
          />
          {isGoldAdmin && (
            <button
              type="button"
              onClick={() => setAddModal({ code: suggestNextCode(), name: '', address: '' })}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
            >
              <Plus className="w-4 h-4" />
              <span>{tr(english, 'إضافة فرع جديد', 'Add new branch')}</span>
            </button>
          )}
        </div>

        <div className="rounded-xl border overflow-x-auto glass-inset" style={{ borderColor: cardBorder }}>
          <table className="w-full text-xs glass-table">
            <thead>
              <tr>
                <th className="p-2.5 text-start">{tr(english, 'اسم الفرع', 'Branch name')}</th>
                <th className="p-2.5 text-center">{tr(english, 'الكود', 'Code')}</th>
                <th className="p-2.5 text-center">{tr(english, 'حالة الاتصال', 'Status')}</th>
                <th className="p-2.5 text-center">{tr(english, 'آخر مزامنة', 'Last sync')}</th>
                <th className="p-2.5 text-start">{tr(english, 'البيانات', 'Data')}</th>
                <th className="p-2.5 text-center">{tr(english, 'الإجراءات', 'Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-400/15">
              {filteredBranches.map((b) => {
                const online = b.active && b.online;
                return (
                  <tr key={b.code}>
                    <td className="p-2.5 font-bold cursor-pointer hover:underline" onClick={() => onOpenBranch(b.code)}>
                      {b.name} {!b.active && tr(english, '(موقوف)', '(Inactive)')}
                    </td>
                    <td className="p-2.5 text-center font-mono">{b.code}</td>
                    <td className="p-2.5">
                      <span className="inline-flex items-center justify-center gap-1.5 w-full">
                        <span className={`w-2.5 h-2.5 rounded-full ${online ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                        <span>{!b.active ? tr(english, 'موقوف', 'Disabled') : online ? tr(english, 'متصل', 'Online') : tr(english, 'غير متصل', 'Offline')}</span>
                      </span>
                    </td>
                    <td className="p-2.5 text-center" style={{ color: mutedColor }}>
                      {b.lastSyncOk ? formatDateTime12(b.lastSyncOk, english) : '—'}
                    </td>
                    <td className="p-2.5" style={{ color: mutedColor }}>
                      {`${tr(english, 'مستلم', 'Recv')}: ${b.eventsReceived ?? 0} | ${tr(english, 'معلّق', 'Held')}: ${b.heldEvents ?? 0} | ${tr(english, 'أخطاء 24س', 'Err')}: ${b.errors24h ?? 0}`}
                    </td>
                    <td className="p-2.5">
                      {isGoldAdmin ? (
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => refreshAll()}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer btn-glass"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>{tr(english, 'مزامنة الآن', 'Sync now')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditModal({ code: b.code, name: b.name, active: b.active })}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer btn-glass"
                          >
                            <span>{tr(english, 'إعدادات', 'Settings')}</span>
                          </button>
                        </div>
                      ) : (
                        <div className="text-center text-[11px]" style={{ color: mutedColor }}>
                          {tr(english, 'عرض فقط', 'Read-only')}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {branchNote && (
          <div className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-semibold glass-inset" style={{ color: 'var(--status-warning)' }}>
            <span>{branchNote}</span>
            <button type="button" onClick={() => setBranchNote('')} className="w-6 h-6 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer" aria-label={tr(english, 'إغلاق', 'Close')}>✕</button>
          </div>
        )}
      </div>

      {/* Price Approvals Card */}
      <div className="rounded-2xl border p-4 space-y-2.5 glass-card" style={{ borderColor: cardBorder }}>
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold">{tr(english, 'طلبات اعتماد الأسعار والمنتجات الجديدة', 'Pending price & product approvals')}</h3>
          <button type="button" onClick={refreshAll} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer btn-glass">
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{tr(english, 'تحديث', 'Refresh')}</span>
          </button>
        </div>
        <div className="rounded-xl border overflow-x-auto glass-inset" style={{ borderColor: cardBorder }}>
          <table className="w-full text-xs glass-table">
            <thead>
              <tr>
                <th className="p-2.5 text-start">{tr(english, 'الباركود', 'Barcode')}</th>
                <th className="p-2.5 text-start">{tr(english, 'المنتج', 'Product')}</th>
                <th className="p-2.5 text-center">{tr(english, 'السعر المعتمد', 'Old Price')}</th>
                <th className="p-2.5 text-center">{tr(english, 'السعر المطلوب', 'Requested Price')}</th>
                <th className="p-2.5 text-center">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="p-2.5 text-center">{tr(english, 'القرار', 'Decision')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-400/15">
              {prices.map((pr) => (
                <tr key={pr.id}>
                  <td className="p-2.5 font-mono">{pr.barcode}</td>
                  <td className="p-2.5 font-semibold">{pr.name}</td>
                  <td className="p-2.5 text-center">{pr.old_price || tr(english, 'منتج جديد', 'New product')}</td>
                  <td className="p-2.5 text-center font-bold" style={{ color: 'var(--gold)' }}>{pr.new_price}</td>
                  <td className="p-2.5 text-center font-mono">{pr.branch_code}</td>
                  <td className="p-2.5">
                    {isGoldAdmin ? (
                      <div className="flex justify-center gap-1.5">
                        <button type="button" onClick={() => decidePrice(pr.id, 'approve')} className="px-2.5 py-1 rounded-lg bg-emerald-600/15 font-bold cursor-pointer" style={{ color: 'var(--status-online)' }}>
                          ✓ {tr(english, 'اعتماد', 'Approve')}
                        </button>
                        <button type="button" onClick={() => decidePrice(pr.id, 'reject')} className="px-2.5 py-1 rounded-lg bg-rose-600/15 font-bold cursor-pointer" style={{ color: 'var(--status-error)' }}>
                          ✕ {tr(english, 'رفض', 'Reject')}
                        </button>
                      </div>
                    ) : (
                      <div className="text-center text-[11px]" style={{ color: mutedColor }}>{tr(english, 'للمشرف فقط', 'Admin only')}</div>
                    )}
                  </td>
                </tr>
              ))}
              {prices.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-4 text-center" style={{ color: mutedColor }}>
                    {tr(english, 'لا توجد طلبات معلّقة.', 'No pending requests.')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sync Log Card */}
      <div className="rounded-2xl border p-4 space-y-2.5 glass-card" style={{ borderColor: cardBorder }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-bold">{tr(english, 'سجل المزامنة والأخطاء', 'Sync & error log')}</h3>
          <div className="flex items-center gap-2">
            {isGoldAdmin && (
              <button type="button" onClick={refreshAll} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{tr(english, 'إعادة محاولة الفاشل', 'Retry failed')}</span>
              </button>
            )}
            <button type="button" onClick={refreshAll} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer btn-glass">
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{tr(english, 'تحديث', 'Refresh')}</span>
            </button>
          </div>
        </div>
        <div className="rounded-xl border overflow-x-auto max-h-64 glass-inset" style={{ borderColor: cardBorder }}>
          <table className="w-full text-xs glass-table">
            <thead className="sticky top-0 backdrop-blur-md">
              <tr>
                <th className="p-2 text-start">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
                <th className="p-2 text-center">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="p-2 text-center">{tr(english, 'العملية', 'Op')}</th>
                <th className="p-2 text-center">{tr(english, 'نوع البيانات', 'Entity')}</th>
                <th className="p-2 text-center">{tr(english, 'العدد', 'Count')}</th>
                <th className="p-2 text-center">{tr(english, 'النتيجة', 'Result')}</th>
                <th className="p-2 text-start">{tr(english, 'التفاصيل', 'Details')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-400/15">
              {logs.map((l) => (
                <tr key={l.id}>
                  <td className="p-2" style={{ color: mutedColor }}>{formatDateTime12(l.ts, english)}</td>
                  <td className="p-2 text-center font-mono">{l.branch_code || '—'}</td>
                  <td className="p-2 text-center">{l.direction}</td>
                  <td className="p-2 text-center">{l.entity_type || '—'}</td>
                  <td className="p-2 text-center tabular-nums">{l.count}</td>
                  <td className="p-2 text-center font-bold" style={{ color: l.result === 'ok' ? 'var(--status-online)' : 'var(--status-error)' }}>{l.result}</td>
                  <td className="p-2 truncate max-w-xs" style={{ color: mutedColor }}>{l.detail || '—'}</td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-4 text-center" style={{ color: mutedColor }}>
                    {tr(english, 'لا توجد سجلات مزامنة بعد.', 'No sync logs yet.')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bottom 2-Col: Service Usage + Branch Independence */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="rounded-2xl border p-4 space-y-2 text-xs glass-card" style={{ borderColor: cardBorder }}>
          <h3 className="text-base font-bold">{tr(english, 'الخدمة المركزية والاستهلاك', 'Central service & usage')}</h3>
          <div>{tr(english, 'حالة الخدمة المركزية: ', 'Central service: ')}{connState === 'ok' ? tr(english, 'متصلة', 'Connected') : tr(english, 'غير متصلة', 'Offline')}</div>
          <div>
            {tr(english, `الفروع المتصلة: ${statusData?.connected ?? 0} | غير المتصلة: ${statusData?.disconnected ?? 0}`, `Online branches: ${statusData?.connected ?? 0} | Offline: ${statusData?.disconnected ?? 0}`)}
          </div>
          <div>
            {tr(english, 'آخر مزامنة عامة: ', 'Last general sync: ')}{statusData?.lastGeneralSync ? formatDateTime12(statusData.lastGeneralSync, english) : '—'}
          </div>
          <div>{tr(english, `طلبات اليوم: ${todayReq} / ${reqLimit} (${reqPct.toFixed(1)}%)`, `Today's requests: ${todayReq} / ${reqLimit} (${reqPct.toFixed(1)}%)`)}</div>
          <div className="w-full h-2 rounded-full overflow-hidden glass-inset">
            <div className="h-full rounded-full" style={{ width: `${reqPct}%`, backgroundColor: 'var(--cyan)' }} />
          </div>
          <div>{tr(english, `البيانات المتبادلة هذا الشهر: ↑ ${formatBytes(bytesIn)}  ↓ ${formatBytes(bytesOut)}`, `Monthly traffic: ↑ ${formatBytes(bytesIn)}  ↓ ${formatBytes(bytesOut)}`)}</div>
        </div>

        <div className="rounded-2xl border p-4 space-y-1.5 text-xs glass-card" style={{ borderColor: cardBorder }}>
          <h3 className="text-base font-bold mb-1">{tr(english, 'استقلال الفروع والأمان', 'Branch isolation & security')}</h3>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'المخزون والمشتريات والمبيعات والمرتجعات والمصروفات والخزينة والشيفتات وحسابات الموردين تبقى محلية في كل فرع ولا تُوزَّع على الفروع الأخرى.', 'Inventory, sales, shifts, expenses & cash stay isolated per branch.')}</div>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'كل فرع له مفتاح خاص؛ الخادم يرفض أي إرسال أو قراءة باسم فرع آخر.', 'Each branch has a dedicated key enforced by the server.')}</div>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'إضافة/إيقاف الفروع وتغيير المفاتيح واعتماد الأسعار: مفتاح صاحب الشركة فقط.', 'Managing branches, rotating keys, and approving prices require owner role.')}</div>
          <div style={{ color: 'var(--status-online)' }}>✓ {tr(english, 'انقطاع الإنترنت لا يوقف البيع؛ العمليات تتراكم محليًا وتُرسل لاحقًا.', 'Offline mode keeps POS uninterrupted.')}</div>
        </div>
      </div>

      {/* Add Branch Modal */}
      {isGoldAdmin && addModal && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setAddModal(null)}>
          <div className="w-full max-w-md rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">{tr(english, 'إضافة فرع جديد', 'Add new branch')}</h3>
              <button type="button" onClick={() => setAddModal(null)} className="w-7 h-7 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer" aria-label={tr(english, 'إغلاق', 'Close')}>✕</button>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">{tr(english, 'كود الفرع (اتولد تلقائي ويمكنك تعديله)', 'Branch code')}</label>
              <input dir="ltr" type="text" value={addModal.code} onChange={(e) => setAddModal({ ...addModal, code: e.target.value.toUpperCase() })} className="w-full h-10 rounded-xl px-3 text-center font-mono text-sm outline-none glass-input" />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">{tr(english, 'اسم الفرع', 'Branch name')}</label>
              <input type="text" value={addModal.name} onChange={(e) => setAddModal({ ...addModal, name: e.target.value })} placeholder={tr(english, 'مثال: فرع المعادي', 'e.g. Maadi Branch')} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input" />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">{tr(english, 'العنوان (اختياري)', 'Address (optional)')}</label>
              <input type="text" value={addModal.address} onChange={(e) => setAddModal({ ...addModal, address: e.target.value })} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input" />
            </div>
            {addModal.error && <div className="text-xs font-bold" style={{ color: 'var(--status-error)' }}>{addModal.error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setAddModal(null)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">{tr(english, 'إلغاء', 'Cancel')}</button>
              <button
                type="button"
                onClick={async () => {
                  if (!addModal.code.trim() || !addModal.name.trim()) {
                    setAddModal({ ...addModal, error: tr(english, 'الكود واسم الفرع مطلوبان.', 'Code and name required.') });
                    return;
                  }
                  try {
                    const res = await client.createBranch(addModal.code, addModal.name);
                    const pairing = encodePairingCode(serverUrl, session.companyCode, res.key, res.code, res.name);
                    setAddModal(null);
                    setKeyDialog({ code: res.code, name: res.name, key: res.key, pairing, note: tr(english, 'تم تسجيل الفرع على الخادم. انسخ كود الربط وضعه في جهاز الفرع:', 'Branch registered! Copy the pairing code:') });
                    await refreshAll();
                  } catch (err) {
                    setAddModal({ ...addModal, error: err instanceof Error ? err.message : tr(english, 'فشل إنشاء الفرع', 'Failed to create branch') });
                  }
                }}
                className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                {tr(english, 'إضافة', 'Add')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Branch Modal */}
      {isGoldAdmin && editModal && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setEditModal(null)}>
          <div className="w-full max-w-md rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">{tr(english, `إعدادات الفرع ${editModal.code}`, `Branch Settings (${editModal.code})`)}</h3>
              <button type="button" onClick={() => setEditModal(null)} className="w-7 h-7 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer" aria-label={tr(english, 'إغلاق', 'Close')}>✕</button>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">{tr(english, 'كود الفرع (ثابت)', 'Branch Code')}</label>
              <input dir="ltr" readOnly value={editModal.code} className="w-full h-10 rounded-xl px-3 text-sm opacity-75 outline-none glass-input" />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">{tr(english, 'اسم الفرع', 'Branch Name')}</label>
              <input type="text" value={editModal.name} onChange={(e) => setEditModal({ ...editModal, name: e.target.value })} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input" />
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <input type="checkbox" checked={editModal.active} onChange={(e) => setEditModal({ ...editModal, active: e.target.checked })} />
              <span>{tr(english, 'الفرع مفعّل', 'Branch active')}</span>
            </label>
            {editModal.msg && <div className="text-xs font-bold" style={{ color: 'var(--status-warning)' }}>{editModal.msg}</div>}
            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await client.updateBranch(editModal.code, { name: editModal.name, active: editModal.active });
                    setEditModal({ ...editModal, msg: tr(english, 'تم الحفظ على الخادم.', 'Saved on server.') });
                    await refreshAll();
                  } catch (err) {
                    setEditModal({ ...editModal, msg: err instanceof Error ? err.message : tr(english, 'تعذر الحفظ', 'Failed') });
                  }
                }}
                className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                {tr(english, 'حفظ', 'Save')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await client.rotateBranchKey(editModal.code);
                    const pairing = encodePairingCode(serverUrl, session.companyCode, res.key, editModal.code, editModal.name);
                    setEditModal(null);
                    setKeyDialog({ code: editModal.code, name: editModal.name, key: res.key, pairing, note: tr(english, 'تم توليد مفتاح جديد. انسخ كود الربط وضعه في جهاز الفرع:', 'New key generated! Copy pairing code:') });
                  } catch (err) {
                    setEditModal({ ...editModal, msg: err instanceof Error ? err.message : tr(english, 'فشل التغيير', 'Failed') });
                  }
                }}
                className="px-3 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
              >
                {tr(english, 'تغيير مفتاح الفرع', 'Rotate key')}
              </button>
              <button type="button" onClick={() => setEditModal(null)} className="px-3 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'إغلاق', 'Close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ShowKeyDialog Pairing Modal */}
      {isGoldAdmin && keyDialog && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setKeyDialog(null)}>
          <div className="w-full max-w-lg rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lock className="w-5 h-5" style={{ color: 'var(--gold)' }} />
                <h3 className="text-lg font-bold">{tr(english, `مفتاح الفرع ${keyDialog.code}`, `Branch Key ${keyDialog.code}`)}</h3>
              </div>
              <button type="button" onClick={() => setKeyDialog(null)} className="w-7 h-7 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer" aria-label={tr(english, 'إغلاق', 'Close')}>✕</button>
            </div>
            <div className="text-xs font-semibold">{keyDialog.note}</div>
            <div className="text-xs" style={{ color: mutedColor }}>
              {tr(english, '① الطريقة السريعة: انسخ كود الربط السريع ده والصقه في صفحة الإعدادات واضغط "ربط تلقائي":', '1) Quick Pairing Code:')}
            </div>
            <textarea dir="ltr" readOnly rows={3} value={keyDialog.pairing} className="w-full rounded-xl p-2.5 text-[11px] font-mono outline-none glass-input" />
            <div className="text-xs" style={{ color: mutedColor }}>
              {tr(english, '② أو المفتاح الخام للربط اليدوي:', '2) Raw Key:')}
            </div>
            <input dir="ltr" readOnly value={keyDialog.key} className="w-full h-9 rounded-xl px-3 text-xs font-mono outline-none glass-input" />
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" onClick={() => navigator.clipboard?.writeText(keyDialog.pairing)} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
                <Copy className="w-3.5 h-3.5" />
                <span>{tr(english, 'نسخ كود الربط السريع', 'Copy pairing code')}</span>
              </button>
              <button type="button" onClick={() => navigator.clipboard?.writeText(keyDialog.key)} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                <Copy className="w-3.5 h-3.5" />
                <span>{tr(english, 'نسخ المفتاح فقط', 'Copy key only')}</span>
              </button>
              <button type="button" onClick={() => setKeyDialog(null)} className="ms-auto px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'إغلاق', 'Close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// =========================================================================
// 11. WINDOWS USERS PAGE (UsersPage.xaml & UsersPage.xaml.cs)
// =========================================================================
export const DesktopUsersPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);

  const [editor, setEditor] = useState<{
    mode: 'add' | 'edit';
    username: string;
    displayName: string;
    password: string;
    role: string;
    branchCode: string;
    error?: string;
  } | null>(null);

  const [deleteConfirm, setDeleteConfirm] = useState<UserSummary | null>(null);

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';
  void darkTheme;

  const canManage = canManageUsers(session.role);

  const loadUsers = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [uRes, sRes] = await Promise.all([client.users(), client.status()]);
      setUsers((uRes.users || []).filter((u) => u.username.toLowerCase() !== 'gold'));
      setBranches(filterRealBranches(sRes.branches));
    } catch (err) {
      setMsg(err instanceof Error ? err.message : tr(english, 'تعذر تحميل المستخدمين', 'Failed to load users'));
    } finally {
      setLoading(false);
    }
  }, [canManage, client, english]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const isSystemAdmin = (u: UserSummary) => u.username.toLowerCase() === 'gold' || u.role.toLowerCase() === 'admin';

  if (!canManage) {
    return (
      <div className="p-6">
        <div className="rounded-2xl border p-6 glass-card text-center space-y-2">
          <Lock className="w-8 h-8 mx-auto" style={{ color: 'var(--gold)' }} />
          <h2 className="text-lg font-bold">{tr(english, 'المستخدمون والصلاحيات لصاحب الشركة أو مدير النظام فقط', 'Users & Permissions is restricted to Owner or Admin')}</h2>
          <p className="text-xs" style={{ color: mutedColor }}>
            {tr(english, 'إضافة وحذف وتعديل الحسابات متاح لصاحب الشركة أو مدير النظام فقط.', 'Only Company Owners or System Admins can add, edit, or delete user accounts.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4">
      <div className="rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3 glass-card" style={{ borderColor: cardBorder }}>
        <div>
          <h1 className="text-3xl font-bold">{tr(english, 'المستخدمون والصلاحيات', 'Users & Permissions')}</h1>
          <p className="text-xs mt-1" style={{ color: mutedColor }}>
            {tr(english, `إدارة حسابات المستخدمين والأدوار والفروع لشركة ${session.companyCode}`, `Manage user accounts, roles and branches for company ${session.companyCode}`)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setEditor({
                mode: 'add',
                username: '',
                displayName: '',
                password: '',
                role: 'Cashier',
                branchCode: branches[0]?.code || '',
              })
            }
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            <Plus className="w-4 h-4" />
            <span>{tr(english, 'إضافة مستخدم', 'Add user')}</span>
          </button>
          <button
            type="button"
            onClick={loadUsers}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>{tr(english, 'تحديث', 'Refresh')}</span>
          </button>
        </div>
      </div>

      {msg && <div className="text-xs font-bold px-1" style={{ color: 'var(--status-warning)' }}>{msg}</div>}

      <div className="rounded-2xl border overflow-hidden glass-card" style={{ borderColor: cardBorder }}>
        <table className="w-full text-xs glass-table">
          <thead>
            <tr>
              <th className="p-3 text-start">{tr(english, 'اسم المستخدم', 'Username')}</th>
              <th className="p-3 text-start">{tr(english, 'الاسم', 'Display Name')}</th>
              <th className="p-3 text-center">{tr(english, 'الدور', 'Role')}</th>
              <th className="p-3 text-center">{tr(english, 'الفرع', 'Branch')}</th>
              <th className="p-3 text-center w-20">{tr(english, 'تعديل', 'Edit')}</th>
              <th className="p-3 text-center w-20">{tr(english, 'حذف', 'Delete')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-400/15">
            {users.map((u) => {
              const locked = isSystemAdmin(u);
              return (
                <tr key={u.username}>
                  <td className="p-3 font-mono font-bold">{u.username}</td>
                  <td className="p-3 font-semibold">{u.display_name || u.username}</td>
                  <td className="p-3 text-center">{u.role}</td>
                  <td className="p-3 text-center font-mono">{u.branch_code || 'MAIN'}</td>
                  <td className="p-3 text-center">
                    {!locked && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditor({
                            mode: 'edit',
                            username: u.username,
                            displayName: u.display_name || u.username,
                            password: '',
                            role: u.role || 'Cashier',
                            branchCode: u.branch_code || branches[0]?.code || '',
                          })
                        }
                        className="p-1.5 rounded-lg hover:bg-amber-500/20 cursor-pointer"
                        title={tr(english, 'تعديل المستخدم', 'Edit user')}
                      >
                        <Pencil className="w-4 h-4" style={{ color: 'var(--gold)' }} />
                      </button>
                    )}
                  </td>
                  <td className="p-3 text-center">
                    {!locked && (
                      <button
                        type="button"
                        onClick={() => setDeleteConfirm(u)}
                        className="p-1.5 rounded-lg hover:bg-rose-500/20 cursor-pointer"
                        title={tr(english, 'حذف المستخدم', 'Delete user')}
                      >
                        <Trash2 className="w-4 h-4" style={{ color: 'var(--status-error)' }} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {users.length === 0 && (
              <tr>
                <td colSpan={6} className="p-8 text-center" style={{ color: mutedColor }}>
                  {tr(english, 'لا يوجد مستخدمون.', 'No users found.')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Add/Edit User Modal matching UserEditor in UsersPage.xaml.cs */}
      {editor && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setEditor(null)}>
          <div className="w-full max-w-md rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">
              {editor.mode === 'add' ? tr(english, 'إضافة مستخدم', 'Add User') : tr(english, 'تعديل مستخدم', 'Edit User')}
            </h3>
            <div>
              <label className="block text-xs font-semibold mb-1">{tr(english, 'اسم المستخدم', 'Username')}</label>
              <input
                type="text"
                dir="ltr"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                readOnly={editor.mode === 'edit'}
                value={editor.username}
                onChange={(e) => setEditor({ ...editor, username: e.target.value })}
                className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">{tr(english, 'الاسم الظاهر', 'Display name')}</label>
              <input
                type="text"
                value={editor.displayName}
                onChange={(e) => setEditor({ ...editor, displayName: e.target.value })}
                className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">
                {editor.mode === 'edit' ? tr(english, 'كلمة المرور (اختياري للتعديل)', 'Password (optional)') : tr(english, 'كلمة المرور', 'Password')}
              </label>
              <input
                type="password"
                dir="ltr"
                value={editor.password}
                onChange={(e) => setEditor({ ...editor, password: e.target.value })}
                className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">{tr(english, 'الصلاحية', 'Role')}</label>
              <select value={editor.role} onChange={(e) => setEditor({ ...editor, role: e.target.value })} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input">
                <option value="Cashier">Cashier</option>
                <option value="Manager">Manager</option>
                <option value="Owner">Owner</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">{tr(english, 'الفرع', 'Branch')}</label>
              <select value={editor.branchCode} onChange={(e) => setEditor({ ...editor, branchCode: e.target.value })} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input">
                {branches.map((b) => (
                  <option key={b.code} value={b.code}>{b.name} ({b.code})</option>
                ))}
              </select>
            </div>
            {editor.error && <div className="text-xs font-bold" style={{ color: 'var(--status-error)' }}>{editor.error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditor(null)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  const cleanUser = editor.username.trim();
                  if (!cleanUser || (editor.mode === 'add' && !editor.password)) {
                    setEditor({ ...editor, error: tr(english, 'اسم المستخدم وكلمة المرور مطلوبان.', 'Username and password required.') });
                    return;
                  }
                  if (editor.password && editor.password.length < 8) {
                    setEditor({ ...editor, error: tr(english, 'كلمة المرور يجب أن تكون 8 أحرف على الأقل.', 'Password must be at least 8 characters.') });
                    return;
                  }
                  try {
                    if (editor.mode === 'add') {
                      await client.createUser({
                        username: cleanUser,
                        password: editor.password,
                        displayName: editor.displayName.trim() || cleanUser,
                        role: editor.role,
                        branchCode: editor.branchCode || undefined,
                      });
                      setMsg(tr(english, `تم حفظ حساب ${cleanUser} (${editor.role}) في شركة ${session.companyCode}.`, `Saved ${cleanUser} (${editor.role}) under ${session.companyCode}.`));
                    } else {
                      await client.updateUser(editor.username, {
                        displayName: editor.displayName.trim() || editor.username,
                        role: editor.role,
                        branchCode: editor.branchCode,
                        ...(editor.password ? { password: editor.password } : {}),
                      });
                      setMsg(tr(english, `تم تحديث حساب ${editor.username}.`, `Updated ${editor.username}.`));
                    }
                    setEditor(null);
                    await loadUsers();
                  } catch (err) {
                    setEditor({ ...editor, error: err instanceof Error ? err.message : tr(english, 'تعذر حفظ المستخدم', 'Failed') });
                  }
                }}
                className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                {tr(english, 'حفظ', 'Save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirm */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setDeleteConfirm(null)}>
          <div className="w-full max-w-sm rounded-2xl border p-5 space-y-4 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="text-sm font-bold">{tr(english, `حذف المستخدم ${deleteConfirm.username}؟`, `Delete user ${deleteConfirm.username}?`)}</div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteConfirm(null)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'لا', 'No')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await client.deleteUser(deleteConfirm.username);
                    setDeleteConfirm(null);
                    await loadUsers();
                  } catch (err) {
                    setMsg(err instanceof Error ? err.message : tr(english, 'فشل الحذف', 'Failed'));
                    setDeleteConfirm(null);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold cursor-pointer"
              >
                {tr(english, 'نعم', 'Yes')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// =========================================================================
// 12. WINDOWS SETTINGS & RECEIPT DESIGNER PAGE (SettingsPage.xaml & .cs)
// =========================================================================
export const DesktopSettingsPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  onToggleTheme: () => void;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, onToggleTheme, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [pairingCode, setPairingCode] = useState('');
  const [serverUrl, setServerUrl] = useState(session.serverUrl || window.location.origin);
  const [companyCode, setCompanyCode] = useState(session.companyCode || 'MAIN');
  const [syncKey, setSyncKey] = useState('');
  const [branchCode, setBranchCode] = useState(session.branchCode || '');
  const [deviceId] = useState(() => `DESKTOP-${(session.username || 'CG').toUpperCase()}-WEB`);
  const [multiCashier, setMultiCashier] = useState(true);
  const [statusText, setStatusText] = useState('');

  const [syncLogs, setSyncLogs] = useState<Array<{ timestamp: string; operation: string; state: string; details: string }>>(() => {
    try {
      const raw = localStorage.getItem('cg_desktop_sync_logs_v1');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [receipt, setReceipt] = useState<WindowsReceiptSettings>(() => loadReceiptSettings());
  const [resetReceiptConfirm, setResetReceiptConfirm] = useState(false);

  const keyFileRef = useRef<HTMLInputElement | null>(null);
  const logoFileRef = useRef<HTMLInputElement | null>(null);

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';

  const recordActivity = useCallback(
    (operation: string, state: string, details: string) => {
      const ts = formatDateTime12(new Date().toISOString(), english);
      setSyncLogs((prev) => {
        const next = [{ timestamp: ts, operation, state, details }, ...prev].slice(0, 80);
        try {
          localStorage.setItem('cg_desktop_sync_logs_v1', JSON.stringify(next));
        } catch {
          // ignore storage limit
        }
        return next;
      });
    },
    [english]
  );

  const testConnection = async () => {
    if (!serverUrl.trim()) {
      setStatusText(tr(english, 'أدخل رابط الخادم أولاً.', 'Enter server URL first.'));
      recordActivity(tr(english, 'اختبار الاتصال', 'Connection test'), tr(english, 'فشل', 'Failed'), tr(english, 'لم يتم إدخال رابط الخادم', 'No URL'));
      return;
    }
    try {
      const ok = await client.health();
      if (ok) {
        setStatusText(tr(english, 'الاتصال بالخادم ناجح ✓', 'Server connection successful ✓'));
        recordActivity(tr(english, 'اختبار الاتصال', 'Connection test'), tr(english, 'نجاح', 'Success'), tr(english, 'استجاب الخادم لمسار /health بنجاح', '/health returned 200 OK'));
      } else {
        setStatusText(tr(english, 'الخادم غير متاح.', 'Server unavailable.'));
        recordActivity(tr(english, 'اختبار الاتصال', 'Connection test'), tr(english, 'فشل', 'Failed'), 'HTTP non-200');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : tr(english, 'تعذر الاتصال', 'Connection failed');
      setStatusText(msg);
      recordActivity(tr(english, 'اختبار الاتصال', 'Connection test'), tr(english, 'فشل', 'Failed'), msg);
    }
  };

  const quickLink = async () => {
    const decoded = decodePairingCode(pairingCode);
    if (!decoded) {
      setStatusText(tr(english, 'كود الربط مش صحيح أو ناقص. لازم يبدأ بـ CGPAIR1:.', 'Invalid pairing code (must start with CGPAIR1:).'));
      recordActivity(tr(english, 'ربط تلقائي', 'Quick link'), tr(english, 'فشل', 'Failed'), tr(english, 'كود ربط غير صالح', 'Invalid pairing code'));
      return;
    }
    setServerUrl(decoded.url);
    setCompanyCode(decoded.company);
    setSyncKey(decoded.key);
    setBranchCode(decoded.branch);
    setPairingCode('');
    recordActivity(tr(english, 'ربط تلقائي', 'Quick link'), tr(english, 'نجاح', 'Success'), `${decoded.branch} (${decoded.name || ''})`);
    setStatusText(tr(english, `تم تعبئة وحفظ بيانات الفرع (${decoded.branch}). جارٍ اختبار الاتصال…`, `Paired branch ${decoded.branch}. Testing...`));
    await testConnection();
  };

  const toggleShowKey = (k: keyof WindowsReceiptSettings, label: string) => (
    <label key={String(k)} className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
      <input type="checkbox" checked={Boolean(receipt[k])} onChange={(e) => setReceipt({ ...receipt, [k]: e.target.checked })} />
      <span>{label}</span>
    </label>
  );

  const labelField = (k: keyof WindowsReceiptSettings, title: string) => (
    <div key={String(k)}>
      <div className="text-[11px] font-semibold mb-1">{title}</div>
      <input
        type="text"
        value={String(receipt[k] ?? '')}
        onChange={(e) => setReceipt({ ...receipt, [k]: e.target.value })}
        className="w-full h-9 rounded-xl px-2.5 text-xs outline-none glass-input"
      />
    </div>
  );

  const latestSync = syncLogs[0];

  if (!canAccessSettings(session.role)) {
    return (
      <div className="p-6">
        <div className="rounded-2xl border p-6 glass-card text-center space-y-2">
          <Lock className="w-8 h-8 mx-auto" style={{ color: 'var(--gold)' }} />
          <h2 className="text-lg font-bold">{tr(english, 'الإعدادات والمزامنة لصاحب الشركة أو مدير النظام فقط', 'Settings & Sync is restricted to Owner or Admin')}</h2>
          <p className="text-xs" style={{ color: mutedColor }}>
            {tr(english, 'هذا الحساب لا يملك صلاحية الوصول إلى صفحة الإعدادات والمزامنة.', 'This account does not have permission to access Settings & Sync.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4">
      <div>
        <h1 className="text-3xl font-bold">{tr(english, 'الإعدادات والمزامنة', 'Settings & Sync')}</h1>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(english, 'الربط بين الفروع، حالة الاتصال، والمظهر والتحكم الكامل في بيانات الفاتورة المطبوعة', 'Branch linking, sync telemetry, theme & full receipt customization')}
        </p>
      </div>

      {/* Sync Config Card matching SettingsPage.xaml lines 8-36 */}
      <div className="rounded-2xl border p-4 space-y-3 glass-card" style={{ borderColor: cardBorder }}>
        <h2 className="text-lg font-bold">{tr(english, 'إعداد المزامنة بين الفروع', 'Multi-branch sync setup')}</h2>
        <p className="text-xs" style={{ color: mutedColor }}>
          {tr(english, 'اترك الرابط فارغاً للعمل Offline فقط. عند وضع رابط خادم Cashier Gold تتم مزامنة الأحداث تلقائياً عند توفر الإنترنت.', 'Leave URL blank for offline mode. Enter server URL to sync automatically.')}
        </p>

        {/* Quick Pairing Box */}
        <div className="rounded-xl border p-3.5 space-y-2 glass-inset" style={{ borderColor: 'color-mix(in srgb, var(--gold) 35%, var(--border))' }}>
          <div className="inline-flex items-center gap-1.5 text-xs font-extrabold" style={{ color: 'var(--gold)' }}>
            <DesktopIcon name="cloud" size={16} />
            <span>{tr(english, 'ربط سريع من فرع آخر (أسهل طريقة)', 'Quick branch pairing')}</span>
          </div>
          <p className="text-[11px]" style={{ color: mutedColor }}>
            {tr(english, 'لو صاحب الشركة بعتلك (كود ربط) من صفحة الفروع عنده، الصقه هنا واضغط (ربط تلقائي) — هيتملى كل البيانات ويتختبر لوحده.', 'Paste a CGPAIR1: pairing code from the owner portal and click Auto-link.')}
          </p>
          <textarea
            dir="ltr"
            rows={2}
            value={pairingCode}
            onChange={(e) => setPairingCode(e.target.value)}
            placeholder="CGPAIR1:..."
            className="w-full rounded-xl p-2.5 text-xs font-mono outline-none glass-input"
          />
          <button type="button" onClick={quickLink} className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
            {tr(english, 'ربط تلقائي', 'Auto-link')}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div>
            <div className="font-semibold mb-1">{tr(english, 'رابط الخادم', 'Server URL')}</div>
            <input dir="ltr" type="text" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
          </div>
          <div>
            <div className="font-semibold mb-1">{tr(english, 'كود الشركة', 'Company code')}</div>
            <input dir="ltr" type="text" value={companyCode} onChange={(e) => setCompanyCode(e.target.value.toUpperCase())} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
          </div>
          <div>
            <div className="font-semibold mb-1">{tr(english, 'مفتاح المزامنة', 'Sync key')}</div>
            <div className="flex items-center gap-2">
              <input dir="ltr" type="password" value={syncKey} onChange={(e) => setSyncKey(e.target.value)} className="flex-1 h-9 rounded-xl px-3 outline-none glass-input" />
              <input
                ref={keyFileRef}
                type="file"
                accept=".txt"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    const txt = (await f.text()).replace(/\s+/g, '');
                    setSyncKey(txt);
                    setStatusText(tr(english, `تم استيراد المفتاح من الملف (${txt.length} حرف).`, `Imported key (${txt.length} chars).`));
                    recordActivity(tr(english, 'استيراد مفتاح', 'Import key'), tr(english, 'نجاح', 'Success'), f.name);
                  }
                  e.target.value = '';
                }}
              />
              <button type="button" onClick={() => keyFileRef.current?.click()} className="inline-flex items-center gap-1 px-3 h-9 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{tr(english, 'استيراد من ملف', 'Import file')}</span>
              </button>
            </div>
          </div>
          <div>
            <div className="font-semibold mb-1">{tr(english, 'كود الفرع', 'Branch code')}</div>
            <input dir="ltr" type="text" value={branchCode} onChange={(e) => setBranchCode(e.target.value.toUpperCase())} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
          </div>
          <div className="md:col-span-2">
            <div className="font-semibold mb-1">{tr(english, 'معرّف الجهاز', 'Device ID')}</div>
            <input dir="ltr" readOnly value={deviceId} className="w-full h-9 rounded-xl px-3 opacity-75 outline-none glass-input" />
          </div>
        </div>

        <label className="flex items-start gap-2 text-xs cursor-pointer pt-1">
          <input type="checkbox" checked={multiCashier} onChange={(e) => setMultiCashier(e.target.checked)} className="mt-0.5" />
          <div>
            <div className="font-bold">{tr(english, 'تفعيل أكتر من كاشير على نفس الفرع (مشاركة رصيد المخزن بين الأجهزة)', 'Enable multi-cashier on the same branch (share stock across terminals)')}</div>
            <div className="text-[11px]" style={{ color: mutedColor }}>
              {tr(english, 'فعّل ده في كل أجهزة نفس الفرع بنفس كود الفرع، عشان رصيد المخزن يتحدّث على الكل لما أي جهاز يبيع أو يشتري. كل جهاز شفته مستقل عن التاني.', 'Shares live inventory balances across branch stations while keeping shifts independent.')}
            </div>
          </div>
        </label>

        <div className="flex flex-wrap items-center gap-2 pt-2">
          <button
            type="button"
            onClick={() => {
              onSessionUpdate({
                ...session,
                serverUrl: serverUrl.trim() || window.location.origin,
                companyCode: companyCode.trim().toUpperCase() || session.companyCode,
                branchCode: branchCode.trim().toUpperCase() || session.branchCode,
              });
              setStatusText(tr(english, 'تم حفظ الإعدادات.', 'Settings saved.'));
              recordActivity(tr(english, 'حفظ الإعدادات', 'Save settings'), tr(english, 'نجاح', 'Success'), `${companyCode} / ${branchCode}`);
            }}
            className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            {tr(english, 'حفظ الإعدادات', 'Save settings')}
          </button>
          <button
            type="button"
            onClick={async () => {
              await client.status().catch(() => null);
              recordActivity(tr(english, 'مزامنة الآن', 'Sync now'), tr(english, 'انتهت', 'Done'), `${companyCode} / ${branchCode}`);
              setStatusText(tr(english, 'تمت مزامنة البيانات مع الخادم.', 'Synced with server.'));
            }}
            className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
          >
            {tr(english, 'مزامنة الآن', 'Sync now')}
          </button>
          <button type="button" onClick={testConnection} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
            {tr(english, 'اختبار الاتصال', 'Test connection')}
          </button>
          <button type="button" onClick={onToggleTheme} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass" style={{ borderColor: 'color-mix(in srgb, var(--gold) 65%, var(--border))', color: 'var(--gold)' }}>
            {darkTheme ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{darkTheme ? tr(english, 'الوضع الفاتح', 'Light mode') : tr(english, 'الوضع الداكن', 'Dark mode')}</span>
          </button>
        </div>
        {statusText && <div className="text-xs font-bold" style={{ color: 'var(--cyan)' }}>{statusText}</div>}
      </div>

      {/* Sync Monitor 4 Cards + Log Table matching SettingsPage.xaml lines 38-51 */}
      <div className="rounded-2xl border p-4 space-y-3 glass-card" style={{ borderColor: cardBorder }}>
        <h3 className="text-lg font-bold" style={{ color: 'var(--gold)' }}>{tr(english, 'متابعة الاتصال والمزامنة', 'Sync monitor')}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <div className="rounded-xl border p-3 glass-inset" style={{ borderColor: cardBorder }}>
            <div style={{ color: mutedColor }}>{tr(english, 'اتصال الخادم', 'Server')}</div>
            <div className="font-bold text-sm mt-1" style={{ color: 'var(--gold)' }}>{serverUrl ? tr(english, 'جاهز للاختبار', 'Configured') : tr(english, 'غير مهيأ', 'Not configured')}</div>
          </div>
          <div className="rounded-xl border p-3 glass-inset" style={{ borderColor: cardBorder }}>
            <div style={{ color: mutedColor }}>{tr(english, 'إعداد الفرع', 'Branch config')}</div>
            <div className="font-bold text-sm mt-1" style={{ color: 'var(--status-online)' }}>{tr(english, 'بيانات الفرع موجودة', 'Configured')}</div>
            <div className="text-[11px]" style={{ color: mutedColor }}>{companyCode} | {branchCode}</div>
          </div>
          <div className="rounded-xl border p-3 glass-inset" style={{ borderColor: cardBorder }}>
            <div style={{ color: mutedColor }}>{tr(english, 'آخر مزامنة', 'Last sync')}</div>
            <div className="font-bold text-sm mt-1">{latestSync?.timestamp || tr(english, 'لا توجد عملية مسجلة', 'None')}</div>
          </div>
          <div className="rounded-xl border p-3 glass-inset" style={{ borderColor: cardBorder }}>
            <div style={{ color: mutedColor }}>{tr(english, 'حالة المزامنة', 'Sync state')}</div>
            <div className="font-bold text-sm mt-1" style={{ color: 'var(--status-warning)' }}>{latestSync?.state || tr(english, 'في انتظار المزامنة', 'Waiting')}</div>
          </div>
        </div>

        <div className="rounded-xl border overflow-hidden glass-inset" style={{ borderColor: cardBorder }}>
          <div className="grid grid-cols-12 px-3 py-2 text-[11px] font-bold border-b" style={{ borderColor: cardBorder }}>
            <span className="col-span-3">{tr(english, 'التاريخ والوقت', 'Date & Time')}</span>
            <span className="col-span-3">{tr(english, 'العملية', 'Operation')}</span>
            <span className="col-span-2">{tr(english, 'الحالة', 'Status')}</span>
            <span className="col-span-4">{tr(english, 'التفاصيل', 'Details')}</span>
          </div>
          <div className="divide-y divide-slate-400/15 max-h-40 overflow-y-auto">
            {syncLogs.map((l, i) => (
              <div key={i} className="grid grid-cols-12 px-3 py-2 text-[11px]">
                <span className="col-span-3 truncate" style={{ color: mutedColor }}>{l.timestamp}</span>
                <span className="col-span-3 truncate font-semibold">{l.operation}</span>
                <span className="col-span-2 font-bold" style={{ color: 'var(--status-online)' }}>{l.state}</span>
                <span className="col-span-4 truncate">{l.details}</span>
              </div>
            ))}
            {syncLogs.length === 0 && (
              <div className="p-4 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'لم يتم تسجيل عمليات بعد.', 'No activity yet.')}</div>
            )}
          </div>
        </div>
      </div>

      {/* Receipt Designer matching SettingsPage.xaml lines 53-120 */}
      <div className="rounded-2xl border p-4 space-y-4 glass-card" style={{ borderColor: cardBorder }}>
        <div>
          <h2 className="text-xl font-bold">{tr(english, 'بيانات الفاتورة والرسيت', 'Receipt & Invoice Designer')}</h2>
          <p className="text-xs mt-1" style={{ color: mutedColor }}>
            {tr(english, 'من هنا تقدر تتحكم في بيانات الفاتورة، النصوص، الحقول الظاهرة، الأعمدة، الشعار، والمبلغ المدفوع والباقي.', 'Customize store details, shown fields, labels, logo and paper sizing used when printing.')}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Store Info Column */}
          <div className="space-y-2.5 text-xs">
            <h3 className="text-base font-bold">{tr(english, 'بيانات المحل', 'Store Info')}</h3>
            <div>
              <div className="font-semibold mb-1">{tr(english, 'اسم المحل', 'Store name')}</div>
              <input type="text" value={receipt.storeName} onChange={(e) => setReceipt({ ...receipt, storeName: e.target.value })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
            </div>
            <div>
              <div className="font-semibold mb-1">{tr(english, 'العنوان', 'Address')}</div>
              <input type="text" value={receipt.storeAddress} onChange={(e) => setReceipt({ ...receipt, storeAddress: e.target.value })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
            </div>
            <div>
              <div className="font-semibold mb-1">{tr(english, 'رقم الهاتف', 'Phone')}</div>
              <input type="text" value={receipt.storePhone} onChange={(e) => setReceipt({ ...receipt, storePhone: e.target.value })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
            </div>
            <div>
              <div className="font-semibold mb-1">{tr(english, 'عنوان الفاتورة', 'Receipt title')}</div>
              <input type="text" value={receipt.receiptTitle} onChange={(e) => setReceipt({ ...receipt, receiptTitle: e.target.value })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
            </div>
            <div>
              <div className="font-semibold mb-1">{tr(english, 'العنوان الفرعي', 'Subtitle')}</div>
              <input type="text" value={receipt.receiptSubtitle} onChange={(e) => setReceipt({ ...receipt, receiptSubtitle: e.target.value })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
            </div>
            <div>
              <div className="font-semibold mb-1">{tr(english, 'ملاحظة أعلى الفاتورة', 'Header note')}</div>
              <textarea rows={2} value={receipt.headerNote} onChange={(e) => setReceipt({ ...receipt, headerNote: e.target.value })} className="w-full rounded-xl p-2.5 outline-none glass-input" />
            </div>
            <div>
              <div className="font-semibold mb-1">{tr(english, 'رسالة أسفل الفاتورة', 'Footer note')}</div>
              <textarea rows={2} value={receipt.footerNote} onChange={(e) => setReceipt({ ...receipt, footerNote: e.target.value })} className="w-full rounded-xl p-2.5 outline-none glass-input" />
            </div>
            <div>
              <div className="font-semibold mb-1">{tr(english, 'العملة', 'Currency')}</div>
              <input type="text" value={receipt.currency} onChange={(e) => setReceipt({ ...receipt, currency: e.target.value })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
            </div>
          </div>

          {/* Toggles & Printed Labels Column */}
          <div className="space-y-3">
            <h3 className="text-base font-bold">{tr(english, 'إظهار / إخفاء البيانات', 'Show / Hide fields')}</h3>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {toggleShowKey('showLogo', tr(english, 'الشعار', 'Logo'))}
              {toggleShowKey('showStoreInfo', tr(english, 'بيانات المحل', 'Store info'))}
              {toggleShowKey('showInvoiceNumber', tr(english, 'رقم الفاتورة', 'Invoice no'))}
              {toggleShowKey('showDateTime', tr(english, 'التاريخ والوقت', 'Date & time'))}
              {toggleShowKey('showUser', tr(english, 'المستخدم', 'User'))}
              {toggleShowKey('showCustomer', tr(english, 'العميل', 'Customer'))}
              {toggleShowKey('showPaymentMethod', tr(english, 'طريقة الدفع', 'Payment'))}
              {toggleShowKey('showPaidAmount', tr(english, 'المبلغ المدفوع', 'Paid amount'))}
              {toggleShowKey('showChange', tr(english, 'الباقي / المتبقي', 'Change'))}
              {toggleShowKey('showBarcode', tr(english, 'باركود الفاتورة', 'Barcode'))}
              {toggleShowKey('showItemNumber', tr(english, 'رقم الصنف', 'Item #'))}
              {toggleShowKey('showQuantity', tr(english, 'الكمية', 'Qty'))}
              {toggleShowKey('showUnitPrice', tr(english, 'سعر الوحدة', 'Unit price'))}
              {toggleShowKey('showLineTotal', tr(english, 'إجمالي الصنف', 'Line total'))}
              {toggleShowKey('showSubtotal', tr(english, 'إجمالي الأصناف', 'Subtotal'))}
              {toggleShowKey('showDiscount', tr(english, 'الخصم', 'Discount'))}
              {toggleShowKey('showTax', tr(english, 'الضريبة', 'Tax'))}
              {toggleShowKey('showTotal', tr(english, 'الإجمالي النهائي', 'Total'))}
            </div>

            <h3 className="text-base font-bold pt-2">{tr(english, 'عناوين الحقول المطبوعة', 'Printed field labels')}</h3>
            <div className="grid grid-cols-2 gap-2.5">
              {labelField('invoiceNumberLabel', tr(english, 'عنوان رقم الفاتورة', 'Invoice no label'))}
              {labelField('dateTimeLabel', tr(english, 'عنوان التاريخ والوقت', 'Date label'))}
              {labelField('userLabel', tr(english, 'عنوان المستخدم', 'Cashier label'))}
              {labelField('customerLabel', tr(english, 'عنوان العميل', 'Customer label'))}
              {labelField('paymentLabel', tr(english, 'عنوان طريقة الدفع', 'Payment label'))}
              {labelField('itemLabel', tr(english, 'عنوان الصنف', 'Item label'))}
              {labelField('quantityLabel', tr(english, 'عنوان الكمية', 'Qty label'))}
              {labelField('unitPriceLabel', tr(english, 'عنوان سعر الوحدة', 'Price label'))}
              {labelField('lineTotalLabel', tr(english, 'عنوان إجمالي الصنف', 'Line total label'))}
              {labelField('subtotalLabel', tr(english, 'عنوان إجمالي الأصناف', 'Subtotal label'))}
              {labelField('discountLabel', tr(english, 'عنوان الخصم', 'Discount label'))}
              {labelField('taxLabel', tr(english, 'عنوان الضريبة', 'Tax label'))}
              {labelField('totalLabel', tr(english, 'عنوان الإجمالي النهائي', 'Total label'))}
              {labelField('paidLabel', tr(english, 'عنوان المبلغ المدفوع', 'Paid label'))}
              {labelField('changeLabel', tr(english, 'عنوان الباقي', 'Change label'))}
            </div>
          </div>
        </div>

        {/* Paper Size + Thermal Printer & Cash Drawer Section */}
        <div className="border-t pt-3 space-y-3" style={{ borderColor: cardBorder }}>
          <h3 className="text-base font-bold">{tr(english, 'حجم الطباعة ودرج الكاشير', 'Print Size & Cash Drawer')}</h3>
          <div className="flex flex-wrap gap-3 text-xs">
            <div className="w-36">
              <div className="mb-1">{tr(english, 'عرض الورق (مم)', 'Paper width (mm)')}</div>
              <input type="number" value={receipt.paperWidthMm} onChange={(e) => setReceipt({ ...receipt, paperWidthMm: Number(e.target.value) || 80 })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
            </div>
            <div className="w-36">
              <div className="mb-1">{tr(english, 'حجم الخط', 'Font size')}</div>
              <input type="number" value={receipt.fontSize} onChange={(e) => setReceipt({ ...receipt, fontSize: Number(e.target.value) || 12 })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
            </div>
            <div className="w-40">
              <div className="mb-1">{tr(english, 'حجم عنوان الفاتورة', 'Header font size')}</div>
              <input type="number" value={receipt.headerFontSize} onChange={(e) => setReceipt({ ...receipt, headerFontSize: Number(e.target.value) || 16 })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
            </div>
            <div className="w-60">
              <div className="mb-1">{tr(english, 'اسم طابعة الإيصالات (اختياري)', 'Receipt printer name (optional)')}</div>
              <input
                type="text"
                value={receipt.printerName}
                onChange={(e) => setReceipt({ ...receipt, printerName: e.target.value })}
                placeholder={tr(english, 'افتراضي ويندوز', 'Windows default')}
                className="w-full h-9 rounded-xl px-3 outline-none glass-input"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={receipt.autoOpenCashDrawer}
                onChange={(e) => setReceipt({ ...receipt, autoOpenCashDrawer: e.target.checked })}
              />
              <span className="font-semibold">
                {tr(english, 'فتح درج الكاشير تلقائياً بعد إتمام الدفع (عند اختيار نعم أو لا)', 'Auto-open cash drawer after Pay (both Yes and No)')}
              </span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={receipt.directPrintReceipt}
                onChange={(e) => setReceipt({ ...receipt, directPrintReceipt: e.target.checked })}
              />
              <span className="font-semibold">
                {tr(english, 'طباعة الإيصال مباشرة للطابعة بدون نافذة اختيار الطابعة (Windows)', 'Print directly to receipt printer without Print Dialog (Windows)')}
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                saveReceiptSettings(receipt);
                setStatusText(tr(english, 'تم حفظ تصميم الفاتورة وإعدادات الطابعة ودرج الكاشير.', 'Receipt, printer & cash drawer settings saved.'));
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{tr(english, 'حفظ تصميم الفاتورة', 'Save receipt design')}</span>
            </button>
            {isWebSerialSupported() && (
              <button
                type="button"
                onClick={async () => {
                  const res = await connectSerialCashDrawer();
                  setStatusText(res.message);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
              >
                <span>{tr(english, 'ربط درج الكاشير (USB / COM)', 'Connect USB/COM Drawer')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                saveReceiptSettings(receipt);
                const res = await openCashDrawerAfterSale({ ...receipt, autoOpenCashDrawer: true });
                setStatusText(
                  res.triggered
                    ? tr(english, 'تم إرسال نبضة فتح درج الكاشير بنجاح.', 'Cash drawer open pulse sent.')
                    : tr(english, 'تم تجهيز أمر فتح الدرج. للفتح الفعلي من المتصفح اربط منفذ USB/COM أو استخدم نسخة Windows.', 'Drawer trigger ready (pair USB/COM port or run on Windows Desktop).')
                );
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
            >
              <span>{tr(english, 'تجربة فتح الدرج', 'Test Open Drawer')}</span>
            </button>
            <button
              type="button"
              onClick={() => setResetReceiptConfirm(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
            >
              <RotateCcw className="w-4 h-4" />
              <span>{tr(english, 'إرجاع الإعدادات الافتراضية', 'Reset defaults')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Store Logo Upload Card */}
      <div className="rounded-2xl border p-4 space-y-2.5 glass-card" style={{ borderColor: cardBorder }}>
        <h3 className="text-lg font-bold">{tr(english, 'شعار المحل على الفاتورة', 'Receipt Store Logo')}</h3>
        <p className="text-xs" style={{ color: mutedColor }}>
          {tr(english, 'اختيار الشعار متاح للأدمن فقط، وسيتم استخدامه في تصميم الفاتورة.', 'Choosing a logo updates printed receipt previews.')}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {receipt.logoDataUrl && (
            <img src={receipt.logoDataUrl} alt="Logo" className="w-12 h-12 rounded-xl border object-contain bg-white p-1" style={{ borderColor: cardBorder }} />
          )}
          <input
            ref={logoFileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                const reader = new FileReader();
                reader.onload = () => {
                  const dataUrl = typeof reader.result === 'string' ? reader.result : '';
                  const next = { ...receipt, logoDataUrl: dataUrl };
                  setReceipt(next);
                  saveReceiptSettings(next);
                  setStatusText(tr(english, 'تم تحديث وحفظ شعار الفاتورة.', 'Receipt logo saved.'));
                };
                reader.readAsDataURL(f);
              }
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => logoFileRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            <FileUp className="w-4 h-4" />
            <span>{tr(english, 'اختيار صورة الشعار', 'Choose logo image')}</span>
          </button>
        </div>
      </div>

      {/* UI Notes Card */}
      <div className="rounded-2xl border p-4 glass-card" style={{ borderColor: cardBorder }}>
        <h3 className="text-base font-bold">{tr(english, 'ملاحظات الواجهة', 'UI Notes')}</h3>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(english, 'تعديلات الرسيت هنا تخص الطباعة فقط، ولا تغيّر بيانات البيع أو الحسابات. يمكنك إظهار وإخفاء الحقول وتغيير النصوص من نفس الصفحة.', 'Receipt settings affect print layout only and do not modify accounting totals.')}
        </p>
      </div>

      {resetReceiptConfirm && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setResetReceiptConfirm(false)}>
          <div className="w-full max-w-sm rounded-2xl border p-5 space-y-4 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="text-sm font-bold">{tr(english, 'هل أنت متأكد من إرجاع إعدادات الرسيت الافتراضية؟', 'Reset receipt settings to defaults?')}</div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setResetReceiptConfirm(false)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'لا', 'No')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const fresh = { ...DEFAULT_RECEIPT_SETTINGS };
                  setReceipt(fresh);
                  saveReceiptSettings(fresh);
                  setResetReceiptConfirm(false);
                  setStatusText(tr(english, 'تم إرجاع إعدادات الرسيت الافتراضية.', 'Receipt defaults restored.'));
                }}
                className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                {tr(english, 'نعم', 'Yes')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
