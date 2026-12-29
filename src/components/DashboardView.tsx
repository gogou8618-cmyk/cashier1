import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  RefreshCw,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { createClient } from '../api';
import { tr, trErrMessage } from '../i18n';
import type { BranchStatus, MobileSummary, SessionData, StatusResponse } from '../types';
import { formatDateTime12, money } from '../utils/events';
import { canAccessRoute } from '../utils/permissions';
import { DesktopIcon, type DesktopIconName } from './DesktopIcon';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string, persist?: boolean) => void;
  onSessionUpdate: (s: SessionData | null) => void;
  onOpenReports: () => void;
  onNavigate?: (route: string, opts?: { lowStockOnly?: boolean; addProduct?: boolean }) => void;
}

export const DashboardView: React.FC<Props> = ({
  session,
  english,
  selectedBranch,
  onSelectBranch,
  onSessionUpdate,
  onOpenReports,
  onNavigate,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [summary, setSummary] = useState<MobileSummary | null>(null);
  const [serverOnline, setServerOnline] = useState<boolean>(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const selectedBranchRef = useRef(selectedBranch);
  selectedBranchRef.current = selectedBranch;

  const greeting = useMemo(() => {
    const h = new Date().getHours();
    if (h >= 4 && h <= 11) return english ? 'Good morning' : 'صباح الخير';
    if (h >= 12 && h <= 16) return english ? 'Good afternoon' : 'نهارك سعيد';
    return english ? 'Good evening' : 'مساء الخير';
  }, [english]);

  const loadSummary = useCallback(
    async (code: string) => {
      if (!code) {
        setSummary(null);
        return;
      }
      try {
        const res = await client.mobileSummary(code);
        setSummary(res);
      } catch (err) {
        setError(trErrMessage(english, err, 'تعذّرت العملية'));
      }
    },
    [client, english]
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ok, st] = await Promise.all([client.health().catch(() => false), client.status()]);
      setServerOnline(ok);
      setStatus(st);
      const rawBranches = (Array.isArray(st?.branches) ? st.branches : []).filter((b) => !!b?.code);
      const isTestBranch = (b: BranchStatus) =>
        /test/i.test(b.code || '') || /test/i.test(b.name || '');
      const realBranches = rawBranches.filter((b) => !isTestBranch(b));
      const listBranches = realBranches.length > 0 ? realBranches : rawBranches;
      setBranches(listBranches);
      const current = selectedBranchRef.current;
      const currentValid = current && listBranches.some((b) => b.code === current);
      const hasActivity = (b: BranchStatus) =>
        !!b.online || !!b.lastSyncOk || (b.totalSales ?? 0) > 0 || (b.invoiceCount ?? 0) > 0;
      const preferredReal =
        listBranches.find((b) => b.active !== false && hasActivity(b)) ||
        listBranches.find((b) => b.active !== false) ||
        listBranches[0];
      const nextCode = currentValid ? current : preferredReal?.code || '';
      if (nextCode !== current) {
        onSelectBranch(nextCode, false);
      } else if (nextCode) {
        await loadSummary(nextCode);
      } else {
        setSummary(null);
      }
    } catch (err) {
      setServerOnline(false);
      setError(trErrMessage(english, err, 'تعذّر الاتصال بالخادم'));
    } finally {
      setLoading(false);
    }
  }, [client, onSelectBranch, loadSummary, english]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (selectedBranch) {
      loadSummary(selectedBranch);
    }
  }, [selectedBranch, loadSummary]);

  const activeBranchObj = branches.find((b) => b.code === selectedBranch);
  const sevenDays = Array.isArray(summary?.sevenDays) ? summary.sevenDays : [];
  const recentSales = Array.isArray(summary?.recentSales) ? summary.recentSales : [];
  const maxDayVal = Math.max(1, ...sevenDays.map((d) => Number(d?.total) || 0));
  const latestShift = summary?.latestShift ?? null;
  const shiftOpen = latestShift?.status?.toLowerCase() === 'open';

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs sm:text-sm font-medium" style={{ color: 'var(--text-muted)' }}>
            {greeting}، {session.displayName || (english ? 'Owner' : 'صاحب المحل')} ·{' '}
            <span className="font-bold" style={{ color: 'var(--gold)' }}>
              {status?.companyName || session.companyCode}
            </span>
          </p>
          <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight mt-0.5" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'ملخص النشاط', 'Activity summary')}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold glass-card border whitespace-nowrap"
            style={{
              color: serverOnline ? 'var(--status-online)' : 'var(--status-error)',
            }}
          >
            {serverOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {serverOnline ? tr(english, 'متصل', 'Online') : tr(english, 'غير متصل', 'Offline')}
          </div>

          {branches.length > 0 && (
            <div className="relative">
              <select
                value={selectedBranch}
                onChange={(e) => {
                  onSelectBranch(e.target.value, true);
                }}
                className="appearance-none rounded-xl px-4 py-2 pe-9 text-xs sm:text-sm font-bold cursor-pointer outline-none glass-input"
              >
                {branches.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name || b.code}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="w-4 h-4 pointer-events-none absolute top-1/2 -translate-y-1/2 end-3"
                style={{ color: 'var(--gold)' }}
              />
            </div>
          )}

          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="p-2.5 rounded-xl border cursor-pointer btn-glass disabled:opacity-50"
            style={{ color: 'var(--cyan)' }}
            title={tr(english, 'تحديث')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Shift & Sync strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <div className="flex items-center gap-3.5 px-4 py-3.5 rounded-2xl border glass-card text-xs">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 glass-inset"
            style={{ color: shiftOpen ? 'var(--status-online)' : 'var(--text-muted)' }}
          >
            <DesktopIcon name="shift_timer" size={20} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="font-bold leading-relaxed tabular-nums" style={{ color: 'var(--text-primary)' }}>
              {latestShift
                ? shiftOpen
                  ? english
                    ? `Shift Status: Open · Started ${formatDateTime12(latestShift.startedAt, true)}`
                    : `حالة الشيفت: مفتوح · بدأ ${formatDateTime12(latestShift.startedAt, false)}`
                  : english
                    ? `Shift Status: Closed · Started ${formatDateTime12(latestShift.startedAt, true)} · Closed ${formatDateTime12(
                        latestShift.closedAt || latestShift.startedAt,
                        true
                      )}`
                    : `حالة الشيفت: مغلق · بدأ ${formatDateTime12(latestShift.startedAt, false)} · أُغلق ${formatDateTime12(
                        latestShift.closedAt || latestShift.startedAt,
                        false
                      )}`
                : english
                  ? 'No shift recorded yet'
                  : 'لا يوجد شيفت مسجل للفرع'}
            </div>
            {latestShift?.userName && (
              <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {english ? 'Cashier / User:' : 'الموظف:'} {latestShift.userName}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3.5 rounded-2xl border glass-card text-xs">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 glass-inset">
              <DesktopIcon name="branch_hub" size={18} />
            </div>
            <div className="min-w-0">
              <div className="font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                {english ? 'Branch:' : 'الفرع الحالي:'} {activeBranchObj?.name || selectedBranch || '—'}
              </div>
              <div className="mt-0.5 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {english ? 'Last sync:' : 'آخر مزامنة:'}{' '}
                {summary?.lastSync ? formatDateTime12(summary.lastSync, english) : english ? 'Not synced yet' : 'لم يُزامن بعد'}
              </div>
            </div>
          </div>
          <span
            className="text-xs font-bold whitespace-nowrap shrink-0"
            style={{ color: activeBranchObj?.online ? 'var(--status-online)' : 'var(--status-error)' }}
          >
            {activeBranchObj?.online
              ? english
                ? 'Branch Online'
                : 'الفرع متصل'
              : english
                ? 'Branch Offline'
                : 'الفرع غير متصل'}
          </span>
        </div>
      </div>

      {error && (
        <div
          className="p-4 rounded-2xl border text-xs glass-card flex items-center justify-between gap-2"
          style={{
            borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)',
            color: 'var(--status-error)',
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Dominant Focal Hero: Net Sales Glossy Gold Crystal Card */}
      <div className="rounded-3xl p-6 border glass-card-gold">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'صافي مبيعات اليوم (بعد المرتجعات)', "Today's net sales (after returns)")}
          </span>
          <div className="flex items-center gap-2 text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
            <span>{selectedBranch || '—'}</span>
            <span aria-hidden="true">·</span>
            <span>{summary?.todayInvoices ?? 0} {tr(english, 'فاتورة', 'invoices')}</span>
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-end justify-between gap-6">
          <div className="text-3xl sm:text-4xl font-extrabold tracking-tight tabular-nums" style={{ color: 'var(--gold)' }}>
            {money(summary?.todaySales ?? 0)}{' '}
            <span className="text-lg font-bold" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'ج.م', 'EGP')}
            </span>
          </div>

          <div className="flex items-end gap-2 h-16 px-3 py-2 rounded-2xl glass-inset">
            {sevenDays.slice(-7).map((d, idx) => {
              const dayTotal = Number(d?.total) || 0;
              const hPct = Math.max(12, Math.round((dayTotal / maxDayVal) * 100));
              return (
                <div key={d?.day || idx} className="flex flex-col items-center gap-1 h-full justify-end">
                  <div
                    title={`${d?.day || ''}: ${money(dayTotal)}`}
                    className="w-5 sm:w-6 rounded-t-md transition-all"
                    style={{
                      height: `${hPct}%`,
                      background: 'linear-gradient(180deg, var(--gold-bright) 0%, color-mix(in srgb, var(--gold) 65%, transparent) 100%)',
                      boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.45)',
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Quick Action Commands (full Windows actions minus POS) */}
      {onNavigate && (
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { route: 'sales', ar: 'فواتير المبيعات', en: 'Sales Invoices', icon: 'qa_sale' as DesktopIconName, gold: true },
              { route: 'purchases', ar: 'إضافة مشتريات', en: 'Add Purchase', icon: 'qa_pur' as DesktopIconName },
              { route: 'expense', ar: 'إضافة مصروف', en: 'Add Expense', icon: 'qa_exp' as DesktopIconName },
              { route: 'stock', opts: { addProduct: true }, ar: 'إضافة منتج', en: 'Add Product', icon: 'qa_prod' as DesktopIconName },
              { route: 'stock', opts: { lowStockOnly: true }, ar: 'نواقص المخزن', en: 'Low Stock Alerts', icon: 'qa_low' as DesktopIconName },
              { route: 'analytics', ar: 'التقارير', en: 'Reports', icon: 'qa_rep' as DesktopIconName },
            ]
          )
            .filter((btn) => canAccessRoute(session.role, btn.route))
            .map((btn) => (
              <button
                key={`${btn.route}-${btn.ar}`}
                type="button"
                onClick={() => onNavigate(btn.route, btn.opts)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold cursor-pointer whitespace-nowrap ${
                  btn.gold ? 'btn-gold-gloss' : 'btn-glass'
                }`}
                style={btn.gold ? undefined : { color: 'var(--text-primary)' }}
              >
                <DesktopIcon name={btn.icon} size={15} />
                <span>{english ? btn.en : btn.ar}</span>
              </button>
            ))}
        </div>
      )}

      {/* Quick overview KPI Grid */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'نظرة سريعة', 'Quick overview')}
          </h3>
          <button
            type="button"
            onClick={onOpenReports}
            className="text-xs sm:text-sm font-bold cursor-pointer hover:underline whitespace-nowrap"
            style={{ color: 'var(--gold)' }}
          >
            {tr(english, 'عرض التقارير', 'View reports')}
          </button>
        </div>

        {summary && (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3.5">
            {(
              [
                {
                  label: tr(english, 'مبيعات اليوم', "Today's sales"),
                  value: `${money(summary.todayGrossSales ?? summary.todaySales ?? 0)}`,
                  sub: `${summary.todayInvoices ?? 0} ${tr(english, 'فاتورة', 'invoices')}`,
                  icon: 'kpi_sales' as DesktopIconName,
                  accent: 'var(--cyan)',
                  targetRoute: 'sales',
                },
                {
                  label: tr(english, 'مشتريات اليوم', "Today's purchases"),
                  value: `${money(summary.todayPurchasesTotal ?? 0)}`,
                  sub: `${summary.purchaseInvoices ?? 0} ${tr(english, 'فواتير استلام', 'invoices')}`,
                  icon: 'kpi_pur' as DesktopIconName,
                  accent: 'var(--gold)',
                  targetRoute: 'purchases',
                },
                {
                  label: tr(english, 'إجمالي المصروفات', 'Total expenses'),
                  value: money(summary.todayExpenses ?? 0),
                  sub: tr(english, 'مصروفات اليوم', "Today's entries"),
                  icon: 'kpi_exp' as DesktopIconName,
                  accent: 'var(--status-error)',
                  targetRoute: 'expense',
                },
                {
                  label: tr(english, 'المنتجات', 'Products'),
                  value: String(summary.products ?? 0),
                  sub: tr(english, 'منتج نشط', 'active products'),
                  icon: 'kpi_prod' as DesktopIconName,
                  accent: 'var(--cyan)',
                  targetRoute: 'stock',
                },
                {
                  label: tr(english, 'الفروع', 'Branches'),
                  value: String(branches.length),
                  sub: tr(english, `${status?.connected ?? 0} متصل`, `${status?.connected ?? 0} online`),
                  icon: 'kpi_branches' as DesktopIconName,
                  accent: 'var(--status-online)',
                  targetRoute: 'branches',
                },
              ]
            ).map((tile) => {
              const clickable = !!onNavigate && canAccessRoute(session.role, tile.targetRoute);
              return (
                <div
                  key={tile.label}
                  onClick={() => clickable && onNavigate?.(tile.targetRoute)}
                  className={`rounded-2xl p-4 border space-y-1.5 glass-card ${clickable ? 'cursor-pointer hover:border-[var(--gold)]' : ''}`}
                >
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center mb-2.5 glass-inset"
                    style={{
                      color: tile.accent,
                      borderColor: `color-mix(in srgb, ${tile.accent} 28%, transparent)`,
                    }}
                  >
                    <DesktopIcon name={tile.icon} size={18} />
                  </div>
                  <div className="text-xl font-extrabold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {tile.value}
                  </div>
                  <div className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                    {tile.label}
                  </div>
                  <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {tile.sub}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Latest activity */}
      {summary && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-base font-bold inline-flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <DesktopIcon name="act_feed" size={18} />
              <span>{tr(english, 'أحدث حركة', 'Latest activity')}</span>
            </h3>
            <button
              type="button"
              onClick={onOpenReports}
              className="text-xs sm:text-sm font-bold cursor-pointer hover:underline whitespace-nowrap"
              style={{ color: 'var(--gold)' }}
            >
              {tr(english, 'السجل الكامل', 'Full log')}
            </button>
          </div>

          {recentSales.length === 0 ? (
            <div className="rounded-2xl p-6 text-center border glass-card text-xs" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'لا توجد حركة بعد', 'No activity yet')}
            </div>
          ) : (
            <div className="rounded-2xl border glass-card divide-y overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              {recentSales.slice(0, 5).map((sale, idx) => (
                <div
                  key={`${sale?.invoice || 'sale'}-${idx}`}
                  onClick={() => onNavigate && canAccessRoute(session.role, sale?.isReturn ? 'returns' : 'sales') && onNavigate(sale?.isReturn ? 'returns' : 'sales')}
                  className="flex items-center gap-3.5 px-4 py-3.5 transition-colors hover:bg-[var(--row-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--hairline)' }}
                >
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 glass-inset"
                    style={{
                      color: sale?.isReturn ? 'var(--status-error)' : 'var(--status-online)',
                    }}
                  >
                    <DesktopIcon name={sale?.isReturn ? 'returns' : 'receipt_list'} size={18} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      {sale?.isReturn
                        ? tr(english, 'مرتجع فاتورة مبيعات', 'Sales return')
                        : tr(english, 'فاتورة مبيعات', 'Sales invoice')}
                    </div>
                    <div className="text-xs truncate font-mono" style={{ color: 'var(--text-muted)' }}>
                      #{sale?.invoice || '—'} · {sale?.time || '—'}
                    </div>
                  </div>
                  <div
                    className="text-sm font-extrabold shrink-0 tabular-nums"
                    style={{ color: sale?.isReturn ? 'var(--status-error)' : 'var(--gold)' }}
                  >
                    {sale?.isReturn ? '-' : '+'} {money(Math.abs(Number(sale?.total) || 0))} {tr(english, 'ج.م', 'EGP')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
