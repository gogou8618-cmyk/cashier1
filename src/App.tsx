import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Sun, Moon, X, Monitor } from 'lucide-react';
import { createClient, loadSession, logout, saveSession } from './api';
import { tr } from './i18n';
import type { SessionData } from './types';
import { formatDateTime12 } from './utils/events';
import { DesktopIcon } from './components/DesktopIcon';
import { LoginView } from './components/LoginView';
// Lazy-loaded: WindowsPreviewShell (and everything it pulls in, including the large
// WindowsPosAndSales/WindowsAdminAndReports modules) is only ever rendered in the
// browser desktop-preview mode below, never on native Android/iOS and never before the
// person opens it. Splitting it out of the main bundle keeps the code mobile builds
// never use (and the code nobody has opened yet) out of first load.
const WindowsPreviewShell = lazy(() =>
  import('./components/WindowsPreviewShell').then((m) => ({ default: m.WindowsPreviewShell }))
);
// بند 17 (مراجعة خارجية رابعة، موحَّدة): كانت كل شاشات التنقل التالية (13 شاشة) تُستورد بشكل فوري
// (eager) في الحزمة الرئيسية حتى لو المستخدم لن يفتح إلا شاشة واحدة منها في هذه الجلسة - وهو
// السبب الفعلي وراء تحذير Vite بحجم حزمة >500kB (index-DNqErLxn.js). التحويل لـ lazy() هنا (نفس
// نمط WindowsPreviewShell أعلاه بالظبط) لا يغيّر أي سلوك أو تصميم أو ترتيب عناصر مرئية إطلاقًا -
// فقط توقيت تحميل كود كل شاشة (عند فتحها فعليًا بدل عند أول تحميل للتطبيق كله).
const DashboardView = lazy(() => import('./components/DashboardView').then((m) => ({ default: m.DashboardView })));
const SalesView = lazy(() => import('./components/SalesView').then((m) => ({ default: m.SalesView })));
const ReturnsView = lazy(() => import('./components/ReturnsView').then((m) => ({ default: m.ReturnsView })));
const InventoryView = lazy(() => import('./components/InventoryView').then((m) => ({ default: m.InventoryView })));
const PurchasesView = lazy(() => import('./components/PurchasesView').then((m) => ({ default: m.PurchasesView })));
const TransfersView = lazy(() => import('./components/TransfersView').then((m) => ({ default: m.TransfersView })));
const ShopPurchasesView = lazy(() => import('./components/ShopPurchasesView').then((m) => ({ default: m.ShopPurchasesView })));
const TraderPaymentsView = lazy(() => import('./components/TraderPaymentsView').then((m) => ({ default: m.TraderPaymentsView })));
const BranchesView = lazy(() => import('./components/BranchesView').then((m) => ({ default: m.BranchesView })));
const AnalyticsView = lazy(() => import('./components/AnalyticsView').then((m) => ({ default: m.AnalyticsView })));
const UsersView = lazy(() => import('./components/UsersView').then((m) => ({ default: m.UsersView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })));
const ExpensesView = lazy(() => import('./components/ExpensesView').then((m) => ({ default: m.ExpensesView })));
const BackupView = lazy(() => import('./components/BackupView').then((m) => ({ default: m.BackupView })));
import { canAccessBackup, canAccessRoute, getDefaultRoute, isOwnerOrAdmin } from './utils/permissions';

const LOCAL_BACKUP_DB = 'cashier-gold-local-backups';
const LOCAL_BACKUP_STORE = 'snapshots';

function openLocalBackupDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this app runtime.'));
      return;
    }
    const request = indexedDB.open(LOCAL_BACKUP_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LOCAL_BACKUP_STORE)) db.createObjectStore(LOCAL_BACKUP_STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Could not open local backup storage.'));
    request.onblocked = () => reject(new Error('Local backup storage is blocked by another app tab.'));
  });
}

async function saveLocalBackupSnapshot(json: string): Promise<void> {
  if (typeof indexedDB === 'undefined') {
    if (json.length > 1_500_000) throw new Error('IndexedDB is unavailable and the localStorage fallback limit was exceeded.');
    localStorage.setItem('cg_backup_latest_local_snapshot_v1', json);
    if (localStorage.getItem('cg_backup_latest_local_snapshot_v1') !== json) {
      throw new Error('Local snapshot verification failed.');
    }
    return;
  }
  const db = await openLocalBackupDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LOCAL_BACKUP_STORE, 'readwrite');
      tx.objectStore(LOCAL_BACKUP_STORE).put({ json, savedAt: Date.now() }, 'latest');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Local snapshot write failed.'));
      tx.onabort = () => reject(tx.error || new Error('Local snapshot write was aborted.'));
    });
    const verified = await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction(LOCAL_BACKUP_STORE, 'readonly');
      const request = tx.objectStore(LOCAL_BACKUP_STORE).get('latest');
      request.onsuccess = () => resolve(typeof request.result?.json === 'string' ? request.result.json : null);
      request.onerror = () => reject(request.error || new Error('Local snapshot verification read failed.'));
    });
    if (verified !== json) throw new Error('Local snapshot verification failed.');
  } finally {
    db.close();
  }
}

interface MainPage {
  route: string;
  arabic: string;
  english: string;
  iconName: string;
}

const MAIN_PAGES: MainPage[] = [
  { route: 'dashboard', arabic: 'الرئيسية', english: 'Home', iconName: 'home' },
  { route: 'returns', arabic: 'المرتجعات', english: 'Returns', iconName: 'returns' },
  { route: 'stock', arabic: 'المخزن', english: 'Inventory', iconName: 'stock' },
  { route: 'purchases', arabic: 'المشتريات', english: 'Purchases', iconName: 'purchases' },
  { route: 'transfers', arabic: 'التحويلات', english: 'Transfers', iconName: 'transfers' },
  { route: 'shop_purchases', arabic: 'شراء منتج للمحل', english: 'Shop Purchases', iconName: 'shop_purchases' },
  { route: 'trader_payments', arabic: 'دفع فاتورة لتاجر', english: 'Trader Payments', iconName: 'trader_payments' },
  { route: 'expense', arabic: 'المصروفات', english: 'Expenses Log', iconName: 'expense_log' },
  { route: 'sales', arabic: 'المبيعات', english: 'Sales', iconName: 'chart' },
  { route: 'analytics', arabic: 'التقارير', english: 'Reports', iconName: 'report' },
  { route: 'branches', arabic: 'الفروع', english: 'Branches', iconName: 'store' },
  { route: 'users', arabic: 'المستخدمون والصلاحيات', english: 'Users & Permissions', iconName: 'users' },
  { route: 'settings', arabic: 'الإعدادات والمزامنة', english: 'Settings & Sync', iconName: 'gear' },
];

function getBranchStorageKey(companyCode?: string): string {
  return `cg_branch_pref_v2_${(companyCode || 'MAIN').toUpperCase()}`;
}

function getInitialBranch(sess: SessionData | null): string {
  if (!sess) return '';
  if (sess.branchCode && !/test/i.test(sess.branchCode) && !isOwnerOrAdmin(sess.role)) {
    return sess.branchCode;
  }
  const saved = localStorage.getItem(getBranchStorageKey(sess.companyCode));
  if (saved) return saved;
  if (sess.branchCode && !/test/i.test(sess.branchCode)) return sess.branchCode;
  return '';
}

export function App() {
  const isNative = Capacitor.isNativePlatform();
  const [previewMode, setPreviewMode] = useState<'windows' | 'mobile'>(() => {
    if (Capacitor.isNativePlatform()) return 'mobile';
    const q = new URLSearchParams(window.location.search).get('mode');
    if (q === 'mobile' || q === 'windows') return q;
    return localStorage.getItem('cg_preview_mode') === 'mobile' ? 'mobile' : 'windows';
  });
  const [session, setSession] = useState<SessionData | null>(() => loadSession());
  const [route, setRoute] = useState<string>(() => getDefaultRoute(loadSession()?.role, 'mobile'));
  const [selectedBranch, setSelectedBranch] = useState<string>(() => getInitialBranch(loadSession()));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [english, setEnglish] = useState<boolean>(() => localStorage.getItem('cg_english') === 'true');
  const [darkTheme, setDarkTheme] = useState<boolean>(() => localStorage.getItem('cg_dark') !== 'false');
  const [stockNavOpts, setStockNavOpts] = useState<{ lowStockOnly?: boolean; addProduct?: boolean; nonce?: number }>({});

  useEffect(() => {
    if (!isNative) localStorage.setItem('cg_preview_mode', previewMode);
  }, [isNative, previewMode]);

  useEffect(() => {
    localStorage.setItem('cg_english', String(english));
    document.documentElement.lang = english ? 'en' : 'ar';
    document.documentElement.dir = english ? 'ltr' : 'rtl';
  }, [english]);

  const autoBackupBusyRef = useRef(false);

  useEffect(() => {
    localStorage.setItem('cg_dark', String(darkTheme));
    document.documentElement.classList.toggle('dark', darkTheme);
    document.documentElement.classList.toggle('light', !darkTheme);
  }, [darkTheme]);

  const handleSessionUpdate = (next: SessionData | null) => {
    saveSession(next);
    setSession(next);
  };

  useEffect(() => {
    if (!session?.accessToken || !session?.serverUrl) return;
    let cancelled = false;
    createClient(session, handleSessionUpdate)
      .whoami()
      .then((info) => {
        if (cancelled) return;
        const nextRole = info.role || session.role;
        const nextUser = info.username || session.username;
        const nextDisplay = info.displayName || session.displayName;
        if (nextRole !== session.role || nextUser !== session.username || nextDisplay !== session.displayName) {
          handleSessionUpdate({
            ...session,
            role: nextRole,
            username: nextUser,
            displayName: nextDisplay,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // `session` itself is deliberately excluded: this effect only needs to re-run when the
    // connection identity changes (accessToken/serverUrl), reads the rest of `session` just to
    // diff against the server's response, and this effect's own handleSessionUpdate call updates
    // `session` - including it would re-run the whoami() check on every minor session field change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.accessToken, session?.serverUrl]);

  // Global app-level scheduled auto-backup runner (desktop/Windows mode only — disabled on mobile)
  useEffect(() => {
    if (!session || previewMode === 'mobile' || isNative || !canAccessBackup(session.role, 'windows', session.username)) return;
    const runScheduledTick = async () => {
      if (autoBackupBusyRef.current) return;
      const isOnline = typeof navigator === 'undefined' || navigator.onLine;
      // This snapshot is exported from the Worker API; do not report a fresh local backup while offline.
      let prefs: { localAuto?: boolean; schedule?: string } = {};
      try {
        const raw = localStorage.getItem('cg_backup_prefs_v1');
        if (raw) prefs = JSON.parse(raw) as typeof prefs;
      } catch {
        prefs = {};
      }
      const localAuto = prefs.localAuto ?? true;
      const schedule = prefs.schedule ?? '0';
      if (!localAuto || schedule === '3') return;

      const intervalMs = schedule === '2' ? 60 * 60 * 1000 : 15 * 60 * 1000;
      const nowMs = Date.now();
      const lastLocalAt = Number(localStorage.getItem('cg_backup_last_local_auto_v1') || 0);
      const needLocal = localAuto && isOnline && nowMs - lastLocalAt >= intervalMs;
      if (!needLocal) return;

      autoBackupBusyRef.current = true;
      let changed = false;
      const client = createClient(session, (next) => {
        saveSession(next);
        setSession(next);
      });
      try {
        if (needLocal) {
          try {
            const snapshot = await client.backupExport();
            const jsonStr = JSON.stringify(snapshot);
            const sizeLabel = `${(new Blob([jsonStr]).size / 1024).toFixed(1)} KB`;
            const stamp = formatDateTime12(new Date().toISOString(), english);
            await saveLocalBackupSnapshot(jsonStr);
            const savedAt = Date.now();
            localStorage.setItem('cg_backup_last_local_auto_v1', String(savedAt));
            localStorage.setItem('cg_backup_last_local_v1', JSON.stringify({ time: stamp, size: sizeLabel }));
            await client.backupRecordActivity({
              op: english ? 'Auto local snapshot' : 'نسخ محلي تلقائي',
              status: english ? 'Success' : 'نجاح',
              details: english
                ? `Auto local snapshot saved and verified (${snapshot.eventsCount} events, ${sizeLabel})`
                : `تم حفظ النسخة المحلية والتحقق منها (${snapshot.eventsCount} عملية، ${sizeLabel})`,
            }).catch(() => {});
            changed = true;
          } catch (localError) {
            const details = localError instanceof Error ? localError.message : String(localError);
            await client.backupRecordActivity({
              op: english ? 'Auto local snapshot' : 'نسخ محلي تلقائي',
              status: english ? 'Failed' : 'فشل',
              details,
            }).catch(() => {});
          }
        }
      } catch {
        // A failed local snapshot is retried on the next interval tick.
      } finally {
        autoBackupBusyRef.current = false;
        if (changed) window.dispatchEvent(new CustomEvent('cg-backup-updated'));
      }
    };
    const timer = window.setInterval(runScheduledTick, 60 * 1000);
    return () => window.clearInterval(timer);
  }, [session, english, previewMode, isNative]);

  const handleSelectBranch = (code: string, persist = true) => {
    setSelectedBranch(code);
    if (persist && session && code) {
      localStorage.setItem(getBranchStorageKey(session.companyCode), code);
    }
  };

  const handleSignOut = async () => {
    setDrawerOpen(false);
    if (session) await logout(session);
    setSession(null);
  };

  if (!isNative && previewMode === 'windows') {
    return (
      <Suspense fallback={null}>
        <WindowsPreviewShell
          session={session}
          english={english}
          darkTheme={darkTheme}
          selectedBranch={selectedBranch}
          onToggleLanguage={() => setEnglish((v) => !v)}
          onToggleTheme={() => setDarkTheme((v) => !v)}
          onSelectBranch={handleSelectBranch}
          onSessionUpdate={handleSessionUpdate}
          onLoggedIn={(next) => {
            setSession(next);
            setSelectedBranch(getInitialBranch(next));
            setRoute(getDefaultRoute(next.role));
          }}
          onSignOut={handleSignOut}
          onSwitchToMobile={() => setPreviewMode('mobile')}
        />
      </Suspense>
    );
  }

  if (!session) {
    return (
      <div className="relative">
        {!isNative && (
          <button
            type="button"
            onClick={() => setPreviewMode('windows')}
            className="fixed top-3 start-3 z-50 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer btn-glass border"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))', color: 'var(--gold)' }}
          >
            <Monitor className="w-3.5 h-3.5" />
            <span>{tr(english, 'نسخة الويندوز', 'Windows UI')}</span>
          </button>
        )}
        <LoginView
          english={english}
          darkTheme={darkTheme}
          onToggleLanguage={() => setEnglish((v) => !v)}
          onToggleTheme={() => setDarkTheme((v) => !v)}
          onLoggedIn={(next) => {
            setSession(next);
            setSelectedBranch(getInitialBranch(next));
            setRoute(getDefaultRoute(next.role, 'mobile'));
            setDrawerOpen(false);
          }}
        />
      </div>
    );
  }

  const visiblePages = MAIN_PAGES.filter((p) => canAccessRoute(session.role, p.route, 'mobile', session.username));
  const currentPage =
    visiblePages.find((p) => p.route === route) ??
    visiblePages.find((p) => p.route === getDefaultRoute(session.role, 'mobile')) ??
    visiblePages[0];

  const navigate = (nextRoute: string, opts?: { lowStockOnly?: boolean; addProduct?: boolean }) => {
    if (!canAccessRoute(session.role, nextRoute, 'mobile', session.username)) return;
    if (nextRoute === 'stock') {
      setStockNavOpts({ lowStockOnly: opts?.lowStockOnly, addProduct: opts?.addProduct, nonce: Date.now() });
    }
    setRoute(nextRoute);
    setDrawerOpen(false);
  };

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{ color: 'var(--text-primary)' }}
    >
      {/* Collapsible Drawer (hidden by default on all viewports, opens on ☰ click, auto-closes on page selection) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="relative z-10 h-full w-72 sm:w-80 flex flex-col p-5 border-e win-sidebar"
            style={{
              borderColor: 'rgba(92, 225, 246, 0.34)',
            }}
          >
            <div className="flex items-center justify-between gap-2 px-1 py-1.5">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className="w-11 h-11 rounded-2xl flex items-center justify-center p-1.5 glass-inset shrink-0"
                  style={{ borderColor: 'color-mix(in srgb, var(--gold) 30%, transparent)' }}
                >
                  <img
                    src="/cashier-gold-logo.png"
                    alt="Cashier Gold"
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold truncate tracking-wide" style={{ color: 'var(--gold)' }}>
                    Designed by Abdulrahman
                  </div>
                  <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                    {session.displayName || session.username} · {session.companyCode}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0"
                aria-label={tr(english, 'إغلاق', 'Close menu')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              className="my-4 h-px"
              style={{
                background: 'linear-gradient(90deg, transparent, color-mix(in srgb, var(--gold) 45%, transparent), transparent)',
              }}
            />

            <nav className="flex-1 overflow-y-auto space-y-1.5 pe-1">
              {visiblePages.map((page) => {
                const selected = page.route === currentPage.route;
                return (
                  <button
                    key={page.route}
                    type="button"
                    onClick={() => navigate(page.route)}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold cursor-pointer transition-all border ${
                      selected ? 'glass-card-gold' : 'hover:bg-[var(--row-hover)] border-transparent'
                    }`}
                    style={{
                      color: selected ? 'var(--gold)' : 'var(--text-primary)',
                    }}
                  >
                    <DesktopIcon name={page.iconName} size={22} />
                    <span className="truncate whitespace-nowrap">{english ? page.english : page.arabic}</span>
                  </button>
                );
              })}
            </nav>

            <div
              className="my-3 h-px"
              style={{
                background: 'linear-gradient(90deg, transparent, color-mix(in srgb, var(--border-strong) 80%, transparent), transparent)',
              }}
            />

            <button
              type="button"
              onClick={handleSignOut}
              className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold cursor-pointer btn-glass"
              style={{
                color: 'var(--status-error)',
                borderColor: 'color-mix(in srgb, var(--status-error) 35%, transparent)',
              }}
            >
              <DesktopIcon name="logout" size={22} />
              <span>{tr(english, 'تسجيل الخروج')}</span>
            </button>
          </div>
          <div className="flex-1 bg-black/60 backdrop-blur-sm" onClick={() => setDrawerOpen(false)} />
        </div>
      )}

      {/* Top Header with luminous gold hairline, logo + Designed by Abdulrahman; ☰ button sits right below the gold line on start side */}
      <header className="sticky top-0 z-30 glass-header">
        <div className="max-w-7xl mx-auto grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-4 md:px-6 py-2.5">
          <div className="justify-self-start flex items-center">
            <img
              src="/cashier-gold-logo.png"
              alt="Cashier Gold"
              className="w-10 h-10 object-contain shrink-0 drop-shadow-[0_2px_10px_rgba(234,185,73,0.28)]"
            />
          </div>

          <div
            className="justify-self-center text-center text-sm sm:text-base font-extrabold whitespace-nowrap tracking-wide"
            style={{ color: 'var(--gold)' }}
          >
            Designed by Abdulrahman
          </div>

          <div className="justify-self-end flex items-center gap-1.5 shrink-0">
            {!isNative && (
              <button
                type="button"
                onClick={() => setPreviewMode('windows')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer btn-glass whitespace-nowrap"
                style={{ color: 'var(--cyan)' }}
                title={tr(english, 'التبديل إلى نسخة الويندوز', 'Switch to Windows Desktop')}
              >
                <Monitor className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{tr(english, 'الويندوز', 'Windows')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setEnglish((v) => !v)}
              className="px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer btn-glass whitespace-nowrap"
              style={{ color: 'var(--gold)' }}
            >
              {english ? 'عربي' : 'EN'}
            </button>

            <button
              type="button"
              onClick={() => setDarkTheme((v) => !v)}
              className="p-2 rounded-xl cursor-pointer btn-glass"
              style={{ color: 'var(--gold)' }}
              aria-label={darkTheme ? tr(english, 'الوضع الفاتح') : tr(english, 'الوضع الداكن')}
            >
              {darkTheme ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Sidebar menu toggle directly below the gold line at start of screen (right in Arabic, left in English) */}
      <div className="max-w-7xl mx-auto w-full px-4 md:px-6 pt-3 flex justify-start">
        <button
          type="button"
          onClick={() => setDrawerOpen((v) => !v)}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border cursor-pointer btn-glass whitespace-nowrap"
          style={{ borderColor: 'color-mix(in srgb, var(--gold) 38%, var(--border))' }}
          aria-label={tr(english, 'فتح القائمة')}
          title={tr(english, 'القائمة', 'Menu')}
        >
          <DesktopIcon name="menu" size={20} />
          <span className="text-xs font-bold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'القائمة', 'Menu')}
          </span>
        </button>
      </div>

      <main className="flex-1 overflow-y-auto pb-8">
      <Suspense fallback={null}>
        {currentPage.route === 'dashboard' && (
          <DashboardView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
            onOpenReports={() => navigate('analytics')}
            onNavigate={navigate}
          />
        )}
        {currentPage.route === 'sales' && (
          <SalesView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
            onOpenReports={() => navigate('analytics')}
          />
        )}
        {currentPage.route === 'returns' && (
          <ReturnsView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
          />
        )}
        {currentPage.route === 'stock' && (
          <InventoryView
            key={stockNavOpts.nonce || 0}
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
            initialLowStockOnly={stockNavOpts.lowStockOnly}
            initialShowAddProduct={stockNavOpts.addProduct}
          />
        )}
        {currentPage.route === 'purchases' && (
          <PurchasesView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
          />
        )}
        {currentPage.route === 'transfers' && (
          <TransfersView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
          />
        )}
        {currentPage.route === 'shop_purchases' && (
          <ShopPurchasesView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
          />
        )}
        {currentPage.route === 'trader_payments' && (
          <TraderPaymentsView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
          />
        )}
        {currentPage.route === 'expense' && (
          <ExpensesView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
          />
        )}
        {currentPage.route === 'branches' && (
          <BranchesView
            session={session}
            english={english}
            onSessionUpdate={handleSessionUpdate}
            onOpenBranch={(code) => {
              handleSelectBranch(code);
              navigate('dashboard');
            }}
          />
        )}
        {currentPage.route === 'analytics' && (
          <AnalyticsView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
          />
        )}
        {currentPage.route === 'users' && (
          <UsersView
            session={session}
            english={english}
            onSessionUpdate={handleSessionUpdate}
          />
        )}
        {currentPage.route === 'backup' && (
          <BackupView
            session={session}
            english={english}
            onSessionUpdate={handleSessionUpdate}
          />
        )}
        {currentPage.route === 'settings' && (
          <SettingsView
            session={session}
            english={english}
            darkTheme={darkTheme}
            onToggleTheme={() => setDarkTheme((v) => !v)}
            onSessionUpdate={handleSessionUpdate}
            onLoggedOut={() => handleSessionUpdate(null)}
          />
        )}
      </Suspense>
      </main>
    </div>
  );
}

export default App;
