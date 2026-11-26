import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { createClient, logout } from '../api';
import { tr } from '../i18n';
import type { SessionData, StatusResponse, SyncLogEntry } from '../types';
import { formatDateTime } from '../utils/events';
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

  const load = useCallback(async () => {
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
  }, [client, english]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSignOut = async () => {
    setSigningOut(true);
    await logout(session);
    setSigningOut(false);
    onLoggedOut();
  };

  return (
    <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'الإعدادات والمزامنة', 'Settings & Sync')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'بيانات الحساب والشركة ورابط السيرفر وحالة الاتصال وسجل أخطاء المزامنة', 'Account, company info, server connection, sync health & logs')}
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

      {/* Info cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-2xl p-5 border glass-card space-y-3" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-sm font-bold" style={{ color: 'var(--gold)' }}>{tr(english, 'بيانات الحساب والشركة', 'Account & Company')}</h3>
          <div className="space-y-2 text-xs">
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'المستخدم:', 'Account:')}</span>
              <span className="font-bold">{session.displayName} (@{session.username})</span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'الصلاحية:', 'Role:')}</span>
              <span className="font-semibold" style={{ color: 'var(--cyan)' }}>{session.role || 'Owner'}</span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'الشركة:', 'Company:')}</span>
              <span className="font-bold" style={{ color: 'var(--gold)' }}>
                {status?.companyName || session.companyName || session.companyCode} ({session.companyCode})
              </span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'عدد الفروع:', 'Branches:')}</span>
              <span className="font-bold">{status?.branches.length ?? 0}</span>
            </div>
          </div>
        </div>

        <div className="rounded-2xl p-5 border glass-card space-y-3" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-sm font-bold" style={{ color: 'var(--cyan)' }}>{tr(english, 'الاتصال والمزامنة', 'Connection & Sync')}</h3>
          <div className="space-y-2 text-xs">
            <div className="flex justify-between items-center">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'حالة السيرفر:', 'Server Status:')}</span>
              <span className="inline-flex items-center gap-1.5 font-bold" style={{ color: online ? 'var(--status-online)' : 'var(--status-error)' }}>
                {online ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
                {online ? 'Online' : 'Offline'}
              </span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'رابط السيرفر:', 'Server URL:')}</span>
              <span className="font-mono">{session.serverUrl}</span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'آخر مزامنة عامة:', 'Last General Sync:')}</span>
              <span className="font-mono">{status?.lastGeneralSync ? formatDateTime(status.lastGeneralSync) : '—'}</span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'أخطاء اليوم:', 'Errors Today:')}</span>
              <span className="font-bold" style={{ color: (status?.usage?.today.errors ?? 0) > 0 ? 'var(--status-error)' : 'var(--status-online)' }}>
                {status?.usage?.today.errors ?? 0}
              </span>
            </div>
          </div>
        </div>
      </div>

      {error && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-error)', color: 'var(--status-error)' }}>{error}</div>}

      {/* Sync Log & Errors Table */}
      <div className="rounded-2xl border glass-card overflow-hidden" style={{ borderColor: 'var(--border)' }}>
        <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'سجل المزامنة والأخطاء', 'Sync Log & Errors')}
          </h3>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{logs.length}</span>
        </div>
        <div className="overflow-x-auto max-h-80 overflow-y-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                <th className="py-2.5 px-3 text-start">{tr(english, 'الوقت', 'Time')}</th>
                <th className="py-2.5 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-2.5 px-3 text-start">{tr(english, 'الاتجاه / النوع', 'Direction / Entity')}</th>
                <th className="py-2.5 px-3 text-start">{tr(english, 'الحالة', 'Result')}</th>
                <th className="py-2.5 px-3 text-start">{tr(english, 'التفاصيل', 'Detail')}</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr><td colSpan={5} className="py-6 text-center" style={{ color: 'var(--text-muted)' }}>{tr(english, 'لا توجد سجلات مزامنة', 'No sync logs')}</td></tr>
              ) : (
                logs.map((entry) => {
                  const isErr = entry.result !== 'ok';
                  return (
                    <tr key={entry.id} className="border-b" style={{ borderColor: 'color-mix(in srgb, var(--border) 45%, transparent)' }}>
                      <td className="py-2 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime(entry.ts)}</td>
                      <td className="py-2 px-3 font-mono">{entry.branch_code || '—'}</td>
                      <td className="py-2 px-3">{entry.direction} {entry.entity_type ? `· ${entry.entity_type}` : ''}</td>
                      <td className="py-2 px-3 font-bold" style={{ color: isErr ? 'var(--status-error)' : 'var(--status-online)' }}>
                        {entry.result}
                      </td>
                      <td className="py-2 px-3" style={{ color: 'var(--text-primary)' }}>{entry.detail || '—'}</td>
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
        className="w-full py-3 rounded-xl font-bold text-sm border cursor-pointer flex items-center justify-center gap-2 transition-opacity hover:opacity-90 disabled:opacity-50 glass-card"
        style={{
          borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)',
          color: 'var(--status-error)',
        }}
      >
        <DesktopIcon name="logout" size={18} />
        <span>{tr(english, 'تسجيل الخروج', 'Sign out')}</span>
      </button>
    </div>
  );
};
