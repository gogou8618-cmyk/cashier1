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
    return saved && !isStaleAiStudio ? saved : DEFAULT_PUBLIC_SERVER;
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
      className="min-h-screen flex flex-col items-center justify-center p-6 relative"
      style={{ color: 'var(--text-primary)' }}
    >
      <div className="absolute top-4 end-4 flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleLanguage}
          className="px-3 py-1.5 rounded-lg text-sm font-semibold border cursor-pointer transition-opacity hover:opacity-85 glass-card"
          style={{ borderColor: 'var(--border)', color: 'var(--gold)' }}
        >
          {english ? 'عربي' : 'EN'}
        </button>
        <button
          type="button"
          onClick={onToggleTheme}
          className="p-2 rounded-lg border cursor-pointer transition-opacity hover:opacity-85 glass-card"
          style={{ borderColor: 'var(--border)', color: 'var(--gold)' }}
          aria-label={darkTheme ? tr(english, 'الوضع الفاتح') : tr(english, 'الوضع الداكن')}
        >
          {darkTheme ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>

      <div
        className="w-full max-w-[430px] rounded-[20px] p-7 border glass-card"
        style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, transparent)' }}
      >
        <div className="flex flex-col items-center text-center mb-6">
          <img
            src="/cashier-gold-logo.png"
            alt="Cashier Gold"
            className="h-24 w-auto object-contain mb-2"
          />
          <h1 className="text-2xl font-bold" style={{ color: 'var(--gold)' }}>
            Cashier Gold
          </h1>
          <p className="text-sm mt-1 font-medium" style={{ color: 'var(--text-muted)' }}>
            Design by Abdulrahman
          </p>
        </div>

        <form onSubmit={submit} className="space-y-3.5">
          <div>
            <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'رابط السيرفر (Server URL)')}
            </label>
            <div
              className="flex items-center gap-2 px-3 py-2.5 rounded-xl border"
              style={{ borderColor: 'var(--border)', backgroundColor: 'rgba(13, 18, 25, 0.55)' }}
            >
              <Globe className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                type="text"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                dir="ltr"
                placeholder="https://cashier-gold-sync.abdulrahman-gold.workers.dev"
                className="w-full bg-transparent outline-none text-sm"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'كود الشركة')}
            </label>
            <div
              className="flex items-center gap-2 px-3 py-2.5 rounded-xl border"
              style={{ borderColor: 'var(--border)', backgroundColor: 'rgba(13, 18, 25, 0.55)' }}
            >
              <Building2 className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                type="text"
                value={companyCode}
                onChange={(e) => setCompanyCode(e.target.value)}
                dir="ltr"
                placeholder="MAIN"
                className="w-full bg-transparent outline-none text-sm uppercase"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'اسم المستخدم')}
            </label>
            <div
              className="flex items-center gap-2 px-3 py-2.5 rounded-xl border"
              style={{ borderColor: 'var(--border)', backgroundColor: 'rgba(13, 18, 25, 0.55)' }}
            >
              <User className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                dir="ltr"
                placeholder="owner"
                autoComplete="username"
                className="w-full bg-transparent outline-none text-sm"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'كلمة المرور')}
            </label>
            <div
              className="flex items-center gap-2 px-3 py-2.5 rounded-xl border"
              style={{ borderColor: 'var(--border)', backgroundColor: 'rgba(13, 18, 25, 0.55)' }}
            >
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
              className="text-xs px-3 py-2 rounded-lg border"
              style={{
                color: 'var(--status-error)',
                borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)',
                backgroundColor: 'color-mix(in srgb, var(--status-error) 10%, transparent)',
              }}
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-60"
            style={{ backgroundColor: 'var(--cyan)', color: 'var(--on-cyan)' }}
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : tr(english, 'تسجيل الدخول')}
          </button>
        </form>

        <p className="text-[11px] text-center mt-4 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          {tr(
            english,
            'الدخول متاح فقط لصاحب المحل أو الأدمن، بنفس بيانات الدخول المستخدمة في برنامج الكاشير.'
          )}
        </p>

        <div className="mt-3">
          <PWAInstallButton english={english} compact />
        </div>
      </div>
    </div>
  );
};
