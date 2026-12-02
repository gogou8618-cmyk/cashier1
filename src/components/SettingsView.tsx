import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { createClient, logout } from '../api';
import { tr } from '../i18n';
import type { SessionData, StatusResponse, SyncLogEntry } from '../types';
import { formatDateTime } from '../utils/events';
import { canAccessSettings } from '../utils/permissions';
import { DesktopIcon } from './DesktopIcon';
import { PWAInstallButton } from './PWAInstallButton';

interface Props {
  session: SessionData;
  english: boolean;
  onSessionUpdate: (s: SessionData | null) => void;
  onLoggedOut: () => void;
}

export const SettingsView: React.FC<Props> = ({ session, english, onSessionUpdate, onLoggedOut }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [online, setOnline] = useState(true);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [logs, setLogs] = useState<SyncLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const allowed = canAccessSettings(session.role);

  const load = useCallback(async () => {
    if (!allowed) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [ok, st, logRes] = await Promise.all([
        client.health().catch(() => false),
        client.status(),
        client.syncLogs(undefined, 60),
      ]);
      setOnline(ok);
      setStatus(st);
      setLogs(logRes.log);
    } catch (err) {
      setOnline(false);
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر فحص الاتصال', 'Connection check failed'));
    } finally {
      setLoading(false);
    }
  }, [allowed, client, english]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSignOut = async () => {
    setSigningOut(true);
    await logout(session);
    setSigningOut(false);
    onLoggedOut();
  };

  if (!allowed) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <div className="rounded-2xl p-6 border glass-card text-center space-y-2">
          <h2 className="text-lg font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'الإعدادات والمزامنة لصاحب الشركة أو مدير النظام فقط', 'Settings & Sync is restricted to Owner or Admin')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'هذا الحساب لا يملك صلاحية الوصول إلى صفحة الإعدادات والمزامنة.', 'This account does not have permission to access Settings & Sync.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'الإعدادات والمزامنة', 'Settings & Sync')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'بيانات الحساب والشركة ورابط السيرفر وحالة الاتصال وسجل أخطاء المزامنة', 'Account, company info, server connection, sync health & logs')}
          </p>
        </div>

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

      {/* Info cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-2xl p-5 border glass-card-gold space-y-3">
          <h3 className="text-sm font-extrabold" style={{ color: 'var(--gold)' }}>{tr(english, 'بيانات الحساب والشركة', 'Account & Company')}</h3>
          <div className="space-y-2 text-xs">
            <div className="flex justify-between items-center p-2.5 rounded-xl glass-inset">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'المستخدم:', 'Account:')}</span>
              <span className="font-bold">{session.displayName} (@{session.username})</span>
            </div>
            <div className="flex justify-between items-center p-2.5 rounded-xl glass-inset">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'الصلاحية:', 'Role:')}</span>
              <span className="font-bold" style={{ color: 'var(--cyan)' }}>{session.role || 'Owner'}</span>
            </div>
            <div className="flex justify-between items-center p-2.5 rounded-xl glass-inset">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'الشركة:', 'Company:')}</span>
              <span className="font-bold" style={{ color: 'var(--gold)' }}>
                {status?.companyName || session.companyName || session.companyCode} ({session.companyCode})
              </span>
            </div>
            <div className="flex justify-between items-center p-2.5 rounded-xl glass-inset">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'عدد الفروع:', 'Branches:')}</span>
              <span className="font-extrabold tabular-nums">{status?.branches.length ?? 0}</span>
            </div>
          </div>
        </div>

        <div className="rounded-2xl p-5 border glass-card space-y-3">
          <h3 className="text-sm font-extrabold" style={{ color: 'var(--cyan)' }}>{tr(english, 'الاتصال والمزامنة', 'Connection & Sync')}</h3>
          <div className="space-y-2 text-xs">
            <div className="flex justify-between items-center p-2.5 rounded-xl glass-inset">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'حالة السيرفر:', 'Server Status:')}</span>
              <span className="inline-flex items-center gap-1.5 font-extrabold" style={{ color: online ? 'var(--status-online)' : 'var(--status-error)' }}>
                {online ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
                {online ? 'Online' : 'Offline'}
              </span>
            </div>
            <div className="flex justify-between items-center gap-2 p-2.5 rounded-xl glass-inset">
              <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>{tr(english, 'رابط السيرفر:', 'Server URL:')}</span>
              <span className="font-mono truncate">{session.serverUrl}</span>
            </div>
            <div className="flex justify-between items-center p-2.5 rounded-xl glass-inset">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'آخر مزامنة عامة:', 'Last General Sync:')}</span>
              <span className="font-mono">{status?.lastGeneralSync ? formatDateTime(status.lastGeneralSync) : '—'}</span>
            </div>
            <div className="flex justify-between items-center p-2.5 rounded-xl glass-inset">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'أخطاء اليوم:', 'Errors Today:')}</span>
              <span className="font-extrabold tabular-nums" style={{ color: (status?.usage?.today.errors ?? 0) > 0 ? 'var(--status-error)' : 'var(--status-online)' }}>
                {status?.usage?.today.errors ?? 0}
              </span>
            </div>
          </div>
        </div>
      </div>

      {error && <div className="p-3.5 rounded-2xl border text-xs font-semibold glass-card" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>{error}</div>}

      {/* Sync Log & Errors Table */}
      <div className="rounded-2xl border glass-card overflow-hidden">
        <div className="px-5 py-3.5 border-b flex items-center justify-between" style={{ borderColor: 'var(--hairline)' }}>
          <h3 className="text-sm font-extrabold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'سجل المزامنة والأخطاء', 'Sync Log & Errors')}
          </h3>
          <span className="text-xs font-bold tabular-nums" style={{ color: 'var(--text-muted)' }}>{logs.length}</span>
        </div>
        <div className="overflow-x-auto max-h-80 overflow-y-auto">
          <table className="w-full text-xs glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'الوقت', 'Time')}</th>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'الاتجاه / النوع', 'Direction / Entity')}</th>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'الحالة', 'Result')}</th>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'التفاصيل', 'Detail')}</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr><td colSpan={5} className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>{tr(english, 'لا توجد سجلات مزامنة', 'No sync logs')}</td></tr>
              ) : (
                logs.map((entry) => {
                  const isErr = entry.result !== 'ok';
                  return (
                    <tr key={entry.id}>
                      <td className="py-2.5 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime(entry.ts)}</td>
                      <td className="py-2.5 px-4 font-mono">{entry.branch_code || '—'}</td>
                      <td className="py-2.5 px-4">{entry.direction} {entry.entity_type ? `· ${entry.entity_type}` : ''}</td>
                      <td className="py-2.5 px-4 font-bold" style={{ color: isErr ? 'var(--status-error)' : 'var(--status-online)' }}>
                        {entry.result}
                      </td>
                      <td className="py-2.5 px-4" style={{ color: 'var(--text-primary)' }}>{entry.detail || '—'}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <PWAInstallButton english={english} />

      {/* Sign Out Button */}
      <button
        type="button"
        onClick={handleSignOut}
        disabled={signingOut}
        className="w-full py-3.5 rounded-2xl font-extrabold text-sm cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50 btn-glass"
        style={{
          borderColor: 'color-mix(in srgb, var(--status-error) 50%, var(--border))',
          color: 'var(--status-error)',
        }}
      >
        <DesktopIcon name="logout" size={18} />
        <span>{tr(english, 'تسجيل الخروج', 'Sign out')}</span>
      </button>
    </div>
  );
};
