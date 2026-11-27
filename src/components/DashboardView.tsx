import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Package,
  Receipt,
  RefreshCw,
  Store,
  Wallet,
  TrendingUp,
  Wifi,
  WifiOff,
  Clock,
} from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, MobileSummary, SessionData, StatusResponse } from '../types';
import { formatDateTime, money, timeOnly } from '../utils/events';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string, persist?: boolean) => void;
  onSessionUpdate: (s: SessionData | null) => void;
  onOpenReports: () => void;
}

export const DashboardView: React.FC<Props> = ({
  session,
  english,
  selectedBranch,
  onSelectBranch,
  onSessionUpdate,
  onOpenReports,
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
        setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية'));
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
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر الاتصال بالخادم'));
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
    <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
            {greeting}، {session.displayName || (english ? 'Owner' : 'صاحب المحل')} ·{' '}
            <span style={{ color: 'var(--gold)' }}>{status?.companyName || session.companyCode}</span>
          </p>
          <h2 className="text-2xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'ملخص النشاط', 'Activity summary')}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Connection badge */}
          <span
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border glass-card"
            style={{
              borderColor: serverOnline
                ? 'color-mix(in srgb, var(--status-online) 45%, transparent)'
                : 'color-mix(in srgb, var(--status-error) 45%, transparent)',
              color: serverOnline ? 'var(--status-online)' : 'var(--status-error)',
            }}
          >
            {serverOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {serverOnline ? 'Online' : 'Offline'}
          </span>

          {branches.length > 0 && (
            <div className="relative">
              <select
                value={selectedBranch}
                onChange={(e) => {
                  onSelectBranch(e.target.value, true);
                }}
                className="appearance-none rounded-full px-4 py-2 pe-9 text-sm font-semibold border cursor-pointer outline-none"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--text-primary)',
                }}
              >
                {branches.map((b) => (
                  <option
                    key={b.code}
                    value={b.code}
                    style={{ backgroundColor: 'var(--surface)', color: 'var(--text-primary)' }}
                  >
                    {b.name || b.code}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="w-4 h-4 pointer-events-none absolute top-1/2 -translate-y-1/2 end-3"
                style={{ color: 'var(--text-muted)' }}
              />
            </div>
          )}

          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="p-2.5 rounded-full border cursor-pointer transition-opacity hover:opacity-80 disabled:opacity-50 glass-card"
            style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
            title={tr(english, 'تحديث')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Current branch + Shift status + Sync status strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div
          className="flex items-center gap-3 px-4 py-3 rounded-2xl border glass-card text-xs"
          style={{ borderColor: 'var(--border)' }}
        >
          <Clock
            className="w-4 h-4 shrink-0"
            style={{ color: shiftOpen ? 'var(--status-online)' : 'var(--text-muted)' }}
          />
          <div className="flex-1 min-w-0">
            <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {latestShift
                ? shiftOpen
                  ? english
                    ? `Shift Open · Started ${timeOnly(latestShift.startedAt)}`
                    : `حالة الشيفت: مفتوح · بدأ الساعة ${timeOnly(latestShift.startedAt)}`
                  : english
                    ? `Shift Closed · Started ${timeOnly(latestShift.startedAt)} · Closed ${timeOnly(
                        latestShift.closedAt || latestShift.startedAt
                      )}`
                    : `حالة الشيفت: مغلق · بدأ ${timeOnly(latestShift.startedAt)} · أُغلق ${timeOnly(
                        latestShift.closedAt || latestShift.startedAt
                      )}`
                : english
                  ? 'No shift recorded yet'
                  : 'لا يوجد شيفت مسجل للفرع'}
            </div>
            {latestShift?.userName && (
              <div style={{ color: 'var(--text-muted)' }}>
                {english ? 'Cashier / User:' : 'الموظف:'} {latestShift.userName}
              </div>
            )}
          </div>
        </div>

        <div
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border glass-card text-xs"
          style={{ borderColor: 'var(--border)' }}
        >
          <div>
            <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {english ? 'Branch:' : 'الفرع الحالي:'} {activeBranchObj?.name || selectedBranch || '—'}
            </div>
            <div style={{ color: 'var(--text-muted)' }}>
              {english ? 'Last sync:' : 'حالة مزامنة البيانات:'}{' '}
              {summary?.lastSync ? formatDateTime(summary.lastSync) : english ? 'Synced' : 'متزامن'}
            </div>
          </div>
          <span
            className="px-2.5 py-1 rounded-full text-[11px] font-semibold"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--status-online) 16%, transparent)',
              color: 'var(--status-online)',
            }}
          >
            {activeBranchObj?.online
              ? english
                ? 'Branch Online'
                : 'متصل'
              : english
                ? 'Synced'
                : 'مزامن'}
          </span>
        </div>
      </div>

      {error && (
        <div
          className="p-4 rounded-xl border text-sm glass-card"
          style={{
            borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)',
            color: 'var(--status-error)',
          }}
        >
          {error}
        </div>
      )}

      {/* NetSalesCard */}
      <div
        className="rounded-[20px] p-5 border glass-card"
        style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--status-online)' }} />
            <span>{tr(english, 'محدّث الآن', 'Updated now')}</span>
          </div>
          <span className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
            {selectedBranch}
          </span>
        </div>

        <p className="text-xs mt-2.5" style={{ color: 'var(--text-muted)' }}>
          {tr(english, 'صافي مبيعات اليوم (بعد المرتجعات)', "Today's net sales (after returns)")}
        </p>
        <div className="text-3xl font-bold mt-0.5" style={{ color: 'var(--gold)' }}>
          {money(summary?.todaySales ?? 0)} {tr(english, 'ج.م', 'EGP')}
        </div>

        <div className="flex items-end justify-between gap-2 mt-4 h-14">
          <div className="flex items-end gap-1.5 h-12">
            {sevenDays.slice(-7).map((d, idx) => {
              const dayTotal = Number(d?.total) || 0;
              const hPct = Math.max(8, Math.round((dayTotal / maxDayVal) * 100));
              return (
                <div key={d?.day || idx} className="flex flex-col items-center gap-1 h-full justify-end">
                  <div
                    title={`${d?.day || ''}: ${money(dayTotal)}`}
                    className="w-5 rounded-t"
                    style={{
                      height: `${hPct}%`,
                      backgroundColor: 'color-mix(in srgb, var(--gold) 80%, transparent)',
                    }}
                  />
                </div>
              );
            })}
          </div>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {summary?.todayInvoices ?? 0} {tr(english, 'فاتورة', 'invoices')}
          </span>
        </div>
      </div>

      {/* Quick overview matching all Home requirements */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'نظرة سريعة', 'Quick overview')}
          </h3>
          <button
            type="button"
            onClick={onOpenReports}
            className="text-sm font-medium cursor-pointer hover:underline"
            style={{ color: 'var(--gold)' }}
          >
            {tr(english, 'عرض التقارير', 'View reports')}
          </button>
        </div>

        {summary && (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
            {[
              {
                label: tr(english, 'مبيعات اليوم', "Today's sales"),
                value: `${money(summary.todayGrossSales ?? summary.todaySales ?? 0)}`,
                sub: `${summary.todayInvoices ?? 0} ${tr(english, 'فاتورة', 'invoices')}`,
                icon: TrendingUp,
                accent: 'var(--cyan)',
              },
              {
                label: tr(english, 'مشتريات اليوم', "Today's purchases"),
                value: `${money(summary.todayPurchasesTotal ?? 0)}`,
                sub: `${summary.purchaseInvoices ?? 0} ${tr(english, 'فواتير استلام', 'invoices')}`,
                icon: Receipt,
                accent: 'var(--gold)',
              },
              {
                label: tr(english, 'إجمالي المصروفات', 'Total expenses'),
                value: money(summary.todayExpenses ?? 0),
                sub: tr(english, 'مصروفات اليوم', "Today's entries"),
                icon: Wallet,
                accent: 'var(--status-error)',
              },
              {
                label: tr(english, 'المنتجات', 'Products'),
                value: String(summary.products ?? 0),
                sub: tr(english, 'منتج نشط', 'active products'),
                icon: Package,
                accent: 'var(--cyan)',
              },
              {
                label: tr(english, 'الفروع', 'Branches'),
                value: String(branches.length),
                sub: tr(english, `${status?.connected ?? 0} متصل`, `${status?.connected ?? 0} online`),
                icon: Store,
                accent: 'var(--status-online)',
              },
            ].map((tile) => {
              const Icon = tile.icon;
              return (
                <div
                  key={tile.label}
                  className="rounded-2xl p-4 border space-y-1 glass-card"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center mb-2"
                    style={{ backgroundColor: `color-mix(in srgb, ${tile.accent} 16%, transparent)` }}
                  >
                    <Icon className="w-4 h-4" style={{ color: tile.accent }} />
                  </div>
                  <div className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
                    {tile.value}
                  </div>
                  <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    {tile.label}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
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
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              {tr(english, 'أحدث حركة', 'Latest activity')}
            </h3>
            <button
              type="button"
              onClick={onOpenReports}
              className="text-sm font-medium cursor-pointer hover:underline"
              style={{ color: 'var(--gold)' }}
            >
              {tr(english, 'السجل الكامل', 'Full log')}
            </button>
          </div>

          {recentSales.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'لا توجد حركة بعد', 'No activity yet')}
            </p>
          ) : (
            <div className="space-y-2">
              {recentSales.slice(0, 5).map((sale, idx) => (
                <div
                  key={`${sale?.invoice || 'sale'}-${idx}`}
                  className="flex items-center gap-3 p-3 rounded-[14px] border glass-card"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div
                    className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: `color-mix(in srgb, ${
                        sale?.isReturn ? 'var(--status-error)' : 'var(--status-online)'
                      } 18%, transparent)`,
                    }}
                  >
                    <Receipt
                      className="w-4 h-4"
                      style={{ color: sale?.isReturn ? 'var(--status-error)' : 'var(--status-online)' }}
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                      {sale?.isReturn
                        ? tr(english, 'مرتجع فاتورة مبيعات', 'Sales return')
                        : tr(english, 'فاتورة مبيعات', 'Sales invoice')}
                    </div>
                    <div className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                      #{sale?.invoice || '—'} · {sale?.time || '—'}
                    </div>
                  </div>
                  <div
                    className="text-sm font-bold shrink-0"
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
