import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import type { BackupActivityItem, BackupSnapshotPayload, CloudBackupMeta, SessionData } from '../types';
import { formatDateTime12 } from '../utils/events';
import { canAccessBackup } from '../utils/permissions';
import { loadLatestLocalBackupSnapshot } from '../utils/localBackupStore';

interface Props {
  session: SessionData;
  english: boolean;
  onSessionUpdate: (s: SessionData | null) => void;
}

const BACKUP_PREFS_KEY = 'cg_backup_prefs_v1';
const LAST_CLOUD_AUTO_RUN_KEY = 'cg_backup_last_auto_v1';
const LAST_LOCAL_META_KEY = 'cg_backup_last_local_v1';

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

  const savedLocalMeta = useMemo(() => {
    try {
      const raw = localStorage.getItem(LAST_LOCAL_META_KEY);
      return raw ? (JSON.parse(raw) as { time?: string; size?: string }) : {};
    } catch {
      return {};
    }
  }, []);

  const [localAuto, setLocalAuto] = useState(savedPrefs.localAuto ?? true);
  const [cloudAuto, setCloudAuto] = useState(savedPrefs.cloudAuto ?? true);
  const [schedule, setSchedule] = useState(savedPrefs.schedule ?? '0');
  const [online, setOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [busy, setBusy] = useState(false);
  const [r2Enabled, setR2Enabled] = useState(false);
  const [latestCloud, setLatestCloud] = useState<CloudBackupMeta | null>(null);
  const [previousCloud, setPreviousCloud] = useState<CloudBackupMeta | null>(null);
  const [lastBackupTime, setLastBackupTime] = useState<string>(
    savedLocalMeta.time || tr(english, 'لم يتم إنشاء نسخة يدوية بعد', 'No manual snapshot yet')
  );
  const [lastBackupSize, setLastBackupSize] = useState<string>(savedLocalMeta.size || '—');
  const [lastUploadTime, setLastUploadTime] = useState<string>(tr(english, 'لم يُسجل رفع سحابي بعد', 'No cloud upload yet'));
  const [showMegaModal, setShowMegaModal] = useState(false);
  const [localAutoAvailable, setLocalAutoAvailable] = useState(false);
  const [restoreConfirm, setRestoreConfirm] = useState<{
    mode: 'local' | 'cloud';
    fileName?: string;
    summaryText?: string;
    backupId?: string;
    snapshot?: BackupSnapshotPayload;
  } | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>(
    tr(
      english,
      'النسخ الاحتياطي جاهز لتصدير بيانات الفروع والعمليات والرفع السحابي المشفر والاستعادة الفعلية.',
      'Backup tools are ready to export full snapshots, upload encrypted cloud backups, and perform real restores.'
    )
  );
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const [activities, setActivities] = useState<BackupActivityItem[]>([]);
  const allowed = canAccessBackup(session.role);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const loadOverview = useCallback(async () => {
    if (!allowed) return;
    try {
      const ov = await client.backupOverview();
      setR2Enabled(!!ov.r2Enabled);
      setLatestCloud(ov.latestCloud || null);
      const cloudRows = (Array.isArray(ov.cloudBackups) ? ov.cloudBackups : []).filter((item) => item.kind === 'cloud');
      setPreviousCloud(cloudRows.find((item) => item.id !== ov.latestCloud?.id) || null);
      if (ov.latestCloud?.createdAt) {
        setLastUploadTime(formatDateTime12(ov.latestCloud.createdAt, english));
      }
      if (Array.isArray(ov.activities)) {
        setActivities(
          ov.activities.map((a) => ({
            ...a,
            time: formatDateTime12(a.time, english),
          }))
        );
      }
    } catch {
      // ignore if offline; UI retains last loaded state
    }
  }, [allowed, client, english]);

  useEffect(() => {
    loadOverview();
    loadLatestLocalBackupSnapshot(session.companyCode).then((saved) => setLocalAutoAvailable(!!saved)).catch(() => setLocalAutoAvailable(false));
  }, [loadOverview]);

  const pushActivity = useCallback(
    (op: string, status: string, details: string, persist = true) => {
      const stamp = formatDateTime12(new Date().toISOString(), english);
      setActivities((prev) => [{ time: stamp, op, status, user: session.displayName || session.username, details }, ...prev].slice(0, 40));
      if (persist) {
        client.backupRecordActivity({ op, status, details }).catch(() => {});
      }
      return stamp;
    },
    [client, english, session.displayName, session.username]
  );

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

  const createSnapshotBackup = useCallback(
    async (downloadFile = true) => {
      setBusy(true);
      try {
        const snapshot = await client.backupExport();
        const jsonStr = JSON.stringify(snapshot, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        if (downloadFile) {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `CashierGold_Backup_${session.companyCode}_${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          URL.revokeObjectURL(url);
        }

        const sizeLabel = `${(blob.size / 1024).toFixed(1)} KB`;
        const stamp = formatDateTime12(new Date().toISOString(), english);
        setLastBackupTime(stamp);
        setLastBackupSize(sizeLabel);
        try {
          localStorage.setItem(LAST_LOCAL_META_KEY, JSON.stringify({ time: stamp, size: sizeLabel }));
        } catch {
          // ignore
        }
        await loadOverview();
        setStatusMsg(
          tr(
            english,
            `تم إنشاء وتنزيل النسخة الكاملة بنجاح (${snapshot.eventsCount} عملية، ${stamp}).`,
            `Full snapshot exported successfully (${snapshot.eventsCount} events, ${stamp}).`
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : tr(english, 'تعذر إنشاء النسخة', 'Backup failed');
        pushActivity(tr(english, 'تصدير نسخة محلية', 'Export local snapshot'), tr(english, 'فشل', 'Failed'), msg);
        setStatusMsg(msg);
      } finally {
        setBusy(false);
      }
    },
    [client, english, loadOverview, pushActivity, session.companyCode]
  );

  const uploadCloudBackup = useCallback(
    async (isScheduled = false) => {
      setBusy(true);
      try {
        const res = await client.backupUploadCloud({ branchCode: 'ALL' });
        const stamp = formatDateTime12(res.createdAt || new Date().toISOString(), english);
        setLastUploadTime(stamp);
        await loadOverview();
        setStatusMsg(
          tr(
            english,
            `تم رفع النسخة المشفرة (${res.eventsCount} عملية · ${(res.sizeBytes / 1024).toFixed(1)} KB · ${res.storage === 'r2' ? 'R2' : 'D1'}).`,
            `Encrypted cloud backup uploaded (${res.eventsCount} events · ${(res.sizeBytes / 1024).toFixed(1)} KB · ${res.storage === 'r2' ? 'R2' : 'D1'}).`
          )
        );
        if (isScheduled) {
          try {
            localStorage.setItem(LAST_CLOUD_AUTO_RUN_KEY, String(Date.now()));
          } catch {
            // ignore
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : tr(english, 'فشل الرفع السحابي', 'Cloud upload failed');
        pushActivity(tr(english, 'رفع سحابي مشفر', 'Encrypted cloud upload'), tr(english, 'فشل', 'Failed'), msg);
        setStatusMsg(msg);
      } finally {
        setBusy(false);
      }
    },
    [client, english, loadOverview, pushActivity]
  );

  // Listen to global app-level auto-backup completion events
  useEffect(() => {
    const onBackupUpdated = () => {
      try {
        const raw = localStorage.getItem(LAST_LOCAL_META_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { time?: string; size?: string };
          if (parsed.time) setLastBackupTime(parsed.time);
          if (parsed.size) setLastBackupSize(parsed.size);
        }
      } catch {
        // ignore
      }
      loadOverview();
      loadLatestLocalBackupSnapshot(session.companyCode).then((saved) => setLocalAutoAvailable(!!saved)).catch(() => setLocalAutoAvailable(false));
    };
    window.addEventListener('cg-backup-updated', onBackupUpdated);
    return () => window.removeEventListener('cg-backup-updated', onBackupUpdated);
  }, [loadOverview]);

  const handleRestoreLatestLocalSnapshot = async () => {
    setBusy(true);
    try {
      const saved = await loadLatestLocalBackupSnapshot(session.companyCode);
      if (!saved) throw new Error(tr(english, 'لا توجد نسخة محلية تلقائية محفوظة', 'No automatic local snapshot is available'));
      const parsed = JSON.parse(saved.payload) as BackupSnapshotPayload;
      if (parsed.app !== 'Cashier Gold' || !Array.isArray(parsed.events) || !Array.isArray(parsed.branches) || parsed.companyCode !== session.companyCode) {
        throw new Error(tr(english, 'النسخة المحلية غير صالحة أو تخص شركة أخرى', 'Local snapshot is invalid or belongs to another company'));
      }
      if (!Array.isArray(parsed.priceChanges)) {
        throw new Error(tr(english, 'هذه نسخة قديمة لا تحفظ طلبات اعتماد الأسعار، ولا يمكن استعادتها بأمان. أنشئ نسخة حديثة أولاً.', 'This older backup does not include price approval records and cannot be safely restored. Create a new backup first.'));
      }
      const summaryText = tr(
        english,
        `الشركة: ${parsed.companyCode} · الفروع: ${parsed.branches.length} · العمليات: ${parsed.events.length}`,
        `Company: ${parsed.companyCode} · Branches: ${parsed.branches.length} · Events: ${parsed.events.length}`
      );
      setRestoreConfirm({ mode: 'local', fileName: tr(english, 'النسخة المحلية التلقائية', 'Automatic local snapshot'), summaryText, snapshot: parsed });
    } catch (err) {
      const msg = err instanceof Error ? err.message : tr(english, 'تعذر قراءة النسخة المحلية', 'Unable to read local snapshot');
      setStatusMsg(msg);
      pushActivity(tr(english, 'فحص النسخة المحلية التلقائية', 'Inspect automatic local snapshot'), tr(english, 'فشل', 'Failed'), msg);
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreFileSelected = async (file: File) => {
    try {
      const txt = await file.text();
      const parsed = JSON.parse(txt) as BackupSnapshotPayload;
      if (parsed.app !== 'Cashier Gold' || !Array.isArray(parsed.events) || !Array.isArray(parsed.branches)) {
        throw new Error('Invalid snapshot structure');
      }
      if (!Array.isArray(parsed.priceChanges)) {
        throw new Error(tr(english, 'هذه نسخة قديمة لا تحفظ طلبات اعتماد الأسعار، ولا يمكن استعادتها بأمان. أنشئ نسخة حديثة أولاً.', 'This older backup does not include price approval records and cannot be safely restored. Create a new backup first.'));
      }
      const branchesCount = parsed.branches.length;
      const eventsCount = parsed.events.length;
      const summaryText = tr(
        english,
        `الشركة: ${parsed.companyCode || '—'} · الفروع: ${branchesCount} · العمليات: ${eventsCount}`,
        `Company: ${parsed.companyCode || '—'} · Branches: ${branchesCount} · Events: ${eventsCount}`
      );
      setRestoreConfirm({ mode: 'local', fileName: file.name, summaryText, snapshot: parsed });
    } catch {
      pushActivity(tr(english, 'فحص ملف استعادة', 'Inspect backup file'), tr(english, 'فشل', 'Failed'), tr(english, 'ملف JSON غير صالح', 'Invalid JSON file'));
      setStatusMsg(tr(english, 'الملف المحدد غير صالح للاستعادة (يجب أن يكون ملف JSON مُصدّرًا من Cashier Gold).', 'Selected file is not a valid Cashier Gold JSON backup.'));
    }
  };

  const executeConfirmRestore = async () => {
    if (!restoreConfirm) return;
    const current = restoreConfirm;
    setRestoreConfirm(null);
    setBusy(true);
    try {
      const res =
        current.mode === 'local'
          ? await client.backupRestore({ source: 'local', snapshot: current.snapshot })
          : await client.backupRestore({ source: 'cloud', backupId: current.backupId || latestCloud?.id });

      await loadOverview();
      const pairing = (res.branchPairing || []).filter((x) => x && x.code && x.key);
      const pairingText = pairing.length
        ? tr(
            english,
            `\n\nمفاتيح ربط الفروع التي أُعيد إنشاؤها — احفظها الآن في مكان آمن؛ لن تظهر مرة أخرى:\n${pairing.map((x) => `${x.code}: ${x.key}`).join('\n')}`,
            `\n\nNew branch pairing keys — save them securely now; they will not be shown again:\n${pairing.map((x) => `${x.code}: ${x.key}`).join('\n')}`
          )
        : '';
      setStatusMsg(
        tr(
          english,
          `تمت الاستعادة الفعلية بنجاح (نسخة الأمان: ${res.safetyBackupId} · فروع: ${res.restoredBranches} · مستخدمون: ${res.restoredUsers ?? 0} · طلبات أسعار: ${res.restoredPriceChanges ?? 0} · أحداث مستعادة: ${res.restoredEvents}).`,
          `Restore applied successfully (Safety snapshot: ${res.safetyBackupId} · Branches: ${res.restoredBranches} · Users: ${res.restoredUsers ?? 0} · Price approvals: ${res.restoredPriceChanges ?? 0} · Events restored: ${res.restoredEvents}).`
        ) + pairingText
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : tr(english, 'فشلت عملية الاستعادة', 'Restore failed');
      pushActivity(
        current.mode === 'local' ? tr(english, 'استعادة محلية', 'Local restore') : tr(english, 'استعادة سحابية', 'Cloud restore'),
        tr(english, 'فشل', 'Failed'),
        msg
      );
      setStatusMsg(msg);
    } finally {
      setBusy(false);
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
          onClick={() => createSnapshotBackup(true)}
          disabled={busy}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss disabled:opacity-50"
        >
          <Download className="w-4 h-4" />
          {busy ? tr(english, 'جاري التنفيذ...', 'Working...') : tr(english, 'إنشاء نسخة الآن', 'Back up now')}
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
            <span>{tr(english, 'التخزين السحابي', 'Cloud Backup')}</span>
          </div>
          <div className="mt-2 text-base font-extrabold" style={{ color: 'var(--gold)' }}>
            {r2Enabled
              ? tr(english, 'Cloudflare R2 متصل', 'Cloudflare R2 Ready')
              : tr(english, 'تخزين سحابي مشفر (D1/R2)', 'Encrypted Cloud Ready')}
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
              <div className="font-bold">{tr(english, 'رفع سحابي تلقائي مشفر', 'Auto encrypted cloud upload')}</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {tr(english, 'مزامنة النسخة تلقائيًا عند توفر الاتصال', 'Upload automatically when online')}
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

        {/* Cloud Backup (R2 / D1 / Windows Cloudflare R2 Sync) */}
        <div className="rounded-2xl p-5 border glass-card space-y-3">
          <h3 className="text-sm font-extrabold" style={{ color: 'var(--cyan)' }}>
            {tr(english, 'النسخ السحابي المشفر (R2 / Cloudflare R2)', 'Encrypted Cloud Backup')}
          </h3>
          <div className="p-3.5 rounded-xl glass-inset space-y-1.5 text-xs">
            <div>{tr(english, 'المسار السحابي:', 'Cloud storage:')} <strong>{r2Enabled ? 'Cloudflare R2 (CashierGold)' : 'CashierGold-Backups'}</strong></div>
            <div>{tr(english, 'الشركة:', 'Company:')} <strong className="font-mono">{session.companyCode}</strong></div>
            <div>{tr(english, 'التشفير والاحتفاظ:', 'Encryption & Retention:')} <strong>AES-256-GCM · {tr(english, 'آخر نسختين', 'Latest 2')}</strong></div>
          </div>
          <button
            type="button"
            onClick={() => setShowMegaModal(true)}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass"
            style={{ color: 'var(--cyan)' }}
          >
            <Info className="w-4 h-4" />
            <span>{tr(english, 'تفاصيل الربط السحابي (R2 / Cloudflare R2)', 'View Cloud Storage Setup')}</span>
          </button>
          <button
            type="button"
            disabled={busy || !online}
            onClick={() => uploadCloudBackup(false)}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass disabled:opacity-50"
            style={{ color: 'var(--gold)' }}
          >
            <UploadCloud className="w-4 h-4" />
            <span>{tr(english, 'رفع نسخة سحابية مشفرة الآن', 'Upload encrypted cloud backup now')}</span>
          </button>
        </div>

        {/* Actions */}
        <div className="rounded-2xl p-5 border glass-card space-y-2.5">
          <h3 className="text-sm font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'إجراءات التصدير والاستعادة', 'Export & Restore Actions')}
          </h3>
          <button
            type="button"
            onClick={() => createSnapshotBackup(true)}
            disabled={busy}
            className="w-full py-2.5 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer btn-gold-gloss disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>{tr(english, 'تنزيل نسخة احتياطية كاملة (JSON)', 'Download Full Snapshot (JSON)')}</span>
          </button>

          <input
            ref={restoreInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleRestoreFileSelected(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={busy || !localAutoAvailable}
            onClick={handleRestoreLatestLocalSnapshot}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass disabled:opacity-50"
            style={{ color: 'var(--status-online)' }}
          >
            <Database className="w-4 h-4" />
            <span>{tr(english, 'استعادة آخر نسخة محلية تلقائية', 'Restore latest automatic local snapshot')}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => restoreInputRef.current?.click()}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass disabled:opacity-50"
            style={{ color: 'var(--status-online)' }}
          >
            <RotateCcw className="w-4 h-4" />
            <span>{tr(english, 'استعادة من ملف محلي', 'Restore from local file')}</span>
          </button>

          <button
            type="button"
            disabled={busy || !latestCloud}
            onClick={() => setRestoreConfirm({ mode: 'cloud', backupId: latestCloud?.id })}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass disabled:opacity-50"
          >
            <FolderOpen className="w-4 h-4" style={{ color: 'var(--gold)' }} />
            <span>{tr(english, 'استعادة أحدث نسخة سحابية', 'Restore latest cloud backup')}</span>
          </button>
          <button
            type="button"
            disabled={busy || !previousCloud}
            onClick={() => setRestoreConfirm({ mode: 'cloud', backupId: previousCloud?.id })}
            className="w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer btn-glass disabled:opacity-50"
          >
            <RotateCcw className="w-4 h-4" style={{ color: 'var(--gold)' }} />
            <span>{tr(english, 'استعادة النسخة السحابية السابقة', 'Restore previous cloud backup')}</span>
          </button>

          <div className="p-3 rounded-xl glass-inset text-[11px] leading-relaxed whitespace-pre-wrap break-all" style={{ color: 'var(--text-muted)' }}>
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
              {activities.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-5 px-4 text-center" style={{ color: 'var(--text-muted)' }}>
                    {tr(english, 'لا توجد عمليات مسجلة بعد', 'No backup activities recorded yet')}
                  </td>
                </tr>
              ) : (
                activities.map((a, idx) => (
                  <tr key={a.id ?? idx}>
                    <td className="py-2.5 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>{a.time}</td>
                    <td className="py-2.5 px-4 font-bold">{a.op}</td>
                    <td className="py-2.5 px-4 font-bold" style={{ color: a.status.includes('فشل') || a.status === 'Failed' ? 'var(--status-error)' : 'var(--status-online)' }}>
                      {a.status}
                    </td>
                    <td className="py-2.5 px-4">{a.user}</td>
                    <td className="py-2.5 px-4" style={{ color: 'var(--text-muted)' }}>{a.details}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Cloud Requirements Modal */}
      {showMegaModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowMegaModal(false)}>
          <div className="w-full max-w-md rounded-3xl p-6 border mobile-modal space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
                {tr(english, 'إعدادات التخزين السحابي المشفر', 'Encrypted Cloud Storage Details')}
              </h3>
              <button type="button" onClick={() => setShowMegaModal(false)} className="p-1.5 rounded-xl btn-glass cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs leading-relaxed whitespace-pre-line p-3.5 rounded-2xl glass-inset">
              {tr(
                english,
                '• يتم تشفير النسخ السحابية بخوارزمية AES-256-GCM والتحقق ببصمة SHA-256، مع الاحتفاظ بآخر نسختين.\n• النسخ المجدولة كل 15 دقيقة تعمل من Cloudflare Worker دون جهاز محل دائم التشغيل؛ يلزم ربط BACKUP_BUCKET وضبط Worker secret باسم BACKUP_KEY.\n• قبل تدوير JWT_SECRET للنسخ القديمة، احفظ قيمته السابقة في BACKUP_LEGACY_KEY.\n• نسخ Windows تُشفّر محليًا قبل الرفع؛ اضبط رابط Worker ومفتاح المزامنة وCASHIERGOLD_BACKUP_KEY.',
                '• Cloud snapshots use AES-256-GCM encryption + SHA-256 verification and retain the latest two copies.\n• Scheduled 15-minute backups run on Cloudflare Worker without an always-on shop PC; bind BACKUP_BUCKET and set the Worker secret BACKUP_KEY.\n• Before rotating JWT_SECRET, preserve its previous value in BACKUP_LEGACY_KEY for older backups.\n• Windows SQLite archives are encrypted locally before upload; configure the Worker URL, branch/company sync key, and CASHIERGOLD_BACKUP_KEY.'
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

      {/* Restore Confirmation Modal */}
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
                    `ملف النسخة: ${restoreConfirm.fileName}\n${restoreConfirm.summaryText || ''}\nسيتم حفظ نسخة أمان تلقائية ثم استعادة البيانات. هل تريد المتابعة؟`,
                    `File: ${restoreConfirm.fileName}\n${restoreConfirm.summaryText || ''}\nA safety backup will be created automatically before restoring. Proceed?`
                  )
                : tr(
                    english,
                    restoreConfirm.backupId && previousCloud?.id === restoreConfirm.backupId
                      ? tr(english, 'سيتم فك تشفير النسخة السحابية السابقة والتحقق منها وحفظ نسخة أمان تلقائية قبل تطبيق الاستعادة. هل تريد المتابعة؟', 'Will decrypt & verify the previous cloud snapshot and create an automatic safety backup before restoring. Proceed?')
                      : tr(english, 'سيتم فك تشفير أحدث نسخة سحابية والتحقق منها وحفظ نسخة أمان تلقائية قبل تطبيق الاستعادة. هل تريد المتابعة؟', 'Will decrypt & verify the latest cloud snapshot and create an automatic safety backup before restoring. Proceed?')
                  )}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRestoreConfirm(null)} className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer btn-glass">
                {tr(english, 'إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={executeConfirmRestore}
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
