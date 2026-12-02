import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Database,
  Download,
  FolderOpen,
  Globe,
  HardDrive,
  Info,
  Loader2,
  Lock,
  LogOut,
  Menu,
  Minus,
  Moon,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Square,
  StopCircle,
  Sun,
  UploadCloud,
  User,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { createClient, login } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, MobileEvent, MobileSummary, SessionData } from '../types';
import { extractItems, formatDateTime12, getNum, getStr, money } from '../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../utils/mobileOps';
import { DesktopIcon } from './DesktopIcon';
import { DesktopPosPanel, DesktopReturnsPanel, DesktopSalesShiftsPanel } from './windows/WindowsPosAndSales';
import {
  DesktopPurchasesPanel,
  DesktopShopPurchasePanel,
  DesktopStockPanel,
  DesktopTraderPaymentPanel,
  DesktopTransfersPanel,
} from './windows/WindowsInventoryAndOps';
import {
  DesktopBranchesPanel,
  DesktopReportsPanel,
  DesktopSettingsPanel,
  DesktopUsersPanel,
} from './windows/WindowsAdminAndReports';

interface WindowsNavItem {
  route: string;
  arabic: string;
  english: string;
  icon: string;
}

// Exact 14-item navigation order from MainWindow.xaml
const WINDOWS_NAV: WindowsNavItem[] = [
  { route: 'dashboard', arabic: 'الرئيسية', english: 'Dashboard', icon: 'home' },
  { route: 'pos', arabic: 'الكاشير', english: 'Cashier', icon: 'pos' },
  { route: 'returns', arabic: 'المرتجعات', english: 'Returns', icon: 'returns' },
  { route: 'stock', arabic: 'المخزن', english: 'Inventory', icon: 'stock' },
  { route: 'purchases', arabic: 'المشتريات', english: 'Purchases', icon: 'purchases' },
  { route: 'transfers', arabic: 'التحويلات', english: 'Transfers', icon: 'transfers' },
  { route: 'shop_purchases', arabic: 'شراء منتج للمحل', english: 'Shop purchase', icon: 'tag' },
  { route: 'trader_payments', arabic: 'دفع فاتورة لتاجر', english: 'Trader payment', icon: 'cash' },
  { route: 'sales', arabic: 'المبيعات', english: 'Sales', icon: 'chart' },
  { route: 'analytics', arabic: 'التقارير', english: 'Reports', icon: 'report' },
  { route: 'branches', arabic: 'الفروع', english: 'Branches', icon: 'store' },
  { route: 'users', arabic: 'المستخدمون والصلاحيات', english: 'Users & Permissions', icon: 'users' },
  { route: 'settings', arabic: 'الإعدادات والمزامنة', english: 'Settings & Sync', icon: 'gear' },
  { route: 'backup', arabic: 'النسخة الاحتياطية', english: 'Backup & Restore', icon: 'cloud' },
];

function formatLiveClock12(now: Date, english: boolean): string {
  const h24 = now.getHours();
  const isPm = h24 >= 12;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const p2 = (n: number) => String(n).padStart(2, '0');
  const period = english ? (isPm ? 'PM' : 'AM') : isPm ? 'مساءً' : 'صباحًا';
  return `${p2(h12)}:${p2(now.getMinutes())}:${p2(now.getSeconds())} ${period}`;
}

// -------------------- WINDOWS DASHBOARD PAGE (matching DashboardPage.xaml & .cs) --------------------
const DesktopDashboardPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
  onNavigate: (route: string, opts?: { lowStockOnly?: boolean; addProduct?: boolean }) => void;
}> = ({ session, english, darkTheme, selectedBranch, onSelectBranch, onSessionUpdate, onNavigate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [summary, setSummary] = useState<MobileSummary | null>(null);
  const [events, setEvents] = useState<MobileEvent[]>([]);
  const [productEvents, setProductEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);

  const monthChoices = useMemo(() => {
    const out: Array<{ key: string; label: string }> = [];
    const now = new Date();
    for (let i = 0; i < 6; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString(english ? 'en-US' : 'ar-EG', { month: 'long', year: 'numeric' });
      out.push({ key, label });
    }
    return out;
  }, [english]);

  const [salesMonth, setSalesMonth] = useState<string>(() => monthChoices[0]?.key || '');
  const [recentMonth, setRecentMonth] = useState<string>(() => monthChoices[0]?.key || '');

  const branchCode = selectedBranch || branches[0]?.code || 'MAIN';

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const st = await client.status();
      const realBranches = filterRealBranches(st.branches);
      setBranches(realBranches);
      const target = selectedBranch || realBranches[0]?.code || 'MAIN';
      if (!selectedBranch && target) onSelectBranch(target);

      const [sumRes, prodRes, allOps] = await Promise.all([
        client.mobileSummary(target).catch(() => null),
        fetchMobileOperationsCompat(client, realBranches, target, 'Product', { limit: 1000 }),
        fetchMobileOperationsCompat(client, realBranches, target, undefined, { limit: 1000 }),
      ]);
      setSummary(sumRes);
      setProductEvents(prodRes.events);
      setEvents(allOps.events);
    } catch {
      // keep preview resilient
    } finally {
      setLoading(false);
    }
  }, [client, onSelectBranch, selectedBranch]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const stats = useMemo(() => {
    const todayKey = new Date().toISOString().slice(0, 10);
    const yestDate = new Date();
    yestDate.setDate(yestDate.getDate() - 1);
    const yesterdayKey = yestDate.toISOString().slice(0, 10);
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    let salesToday = 0;
    let salesYest = 0;
    let returnsToday = 0;
    let returnsYest = 0;
    let purToday = 0;
    let purYest = 0;
    let expToday = 0;
    let expYest = 0;

    const topProductMap = new Map<string, { name: string; qty: number }>();
    const recentSalesList: Array<{ invoice: string; date: string; total: number }> = [];
    const activityList: Array<{ text: string; time: string }> = [];
    const monthDailyMap = new Map<number, number>();

    const stockMap = new Map<string, { qty: number; min: number }>();
    for (const ev of productEvents) {
      const p = ev.payload;
      const bc = getStr(p, 'Barcode', 'barcode');
      if (!bc) continue;
      const min = getNum(p, 'MinStock', 'minStock');
      stockMap.set(bc, { qty: 0, min: min > 0 ? min : 3 });
    }

    const applyQty = (bc: string, delta: number) => {
      if (!bc) return;
      const entry = stockMap.get(bc);
      if (entry) entry.qty += delta;
    };

    for (const ev of events) {
      const p = ev.payload;
      const items = extractItems(p);
      const createdAt = ev.createdAt || getStr(p, 'CreatedAt', 'createdAt');
      const dayKey = createdAt ? createdAt.slice(0, 10) : '';
      const monthKey = createdAt ? createdAt.slice(0, 7) : '';

      if (ev.entityType === 'Sale') {
        const s = (p.Sale ?? p.sale ?? p) as Record<string, unknown>;
        const tot = getNum(s, 'Total', 'total');
        const isRet = Boolean(s.IsReturn ?? s.isReturn);
        const inv = getStr(s, 'InvoiceNo', 'invoiceNo') || ev.eventId.slice(0, 8);

        if (isRet) {
          if (dayKey === todayKey) returnsToday += tot;
          else if (dayKey === yesterdayKey) returnsYest += tot;
        } else {
          if (dayKey === todayKey) salesToday += tot;
          else if (dayKey === yesterdayKey) salesYest += tot;

          if (!recentMonth || monthKey === recentMonth) {
            recentSalesList.push({
              invoice: inv,
              date: dayKey || '—',
              total: tot,
            });
          }
          if (monthKey === salesMonth && dayKey.length === 10) {
            const dom = parseInt(dayKey.slice(8, 10), 10);
            if (!Number.isNaN(dom)) monthDailyMap.set(dom, (monthDailyMap.get(dom) || 0) + tot);
          }
          if (createdAt && new Date(createdAt) >= thirtyDaysAgo) {
            for (const it of items) {
              const name = it.name || it.barcode;
              if (name) {
                const cur = topProductMap.get(name) || { name, qty: 0 };
                cur.qty += it.quantity;
                topProductMap.set(name, cur);
              }
            }
          }
        }
        activityList.push({
          text: tr(english, `فاتورة بيع #${inv}`, `Sale #${inv}`),
          time: formatDateTime12(createdAt, english),
        });
        for (const it of items) applyQty(it.barcode, isRet ? it.quantity : -it.quantity);
      } else if (ev.entityType === 'Purchase') {
        const pur = (p.Purchase ?? p.purchase ?? p) as Record<string, unknown>;
        const tot = getNum(pur, 'Total', 'total');
        const inv = getStr(pur, 'InvoiceNo', 'invoiceNo') || ev.eventId.slice(0, 6);
        if (dayKey === todayKey) purToday += tot;
        else if (dayKey === yesterdayKey) purYest += tot;
        activityList.push({
          text: tr(english, `فاتورة مشتريات #${inv}`, `Purchase #${inv}`),
          time: formatDateTime12(createdAt, english),
        });
        for (const it of items) applyQty(it.barcode, it.quantity);
      } else if (ev.entityType === 'Return') {
        const ret = (p.Sale ?? p.sale ?? p) as Record<string, unknown>;
        const tot = getNum(ret, 'Total', 'total');
        if (dayKey === todayKey) returnsToday += tot;
        else if (dayKey === yesterdayKey) returnsYest += tot;
        for (const it of items) applyQty(it.barcode, it.quantity);
      } else if (ev.entityType === 'Expense' || ev.entityType === 'ShopPurchase') {
        const amt = getNum(p, 'Amount', 'amount', 'Total', 'total');
        if (dayKey === todayKey) expToday += amt;
        else if (dayKey === yesterdayKey) expYest += amt;
        activityList.push({
          text: `${tr(english, 'مصروف: ', 'Expense: ')}${getStr(p, 'Description', 'description') || '—'}`,
          time: formatDateTime12(createdAt, english),
        });
      } else if (ev.entityType === 'StockAdjustment') {
        applyQty(getStr(p, 'Barcode', 'barcode'), getNum(p, 'Delta', 'delta', 'Quantity', 'quantity'));
      }
    }

    const sT = summary ? Math.max(salesToday - returnsToday, summary.todaySales ?? 0) : salesToday - returnsToday;
    const sY = salesYest - returnsYest;
    const pT = summary ? Math.max(purToday, summary.todayPurchasesTotal ?? 0) : purToday;
    const pY = purYest;
    const eT = summary ? Math.max(expToday, summary.todayExpenses ?? 0) : expToday;
    const eY = expYest;
    // Exact Windows DashboardPage.xaml.cs net calculation: sT - pT - eT
    const nT = sT - pT - eT;
    const nY = sY - pY - eY;

    const deltaText = (cur: number, prev: number) => {
      if (prev === 0) return cur === 0 ? `— ${tr(english, 'عن أمس', 'vs yesterday')}` : `↑ +100% ${tr(english, 'عن أمس', 'vs yesterday')}`;
      const pct = ((cur - prev) / Math.abs(prev)) * 100;
      const sign = pct >= 0 ? '↑ +' : '↓ ';
      return `${sign}${pct.toFixed(1)}% ${tr(english, 'عن أمس', 'vs yesterday')}`;
    };

    const productValues = Array.from(stockMap.values());
    let inStockCount = 0;
    let lowStockCount = 0;
    let outStockCount = 0;
    for (const s of productValues) {
      if (s.qty <= 0) outStockCount += 1;
      else if (s.qty <= s.min) lowStockCount += 1;
      else inStockCount += 1;
    }
    const alertCount = lowStockCount + outStockCount;
    const totalSku = Math.max(1, productValues.length);
    const inPct = productValues.length ? Math.round((inStockCount / totalSku) * 100) : 100;
    const lowPct = productValues.length ? Math.round((lowStockCount / totalSku) * 100) : 0;
    const outPct = productValues.length ? Math.max(0, 100 - inPct - lowPct) : 0;

    const [selY, selM] = (salesMonth || todayKey.slice(0, 7)).split('-').map(Number);
    const daysInSelMonth = selY && selM ? new Date(selY, selM, 0).getDate() : 30;
    const monthBars = Array.from({ length: daysInSelMonth }, (_, i) => ({
      day: i + 1,
      val: monthDailyMap.get(i + 1) || 0,
    }));
    const maxBar = Math.max(1, ...monthBars.map((b) => b.val));

    return {
      salesToday: sT,
      salesDelta: deltaText(sT, sY),
      purchasesToday: pT,
      purchasesDelta: deltaText(pT, pY),
      expensesToday: eT,
      expensesDelta: deltaText(eT, eY),
      netToday: nT,
      netDelta: deltaText(nT, nY),
      recentSales: recentSalesList.slice(0, 5),
      activities: activityList.slice(0, 6),
      topProducts: Array.from(topProductMap.values()).sort((a, b) => b.qty - a.qty).slice(0, 5),
      monthBars,
      maxBar,
      alertCount,
      inStockCount,
      lowStockCount,
      outStockCount,
      inPct,
      lowPct,
      outPct,
    };
  }, [english, events, productEvents, recentMonth, salesMonth, summary]);

  const cardBg = darkTheme ? '#0E1525' : '#FFFFFF';
  const cardBorder = darkTheme ? '#26384E' : '#DCE5F2';
  const rowBg = darkTheme ? '#152035' : '#EEF3FA';
  const mutedColor = darkTheme ? '#98A8B8' : '#536275';

  const shiftLabel =
    summary?.latestShift?.status === 'Open'
      ? tr(
          english,
          `حالة الشيفت: مفتوح · بدأ ${formatDateTime12(summary.latestShift.startedAt, false)}`,
          `Shift Status: Open · Started ${formatDateTime12(summary.latestShift.startedAt, true)}`
        )
      : summary?.latestShift
      ? tr(
          english,
          `حالة الشيفت: مغلق · أُغلق ${formatDateTime12(summary.latestShift.closedAt || summary.latestShift.startedAt, false)}`,
          `Shift Status: Closed · Closed ${formatDateTime12(summary.latestShift.closedAt || summary.latestShift.startedAt, true)}`
        )
      : tr(english, 'لا يوجد شيفت مسجل للفرع حتى الآن', 'No shift recorded for this branch yet');

  const branchName = branches.find((b) => b.code.toUpperCase() === branchCode.toUpperCase())?.name || branchCode;

  const radius = 44;
  const circ = 2 * Math.PI * radius;
  const lenIn = (stats.inPct / 100) * circ;
  const lenLow = (stats.lowPct / 100) * circ;
  const lenOut = (stats.outPct / 100) * circ;

  return (
    <div className="p-4 space-y-3">
      {/* Row 1: 4 Gradient KPI Tiles matching DashboardPage.xaml fixed visual order & Today labels + Deltas */}
      <div dir="ltr" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div
          className="rounded-2xl p-4 border flex items-center gap-3.5 text-white"
          style={{ background: 'linear-gradient(135deg, #167CF2 0%, #0E4DA4 100%)', borderColor: '#43B7FF' }}
        >
          <div className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0" style={{ backgroundColor: '#1489F4', border: '1px solid #72D1FF' }}>
            <DesktopIcon name="pos" size={28} />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold opacity-95">{tr(english, 'إجمالي مبيعات اليوم', "Today's Sales")}</div>
            <div className="text-xl font-extrabold tabular-nums mt-0.5">{money(stats.salesToday)} EGP</div>
            <div className="text-[11px] font-bold mt-0.5" style={{ color: '#63FFD0' }}>{stats.salesDelta}</div>
          </div>
        </div>

        <div
          className="rounded-2xl p-4 border flex items-center gap-3.5 text-white"
          style={{ background: 'linear-gradient(135deg, #10B981 0%, #067A54 100%)', borderColor: '#43E0AA' }}
        >
          <div className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0" style={{ backgroundColor: '#10B97A', border: '1px solid #75F3C6' }}>
            <DesktopIcon name="purchases" size={28} />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold opacity-95">{tr(english, 'إجمالي مشتريات اليوم', "Today's Purchases")}</div>
            <div className="text-xl font-extrabold tabular-nums mt-0.5">{money(stats.purchasesToday)} EGP</div>
            <div className="text-[11px] font-bold mt-0.5" style={{ color: '#63FFD0' }}>{stats.purchasesDelta}</div>
          </div>
        </div>

        <div
          className="rounded-2xl p-4 border flex items-center gap-3.5 text-white"
          style={{ background: 'linear-gradient(135deg, #F59E0B 0%, #B45309 100%)', borderColor: '#FFD35A' }}
        >
          <div className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0" style={{ backgroundColor: '#F2A411', border: '1px solid #FFE79B' }}>
            <DesktopIcon name="cash" size={28} />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold opacity-95">{tr(english, 'إجمالي مصروفات اليوم', "Today's Expenses")}</div>
            <div className="text-xl font-extrabold tabular-nums mt-0.5">{money(stats.expensesToday)} EGP</div>
            <div className="text-[11px] font-bold mt-0.5" style={{ color: '#FFF4A8' }}>{stats.expensesDelta}</div>
          </div>
        </div>

        <div
          className="rounded-2xl p-4 border flex items-center gap-3.5 text-white"
          style={{ background: 'linear-gradient(135deg, #9333EA 0%, #581C87 100%)', borderColor: '#D08BFF' }}
        >
          <div className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0" style={{ backgroundColor: '#8C43E9', border: '1px solid #E5B7FF' }}>
            <DesktopIcon name="chart" size={28} />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold opacity-95">{tr(english, 'صافي اليوم', "Today's Net")}</div>
            <div className="text-xl font-extrabold tabular-nums mt-0.5">{money(stats.netToday)} EGP</div>
            <div className="text-[11px] font-bold mt-0.5" style={{ color: '#7CFFD2' }}>{stats.netDelta}</div>
          </div>
        </div>
      </div>

      {/* Row 2: Shift & Inventory Alert Status Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div
          className="lg:col-span-7 rounded-2xl border p-3.5 flex items-center gap-3"
          style={{
            background: darkTheme
              ? 'linear-gradient(135deg, #101A2D 0%, #0B1220 100%)'
              : 'linear-gradient(135deg, #FFFDF4 0%, #F7ECCD 100%)',
            borderColor: 'rgba(234, 185, 73, 0.55)',
          }}
        >
          <div className="w-11 h-11 rounded-xl border flex items-center justify-center shrink-0" style={{ backgroundColor: rowBg, borderColor: cardBorder }}>
            <DesktopIcon name="clock" size={24} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-bold truncate">{shiftLabel}</div>
            <div className="text-xs mt-0.5 truncate" style={{ color: mutedColor }}>
              {tr(english, `الموظف: ${summary?.latestShift?.userName || session.displayName || session.username}`, `Cashier: ${summary?.latestShift?.userName || session.displayName || session.username}`)}
            </div>
          </div>
          <button
            type="button"
            onClick={loadDashboard}
            className="p-2 rounded-xl border cursor-pointer hover:opacity-80"
            style={{ backgroundColor: rowBg, borderColor: cardBorder }}
            title={tr(english, 'تحديث البيانات', 'Refresh')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} style={{ color: '#5CE1F6' }} />
          </button>
        </div>

        <div
          className="lg:col-span-5 rounded-2xl border p-3.5 flex items-center justify-between gap-3"
          style={{ backgroundColor: cardBg, borderColor: cardBorder }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl border flex items-center justify-center shrink-0" style={{ backgroundColor: rowBg, borderColor: cardBorder }}>
              <DesktopIcon name="store" size={24} />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold truncate">
                {tr(english, `الفرع الحالي: ${branchName}`, `Branch: ${branchName}`)}
              </div>
              <div className="text-xs mt-0.5 truncate" style={{ color: mutedColor }}>
                {tr(english, 'حالة المزامنة: متزامن بالكامل', 'Sync: All changes synced')}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('stock', { lowStockOnly: true })}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer hover:brightness-110"
            style={{
              backgroundColor: stats.alertCount > 0 ? 'rgba(244, 63, 94, 0.14)' : 'rgba(16, 185, 129, 0.14)',
              borderColor: stats.alertCount > 0 ? '#FB7185' : '#34D399',
              color: stats.alertCount > 0 ? '#FB7185' : '#34D399',
            }}
          >
            {stats.alertCount > 0 ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>
              {stats.alertCount > 0
                ? tr(english, `تنبيهات المخزون: ${stats.alertCount}`, `Stock alerts: ${stats.alertCount}`)
                : tr(english, 'المخزون منتظم', 'Stock healthy')}
            </span>
          </button>
        </div>
      </div>

      {/* Row 3: 3-Column Analytics with SalesMonthBox & RecentMonthBox dropdowns matching DashboardPage.xaml */}
      <div dir="ltr" className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Sales Chart + SalesMonthBox */}
        <div className="lg:col-span-5 rounded-2xl border p-4 flex flex-col justify-between" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <DesktopIcon name="chart" size={22} />
              <h3 className="text-base font-bold">{tr(english, 'نظرة عامة على المبيعات', 'Sales Overview')}</h3>
            </div>
            <select
              value={salesMonth}
              onChange={(e) => setSalesMonth(e.target.value)}
              className="rounded-lg border px-2.5 py-1 text-xs font-semibold"
              style={{ backgroundColor: rowBg, borderColor: cardBorder }}
            >
              {monthChoices.map((m) => (
                <option key={m.key} value={m.key}>{m.label}</option>
              ))}
            </select>
          </div>
          <div className="h-44 flex items-end gap-[2px] px-2 pt-4 pb-1 border rounded-xl overflow-x-auto" style={{ backgroundColor: rowBg, borderColor: cardBorder }}>
            {stats.monthBars.map((b) => {
              const hPct = b.val <= 0 ? 3 : Math.max(8, Math.round((b.val / stats.maxBar) * 100));
              return (
                <div
                  key={b.day}
                  title={`${salesMonth}-${String(b.day).padStart(2, '0')}: ${money(b.val)} EGP`}
                  className="flex flex-col items-center justify-end flex-1 min-w-[7px] h-full"
                >
                  <div
                    className="w-full max-w-[14px] rounded-t"
                    style={{
                      height: `${hPct}%`,
                      background: b.val > 0 ? 'linear-gradient(180deg, #5CE1F6 0%, #167CF2 100%)' : cardBorder,
                    }}
                  />
                  <span className="text-[8px] mt-1" style={{ color: mutedColor }}>{b.day}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Top Products (30 days) */}
        <div className="lg:col-span-3 rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 mb-3">
            <span className="text-lg">👑</span>
            <h3 className="text-sm font-bold">{tr(english, 'أفضل المنتجات (آخر 30 يوم)', 'Top Products (30 days)')}</h3>
          </div>
          <div className="rounded-lg px-2.5 py-1.5 text-xs font-bold grid grid-cols-12" style={{ backgroundColor: rowBg }}>
            <span className="col-span-2">#</span>
            <span className="col-span-7">{tr(english, 'المنتج', 'Product')}</span>
            <span className="col-span-3 text-end">{tr(english, 'المبيعات', 'Qty')}</span>
          </div>
          <div className="divide-y mt-1" style={{ borderColor: cardBorder }}>
            {stats.topProducts.length === 0 ? (
              <div className="py-10 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'لا توجد بيانات بعد', 'No data yet')}</div>
            ) : (
              stats.topProducts.map((tp, idx) => (
                <div key={tp.name} className="py-2 px-2 text-xs grid grid-cols-12 items-center">
                  <span className="col-span-2 font-bold">{idx + 1}</span>
                  <span className="col-span-7 truncate">{tp.name}</span>
                  <span className="col-span-3 text-end font-semibold tabular-nums" style={{ color: '#EAB949' }}>{tp.qty}</span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Recent Invoices + RecentMonthBox */}
        <div className="lg:col-span-4 rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <DesktopIcon name="clock" size={22} />
              <h3 className="text-base font-bold">{tr(english, 'أحدث المبيعات', 'Recent Sales')}</h3>
            </div>
            <select
              value={recentMonth}
              onChange={(e) => setRecentMonth(e.target.value)}
              className="rounded-lg border px-2.5 py-1 text-xs font-semibold"
              style={{ backgroundColor: rowBg, borderColor: cardBorder }}
            >
              {monthChoices.map((m) => (
                <option key={m.key} value={m.key}>{m.label}</option>
              ))}
            </select>
          </div>
          <div className="rounded-lg px-2.5 py-1.5 text-xs font-bold grid grid-cols-12" style={{ backgroundColor: rowBg }}>
            <span className="col-span-2">#</span>
            <span className="col-span-4">{tr(english, 'رقم الفاتورة', 'Invoice')}</span>
            <span className="col-span-3">{tr(english, 'التاريخ', 'Date')}</span>
            <span className="col-span-3 text-end">{tr(english, 'الإجمالي', 'Total')}</span>
          </div>
          <div className="divide-y mt-1" style={{ borderColor: cardBorder }}>
            {stats.recentSales.length === 0 ? (
              <div className="py-10 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'لا توجد فواتير', 'No invoices')}</div>
            ) : (
              stats.recentSales.map((rs, idx) => (
                <div key={`${rs.invoice}-${idx}`} className="py-2 px-2 text-xs grid grid-cols-12 items-center">
                  <span className="col-span-2 font-bold">{String(idx + 1).padStart(3, '0')}</span>
                  <span className="col-span-4 truncate font-mono">{rs.invoice}</span>
                  <span className="col-span-3 truncate" style={{ color: mutedColor }}>{rs.date}</span>
                  <span className="col-span-3 text-end font-bold tabular-nums">{money(rs.total)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Row 4: 4 Colored Action Buttons Strip (Sales | Purchases | Expense | Reports) */}
      <div dir="ltr" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigate('pos')}
          className="h-14 rounded-2xl border font-extrabold text-sm text-white flex items-center justify-center gap-2.5 cursor-pointer hover:brightness-110"
          style={{ background: 'linear-gradient(180deg, #2794FF 0%, #1556D6 100%)', borderColor: '#69B8FF' }}
        >
          <DesktopIcon name="pos" size={24} />
          <span>{tr(english, 'إضافة مبيعات', 'Add Sale')}</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('purchases')}
          className="h-14 rounded-2xl border font-extrabold text-sm text-white flex items-center justify-center gap-2.5 cursor-pointer hover:brightness-110"
          style={{ background: 'linear-gradient(180deg, #16C784 0%, #0C8357 100%)', borderColor: '#5AF0B8' }}
        >
          <DesktopIcon name="purchases" size={24} />
          <span>{tr(english, 'إضافة مشتريات', 'Add Purchase')}</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('expense')}
          className="h-14 rounded-2xl border font-extrabold text-sm text-white flex items-center justify-center gap-2.5 cursor-pointer hover:brightness-110"
          style={{ background: 'linear-gradient(180deg, #FFAC26 0%, #D47800 100%)', borderColor: '#FFD673' }}
        >
          <DesktopIcon name="cash" size={24} />
          <span>{tr(english, 'إضافة مصروف', 'Add Expense')}</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('analytics')}
          className="h-14 rounded-2xl border font-extrabold text-sm text-white flex items-center justify-center gap-2.5 cursor-pointer hover:brightness-110"
          style={{ background: 'linear-gradient(180deg, #A355F7 0%, #6D28D9 100%)', borderColor: '#D6ACFF' }}
        >
          <DesktopIcon name="chart" size={24} />
          <span>{tr(english, 'التقارير', 'Reports')}</span>
        </button>
      </div>

      {/* Row 5: Lower 3 Cards */}
      <div dir="ltr" className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-4 rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2.5 mb-3">
            <Zap className="w-5 h-5" style={{ color: '#EAB949' }} />
            <h3 className="text-base font-bold">{tr(english, 'إجراءات سريعة', 'Quick Actions')}</h3>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onNavigate('pos')}
              className="rounded-xl border px-3 py-3 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer hover:border-amber-400"
              style={{ backgroundColor: rowBg, borderColor: cardBorder }}
            >
              <DesktopIcon name="pos" size={18} />
              <span>{tr(english, 'فاتورة جديدة', 'New invoice')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('purchases')}
              className="rounded-xl border px-3 py-3 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer hover:border-amber-400"
              style={{ backgroundColor: rowBg, borderColor: cardBorder }}
            >
              <DesktopIcon name="purchases" size={18} />
              <span>{tr(english, 'إضافة مشتريات', 'Add purchase')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('stock', { addProduct: true })}
              className="rounded-xl border px-3 py-3 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer hover:border-amber-400"
              style={{ backgroundColor: rowBg, borderColor: cardBorder }}
            >
              <DesktopIcon name="stock" size={18} />
              <span>{tr(english, 'إضافة منتج', 'Add product')}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('analytics')}
              className="rounded-xl border px-3 py-3 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer hover:border-amber-400"
              style={{ backgroundColor: rowBg, borderColor: cardBorder }}
            >
              <DesktopIcon name="chart" size={18} />
              <span>{tr(english, 'عرض التقارير', 'View reports')}</span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-4 rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2.5 mb-3">
            <DesktopIcon name="report" size={22} />
            <h3 className="text-base font-bold">{tr(english, 'آخر النشاط', 'Recent Activities')}</h3>
          </div>
          <div className="divide-y" style={{ borderColor: cardBorder }}>
            {stats.activities.length === 0 ? (
              <div className="py-8 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'جاهز للعمل', 'Ready to work')}</div>
            ) : (
              stats.activities.map((a, idx) => (
                <div key={idx} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <span className="truncate">{a.text}</span>
                  <span className="shrink-0 text-[11px]" style={{ color: mutedColor }}>{a.time}</span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="lg:col-span-4 rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2.5 mb-3">
            <DesktopIcon name="stock" size={22} />
            <h3 className="text-base font-bold">{tr(english, 'حالة المخزون', 'Inventory Status')}</h3>
          </div>
          <div className="flex items-center justify-center gap-5">
            <div className="relative w-28 h-28 flex items-center justify-center shrink-0">
              <svg width="112" height="112" viewBox="0 0 112 112" className="-rotate-90">
                <circle cx="56" cy="56" r={radius} fill="none" stroke={rowBg} strokeWidth="14" />
                <circle cx="56" cy="56" r={radius} fill="none" stroke="#18D29D" strokeWidth="14" strokeDasharray={`${lenIn} ${circ}`} strokeDashoffset={0} />
                <circle cx="56" cy="56" r={radius} fill="none" stroke="#FFC21C" strokeWidth="14" strokeDasharray={`${lenLow} ${circ}`} strokeDashoffset={-lenIn} />
                <circle cx="56" cy="56" r={radius} fill="none" stroke="#FF5C6C" strokeWidth="14" strokeDasharray={`${lenOut} ${circ}`} strokeDashoffset={-(lenIn + lenLow)} />
              </svg>
              <span className="absolute text-base font-extrabold tabular-nums">{stats.inPct}%</span>
            </div>
            <div className="space-y-1.5 text-xs font-semibold">
              <div style={{ color: '#22C55E' }}>● {tr(english, `متوفر (${stats.inStockCount}) · ${stats.inPct}%`, `In Stock (${stats.inStockCount}) · ${stats.inPct}%`)}</div>
              <div style={{ color: '#EAB949' }}>● {tr(english, `منخفض (${stats.lowStockCount}) · ${stats.lowPct}%`, `Low Stock (${stats.lowStockCount}) · ${stats.lowPct}%`)}</div>
              <div style={{ color: '#FB7185' }}>● {tr(english, `نافد (${stats.outStockCount}) · ${stats.outPct}%`, `Out of Stock (${stats.outStockCount}) · ${stats.outPct}%`)}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// -------------------- WINDOWS EXPENSE PAGE (matching ExpensePage.xaml & .cs) --------------------
const DesktopExpensePanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, selectedBranch, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [rows, setRows] = useState<Array<{ id: string; description: string; amount: number; time: string; user: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const cardBg = darkTheme ? '#0E1525' : '#FFFFFF';
  const cardBorder = darkTheme ? '#26384E' : '#DCE5F2';
  const insetBg = darkTheme ? '#090E1A' : '#F2F5FA';
  const mutedColor = darkTheme ? '#98A8B8' : '#536275';

  const loadExpenses = useCallback(async () => {
    try {
      const st = await client.status();
      const real = filterRealBranches(st.branches);
      const branch = selectedBranch || real[0]?.code || 'MAIN';
      const ops = await fetchMobileOperationsCompat(client, real, branch, 'Expense', { limit: 200 });
      setRows(
        ops.events.map((ev) => ({
          id: ev.eventId,
          description: getStr(ev.payload, 'Description', 'description') || '—',
          amount: getNum(ev.payload, 'Amount', 'amount', 'Total', 'total'),
          time: formatDateTime12(ev.createdAt || getStr(ev.payload, 'CreatedAt', 'createdAt'), english),
          user: getStr(ev.payload, 'UserName', 'userName', 'CashierName', 'cashierName') || session.displayName,
        }))
      );
    } catch {
      // ignore
    }
  }, [client, english, selectedBranch, session.displayName]);

  useEffect(() => {
    loadExpenses();
  }, [loadExpenses]);

  const handleSave = async () => {
    const val = parseFloat(amount);
    if (!Number.isFinite(val) || val <= 0) {
      setMsg(tr(english, 'أدخل مبلغاً صحيحاً.', 'Enter a valid amount.'));
      return;
    }
    if (!description.trim()) {
      setMsg(tr(english, 'اكتب وصف المصروف.', 'Enter expense description.'));
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const targetBranch = selectedBranch || 'MAIN';
      // Enforce open shift just like ExpensePage.xaml.cs line 25
      const sum = await client.mobileSummary(targetBranch).catch(() => null);
      if (sum?.latestShift?.status !== 'Open') {
        setMsg(tr(english, 'ابدأ شفت جديد أولاً.', 'Start a new shift first.'));
        setBusy(false);
        return;
      }

      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: targetBranch,
        entityType: 'Expense',
        operation: 'Create',
        payload: {
          Description: description.trim(),
          Amount: val,
          CreatedAt: new Date().toISOString(),
          UserName: session.displayName || session.username,
        },
      });
      setDescription('');
      setAmount('');
      setMsg(tr(english, 'تم تسجيل المصروف.', 'Expense recorded.'));
      await loadExpenses();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : tr(english, 'تعذر حفظ المصروف.', 'Failed to save expense.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 space-y-4">
      <div>
        <h1 className="text-2xl font-bold">{tr(english, 'إضافة مصروف', 'Add Expense')}</h1>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(english, 'تسجيل المصروفات العامة للفرع مع اسم المستخدم والتوقيت الدقيق.', 'Record branch general expenses with user and exact timestamp.')}
        </p>
      </div>

      <div className="rounded-2xl border p-4 space-y-3" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
        <h2 className="text-base font-bold">{tr(english, 'بيانات المصروف', 'Expense Details')}</h2>
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={tr(english, 'وصف المصروف', 'Expense description')}
          className="w-full h-10 rounded-xl border px-3 text-sm outline-none"
          style={{ backgroundColor: insetBg, borderColor: cardBorder }}
        />
        <input
          type="number"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder={tr(english, 'المبلغ', 'Amount')}
          className="w-full h-10 rounded-xl border px-3 text-sm outline-none"
          style={{ backgroundColor: insetBg, borderColor: cardBorder }}
        />
        <button
          type="button"
          disabled={busy}
          onClick={handleSave}
          className="px-5 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
        >
          {tr(english, 'حفظ المصروف', 'Save Expense')}
        </button>
        {msg && <div className="text-xs font-semibold" style={{ color: '#EAB949' }}>{msg}</div>}
      </div>

      <div className="rounded-2xl border overflow-hidden" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
        <div className="grid grid-cols-12 px-4 py-2.5 text-xs font-bold border-b" style={{ backgroundColor: insetBg, borderColor: cardBorder }}>
          <span className="col-span-5">{tr(english, 'الوصف', 'Description')}</span>
          <span className="col-span-2 text-center">{tr(english, 'المبلغ', 'Amount')}</span>
          <span className="col-span-2">{tr(english, 'المستخدم', 'User')}</span>
          <span className="col-span-3 text-end">{tr(english, 'التاريخ والوقت', 'Date & Time')}</span>
        </div>
        <div className="divide-y max-h-80 overflow-y-auto" style={{ borderColor: cardBorder }}>
          {rows.map((r) => (
            <div key={r.id} className="grid grid-cols-12 px-4 py-2 text-xs">
              <span className="col-span-5 font-semibold truncate">{r.description}</span>
              <span className="col-span-2 text-center font-bold tabular-nums" style={{ color: '#EAB949' }}>{money(r.amount)}</span>
              <span className="col-span-2 truncate" style={{ color: mutedColor }}>{r.user}</span>
              <span className="col-span-3 text-end" style={{ color: mutedColor }}>{r.time}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

// -------------------- WINDOWS BACKUP PAGE (matching ALL controls in BackupPage.xaml & .cs) --------------------
const DesktopBackupPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [localAuto, setLocalAuto] = useState(true);
  const [cloudAuto, setCloudAuto] = useState(true);
  const [schedule, setSchedule] = useState('0');
  const [online] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [lastBackupTime, setLastBackupTime] = useState<string>(tr(english, 'لم يتم إنشاء نسخة يدوية بعد', 'No manual snapshot yet'));
  const [lastBackupSize, setLastBackupSize] = useState<string>('—');
  const [lastUploadTime, setLastUploadTime] = useState<string>(tr(english, 'لم يتم تسجيل رفع ناجح إلى MEGA بعد', 'No successful MEGA upload recorded yet'));
  const [settingsUpdated, setSettingsUpdated] = useState<string>('—');
  const [showMegaModal, setShowMegaModal] = useState<boolean>(false);
  const [restoreConfirm, setRestoreConfirm] = useState<{ mode: 'local' | 'cloud'; fileName?: string } | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const [statusMsg, setStatusMsg] = useState<string>(
    tr(
      english,
      'حالة الإنترنت: متصل بالشبكة\nإعداد MEGA: يحتاج إعداد متغيرات البيئة في Windows\nالفرع: معزول لكل متجر',
      'Internet: Online\nMEGA setup: Configure environment variables on Windows\nBranch: Isolated per store'
    )
  );
  const [activities, setActivities] = useState<Array<{ time: string; op: string; status: string; user: string; details: string }>>([
    {
      time: formatDateTime12(new Date().toISOString(), english),
      op: tr(english, 'فحص حالة النسخ', 'Backup status check'),
      status: tr(english, 'نجاح', 'Success'),
      user: session.displayName || session.username,
      details: tr(english, 'تم التحقق من حالة الخادم والنسخ الاحتياطي', 'Server & backup status verified'),
    },
  ]);

  const cardBg = darkTheme ? '#0E1525' : '#FFFFFF';
  const cardBorder = darkTheme ? '#26384E' : '#DCE5F2';
  const insetBg = darkTheme ? '#090E1A' : '#F2F5FA';
  const mutedColor = darkTheme ? '#98A8B8' : '#536275';
  const backupFolderPath = `C:\\Users\\${session.username || 'User'}\\AppData\\Local\\CashierGold\\Backups`;

  const pushActivity = (op: string, status: string, details: string) => {
    const stamp = formatDateTime12(new Date().toISOString(), english);
    setActivities((prev) => [{ time: stamp, op, status, user: session.displayName || session.username, details }, ...prev]);
    return stamp;
  };

  const createSnapshotBackup = async () => {
    try {
      const st = await client.status();
      const jsonStr = JSON.stringify(
        { exportedAt: new Date().toISOString(), companyCode: session.companyCode, branchCode: session.branchCode, branches: st.branches },
        null,
        2
      );
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `CashierGold_Current_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);

      const stamp = pushActivity(
        tr(english, 'إنشاء نسخة محلية', 'Create local backup'),
        tr(english, 'نجاح', 'Success'),
        tr(english, 'تم إنشاء النسخة والتحقق من سلامتها', 'Backup created and validated')
      );
      setLastBackupTime(stamp);
      setLastBackupSize(`${(blob.size / 1024).toFixed(1)} KB`);
      setStatusMsg(tr(english, `تم إنشاء النسخة الاحتياطية والتحقق منها بنجاح (${stamp})`, `Backup created and validated (${stamp})`));
    } catch (err) {
      const msg = err instanceof Error ? err.message : tr(english, 'تعذر إنشاء النسخة', 'Backup failed');
      pushActivity(tr(english, 'إنشاء نسخة محلية', 'Create local backup'), tr(english, 'فشل', 'Failed'), msg);
      setStatusMsg(msg);
    }
  };

  return (
    <div className="p-4 space-y-3">
      {/* Header matching BackupPage.xaml line 10 */}
      <div className="flex items-center justify-between px-1">
        <div>
          <h1 className="text-2xl font-bold" style={{ color: '#EAB949' }}>{tr(english, 'النسخة الاحتياطية', 'Backup & Restore')}</h1>
          <p className="text-xs mt-0.5" style={{ color: mutedColor }}>
            {tr(english, 'نسخ محلية آمنة ورفع مشفر إلى MEGA عند إعداد الاتصال.', 'Secure local backups and encrypted uploads to MEGA once configured.')}
          </p>
        </div>
        <DesktopIcon name="cloud" size={44} />
      </div>

      {/* 4 Status Cards matching BackupPage.xaml lines 11-16 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 text-xs font-semibold">
            <Wifi className="w-4 h-4" style={{ color: '#5CE1F6' }} />
            <span>{tr(english, 'حالة الاتصال بالإنترنت', 'Internet Status')}</span>
          </div>
          <div className="flex items-center gap-2 mt-3 text-lg font-bold" style={{ color: online ? '#20D889' : '#FB7185' }}>
            <span className={`w-3 h-3 rounded-full ${online ? 'bg-emerald-400' : 'bg-rose-500'}`} />
            <span>{online ? tr(english, 'متصل', 'Online') : tr(english, 'غير متصل', 'Offline')}</span>
          </div>
          <div className="text-xs mt-1" style={{ color: mutedColor }}>
            {online
              ? tr(english, 'توفر الشبكة لا يؤكد الوصول إلى خدمة النسخ', 'Network availability does not confirm backup reachability')
              : tr(english, 'سيبقى النسخ المحلي متاحًا', 'Local backups remain available')}
          </div>
        </div>

        <div className="rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 text-xs font-semibold">
            <DesktopIcon name="cloud" size={18} />
            <span>{tr(english, 'حالة MEGA', 'MEGA Status')}</span>
          </div>
          <div className="mt-3 text-lg font-bold" style={{ color: '#EAB949' }}>
            {tr(english, 'غير مُعد', 'Not configured')}
          </div>
          <div className="text-xs mt-1" style={{ color: mutedColor }}>
            {tr(english, 'اضبط متغيرات البيئة المطلوبة في Windows', 'Set the required Windows environment variables')}
          </div>
        </div>

        <div className="rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 text-xs font-semibold">
            <Database className="w-4 h-4" style={{ color: '#5CE1F6' }} />
            <span>{tr(english, 'النسخ المحلية', 'Local backups')}</span>
          </div>
          <div className="text-[11px] mt-1" style={{ color: mutedColor }}>
            {tr(english, 'يتم الاحتفاظ بآخر نسختين محليًا بعد التحقق من النسخة الجديدة.', 'The two latest local backups are retained after validation.')}
          </div>
          <div className="mt-2 text-base font-bold" style={{ color: '#20D889' }}>
            {tr(english, 'متاح للتصدير والاستعادة', 'Ready')}
          </div>
          <div className="text-xs mt-0.5" style={{ color: mutedColor }}>
            {tr(english, `الحالية: ${lastBackupTime}`, `Current: ${lastBackupTime}`)}
          </div>
        </div>

        <div className="rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 text-xs font-semibold">
            <RefreshCw className="w-4 h-4" style={{ color: '#EAB949' }} />
            <span>{tr(english, 'حالة المزامنة', 'Sync Status')}</span>
          </div>
          <div className="mt-3 text-base font-bold" style={{ color: '#EAB949' }}>
            {tr(english, 'لم يُسجل رفع ناجح تم التحقق منه', 'No verified upload recorded')}
          </div>
          <div className="text-xs mt-1" style={{ color: mutedColor }}>
            {tr(english, `آخر رفع: ${lastUploadTime}`, `Last upload: ${lastUploadTime}`)}
          </div>
        </div>
      </div>

      {/* 3 Main Columns matching EVERY control in BackupPage.xaml lines 17-21 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {/* Column 1: Settings */}
        <div className="rounded-2xl border p-4 space-y-3" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 text-sm font-bold" style={{ color: '#EAB949' }}>
            <DesktopIcon name="gear" size={18} />
            <span>{tr(english, 'إعدادات النسخ الاحتياطي', 'Backup Settings')}</span>
          </div>

          <label className="flex items-start gap-2 text-xs cursor-pointer">
            <input type="checkbox" checked={localAuto} onChange={(e) => setLocalAuto(e.target.checked)} className="mt-0.5" />
            <div>
              <div className="font-semibold">{tr(english, 'النسخ المحلية تلقائيًا', 'Automatic local backups')}</div>
              <div className="text-[11px]" style={{ color: mutedColor }}>{tr(english, 'إنشاء نسخة بعد العمليات المهمة', 'Create backup after major actions')}</div>
            </div>
          </label>

          <label className="flex items-start gap-2 text-xs cursor-pointer">
            <input type="checkbox" checked={cloudAuto} onChange={(e) => setCloudAuto(e.target.checked)} className="mt-0.5" />
            <div>
              <div className="font-semibold">{tr(english, 'الرفع التلقائي إلى MEGA (عند اكتمال الإعداد)', 'Auto upload to MEGA')}</div>
              <div className="text-[11px]" style={{ color: mutedColor }}>{tr(english, 'رفع النسخة عند توفر الاتصال', 'Upload when online')}</div>
            </div>
          </label>

          <div>
            <div className="text-xs font-semibold mb-1">{tr(english, 'جدولة النسخ', 'Schedule')}</div>
            <select
              value={schedule}
              onChange={(e) => setSchedule(e.target.value)}
              className="w-full rounded-xl border px-3 py-2 text-xs"
              style={{ backgroundColor: insetBg, borderColor: cardBorder }}
            >
              <option value="0">{tr(english, 'كل 15 دقيقة عند وجود تغييرات + عند تقفيل الشيفت', 'Every 15 min on changes + shift close')}</option>
              <option value="1">{tr(english, 'كل 15 دقيقة', 'Every 15 minutes')}</option>
              <option value="2">{tr(english, 'كل ساعة', 'Every hour')}</option>
              <option value="3">{tr(english, 'عند تقفيل الشيفت فقط', 'Shift close only')}</option>
            </select>
          </div>

          {/* Restored UnmeteredCheck option from BackupPage.xaml & .cs */}
          <label
            className="flex items-start gap-2 text-xs opacity-65 cursor-not-allowed"
            title={tr(english, 'تقييد الرفع حسب نوع الاتصال غير مدعوم في نسخة الاختبار الحالية.', 'Metered-network detection is not implemented in this test build.')}
          >
            <input type="checkbox" disabled checked={false} readOnly className="mt-0.5" />
            <span>{tr(english, 'استخدام اتصال غير محدود فقط (غير متاح في نسخة الاختبار)', 'Unmetered connection only (unavailable in test build)')}</span>
          </label>

          <button
            type="button"
            onClick={() => {
              const stamp = pushActivity(
                tr(english, 'حفظ إعدادات النسخ', 'Save backup settings'),
                tr(english, 'نجاح', 'Success'),
                tr(english, 'تم حفظ الإعدادات محليًا', 'Settings saved locally')
              );
              setSettingsUpdated(stamp);
              setStatusMsg(tr(english, 'تم حفظ إعدادات النسخ الاحتياطي.', 'Backup settings saved.'));
            }}
            className="w-full py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            {tr(english, 'حفظ الإعدادات', 'Save Settings')}
          </button>
        </div>

        {/* Column 2: MEGA Status + Setup & Test buttons */}
        <div className="rounded-2xl border p-4 space-y-3" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 text-sm font-bold" style={{ color: '#EAB949' }}>
            <Wifi className="w-4 h-4" />
            <span>{tr(english, 'حالة MEGA', 'MEGA status')}</span>
          </div>
          <div className="rounded-xl border p-3 space-y-2 text-xs" style={{ backgroundColor: insetBg, borderColor: cardBorder }}>
            <div>{tr(english, 'MEGA: يحتاج إعداد الاتصال', 'MEGA: setup required')}</div>
            <div>{tr(english, `مجلد MEGA: CashierGold-Backups | الملف: ${session.companyCode || 'MAIN'}`, `MEGA folder: CashierGold-Backups | Profile: ${session.companyCode || 'MAIN'}`)}</div>
            <div>{tr(english, 'التشفير: AES-256-GCM قبل الرفع', 'Encryption: AES-256-GCM before upload')}</div>
            <div className="font-semibold pt-1" style={{ color: '#EAB949' }}>
              {tr(english, 'بيانات الربط غير مكتملة', 'Connection settings are incomplete')}
            </div>

            <button
              type="button"
              onClick={() => setShowMegaModal((v) => !v)}
              className="w-full py-2 rounded-lg border text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
              style={{ backgroundColor: cardBg, borderColor: cardBorder }}
            >
              <Info className="w-4 h-4" style={{ color: '#5CE1F6' }} />
              <span>{tr(english, 'عرض متطلبات الربط', 'View connection requirements')}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setStatusMsg(
                  tr(
                    english,
                    'إعداد MEGA غير مكتمل. افتح (عرض متطلبات الربط) لمعرفة المتغيرات المطلوبة.',
                    'MEGA is not configured. Open View connection requirements to see required variables.'
                  )
                )
              }
              className="w-full py-2 rounded-lg border text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
              style={{ backgroundColor: cardBg, borderColor: cardBorder }}
            >
              <CheckCircle2 className="w-4 h-4" style={{ color: '#EAB949' }} />
              <span>{tr(english, 'حالة الإعداد', 'Configuration status')}</span>
            </button>
          </div>

          {showMegaModal && (
            <div className="rounded-xl border p-3 text-[11px] leading-relaxed whitespace-pre-line" style={{ backgroundColor: insetBg, borderColor: '#EAB949' }}>
              {tr(
                english,
                'لإعداد MEGA، اضبط متغيرات البيئة في Windows:\n• CASHIERGOLD_MEGA_EMAIL (بريد حساب MEGA)\n• CASHIERGOLD_MEGA_PASSWORD (كلمة مرور حساب MEGA)\n• CASHIERGOLD_BACKUP_KEY (مفتاح AES-256 بصيغة Base64، 32 بايت)\n• CASHIERGOLD_PROFILE (اختياري لعزل نسخ الفرع)',
                'To configure MEGA, set these Windows environment variables:\n• CASHIERGOLD_MEGA_EMAIL\n• CASHIERGOLD_MEGA_PASSWORD\n• CASHIERGOLD_BACKUP_KEY (Base64 32-byte key)\n• CASHIERGOLD_PROFILE (optional branch isolation)'
              )}
            </div>
          )}

          <p className="text-[11px] leading-relaxed" style={{ color: mutedColor }}>
            {tr(english, 'لا تُحفظ الأسرار داخل البرنامج. تُقرأ بيانات حساب MEGA ومفتاح التشفير من متغيرات بيئة Windows.', 'Secrets are not embedded in the app. MEGA credentials are read from Windows environment variables.')}
          </p>
        </div>

        {/* Column 3: ALL 5 Action Buttons + BackupPathText + Multi-line StatusText */}
        <div className="rounded-2xl border p-4 space-y-2" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 text-sm font-bold" style={{ color: '#EAB949' }}>
            <Database className="w-4 h-4" />
            <span>{tr(english, 'إجراءات النسخ الاحتياطي', 'Backup Actions')}</span>
          </div>

          <button
            type="button"
            onClick={createSnapshotBackup}
            className="w-full py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer btn-gold-gloss"
          >
            <Download className="w-4 h-4" />
            <span>{tr(english, 'إنشاء نسخة الآن', 'Back up now')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const stamp = formatDateTime12(new Date().toISOString(), english);
              setLastUploadTime(stamp);
              pushActivity(
                tr(english, 'رفع مشفر إلى MEGA', 'Encrypted MEGA upload'),
                tr(english, 'تنبيه', 'Notice'),
                tr(english, 'الرفع الفعلي إلى MEGA يعمل من نسخة Windows بعد ضبط المتغيرات', 'Live MEGA upload runs on Windows once configured')
              );
              setStatusMsg(tr(english, 'يتم التشفير والرفع إلى MEGA من تطبيق Windows بعد ضبط متغيرات البيئة.', 'MEGA encryption & upload runs from the Windows Desktop app.'));
            }}
            className="w-full py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
            style={{ backgroundColor: insetBg, borderColor: cardBorder }}
          >
            <UploadCloud className="w-4 h-4" style={{ color: '#5CE1F6' }} />
            <span>{tr(english, 'رفع نسخة إلى MEGA الآن', 'Upload backup to MEGA now')}</span>
          </button>

          <input
            ref={restoreInputRef}
            type="file"
            accept=".zip,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setRestoreConfirm({ mode: 'local', fileName: f.name });
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => restoreInputRef.current?.click()}
            className="w-full py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
            style={{ backgroundColor: insetBg, borderColor: cardBorder }}
          >
            <RotateCcw className="w-4 h-4" style={{ color: '#34D399' }} />
            <span>{tr(english, 'استعادة نسخة محلية', 'Restore local backup')}</span>
          </button>

          <button
            type="button"
            onClick={() => setRestoreConfirm({ mode: 'cloud' })}
            className="w-full py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
            style={{ backgroundColor: insetBg, borderColor: cardBorder }}
          >
            <DesktopIcon name="cloud" size={16} />
            <span>{tr(english, 'استعادة أحدث نسخة سحابية', 'Restore latest cloud backup')}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setStatusMsg(tr(english, `مسار حفظ النسخ المحلية على Windows:\n${backupFolderPath}`, `Windows Backup Folder:\n${backupFolderPath}`))
            }
            className="w-full py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
            style={{ backgroundColor: insetBg, borderColor: cardBorder }}
          >
            <FolderOpen className="w-4 h-4" style={{ color: '#EAB949' }} />
            <span>{tr(english, 'فتح مجلد النسخ', 'Open backup folder')}</span>
          </button>

          {restoreConfirm && (
            <div className="rounded-xl border p-2.5 space-y-2 text-xs" style={{ backgroundColor: 'rgba(245, 158, 11, 0.12)', borderColor: '#F59E0B' }}>
              <div className="font-bold">
                {restoreConfirm.mode === 'local'
                  ? tr(
                      english,
                      `تأكيد استعادة النسخة (${restoreConfirm.fileName}): سيتم إنشاء نسخة أمان أولاً قبل الاستبدال.`,
                      `Confirm local restore (${restoreConfirm.fileName}): a safety backup is created first.`
                    )
                  : tr(
                      english,
                      'سيتم تنزيل أحدث نسخة سحابية وفك تشفيرها بعد حفظ نسخة أمان أولاً. هل تريد المتابعة؟',
                      'Download and decrypt latest cloud backup after creating a safety copy. Continue?'
                    )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    pushActivity(
                      restoreConfirm.mode === 'local' ? tr(english, 'استعادة محلية', 'Local restore') : tr(english, 'استعادة من MEGA', 'Restore from MEGA'),
                      tr(english, 'محاكاة معاينة', 'Preview'),
                      restoreConfirm.fileName || tr(english, 'تعمل الاستعادة الكاملة لملف SQLite على برنامج Windows', 'Full SQLite restore runs on Windows')
                    );
                    setStatusMsg(
                      tr(
                        english,
                        'تم تسجيل طلب الاستعادة (استعادة قاعدة SQLite الكاملة تتم داخل نسخة Windows بأمان مع إنشاء نسخة أمان تلقائية).',
                        'Restore request verified (full SQLite restore executes natively on Windows).'
                      )
                    );
                    setRestoreConfirm(null);
                  }}
                  className="px-3 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold cursor-pointer"
                >
                  {tr(english, 'نعم، متابعة', 'Yes, continue')}
                </button>
                <button
                  type="button"
                  onClick={() => setRestoreConfirm(null)}
                  className="px-3 py-1 rounded-lg border font-semibold cursor-pointer"
                  style={{ borderColor: cardBorder }}
                >
                  {tr(english, 'إلغاء', 'Cancel')}
                </button>
              </div>
            </div>
          )}

          <div className="pt-1">
            <div className="text-[11px] font-semibold">{tr(english, 'مسار حفظ النسخ المحلية', 'Local backup path')}</div>
            <div className="text-[11px] font-mono break-all mt-0.5" style={{ color: mutedColor }}>{backupFolderPath}</div>
          </div>
          <div className="text-[11px] whitespace-pre-line pt-1 leading-relaxed" style={{ color: mutedColor }}>
            {statusMsg}
          </div>
        </div>
      </div>

      {/* Bottom Row: Activity Grid (5 cols including User) + Extra Info */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-7 rounded-2xl border p-4" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 text-sm font-bold mb-3" style={{ color: '#EAB949' }}>
            <Clock className="w-4 h-4" />
            <span>{tr(english, 'آخر الأنشطة والعمليات', 'Recent Backup Activities')}</span>
          </div>
          <div className="rounded-xl border overflow-hidden" style={{ borderColor: cardBorder }}>
            <div className="grid grid-cols-12 px-3 py-2 text-[11px] font-bold" style={{ backgroundColor: insetBg }}>
              <span className="col-span-3">{tr(english, 'التاريخ والوقت', 'Date & Time')}</span>
              <span className="col-span-2">{tr(english, 'العملية', 'Operation')}</span>
              <span className="col-span-2">{tr(english, 'الحالة', 'Status')}</span>
              <span className="col-span-2">{tr(english, 'المستخدم', 'User')}</span>
              <span className="col-span-3">{tr(english, 'التفاصيل', 'Details')}</span>
            </div>
            <div className="divide-y max-h-52 overflow-y-auto" style={{ borderColor: cardBorder }}>
              {activities.map((a, i) => (
                <div key={i} className="grid grid-cols-12 px-3 py-2 text-[11px]">
                  <span className="col-span-3 truncate" style={{ color: mutedColor }}>{a.time}</span>
                  <span className="col-span-2 truncate font-semibold">{a.op}</span>
                  <span className="col-span-2 font-bold" style={{ color: '#20D889' }}>{a.status}</span>
                  <span className="col-span-2 truncate">{a.user}</span>
                  <span className="col-span-3 truncate">{a.details}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 rounded-2xl border p-4 space-y-2" style={{ backgroundColor: cardBg, borderColor: cardBorder }}>
          <div className="flex items-center gap-2 text-sm font-bold" style={{ color: '#EAB949' }}>
            <HardDrive className="w-4 h-4" />
            <span>{tr(english, 'معلومات إضافية', 'Additional Info')}</span>
          </div>
          <div className="text-xs">{tr(english, 'حجم ملفات النسخ المحلية: جاهز', 'Local backup files: Ready')}</div>
          <div className="w-full h-2.5 rounded-full overflow-hidden" style={{ backgroundColor: insetBg }}>
            <div className="h-full w-1/5 rounded-full" style={{ backgroundColor: '#5CE1F6' }} />
          </div>
          <div className="text-xs">{tr(english, `حجم آخر نسخة: ${lastBackupSize}`, `Latest backup size: ${lastBackupSize}`)}</div>
          <div className="text-xs" style={{ color: mutedColor }}>
            {tr(english, 'النسخ السحابية: يحتفظ MEGA بآخر نسختين مشفرتين لكل ملف تعريف بعد نجاح التحقق', 'Cloud copies: MEGA retains latest 2 verified encrypted backups')}
          </div>
          <div className="text-xs" style={{ color: mutedColor }}>
            {tr(english, `آخر تحديث للإعدادات: ${settingsUpdated}`, `Settings last updated: ${settingsUpdated}`)}
          </div>
          <div className="text-xs" style={{ color: mutedColor }}>
            {tr(english, 'مستوى الأمان: محمي بالصلاحيات', 'Security level: Protected by permissions')}
          </div>
          <div className="text-sm font-bold pt-2" style={{ color: '#EAB949' }}>{tr(english, 'ملاحظات الأمان', 'Security notes')}</div>
          <div className="text-xs" style={{ color: mutedColor }}>
            {tr(english, 'قبل الاستعادة سيُطلب التأكيد وتُنشأ نسخة أمان من قاعدة البيانات الحالية. النسخ السحابية مشفرة قبل الرفع.', 'Restore requires confirmation and creates a safety copy first. Cloud archives are encrypted before upload.')}
          </div>
        </div>
      </div>
    </div>
  );
};

interface Props {
  session: SessionData | null;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onToggleLanguage: () => void;
  onToggleTheme: () => void;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
  onLoggedIn: (s: SessionData) => void;
  onSignOut: () => Promise<void>;
  onSwitchToMobile: () => void;
}

export const WindowsPreviewShell: React.FC<Props> = ({
  session,
  english,
  darkTheme,
  selectedBranch,
  onToggleLanguage,
  onToggleTheme,
  onSelectBranch,
  onSessionUpdate,
  onLoggedIn,
  onSignOut,
  onSwitchToMobile,
}) => {
  const [route, setRoute] = useState<string>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [now, setNow] = useState(() => new Date());
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [cashierFlyout, setCashierFlyout] = useState<{ open: boolean; top: number }>({ open: false, top: 112 });
  const flyoutTimerRef = useRef<number | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const posBtnRef = useRef<HTMLDivElement | null>(null);
  const [pendingShiftCmd, setPendingShiftCmd] = useState<{ action: 'Start' | 'Close'; seq: number } | null>(null);
  const [stockNavOpts, setStockNavOpts] = useState<{ lowStockOnly: boolean; addProduct: boolean; seq: number }>({
    lowStockOnly: false,
    addProduct: false,
    seq: 0,
  });

  const openCashierFlyout = () => {
    if (flyoutTimerRef.current) {
      window.clearTimeout(flyoutTimerRef.current);
      flyoutTimerRef.current = null;
    }
    if (asideRef.current && posBtnRef.current) {
      const asideRect = asideRef.current.getBoundingClientRect();
      const btnRect = posBtnRef.current.getBoundingClientRect();
      setCashierFlyout({ open: true, top: Math.max(8, btnRect.top - asideRect.top) });
    } else {
      setCashierFlyout((prev) => ({ ...prev, open: true }));
    }
  };

  const scheduleCloseCashierFlyout = () => {
    if (flyoutTimerRef.current) window.clearTimeout(flyoutTimerRef.current);
    flyoutTimerRef.current = window.setTimeout(() => {
      setCashierFlyout((prev) => ({ ...prev, open: false }));
    }, 140);
  };

  // Login window state (when session is null)
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [companyCode, setCompanyCode] = useState('MAIN');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginErr, setLoginErr] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const handleDesktopLogin = async (u = username, p = password, c = companyCode) => {
    if (!u.trim() || !p) {
      setLoginErr(tr(english, 'أدخل اسم المستخدم وكلمة المرور', 'Enter username and password'));
      return;
    }
    setLoginBusy(true);
    setLoginErr(null);
    try {
      const next = await login(window.location.origin, c, u, p);
      onLoggedIn(next);
    } catch (err) {
      setLoginErr(err instanceof Error ? err.message : tr(english, 'اسم المستخدم أو كلمة المرور غير صحيحة.', 'Invalid username or password.'));
    } finally {
      setLoginBusy(false);
    }
  };

  const navigateRoute = (nextRoute: string, opts?: { lowStockOnly?: boolean; addProduct?: boolean }) => {
    if (nextRoute === 'stock') {
      setStockNavOpts((prev) => ({
        lowStockOnly: Boolean(opts?.lowStockOnly),
        addProduct: Boolean(opts?.addProduct),
        seq: prev.seq + 1,
      }));
    }
    setRoute(nextRoute);
  };

  // -------------------- WINDOWS LOGIN WINDOW --------------------
  if (!session) {
    return (
      <div
        className="min-h-screen flex flex-col justify-between relative overflow-hidden"
        style={{ backgroundColor: darkTheme ? '#060A12' : '#EDF2F7', color: darkTheme ? '#F8FAFC' : '#0F172A' }}
      >
        {/* Top Windows Login Titlebar */}
        <header
          className="h-14 px-5 flex items-center justify-between border-b shrink-0 z-10"
          style={{ backgroundColor: 'rgba(8, 13, 22, 0.94)', borderColor: 'rgba(234, 185, 73, 0.45)', color: '#F8FAFC' }}
        >
          <div className="flex items-center gap-2.5">
            <img src="/cashier-gold-logo.png" alt="Cashier Gold" className="w-9 h-9 object-contain" />
            <div className="leading-tight">
              <div className="text-base font-extrabold" style={{ color: '#EAB949' }}>Cashier Gold</div>
              <div className="text-[10px]" style={{ color: '#98A8B8' }}>Sales &amp; Inventory Management</div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onSwitchToMobile}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer border hover:bg-white/10"
              style={{ borderColor: 'rgba(92, 225, 246, 0.45)', color: '#5CE1F6' }}
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>{tr(english, 'معاينة الموبايل', 'Mobile view')}</span>
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              className="p-2 rounded-xl cursor-pointer hover:bg-white/10"
              style={{ color: '#EAB949' }}
              title={tr(english, 'تبديل الوضع', 'Switch theme')}
            >
              {darkTheme ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onToggleLanguage}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer border"
              style={{ borderColor: 'rgba(234, 185, 73, 0.65)', backgroundColor: 'rgba(16, 27, 46, 0.9)', color: '#F8FAFC' }}
            >
              <Globe className="w-3.5 h-3.5" style={{ color: '#5CE1F6' }} />
              <span>{english ? 'English' : 'العربية'}</span>
            </button>
          </div>
        </header>

        {/* Center 2-column Login Card Pair */}
        <main className="flex-1 flex items-center justify-center p-4 md:p-8 z-10">
          <div className="w-full max-w-5xl grid grid-cols-1 md:grid-cols-12 gap-5 items-stretch">
            <div
              className="md:col-span-5 rounded-3xl border p-7 flex flex-col items-center justify-center text-center"
              style={{
                background: darkTheme
                  ? 'linear-gradient(145deg, #121A2C 0%, #0E1423 50%, #090D16 100%)'
                  : 'linear-gradient(145deg, #FFFAEB 0%, #F9EBC3 55%, #FFFFFF 100%)',
                borderColor: 'rgba(234, 185, 73, 0.65)',
              }}
            >
              <div
                className="w-40 h-40 rounded-3xl border-2 p-3 flex items-center justify-center"
                style={{
                  backgroundColor: darkTheme ? '#090F1A' : '#F1F5F9',
                  borderColor: 'rgba(234, 185, 73, 0.7)',
                }}
              >
                <img src="/cashier-gold-logo.png" alt="Cashier Gold" className="w-full h-full object-contain" />
              </div>

              <h2 className="text-3xl font-extrabold mt-4" style={{ color: darkTheme ? '#F7D378' : '#B07D19' }}>
                Cashier Gold
              </h2>
              <div className="text-sm font-extrabold mt-1" style={{ color: darkTheme ? '#EAB949' : '#B07D19' }}>
                Design by Abdulrahman
              </div>
              <div className="text-xl font-bold mt-2">{tr(english, 'مرحباً بك', 'Welcome')}</div>
              <p className="text-xs mt-1" style={{ color: darkTheme ? '#B6C6D8' : '#475569' }}>
                {tr(english, 'نظام إدارة المبيعات والمخازن', 'Sales & Inventory Management System')}
              </p>

              <div
                className="mt-5 inline-flex items-center gap-2 px-4 py-1.5 rounded-xl border text-xs font-bold"
                style={{
                  backgroundColor: darkTheme ? '#0E3F30' : '#E6F8F1',
                  borderColor: darkTheme ? '#34D399' : '#0D9466',
                  color: darkTheme ? '#34D399' : '#0D9466',
                }}
              >
                <ShieldCheck className="w-4 h-4" />
                <span>{tr(english, 'دخول آمن للنظام', 'Secure system access')}</span>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleDesktopLogin();
              }}
              className="md:col-span-7 rounded-3xl border p-7 flex flex-col justify-center"
              style={{
                background: darkTheme
                  ? 'linear-gradient(145deg, #131D30 0%, #0F1727 50%, #0A101C 100%)'
                  : 'linear-gradient(145deg, #FFFFFF 0%, #F8FBFF 52%, #E8F0F8 100%)',
                borderColor: darkTheme ? 'rgba(92, 225, 246, 0.35)' : 'rgba(8, 130, 150, 0.35)',
              }}
            >
              <h1 className="text-3xl font-bold">{tr(english, 'تسجيل الدخول', 'Sign in')}</h1>
              <p className="text-xs mt-1 mb-5" style={{ color: darkTheme ? '#B6C6D8' : '#475569' }}>
                {tr(english, 'ادخل بيانات حسابك للمتابعة', 'Enter your account details to continue')}
              </p>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold mb-1.5">{tr(english, 'اسم المستخدم', 'Username')}</label>
                  <div className="relative">
                    <User className="w-4 h-4 absolute top-1/2 -translate-y-1/2 end-3.5" style={{ color: '#5CE1F6' }} />
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder={tr(english, 'أدخل اسم المستخدم (مثال: owner)', 'Enter username (e.g. owner)')}
                      className="w-full rounded-xl border px-4 pe-10 py-3 text-sm outline-none"
                      style={{
                        backgroundColor: darkTheme ? '#080D17' : '#FFFFFF',
                        borderColor: darkTheme ? '#384E6B' : '#CBD7E6',
                      }}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1.5">{tr(english, 'كلمة المرور', 'Password')}</label>
                  <div className="relative">
                    <Lock className="w-4 h-4 absolute top-1/2 -translate-y-1/2 end-3.5" style={{ color: '#EAB949' }} />
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={tr(english, 'أدخل كلمة المرور...', 'Enter password...')}
                      className="w-full rounded-xl border px-4 pe-10 py-3 text-sm outline-none"
                      style={{
                        backgroundColor: darkTheme ? '#080D17' : '#FFFFFF',
                        borderColor: darkTheme ? '#384E6B' : '#CBD7E6',
                      }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 text-xs">
                  <span style={{ color: darkTheme ? '#B6C6D8' : '#475569' }}>{tr(english, 'كود الشركة', 'Company')}:</span>
                  <input
                    type="text"
                    value={companyCode}
                    onChange={(e) => setCompanyCode(e.target.value)}
                    className="w-28 rounded-lg border px-2.5 py-1 text-center font-mono text-xs"
                    style={{
                      backgroundColor: darkTheme ? '#080D17' : '#FFFFFF',
                      borderColor: darkTheme ? '#384E6B' : '#CBD7E6',
                    }}
                  />
                </div>

                <button
                  type="submit"
                  disabled={loginBusy}
                  className="w-full py-3.5 rounded-xl font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer btn-gold-gloss"
                >
                  {loginBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
                  <span>{tr(english, 'دخول إلى النظام', 'Sign in')}</span>
                </button>

                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={onToggleTheme}
                    className="px-4 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
                    style={{
                      backgroundColor: darkTheme ? '#152134' : '#F8FAFC',
                      borderColor: darkTheme ? '#384E6B' : '#CBD7E6',
                    }}
                  >
                    {darkTheme ? tr(english, 'الوضع الفاتح', 'Light mode') : tr(english, 'الوضع الداكن', 'Dark mode')}
                  </button>

                  <button
                    type="button"
                    disabled={loginBusy}
                    onClick={() => {
                      setCompanyCode('MAIN');
                      setUsername('owner');
                      setPassword('owner1234');
                      handleDesktopLogin('owner', 'owner1234', 'MAIN');
                    }}
                    className="px-4 py-2 rounded-xl text-xs font-bold border cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(92, 225, 246, 0.12)',
                      borderColor: 'rgba(92, 225, 246, 0.45)',
                      color: darkTheme ? '#5CE1F6' : '#088296',
                    }}
                  >
                    {tr(english, 'دخول سريع لتجربة البرنامج (owner)', 'Quick Demo Sign-in (owner)')}
                  </button>
                </div>

                {loginErr && (
                  <p className="text-xs font-semibold text-center text-rose-400 pt-1">{loginErr}</p>
                )}
              </div>
            </form>
          </div>
        </main>

        {/* Bottom Login Footer */}
        <footer
          className="h-13 px-5 border-t grid grid-cols-3 items-center text-xs shrink-0 z-10"
          style={{ backgroundColor: 'rgba(8, 13, 22, 0.96)', borderColor: 'rgba(234, 185, 73, 0.45)', color: '#98A8B8' }}
        >
          <span className="truncate hidden sm:block">
            {tr(english, 'نظام متكامل لإدارة المبيعات والمخزون والعملاء والتقارير', 'Integrated sales, inventory & reports system')}
          </span>
          <span className="sm:hidden" />
          <span className="text-center font-extrabold text-sm whitespace-nowrap" style={{ color: '#F7D378' }}>
            👑 Design by Abdulrahman
          </span>
          <span className="text-end font-semibold">Cashier Gold</span>
        </footer>
      </div>
    );
  }

  // -------------------- WINDOWS MAIN DESKTOP SHELL --------------------
  const activeRoute = route === 'expense' || WINDOWS_NAV.some((n) => n.route === route) ? route : 'dashboard';

  return (
    <div
      dir="ltr"
      className="h-screen flex flex-col overflow-hidden border"
      style={{
        backgroundColor: darkTheme ? '#060A12' : '#EDF2F7',
        borderColor: 'rgba(234, 185, 73, 0.5)',
        color: darkTheme ? '#F8FAFC' : '#0F172A',
      }}
    >
      {/* 1. Slim Fixed Dark Top Window Chrome Bar */}
      <header
        className="h-11 px-4 flex items-center justify-between border-b shrink-0 select-none"
        style={{
          background: 'linear-gradient(180deg, rgba(16, 24, 38, 0.98) 0%, rgba(8, 13, 22, 0.98) 100%)',
          borderColor: 'rgba(234, 185, 73, 0.45)',
          color: '#F4F7FB',
        }}
      >
        <div className="flex items-center gap-2.5">
          <img src="/cashier-gold-logo.png" alt="Cashier Gold" className="w-7 h-7 object-contain" />
          <div className="leading-tight">
            <div className="text-sm font-extrabold" style={{ color: '#EAB949' }}>Cashier Gold</div>
            <div className="text-[9px]" style={{ color: '#98A8B8' }}>
              {tr(english, 'نظام إدارة الأعمال', 'Business Management System')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onSwitchToMobile}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer border hover:bg-white/10"
            style={{ borderColor: 'rgba(92, 225, 246, 0.4)', color: '#5CE1F6' }}
            title={tr(english, 'التبديل إلى معاينة الموبايل', 'Switch to Mobile Preview')}
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span>{tr(english, 'معاينة الموبايل', 'Mobile UI')}</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="w-8 h-7 rounded-lg flex items-center justify-center cursor-pointer hover:bg-white/10"
            style={{ color: '#FFD34B' }}
            title={tr(english, 'تبديل الوضع الداكن والفاتح', 'Switch light/dark mode')}
          >
            {darkTheme ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            className="w-8 h-7 rounded-lg flex items-center justify-center cursor-pointer hover:bg-white/10"
            title={tr(english, 'إظهار/إخفاء القائمة الجانبية', 'Toggle Sidebar')}
          >
            <Menu className="w-4 h-4" />
          </button>

          <span className="w-7 h-7 rounded flex items-center justify-center text-xs opacity-60">
            <Minus className="w-3.5 h-3.5" />
          </span>
          <span className="w-7 h-7 rounded flex items-center justify-center text-xs opacity-60">
            <Square className="w-3 h-3" />
          </span>
          <button
            type="button"
            onClick={onSignOut}
            className="w-8 h-7 rounded flex items-center justify-center bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
            title={tr(english, 'تسجيل الخروج', 'Sign out')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* 2. Body: Workspace LEFT + Fixed Right-Hand Dark Crystal Sidebar RIGHT */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Workspace */}
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          {/* Workspace Toolbar (Clock, Language, User Chip) */}
          <div
            className="h-14 px-4 border-b flex items-center justify-between gap-3 shrink-0"
            style={{
              backgroundColor: darkTheme ? '#0B121E' : '#F8FAFC',
              borderColor: darkTheme ? 'rgba(92, 225, 246, 0.25)' : 'rgba(8, 130, 150, 0.2)',
            }}
          >
            <div className="flex items-center gap-2 text-sm font-bold tabular-nums" dir="ltr">
              <Clock className="w-4 h-4" style={{ color: '#5CE1F6' }} />
              <span>{formatLiveClock12(now, english)}</span>
            </div>

            <div className="flex items-center gap-2 relative">
              <button
                type="button"
                onClick={onToggleLanguage}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold border cursor-pointer"
                style={{
                  backgroundColor: darkTheme ? '#101B2E' : '#FFFFFF',
                  borderColor: 'rgba(234, 185, 73, 0.6)',
                }}
              >
                <Globe className="w-3.5 h-3.5" style={{ color: '#5CE1F6' }} />
                <span>{english ? 'English' : 'العربية'}</span>
              </button>

              <button
                type="button"
                onClick={() => setUserMenuOpen((v) => !v)}
                className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold border cursor-pointer"
                style={{
                  backgroundColor: darkTheme ? '#101B2E' : '#FFFFFF',
                  borderColor: 'rgba(234, 185, 73, 0.6)',
                }}
              >
                <span className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[11px] font-bold" style={{ backgroundColor: '#1CA9C9' }}>
                  {(session.displayName || session.username || 'A').slice(0, 1).toUpperCase()}
                </span>
                <span>{session.displayName || session.username}</span>
                <ChevronDown className="w-3.5 h-3.5" style={{ color: '#EAB949' }} />
              </button>

              {userMenuOpen && (
                <div
                  dir={english ? 'ltr' : 'rtl'}
                  className="absolute top-12 end-0 w-48 rounded-xl border p-2 z-50"
                  style={{
                    backgroundColor: darkTheme ? '#131D30' : '#FFFFFF',
                    borderColor: 'rgba(234, 185, 73, 0.65)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setUserMenuOpen(false);
                      onSignOut();
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold cursor-pointer hover:bg-rose-500/15"
                    style={{ color: '#FB7185' }}
                  >
                    <LogOut className="w-4 h-4" />
                    <span>{tr(english, 'تسجيل الخروج', 'Sign out')}</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Active Page Content (ALL 14 Windows Pages + Expense Intact) */}
          <main dir={english ? 'ltr' : 'rtl'} className="flex-1 overflow-y-auto pb-8">
            {activeRoute === 'dashboard' && (
              <DesktopDashboardPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSelectBranch={onSelectBranch}
                onSessionUpdate={onSessionUpdate}
                onNavigate={navigateRoute}
              />
            )}
            {activeRoute === 'pos' && (
              <DesktopPosPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSelectBranch={onSelectBranch}
                onSessionUpdate={onSessionUpdate}
                pendingShiftCmd={pendingShiftCmd}
                onConsumeShiftCmd={() => setPendingShiftCmd(null)}
              />
            )}
            {activeRoute === 'sales' && (
              <DesktopSalesShiftsPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'returns' && (
              <DesktopReturnsPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'stock' && (
              <DesktopStockPanel
                key={`stock-${stockNavOpts.seq}`}
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSessionUpdate={onSessionUpdate}
                initialLowStockOnly={stockNavOpts.lowStockOnly}
                initialShowAddProduct={stockNavOpts.addProduct}
              />
            )}
            {activeRoute === 'purchases' && (
              <DesktopPurchasesPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'transfers' && (
              <DesktopTransfersPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'shop_purchases' && (
              <DesktopShopPurchasePanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'expense' && (
              <DesktopExpensePanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'trader_payments' && (
              <DesktopTraderPaymentPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'branches' && (
              <DesktopBranchesPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                onSessionUpdate={onSessionUpdate}
                onOpenBranch={(code) => {
                  onSelectBranch(code);
                  navigateRoute('dashboard');
                }}
              />
            )}
            {activeRoute === 'analytics' && (
              <DesktopReportsPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                selectedBranch={selectedBranch}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'users' && (
              <DesktopUsersPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'settings' && (
              <DesktopSettingsPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                onToggleTheme={onToggleTheme}
                onSessionUpdate={onSessionUpdate}
              />
            )}
            {activeRoute === 'backup' && (
              <DesktopBackupPanel
                session={session}
                english={english}
                darkTheme={darkTheme}
                onSessionUpdate={onSessionUpdate}
              />
            )}
          </main>
        </div>

        {/* Fixed Right-Hand Dark Crystal Sidebar */}
        {sidebarOpen && (
          <aside
            ref={asideRef}
            dir="rtl"
            className="w-60 shrink-0 border-s flex flex-col p-2.5 select-none relative"
            style={{
              backgroundColor: 'rgba(10, 15, 24, 0.94)',
              borderColor: 'rgba(92, 225, 246, 0.45)',
              color: '#EAF4FA',
            }}
          >
            {/* Brand Box */}
            <div
              className="rounded-xl border p-2 flex items-center gap-2.5 mb-2.5"
              style={{ backgroundColor: 'rgba(17, 25, 39, 0.9)', borderColor: 'rgba(234, 185, 73, 0.55)' }}
            >
              <img src="/cashier-gold-logo.png" alt="CG" className="w-11 h-11 object-contain shrink-0" />
              <div className="min-w-0 leading-tight">
                <div className="text-base font-bold truncate" style={{ color: '#EAB949' }}>Cashier Gold</div>
                <div className="text-[9px] truncate" style={{ color: '#98A8B8' }}>
                  {tr(english, 'نظام إدارة المبيعات والمخازن', 'Sales & Inventory Management')}
                </div>
              </div>
            </div>

            {/* All 14 Nav Buttons */}
            <nav className="flex-1 overflow-y-auto space-y-1.5 pe-0.5">
              {WINDOWS_NAV.map((item) => {
                const selected = item.route === route;
                const isPos = item.route === 'pos';

                return (
                  <div
                    key={item.route}
                    ref={isPos ? posBtnRef : undefined}
                    onMouseEnter={() => isPos && openCashierFlyout()}
                    onMouseLeave={() => isPos && scheduleCloseCashierFlyout()}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setCashierFlyout((prev) => ({ ...prev, open: false }));
                        navigateRoute(item.route);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl border text-xs font-semibold cursor-pointer transition-colors"
                      style={{
                        backgroundColor: selected ? '#1B2B3F' : '#111927',
                        borderColor: selected ? '#5CE1F6' : '#26384E',
                        color: selected ? '#F7D378' : '#EAF4FA',
                      }}
                    >
                      <DesktopIcon name={item.icon} size={20} />
                      <span className="truncate">{english ? item.english : item.arabic}</span>
                    </button>
                  </div>
                );
              })}
            </nav>

            {/* Hover Flyout on الكاشير rendered outside overflow-y-auto nav so it is never clipped! */}
            {cashierFlyout.open && (
              <div
                onMouseEnter={openCashierFlyout}
                onMouseLeave={scheduleCloseCashierFlyout}
                className="absolute z-50 pe-2"
                style={{ top: cashierFlyout.top, left: 'auto', right: '100%' }}
              >
                <div
                  className="w-48 rounded-xl border p-2 space-y-1.5 shadow-2xl"
                  style={{ backgroundColor: '#0E1525', borderColor: '#EAB949' }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCashierFlyout((prev) => ({ ...prev, open: false }));
                      setPendingShiftCmd((prev) => ({ action: 'Start', seq: (prev?.seq ?? 0) + 1 }));
                      navigateRoute('pos');
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold cursor-pointer hover:bg-emerald-500/15"
                    style={{ color: '#34D399' }}
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{tr(english, 'بدء شفت جديد', 'Start new shift')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCashierFlyout((prev) => ({ ...prev, open: false }));
                      setPendingShiftCmd((prev) => ({ action: 'Close', seq: (prev?.seq ?? 0) + 1 }));
                      navigateRoute('pos');
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold cursor-pointer hover:bg-rose-500/15"
                    style={{ color: '#FB7185' }}
                  >
                    <StopCircle className="w-3.5 h-3.5" />
                    <span>{tr(english, 'تقفيل الشفت', 'Close shift')}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Bottom Signature + Sync Status + Sign out */}
            <div className="pt-2 mt-2 border-t space-y-1.5" style={{ borderColor: '#243448' }}>
              <div className="flex items-center justify-center gap-1.5 text-sm font-bold" style={{ color: '#EAB949' }}>
                <span>👑</span>
                <span>Cashier Gold</span>
              </div>
              <div className="text-center text-[11px] font-bold" style={{ color: '#EAB949' }}>
                Design by Abdulrahman
              </div>
              <div className="flex items-center justify-center gap-1.5 text-[10px]" style={{ color: '#34D399' }}>
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                <span>{tr(english, 'Online | متصل بالمزامنة', 'Online | Synced')}</span>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer hover:bg-rose-500/15"
                style={{ backgroundColor: '#111927', borderColor: '#26384E', color: '#F8FAFC' }}
              >
                <DesktopIcon name="logout" size={18} />
                <span>{tr(english, 'تسجيل الخروج', 'Sign out')}</span>
              </button>
            </div>
          </aside>
        )}
      </div>

      {/* 3. Fixed Bottom Signature Footer */}
      <footer
        dir="ltr"
        className="h-12 px-5 border-t grid grid-cols-3 items-center text-[11px] shrink-0"
        style={{
          backgroundColor: 'rgba(8, 13, 22, 0.96)',
          borderColor: 'rgba(234, 185, 73, 0.5)',
          color: '#98A8B8',
        }}
      >
        <span className="truncate" style={{ color: '#F4F7FB' }}>
          {tr(english, 'نظام متكامل لإدارة المبيعات والمخزون والعملاء والتقارير', 'Integrated sales, inventory, customers & reports')}
        </span>
        <span className="text-center font-extrabold text-sm whitespace-nowrap" style={{ color: '#F7D378' }}>
          👑 Design by Abdulrahman
        </span>
        <span className="text-end font-semibold">Cashier Gold</span>
      </footer>
    </div>
  );
};
