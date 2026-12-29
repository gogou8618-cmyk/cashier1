import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FileUp, FolderOpen, Moon, RefreshCw, RotateCcw, Sun, Wifi, WifiOff, X } from 'lucide-react';
import { createClient, logout } from '../api';
import { tr, trErrMessage } from '../i18n';
import type { SessionData, StatusResponse, SyncLogEntry } from '../types';
import { formatDateTime12 } from '../utils/events';
import { canAccessSettings } from '../utils/permissions';
import { connectSerialCashDrawer, isWebSerialSupported, openCashDrawerAfterSale } from '../utils/posHardware';
import { DesktopIcon } from './DesktopIcon';
import { PWAInstallButton } from './PWAInstallButton';
import { DEFAULT_RECEIPT_SETTINGS, loadReceiptSettings, saveReceiptSettings, type WindowsReceiptSettings } from './windows/receiptConfig';

interface Props {
  session: SessionData;
  english: boolean;
  darkTheme?: boolean;
  onToggleTheme?: () => void;
  onSessionUpdate: (s: SessionData | null) => void;
  onLoggedOut: () => void;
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

export const SettingsView: React.FC<Props> = ({
  session,
  english,
  darkTheme = true,
  onToggleTheme,
  onSessionUpdate,
  onLoggedOut,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [online, setOnline] = useState(true);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [logs, setLogs] = useState<SyncLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  // Full editable Sync settings matching Windows DesktopSettingsPanel
  const [pairingCode, setPairingCode] = useState('');
  const [serverUrl, setServerUrl] = useState(session.serverUrl || window.location.origin);
  const [companyCode, setCompanyCode] = useState(session.companyCode || '');
  const [branchCode, setBranchCode] = useState(session.branchCode || '');
  const [syncKey, setSyncKey] = useState('');
  const [multiCashier, setMultiCashier] = useState(true);
  const [receipt, setReceipt] = useState<WindowsReceiptSettings>(() => loadReceiptSettings());
  const [resetReceiptConfirm, setResetReceiptConfirm] = useState(false);

  const keyFileRef = useRef<HTMLInputElement | null>(null);
  const logoFileRef = useRef<HTMLInputElement | null>(null);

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
      setError(trErrMessage(english, err, 'تعذّر فحص الاتصال', 'Connection check failed'));
    } finally {
      setLoading(false);
    }
  }, [allowed, client, english]);

  useEffect(() => {
    load();
  }, [load]);

  const testConnection = async () => {
    setError(null);
    try {
      const ok = await client.health();
      setOnline(ok);
      setStatusText(
        ok
          ? tr(english, 'الاتصال بالخادم ناجح ✓', 'Server connection successful ✓')
          : tr(english, 'الخادم غير متاح حالياً.', 'Server unavailable.')
      );
    } catch (err) {
      setOnline(false);
      setError(trErrMessage(english, err, 'تعذر الاتصال', 'Connection failed'));
    }
  };

  const quickLink = async () => {
    const decoded = decodePairingCode(pairingCode);
    if (!decoded) {
      setError(tr(english, 'كود الربط غير صحيح، يجب أن يبدأ بـ CGPAIR1:.', 'Invalid pairing code (must start with CGPAIR1:).'));
      return;
    }
    setServerUrl(decoded.url);
    setCompanyCode(decoded.company);
    setBranchCode(decoded.branch);
    setSyncKey(decoded.key);
    setPairingCode('');
    onSessionUpdate({
      ...session,
      serverUrl: decoded.url,
      companyCode: decoded.company,
      branchCode: decoded.branch,
    });
    setStatusText(tr(english, `تم ربط وحفظ بيانات الفرع (${decoded.branch}).`, `Branch ${decoded.branch} linked and saved.`));
    await testConnection();
  };

  const handleSaveSettings = () => {
    onSessionUpdate({
      ...session,
      serverUrl: serverUrl.trim() || window.location.origin,
      companyCode: companyCode.trim().toUpperCase() || session.companyCode,
      branchCode: branchCode.trim().toUpperCase() || session.branchCode,
    });
    setStatusText(tr(english, `تم حفظ الإعدادات (${formatDateTime12(new Date().toISOString(), english)}).`, 'Settings saved.'));
  };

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
            {tr(english, 'الربط بين الفروع، اختبار الاتصال، إعدادات الطابعة والدرج وتصميم الفاتورة', 'Branch pairing, sync controls, thermal printer, cash drawer & receipt designer')}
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
              <span style={{ color: 'var(--text-muted)' }}>{tr(english, 'حالة السيرفر:', 'Server Status:')}</span>
              <span className="inline-flex items-center gap-1.5 font-extrabold" style={{ color: online ? 'var(--status-online)' : 'var(--status-error)' }}>
                {online ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
                {online ? tr(english, 'متصل', 'Online') : tr(english, 'غير متصل', 'Offline')}
              </span>
            </div>
          </div>
        </div>

        {/* Quick Pairing Box */}
        <div className="rounded-2xl p-5 border glass-card space-y-3">
          <h3 className="text-sm font-extrabold flex items-center gap-1.5" style={{ color: 'var(--gold)' }}>
            <DesktopIcon name="cloud" size={16} />
            <span>{tr(english, 'ربط سريع من فرع آخر', 'Quick Branch Pairing')}</span>
          </h3>
          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'الصق كود الربط (CGPAIR1:...) المنسوخ من صفحة الفروع واضغط ربط تلقائي.', 'Paste a CGPAIR1: pairing code from the Branches page and tap Auto-link.')}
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
      </div>

      {/* Sync Config Card */}
      <div className="rounded-2xl p-5 border glass-card space-y-3.5">
        <h3 className="text-base font-extrabold" style={{ color: 'var(--cyan)' }}>
          {tr(english, 'إعداد المزامنة والخادم', 'Sync & Server Configuration')}
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'رابط الخادم', 'Server URL')}</div>
            <input dir="ltr" type="text" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
          </div>
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'كود الشركة', 'Company code')}</div>
            <input dir="ltr" type="text" value={companyCode} onChange={(e) => setCompanyCode(e.target.value.toUpperCase())} className="w-full h-9 rounded-xl px-3 outline-none glass-input font-mono" />
          </div>
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'كود الفرع', 'Branch code')}</div>
            <input dir="ltr" type="text" value={branchCode} onChange={(e) => setBranchCode(e.target.value.toUpperCase())} className="w-full h-9 rounded-xl px-3 outline-none glass-input font-mono" />
          </div>
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'مفتاح المزامنة', 'Sync key')}</div>
            <div className="flex items-center gap-2">
              <input dir="ltr" type="password" value={syncKey} onChange={(e) => setSyncKey(e.target.value)} className="flex-1 h-9 rounded-xl px-3 outline-none glass-input font-mono" />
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
                    setStatusText(tr(english, `تم استيراد المفتاح (${txt.length} حرف).`, `Imported key (${txt.length} chars).`));
                  }
                  e.target.value = '';
                }}
              />
              <button type="button" onClick={() => keyFileRef.current?.click()} className="inline-flex items-center gap-1 px-3 h-9 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{tr(english, 'ملف', 'File')}</span>
              </button>
            </div>
          </div>
        </div>

        <label className="flex items-start gap-2 text-xs cursor-pointer">
          <input type="checkbox" checked={multiCashier} onChange={(e) => setMultiCashier(e.target.checked)} className="mt-0.5 accent-amber-400" />
          <span>{tr(english, 'تفعيل مشاركة رصيد المخزن بين أكثر من جهاز على نفس الفرع', 'Enable multi-terminal shared branch stock')}</span>
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={handleSaveSettings} className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
            {tr(english, 'حفظ الإعدادات', 'Save settings')}
          </button>
          <button type="button" onClick={load} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
            {tr(english, 'مزامنة الآن', 'Sync now')}
          </button>
          <button type="button" onClick={testConnection} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
            {tr(english, 'اختبار الاتصال', 'Test connection')}
          </button>
          {onToggleTheme && (
            <button type="button" onClick={onToggleTheme} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass" style={{ color: 'var(--gold)' }}>
              {darkTheme ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{darkTheme ? tr(english, 'الوضع الفاتح', 'Light mode') : tr(english, 'الوضع الداكن', 'Dark mode')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Receipt & Printer Settings */}
      <div className="rounded-2xl p-5 border glass-card space-y-4">
        <div>
          <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'إعدادات الفاتورة والطابعة والدرج', 'Receipt, Printer & Cash Drawer')}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'تخصيص بيانات المحل وعرض الورق والطابعة وتجربة فتح درج الكاشير', 'Customize store details, paper width, logo, and drawer settings')}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'اسم المحل', 'Store name')}</div>
            <input type="text" value={receipt.storeName} onChange={(e) => setReceipt({ ...receipt, storeName: e.target.value })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
          </div>
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'العنوان', 'Address')}</div>
            <input type="text" value={receipt.storeAddress} onChange={(e) => setReceipt({ ...receipt, storeAddress: e.target.value })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
          </div>
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الهاتف', 'Phone')}</div>
            <input type="text" value={receipt.storePhone} onChange={(e) => setReceipt({ ...receipt, storePhone: e.target.value })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
          </div>
          <div>
            <div className="font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'عرض الورق (مم)', 'Paper width (mm)')}</div>
            <input type="number" value={receipt.paperWidthMm} onChange={(e) => setReceipt({ ...receipt, paperWidthMm: Number(e.target.value) || 80 })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {receipt.logoDataUrl && (
            <img src={receipt.logoDataUrl} alt="Logo" className="w-10 h-10 rounded-xl border object-contain bg-white p-1" style={{ borderColor: 'var(--border)' }} />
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
                  const next = { ...receipt, logoDataUrl: typeof reader.result === 'string' ? reader.result : '' };
                  setReceipt(next);
                  saveReceiptSettings(next);
                  setStatusText(tr(english, 'تم تحديث شعار الفاتورة.', 'Receipt logo saved.'));
                };
                reader.readAsDataURL(f);
              }
              e.target.value = '';
            }}
          />
          <button type="button" onClick={() => logoFileRef.current?.click()} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
            <FileUp className="w-3.5 h-3.5" />
            <span>{tr(english, 'تغيير الشعار', 'Upload logo')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              saveReceiptSettings(receipt);
              setStatusText(tr(english, 'تم حفظ تصميم الفاتورة والطابعة.', 'Receipt settings saved.'));
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{tr(english, 'حفظ إعدادات الفاتورة', 'Save receipt design')}</span>
          </button>
          {isWebSerialSupported() && (
            <button
              type="button"
              onClick={async () => {
                const res = await connectSerialCashDrawer();
                setStatusText(res.message);
              }}
              className="px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
            >
              {tr(english, 'ربط درج USB/COM', 'Connect USB/COM Drawer')}
            </button>
          )}
          <button
            type="button"
            onClick={async () => {
              saveReceiptSettings(receipt);
              const res = await openCashDrawerAfterSale({ ...receipt, autoOpenCashDrawer: true });
              setStatusText(
                res.triggered
                  ? tr(english, 'تم إرسال أمر فتح الدرج.', 'Cash drawer pulse sent.')
                  : tr(english, 'تم تجهيز أمر فتح الدرج.', 'Drawer trigger prepared.')
              );
            }}
            className="px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
          >
            {tr(english, 'تجربة فتح الدرج', 'Test Open Drawer')}
          </button>
          <button
            type="button"
            onClick={() => setResetReceiptConfirm(true)}
            className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{tr(english, 'استعادة الافتراضي', 'Reset defaults')}</span>
          </button>
        </div>
      </div>

      {statusText && (
        <div className="p-3.5 rounded-2xl border text-xs font-bold glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-online) 50%, transparent)', color: 'var(--status-online)' }}>
          <span>{statusText}</span>
          <button type="button" onClick={() => setStatusText(null)} className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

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
                      <td className="py-2.5 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(entry.ts, english)}</td>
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

      {/* Solid Android Confirmation Modal */}
      {resetReceiptConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setResetReceiptConfirm(false)}>
          <div className="w-full max-w-sm rounded-3xl p-6 border mobile-modal space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
                {tr(english, 'استعادة الإعدادات الافتراضية', 'Reset Receipt Defaults')}
              </h3>
              <button type="button" onClick={() => setResetReceiptConfirm(false)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed">
              {tr(english, 'هل تريد إرجاع إعدادات الفاتورة والطابعة إلى الوضع الافتراضي؟', 'Reset receipt and printer settings to defaults?')}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setResetReceiptConfirm(false)} className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer btn-glass">
                {tr(english, 'لا', 'No')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const fresh = { ...DEFAULT_RECEIPT_SETTINGS };
                  setReceipt(fresh);
                  saveReceiptSettings(fresh);
                  setResetReceiptConfirm(false);
                  setStatusText(tr(english, 'تمت استعادة إعدادات الفاتورة الافتراضية.', 'Receipt defaults restored.'));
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
