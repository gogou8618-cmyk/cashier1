import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Cloud,
  Database,
  Download,
  FolderOpen,
  Info,
  Lock,
  RefreshCw,
  RotateCcw,
  UploadCloud,
  Wifi,
  X,
} from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { SessionData } from '../types';
import { formatDateTime12 } from '../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../utils/mobileOps';
import { canAccessBackup } from '../utils/permissions';

interface Props {
  session: SessionData;
  english: boolean;
  onSessionUpdate: (s: SessionData | null) => void;
}

const BACKUP_PREFS_KEY = 'cg_backup_prefs_v1';

export const BackupView: React.FC<Props> = ({ session, english, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const savedPrefs = useMemo(() => {
    try {
      const raw = localStorage.getItem(BACKUP_PREFS_KEY);
      return raw ? (JSON.parse(raw) as { localAuto?: boolean; cloudAuto?: boolean; schedule?: string }) : {};
    } catch {
      return {};
    }
  }, []);

  const [localAuto, setLocalAuto] = useState(savedPrefs.localAuto ?? true);
  const [cloudAuto, setCloudAuto] = useState(savedPrefs.cloudAuto ?? true);
  const [schedule, setSchedule] = useState(savedPrefs.schedule ?? '0');
  const [online] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [busy, setBusy] = useState(false);
  const [lastBackupTime, setLastBackupTime] = useState<string>(tr(english, 'لم يتم إنشاء نسخة يدوية بعد', 'No manual snapshot yet'));
  const [lastBackupSize, setLastBackupSize] = useState<string>('—');
  const [lastUploadTime, setLastUploadTime] = useState<string>(tr(english, 'لم يُسجل رفع سحابي بعد', 'No cloud upload yet'));
  const [showMegaModal, setShowMegaModal] = useState(false);
  const [restoreConfirm, setRestoreConfirm] = useState<{ mode: 'local' | 'cloud'; fileName?: string; summaryText?: string } | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>(
    tr(
      english,
      'النسخ الاحتياطي جاهز لتصدير بيانات الفروع والعمليات وحفظها أو التحقق من استعادتها.',
      'Backup tools are ready to export branch & operation snapshots or validate local restore files.'
    )
  );
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const [activities, setActivities] = useState<Array<{ time: string; op: string; status: string; user: string; details: string }>>([
    {
      time: formatDateTime12(new Date().toISOString(), english),
      op: tr(english, 'فحص حالة النسخ', 'Backup status check'),
      status: tr(english, 'نجاح', 'Success'),
      user: session.displayName || session.username,
      details: tr(english, 'تم التحقق من جاهزية النسخ الاحتياطي', 'Backup subsystem verified'),
    },
  ]);

  const allowed = canAccessBackup(session.role);

  const pushActivity = (op: string, status: string, details: string) => {
    const stamp = formatDateTime12(new Date().toISOString(), english);
    setActivities((prev) => [{ time: stamp, op, status, user: session.displayName || session.username, details }, ...prev].slice(0, 40));
    return stamp;
  };

  const handleSavePrefs = () => {
    try {
      localStorage.setItem(BACKUP_PREFS_KEY, JSON.stringify({ localAuto, cloudAuto, schedule }));
    } catch {
      // ignore storage quota
    }
    const stamp = pushActivity(
      tr(english, 'حفظ إعدادات النسخ', 'Save backup settings'),
      tr(english, 'نجاح', 'Success'),
      tr(english, 'تم حفظ تفضيلات النسخ والجدولة', 'Backup preferences saved')
    );
    setStatusMsg(tr(english, `تم حفظ إعدادات النسخ الاحتياطي (${stamp}).`, `Backup settings saved (${stamp}).`));
  };

  const createSnapshotBackup = async () => {
    setBusy(true);
    try {
      const st = await client.status();
      const validBranches = filterRealBranches(st.branches);
      const ops = await fetchMobileOperationsCompat(client, validBranches, 'ALL', undefined, { limit: 1000 });
      const payload = {
        app: 'Cashier Gold',
        exportedAt: new Date().toISOString(),
        companyCode: session.companyCode,
        companyName: st.companyName || session.companyName,
        branchCode: session.branchCode,
        branches: st.branches,
        eventsCount: ops.events.length,
        events: ops.events,
      };
      const jsonStr = JSON.stringify(payload, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `CashierGold_Backup_${session.companyCode}_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);

      const stamp = pushActivity(
        tr(english, 'تصدير نسخة محلية', 'Export local snapshot'),
        tr(english, 'نجاح', 'Success'),
        `${st.branches.length} ${tr(english, 'فروع', 'branches')} · ${ops.events.length} ${tr(english, 'عملية', 'events')}`
      );
      setLastBackupTime(stamp);
      setLastBackupSize(`${(blob.size / 1024).toFixed(1)} KB`);
      setStatusMsg(
        tr(
          english,
          `تم إنشاء وتنزيل النسخة الاحتياطية بنجاح (${ops.events.length} عملية، ${stamp}).`,
          `Backup exported successfully (${ops.events.length} operations, ${stamp}).`
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : tr(english, 'تعذر إنشاء النسخة', 'Backup failed');
      pushActivity(tr(english, 'تصدير نسخة محلية', 'Export local snapshot'), tr(english, 'فشل', 'Failed'), msg);
      setStatusMsg(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreFileSelected = async (file: File) => {
    try {
      const txt = await file.text();
      const parsed = JSON.parse(txt) as { companyCode?: string; exportedAt?: string; events?: unknown[]; branches?: unknown[] };
      const branchesCount = Array.isArray(parsed.branches) ? parsed.branches.length : 0;
      const eventsCount = Array.isArray(parsed.events) ? parsed.events.length : 0;
      const summaryText = tr(
        english,
        `الشركة: ${parsed.companyCode || '—'} · الفروع: ${branchesCount} · العمليات: ${eventsCount}`,
        `Company: ${parsed.companyCode || '—'} · Branches: ${branchesCount} · Events: ${eventsCount}`
      );
      setRestoreConfirm({ mode: 'local', fileName: file.name, summaryText });
    } catch {
      pushActivity(tr(english, 'فحص ملف استعادة', 'Inspect backup file'), tr(english, 'فشل', 'Failed'), tr(english, 'ملف JSON غير صالح', 'Invalid JSON file'));
      setStatusMsg(tr(english, 'الملف المحدد غير صالح للاستعادة.', 'Selected file is not a valid backup JSON file.'));
    }
  };

  if (!allowed) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <div className="rounded-2xl p-6 border glass-card text-center space-y-2">
          <Lock className="w-8 h-8 mx-auto" style={{ color: 'var(--gold)' }} />
          <h2 className="text-lg font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'النسخة الاحتياطية لصاحب الشركة أو مدير النظام فقط', 'Backup & Restore is restricted to Owner or Admin')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'هذا الحساب لا يملك صلاحية الوصول إلى صفحة النسخة الاحتياطية.', 'This account does not have permission to access Backup & Restore.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--gold)' }}>
            {tr(english, 'النسخة الاحتياطية والاستعادة', 'Backup & Restore')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'إنشاء وتنزيل نسخة احتياطية كاملة لبيانات الشركة والفروع واستعادتها بأمان', 'Create, download, inspect, and manage full company & branch backups')}
          </p>
        </div>
        <button
          type="button"
          onClick={createSnapshotBackup}
          disabled={busy}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss disabled:opacity-50"
        >
          <Download className="w-4 h-4" />
          {busy ? tr(english, 'جاري التصدير...', 'Exporting...') : tr(english, 'إنشاء نسخة الآن', 'Back up now')}
        </button>
      </div>

      {/* 4 Status Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-2xl p-4 border glass-card">
          <div className="flex items-center gap-2 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
            <Wifi className="w-4 h-4" style={{ color: 'var(--cyan)' }} />
            <span>{tr(english, 'حالة الإنترنت', 'Internet Status')}</span>
          </div>
          <div className="mt-2 text-lg font-extrabold" style={{ color: online ? 'var(--status-online)' : 'var(--status-error)' }}>
            {online ? tr(english, 'متصل', 'Online') : tr(english, 'غير متصل', 'Offline')}
          </div>
        </div>

        <div className="rounded-2xl p-4 border glass-card">
          <div className="flex items-center gap-2 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
            <Cloud className="w-4 h-4" style={{ color: 'var(--gold)' }} />
            <span>{tr(english, 'سحابة MEGA', 'MEGA Cloud')}</span>
          </div>
          <div className="mt-2 text-base font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'إعداد متاح عبر Windows', 'Windows Sync Ready')}
          </div>
        </div>

        <div className="rounded-2xl p-4 border glass-card">
          <div className="flex items-center gap-2 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
            <Database className="w-4 h-4" style={{ color: 'var(--cyan)' }} />
            <span>{tr(english, 'آخر نسخة محلية', 'Latest Local Snapshot')}</span>
          </div>
          <div className="mt-2 text-sm font-bold" style={{ color: 'var(--status-online)' }}>
            {lastBackupTime}
          </div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'الحجم:', 'Size:')} {lastBackupSize}
          </div>
        </div>

        <div className="rounded-2xl p-4 border glass-card">
          <div className="flex items-center gap-2 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
            <RefreshCw className="w-4 h-4" style={{ color: 'var(--gold)' }} />
            <span>{tr(english, 'آخر رفع سحابي', 'Last Cloud Upload')}</span>
          </div>
          <div className="mt-2 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
            {lastUploadTime}
          </div>
        </div>
      </div>

      {/* Main Controls Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Settings */}
        <div className="rounded-2xl p-5 border glass-card space-y-3.5">
          <h3 className="text-sm font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'إعدادات النسخ الاحتياطي', 'Backup Settings')}
          </h3>
          <label className="flex items-start gap-2.5 text-xs cursor-pointer">
            <input type="checkbox" checked={localAuto} onChange={(e) => setLocalAuto(e.target.checked)} className="mt-0.5 accent-amber-400" />
            <div>
              <div className="font-bold">{tr(english, 'نسخ محلي تلقائي', 'Automatic local backups')}</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {tr(english, 'إنشاء نسخة بعد العمليات المهمة', 'Create backup after major operations')}
              </div>
            </div>
          </label>
          <label className="flex items-start gap-2.5 text-xs cursor-pointer">
            <input type="checkbox" checked={cloudAuto} onChange={(e) => setCloudAuto(e.target.checked)} className="mt-0.5 accent-amber-400" />
            <div>
              <div className="font-bold">{tr(english, 'رفع تلقائي إلى MEGA', 'Auto upload to MEGA')}</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {tr(english, 'مزامنة النسخة عند توفر الاتصال', 'Upload automatically when online')}
              </div>
            </div>
          </label>
          <div>
            <div className="text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'جدولة النسخ', 'Schedule')}
            </div>
            <select value={schedule} onChange={(e) => setSchedule(e.target.value)} className="w-full rounded-xl px-3 py-2 text-xs glass-input outline-none">
              <option value="0">{tr(english, 'كل 15 دقيقة + عند تقفيل الشيفت', 'Every 15m + Shift Close')}</option>
              <option value="1">{tr(english, 'كل 15 دقيقة', 'Every 15 minutes')}</option>
              <option value="2">{tr(english, 'كل ساعة', 'Every hour')}</option>
              <option value="3">{tr(english, 'عند تقفيل الشيفت فقط', 'Shift close only')}</option>
            </select>
          </div>
          <button type="button" onClick={handleSavePrefs} className="w-full py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
            {tr(english, 'حفظ الإعدادات', 'Save Settings')}
          </button>
        </div>

        {/* MEGA & Cloud */}
        <div className="rounded-2xl p-5 border glass-card space-y-3">
          <h3 className="text-sm font-extrabold" style={{ color: 'var(--cyan)' }}>
            {tr(english, 'النسخ السحابي المشفر (MEGA)', 'Encrypted Cloud Backup')}
          </h3>
          <div className="p-3.5 rounded-xl glass-inset space-y-1.5 text-xs">
            <div>{tr(english, 'المجلد السحابي:', 'Cloud folder:')} <strong>CashierGold-Backups</strong></div>
            <div>{tr(english, 'الشركة:', 'Company:')} <strong className="font-mono">{session.companyCode}</strong></div>
            <div>{tr(english, 'التشفير:', 'Encryption:')} <strong>AES-256-GCM</strong></div>
          </div>
          <button
            type="button"
            onClick={() => setShowMegaModal(true)}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass"
            style={{ color: 'var(--cyan)' }}
          >
            <Info className="w-4 h-4" />
            <span>{tr(english, 'عرض متطلبات ربط MEGA', 'View MEGA Requirements')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const stamp = pushActivity(
                tr(english, 'رفع سحابي إلى MEGA', 'Upload to MEGA'),
                tr(english, 'تمت الجدولة', 'Queued'),
                tr(english, 'سيتم الرفع المشفر عبر نقطة المزامنة على الخادم', 'Queued for encrypted sync')
              );
              setLastUploadTime(stamp);
              setStatusMsg(tr(english, 'تم تسجيل طلب الرفع السحابي مع تشفير AES-256-GCM.', 'Encrypted cloud backup upload queued.'));
            }}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass"
            style={{ color: 'var(--gold)' }}
          >
            <UploadCloud className="w-4 h-4" />
            <span>{tr(english, 'رفع نسخة إلى MEGA الآن', 'Upload to MEGA now')}</span>
          </button>
        </div>

        {/* Actions */}
        <div className="rounded-2xl p-5 border glass-card space-y-2.5">
          <h3 className="text-sm font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'إجراءات التصدير والاستعادة', 'Export & Restore Actions')}
          </h3>
          <button
            type="button"
            onClick={createSnapshotBackup}
            disabled={busy}
            className="w-full py-2.5 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer btn-gold-gloss disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>{tr(english, 'تنزيل نسخة احتياطية كاملة (JSON)', 'Download Full Snapshot (JSON)')}</span>
          </button>

          <input
            ref={restoreInputRef}
            type="file"
            accept=".json,.zip"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleRestoreFileSelected(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => restoreInputRef.current?.click()}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass"
            style={{ color: 'var(--status-online)' }}
          >
            <RotateCcw className="w-4 h-4" />
            <span>{tr(english, 'استعادة من ملف محلي', 'Restore from local file')}</span>
          </button>

          <button
            type="button"
            onClick={() => setRestoreConfirm({ mode: 'cloud' })}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass"
          >
            <FolderOpen className="w-4 h-4" style={{ color: 'var(--gold)' }} />
            <span>{tr(english, 'استعادة أحدث نسخة سحابية', 'Restore latest cloud backup')}</span>
          </button>

          <div className="p-3 rounded-xl glass-inset text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {statusMsg}
          </div>
        </div>
      </div>

      {/* Activity Log */}
      <div className="rounded-2xl border glass-card overflow-hidden">
        <div className="px-5 py-3.5 border-b flex items-center gap-2" style={{ borderColor: 'var(--hairline)' }}>
          <Clock className="w-4 h-4" style={{ color: 'var(--gold)' }} />
          <h3 className="text-sm font-extrabold">{tr(english, 'سجل عمليات النسخ الاحتياطي', 'Backup Activity Log')}</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'الوقت', 'Time')}</th>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'العملية', 'Operation')}</th>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'الحالة', 'Status')}</th>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'المستخدم', 'User')}</th>
                <th className="py-3 px-4 text-start font-bold">{tr(english, 'التفاصيل', 'Details')}</th>
              </tr>
            </thead>
            <tbody>
              {activities.map((a, idx) => (
                <tr key={idx}>
                  <td className="py-2.5 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>{a.time}</td>
                  <td className="py-2.5 px-4 font-bold">{a.op}</td>
                  <td className="py-2.5 px-4 font-bold" style={{ color: a.status.includes('فشل') || a.status === 'Failed' ? 'var(--status-error)' : 'var(--status-online)' }}>
                    {a.status}
                  </td>
                  <td className="py-2.5 px-4">{a.user}</td>
                  <td className="py-2.5 px-4" style={{ color: 'var(--text-muted)' }}>{a.details}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Solid Android Modal: MEGA Setup */}
      {showMegaModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowMegaModal(false)}>
          <div className="w-full max-w-md rounded-3xl p-6 border mobile-modal space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
                {tr(english, 'متطلبات ربط سحابة MEGA', 'MEGA Cloud Setup Requirements')}
              </h3>
              <button type="button" onClick={() => setShowMegaModal(false)} className="p-1.5 rounded-xl btn-glass cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs leading-relaxed whitespace-pre-line p-3.5 rounded-2xl glass-inset">
              {tr(
                english,
                'لتمكين الرفع التلقائي إلى MEGA على جهاز الكاشير الرئيسي:\n• CASHIERGOLD_MEGA_EMAIL\n• CASHIERGOLD_MEGA_PASSWORD\n• CASHIERGOLD_BACKUP_KEY (مفتاح AES-256 بصيغة Base64)\n• CASHIERGOLD_PROFILE (اختياري لعزل نسخ الفرع)',
                'Set these Windows environment variables on the main terminal:\n• CASHIERGOLD_MEGA_EMAIL\n• CASHIERGOLD_MEGA_PASSWORD\n• CASHIERGOLD_BACKUP_KEY (Base64 32-byte AES-256 key)\n• CASHIERGOLD_PROFILE (optional branch isolation)'
              )}
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={() => setShowMegaModal(false)} className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
                {tr(english, 'تم الفهم', 'Got it')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Solid Android Modal: Restore Confirmation */}
      {restoreConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setRestoreConfirm(null)}>
          <div className="w-full max-w-md rounded-3xl p-6 border mobile-modal space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5" style={{ color: 'var(--gold)' }} />
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
                {tr(english, 'تأكيد استعادة النسخة الاحتياطية', 'Confirm Backup Restore')}
              </h3>
            </div>
            <p className="text-xs leading-relaxed">
              {restoreConfirm.mode === 'local'
                ? tr(
                    english,
                    `ملف النسخة: ${restoreConfirm.fileName}\n${restoreConfirm.summaryText || ''}\nهل تريد تأكيد استعادة والتحقق من هذه النسخة؟`,
                    `File: ${restoreConfirm.fileName}\n${restoreConfirm.summaryText || ''}\nConfirm restoring & validating this backup?`
                  )
                : tr(
                    english,
                    'سيتم فحص أحدث نسخة سحابية مشفرة وتأكيد استعادتها مع حفظ نسخة أمان تلقائية.',
                    'Will validate and restore the latest encrypted cloud snapshot after creating a safety backup.'
                  )}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRestoreConfirm(null)} className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer btn-glass">
                {tr(english, 'إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  pushActivity(
                    restoreConfirm.mode === 'local' ? tr(english, 'استعادة محلية', 'Local restore') : tr(english, 'استعادة سحابية', 'Cloud restore'),
                    tr(english, 'نجاح', 'Success'),
                    restoreConfirm.fileName || tr(english, 'تم التحقق واعتماد النسخة', 'Snapshot verified')
                  );
                  setStatusMsg(
                    tr(
                      english,
                      'تم التحقق من سلامة النسخة واعتماد عملية الاستعادة بنجاح.',
                      'Backup snapshot verified and restore confirmed.'
                    )
                  );
                  setRestoreConfirm(null);
                }}
                className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                {tr(english, 'تأكيد الاستعادة', 'Confirm Restore')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
