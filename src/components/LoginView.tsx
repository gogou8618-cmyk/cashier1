import React, { useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Eye, EyeOff, Globe, Lock, User, Building2, Loader2, Sun, Moon } from 'lucide-react';
import { login } from '../api';
import { tr } from '../i18n';
import type { SessionData } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

const DEFAULT_PUBLIC_SERVER = 'https://cashier-gold-sync.abdulrahman-gold.workers.dev';

function getInitialServerUrl(): string {
  const saved = localStorage.getItem('cg_server_url');
  const isStaleAiStudio = saved ? /^https:\/\/ais-(dev|pre)-/i.test(saved) : false;
  if (Capacitor.isNativePlatform()) {
    const secureSavedUrl = saved?.trim().startsWith('https://') ?? false;
    return saved && secureSavedUrl && !isStaleAiStudio ? saved : DEFAULT_PUBLIC_SERVER;
  }
  if (saved && (!isStaleAiStudio || saved === window.location.origin)) {
    return saved;
  }
  return window.location.origin;
}

interface Props {
  english: boolean;
  darkTheme: boolean;
  onToggleLanguage: () => void;
  onToggleTheme: () => void;
  onLoggedIn: (session: SessionData) => void;
}

export const LoginView: React.FC<Props> = ({
  english,
  darkTheme,
  onToggleLanguage,
  onToggleTheme,
  onLoggedIn,
}) => {
  const [serverUrl, setServerUrl] = useState<string>(() => getInitialServerUrl());
  const [companyCode, setCompanyCode] = useState('MAIN');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError(tr(english, 'أدخل اسم المستخدم وكلمة المرور', 'Enter username and password'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const session = await login(serverUrl, companyCode, username, password);
      localStorage.setItem('cg_server_url', session.serverUrl);
      onLoggedIn(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تسجيل الدخول', 'Sign in failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center p-6 relative overflow-hidden"
      style={{ color: 'var(--text-primary)' }}
    >
      {/* Ambient crystal glow orbs for glass refraction */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-28 -start-24 w-96 h-96 rounded-full blur-3xl opacity-35"
        style={{ background: 'radial-gradient(circle, color-mix(in srgb, var(--cyan) 55%, transparent), transparent 70%)' }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-28 -end-24 w-[28rem] h-[28rem] rounded-full blur-3xl opacity-35"
        style={{ background: 'radial-gradient(circle, color-mix(in srgb, var(--gold) 55%, transparent), transparent 70%)' }}
      />

      <div className="absolute top-4 end-4 flex items-center gap-2 z-10">
        <button
          type="button"
          onClick={onToggleLanguage}
          className="px-3.5 py-2 rounded-xl text-xs font-bold border cursor-pointer btn-glass"
          style={{ color: 'var(--gold)' }}
        >
          {english ? 'عربي' : 'EN'}
        </button>
        <button
          type="button"
          onClick={onToggleTheme}
          className="p-2 rounded-xl border cursor-pointer btn-glass"
          style={{ color: 'var(--gold)' }}
          aria-label={darkTheme ? tr(english, 'الوضع الفاتح') : tr(english, 'الوضع الداكن')}
        >
          {darkTheme ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>

      <div className="relative z-10 w-full max-w-[440px] rounded-3xl p-7 sm:p-8 border glass-card-gold">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-24 h-24 rounded-3xl p-2.5 glass-inset flex items-center justify-center mb-3">
            <img
              src="/cashier-gold-logo.png"
              alt="Cashier Gold"
              className="w-full h-full object-contain drop-shadow-[0_4px_18px_rgba(234,185,73,0.35)]"
            />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--gold)' }}>
            Cashier Gold
          </h1>
          <p className="text-sm mt-1.5 font-bold tracking-wide" style={{ color: 'var(--text-muted)' }}>
            Designed by Abdulrahman
          </p>
        </div>

        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'رابط السيرفر (Server URL)')}
            </label>
            <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl glass-input">
              <Globe className="w-4 h-4 shrink-0" style={{ color: 'var(--cyan)' }} />
              <input
                type="text"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                dir="ltr"
                placeholder="https://cashier-gold-sync.abdulrahman-gold.workers.dev"
                className="w-full bg-transparent outline-none text-sm font-mono"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'كود الشركة')}
            </label>
            <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl glass-input">
              <Building2 className="w-4 h-4 shrink-0" style={{ color: 'var(--gold)' }} />
              <input
                type="text"
                value={companyCode}
                onChange={(e) => setCompanyCode(e.target.value)}
                dir="ltr"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="MAIN"
                className="w-full bg-transparent outline-none text-sm font-mono uppercase"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'اسم المستخدم')}
            </label>
            <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl glass-input">
              <User className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                dir="ltr"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="owner"
                autoComplete="username"
                className="w-full bg-transparent outline-none text-sm"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'كلمة المرور')}
            </label>
            <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl glass-input">
              <Lock className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                dir="ltr"
                placeholder="••••••••"
                autoComplete="current-password"
                className="w-full bg-transparent outline-none text-sm"
                style={{ color: 'var(--text-primary)' }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="p-0.5 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
                aria-label="toggle password"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              className="text-xs px-3.5 py-2.5 rounded-xl border"
              style={{
                color: 'var(--status-error)',
                borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)',
                backgroundColor: 'color-mix(in srgb, var(--status-error) 12%, transparent)',
              }}
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-3 rounded-xl font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer btn-gold-gloss disabled:opacity-60"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : tr(english, 'تسجيل الدخول')}
          </button>
        </form>

        <p className="text-[11px] text-center mt-5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          {tr(
            english,
            'متاح الدخول لمدير النظام، صاحب الشركة، المدير، أو الكاشير حسب الصلاحيات المعتمدة.',
            'Sign in with System Admin, Owner, Manager, or Cashier credentials per your role permissions.'
          )}
        </p>

        <div className="mt-3">
          <PWAInstallButton english={english} compact />
        </div>
      </div>
    </div>
  );
};
