import React, { useEffect, useState } from 'react';
import { Sun, Moon, X } from 'lucide-react';
import { loadSession, logout, saveSession } from './api';
import { tr } from './i18n';
import type { SessionData } from './types';
import { DesktopIcon } from './components/DesktopIcon';
import { LoginView } from './components/LoginView';
import { DashboardView } from './components/DashboardView';
import { SalesView } from './components/SalesView';
import { ReturnsView } from './components/ReturnsView';
import { InventoryView } from './components/InventoryView';
import { PurchasesView } from './components/PurchasesView';
import { TransfersView } from './components/TransfersView';
import { ShopPurchasesView } from './components/ShopPurchasesView';
import { TraderPaymentsView } from './components/TraderPaymentsView';
import { BranchesView } from './components/BranchesView';
import { AnalyticsView } from './components/AnalyticsView';
import { UsersView } from './components/UsersView';
import { SettingsView } from './components/SettingsView';

interface MainPage {
  route: string;
  arabic: string;
  english: string;
  iconName: string;
}

const MAIN_PAGES: MainPage[] = [
  { route: 'dashboard', arabic: 'الرئيسية', english: 'Home', iconName: 'home' },
  { route: 'sales', arabic: 'المبيعات', english: 'Sales', iconName: 'chart' },
  { route: 'returns', arabic: 'المرتجعات', english: 'Returns', iconName: 'returns' },
  { route: 'stock', arabic: 'المخزن', english: 'Inventory', iconName: 'stock' },
  { route: 'purchases', arabic: 'المشتريات', english: 'Purchases', iconName: 'purchases' },
  { route: 'transfers', arabic: 'التحويلات', english: 'Transfers', iconName: 'transfers' },
  { route: 'shop_purchases', arabic: 'شراء منتج للمحل', english: 'Shop Purchases', iconName: 'tag' },
  { route: 'trader_payments', arabic: 'دفع فاتورة لتاجر', english: 'Trader Payments', iconName: 'cash' },
  { route: 'branches', arabic: 'الفروع', english: 'Branches', iconName: 'store' },
  { route: 'analytics', arabic: 'التقارير', english: 'Reports', iconName: 'report' },
  { route: 'users', arabic: 'المستخدمون والصلاحيات', english: 'Users & Permissions', iconName: 'users' },
  { route: 'settings', arabic: 'الإعدادات والمزامنة', english: 'Settings & Sync', iconName: 'gear' },
];

function getBranchStorageKey(companyCode?: string): string {
  return `cg_branch_pref_v2_${(companyCode || 'MAIN').toUpperCase()}`;
}

function getInitialBranch(sess: SessionData | null): string {
  if (!sess) return '';
  const saved = localStorage.getItem(getBranchStorageKey(sess.companyCode));
  if (saved) return saved;
  if (sess.branchCode && !/test/i.test(sess.branchCode)) return sess.branchCode;
  return '';
}

export function App() {
  const [session, setSession] = useState<SessionData | null>(() => loadSession());
  const [route, setRoute] = useState<string>('dashboard');
  const [selectedBranch, setSelectedBranch] = useState<string>(() => getInitialBranch(loadSession()));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [english, setEnglish] = useState<boolean>(() => localStorage.getItem('cg_english') === 'true');
  const [darkTheme, setDarkTheme] = useState<boolean>(() => localStorage.getItem('cg_dark') !== 'false');

  useEffect(() => {
    localStorage.setItem('cg_english', String(english));
    document.documentElement.lang = english ? 'en' : 'ar';
    document.documentElement.dir = english ? 'ltr' : 'rtl';
  }, [english]);

  useEffect(() => {
    localStorage.setItem('cg_dark', String(darkTheme));
    document.documentElement.classList.toggle('dark', darkTheme);
    document.documentElement.classList.toggle('light', !darkTheme);
  }, [darkTheme]);

  const handleSessionUpdate = (next: SessionData | null) => {
    saveSession(next);
    setSession(next);
  };

  const handleSelectBranch = (code: string, persist = true) => {
    setSelectedBranch(code);
    if (persist && session && code) {
      localStorage.setItem(getBranchStorageKey(session.companyCode), code);
    }
  };

  if (!session) {
    return (
      <LoginView
        english={english}
        darkTheme={darkTheme}
        onToggleLanguage={() => setEnglish((v) => !v)}
        onToggleTheme={() => setDarkTheme((v) => !v)}
        onLoggedIn={(next) => {
          setSession(next);
          setSelectedBranch(getInitialBranch(next));
          setRoute('dashboard');
          setDrawerOpen(false);
        }}
      />
    );
  }

  const currentPage = MAIN_PAGES.find((p) => p.route === route) ?? MAIN_PAGES[0];

  const navigate = (nextRoute: string) => {
    setRoute(nextRoute);
    setDrawerOpen(false);
  };

  const handleSignOut = async () => {
    setDrawerOpen(false);
    await logout(session);
    setSession(null);
  };

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{ backgroundColor: 'var(--bg)', color: 'var(--text-primary)' }}
    >
      {/* Collapsible Drawer (hidden by default on all viewports, opens on ☰ click, auto-closes on page selection) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="relative z-10 h-full w-72 flex flex-col p-4 border-e glass-card"
            style={{
              backgroundColor: 'var(--sidebar)',
              borderColor: 'color-mix(in srgb, var(--gold) 28%, transparent)',
            }}
          >
            <div className="flex items-center justify-between gap-2 px-2 py-2">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/cashier-gold-logo.png"
                  alt="Cashier Gold"
                  className="w-10 h-10 object-contain shrink-0"
                />
                <div className="text-xs font-semibold truncate" style={{ color: 'var(--gold)' }}>
                  Design by Abdulrahman
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="p-1.5 rounded-lg cursor-pointer hover:bg-white/5"
                style={{ color: 'var(--text-muted)' }}
                aria-label="Close menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div
              className="my-3 h-px"
              style={{ backgroundColor: 'color-mix(in srgb, var(--gold) 25%, transparent)' }}
            />

            <nav className="flex-1 overflow-y-auto space-y-1 pe-1">
              {MAIN_PAGES.map((page) => {
                const selected = page.route === currentPage.route;
                return (
                  <button
                    key={page.route}
                    type="button"
                    onClick={() => navigate(page.route)}
                    className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium cursor-pointer transition-colors border"
                    style={{
                      backgroundColor: selected ? 'color-mix(in srgb, var(--cyan) 14%, transparent)' : 'transparent',
                      borderColor: selected ? 'color-mix(in srgb, var(--gold) 55%, transparent)' : 'transparent',
                      color: selected ? 'var(--gold)' : 'var(--text-primary)',
                    }}
                  >
                    <DesktopIcon name={page.iconName} size={22} />
                    <span className="truncate">{english ? page.english : page.arabic}</span>
                  </button>
                );
              })}
            </nav>

            <div
              className="my-2 h-px"
              style={{ backgroundColor: 'color-mix(in srgb, var(--gold) 22%, transparent)' }}
            />

            <button
              type="button"
              onClick={handleSignOut}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium cursor-pointer hover:opacity-85"
              style={{ color: 'var(--status-error)' }}
            >
              <DesktopIcon name="logout" size={22} />
              <span>{tr(english, 'تسجيل الخروج')}</span>
            </button>
          </div>
          <div className="flex-1 bg-black/55 backdrop-blur-xs" onClick={() => setDrawerOpen(false)} />
        </div>
      )}

      {/* Top Header with gold line, logo + Design by Abdulrahman only; ☰ button sits right below the gold line on start side (right in AR, left in EN) */}
      <header
        className="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg) 88%, transparent)',
          borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)',
        }}
      >
        <div className="max-w-6xl mx-auto grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-4 py-2.5">
          <div className="justify-self-start flex items-center">
            <img
              src="/cashier-gold-logo.png"
              alt="Cashier Gold"
              className="w-10 h-10 object-contain shrink-0"
            />
          </div>

          <div
            className="justify-self-center text-center text-sm sm:text-base font-bold whitespace-nowrap tracking-wide"
            style={{ color: 'var(--gold)' }}
          >
            Design by Abdulrahman
          </div>

          <div className="justify-self-end flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setEnglish((v) => !v)}
              className="px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer hover:opacity-80"
              style={{ color: 'var(--gold)' }}
            >
              {english ? 'عربي' : 'EN'}
            </button>

            <button
              type="button"
              onClick={() => setDarkTheme((v) => !v)}
              className="p-2 rounded-lg cursor-pointer hover:opacity-80"
              style={{ color: 'var(--gold)' }}
              aria-label={darkTheme ? tr(english, 'الوضع الفاتح') : tr(english, 'الوضع الداكن')}
            >
              {darkTheme ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </header>

      {/* Sidebar menu toggle directly below the gold line at start of screen (right in Arabic, left in English) */}
      <div className="max-w-6xl mx-auto w-full px-4 pt-2.5 flex justify-start">
        <button
          type="button"
          onClick={() => setDrawerOpen((v) => !v)}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border cursor-pointer hover:opacity-85 glass-card"
          style={{ borderColor: 'color-mix(in srgb, var(--gold) 40%, transparent)' }}
          aria-label={tr(english, 'فتح القائمة')}
          title={tr(english, 'القائمة', 'Menu')}
        >
          <DesktopIcon name="menu" size={20} />
          <span className="text-xs font-semibold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'القائمة', 'Menu')}
          </span>
        </button>
      </div>

      <main className="flex-1 overflow-y-auto">
        {currentPage.route === 'dashboard' && (
          <DashboardView
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
            onOpenReports={() => navigate('analytics')}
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
            session={session}
            english={english}
            selectedBranch={selectedBranch}
            onSelectBranch={handleSelectBranch}
            onSessionUpdate={handleSessionUpdate}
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
        {currentPage.route === 'settings' && (
          <SettingsView
            session={session}
            english={english}
            onSessionUpdate={handleSessionUpdate}
            onLoggedOut={() => handleSessionUpdate(null)}
          />
        )}
      </main>
    </div>
  );
}

export default App;
