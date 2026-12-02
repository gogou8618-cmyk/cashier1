import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Check, CheckCircle2, Copy, FolderOpen, KeyRound, Pencil, Plus, RefreshCw, Wifi, WifiOff, X, XCircle } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, SessionData, StatusResponse } from '../types';
import { formatDateTime, money } from '../utils/events';
import { canManageBranches } from '../utils/permissions';

interface Props {
  session: SessionData;
  english: boolean;
  onSessionUpdate: (s: SessionData | null) => void;
  onOpenBranch: (code: string) => void;
}

export const BranchesView: React.FC<Props> = ({
  session,
  english,
  onSessionUpdate,
  onOpenBranch,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [saving, setSaving] = useState(false);
  const [keyModal, setKeyModal] = useState<{ title: string; key: string; note?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const isAdmin = canManageBranches(session.role);
  const isManager = !isAdmin;

  const load = useCallback(async () => {
    if (!isAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const st = await client.status();
      setStatus(st);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    } finally {
      setLoading(false);
    }
  }, [client, english, isAdmin]);

  useEffect(() => {
    load();
  }, [load]);

  const branches = status?.branches ?? [];
  const maxSales = Math.max(1, ...branches.map((b) => Math.max(0, b.totalSales ?? 0)));

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await client.createBranch(newCode, newName);
      setShowAdd(false);
      setNewCode('');
      setNewName('');
      setKeyModal({
        title: `${tr(english, 'مفتاح الفرع', 'Branch key')} — ${res.name} (${res.code})`,
        key: res.key,
        note: res.note,
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (branch: BranchStatus) => {
    try {
      await client.updateBranch(branch.code, { active: !branch.active });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    }
  };

  const handleRename = async (code: string) => {
    const clean = editName.trim();
    if (!clean) return;
    try {
      await client.updateBranch(code, { name: clean });
      setEditingCode(null);
      setEditName('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    }
  };

  const handleRotate = async (branch: BranchStatus) => {
    try {
      const res = await client.rotateBranchKey(branch.code);
      setKeyModal({
        title: `${tr(english, 'تدوير مفتاح الفرع', 'Rotate branch key')} — ${branch.name} (${branch.code})`,
        key: res.key,
        note: res.note,
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    }
  };

  const copyKey = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  if (!isAdmin) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <div className="rounded-2xl p-6 border glass-card text-center space-y-2">
          <h2 className="text-lg font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'صفحة الفروع خاصة بمدير النظام فقط', 'Branches are restricted to System Admin only')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'إدارة الفروع واعتماد الأسعار متاحة لحساب مدير النظام (Admin) فقط.', 'Branch management and price approvals are only available to System Admin.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'فروع الشركة', 'Company Branches')} ·{' '}
            <span style={{ color: 'var(--gold)' }}>{status?.companyName || session.companyCode}</span>
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'عرض جميع فروع الشركة وحالة الاتصال والمزامنة ومبيعات كل فرع ومقارنة الأداء', 'All company branches, online/sync state, branch sales & performance comparison')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!isManager && (
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {tr(english, 'إضافة فرع', 'Add branch')}
            </button>
          )}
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
      </div>

      {/* Add branch form */}
      {showAdd && !isManager && (
        <form onSubmit={handleCreate} className="rounded-2xl p-5 border glass-card-gold space-y-3.5">
          <h3 className="text-sm font-extrabold" style={{ color: 'var(--gold)' }}>{tr(english, 'إضافة فرع جديد للشركة', 'Add New Company Branch')}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input required value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder={tr(english, 'كود الفرع (مثال: BR4)', 'Branch code (e.g. BR4)')} className="rounded-xl px-3.5 py-2.5 text-sm outline-none glass-input font-mono" />
            <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={tr(english, 'اسم الفرع', 'Branch name')} className="rounded-xl px-3.5 py-2.5 text-sm outline-none glass-input" />
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={saving} className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
              {tr(english, 'إنشاء الفرع', 'Create Branch')}
            </button>
            <button type="button" onClick={() => setShowAdd(false)} className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer btn-glass" style={{ color: 'var(--text-muted)' }}>
              {tr(english, 'إلغاء', 'Cancel')}
            </button>
          </div>
        </form>
      )}

      {error && <div className="p-3.5 rounded-2xl border text-xs glass-card" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>{error}</div>}

      {/* Branch Performance Comparison */}
      {branches.length > 0 && (
        <div className="rounded-2xl p-5 border glass-card space-y-3.5">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4" style={{ color: 'var(--gold)' }} />
            <h3 className="text-sm font-extrabold" style={{ color: 'var(--text-primary)' }}>
              {tr(english, 'مقارنة أداء الفروع (إجمالي المبيعات)', 'Branch Performance Comparison (Total Sales)')}
            </h3>
          </div>
          <div className="space-y-3">
            {branches.map((b) => {
              const total = Math.max(0, b.totalSales ?? 0);
              const pct = Math.max(4, Math.round((total / maxSales) * 100));
              return (
                <div key={b.code} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold" style={{ color: 'var(--text-primary)' }}>
                      {b.name || b.code} <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>({b.code})</span>
                    </span>
                    <span className="font-extrabold tabular-nums" style={{ color: 'var(--gold)' }}>
                      {money(total)} {tr(english, 'ج.م', 'EGP')} · {b.invoiceCount ?? 0} {tr(english, 'فاتورة', 'inv')}
                    </span>
                  </div>
                  <div className="h-2.5 rounded-full overflow-hidden glass-inset">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${pct}%`,
                        background: 'linear-gradient(90deg, var(--cyan), var(--gold))',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Branches Grid */}
      {branches.length === 0 ? (
        <div className="rounded-2xl p-10 text-center border glass-card text-xs" style={{ color: 'var(--text-muted)' }}>
          {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد فروع مسجلة لهذه الشركة', 'No branches registered')}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {branches.map((branch) => {
            const isOnline = !!branch.online;
            return (
              <div
                key={branch.code}
                className="rounded-2xl p-5 border glass-card flex flex-col justify-between space-y-4"
                style={{ borderColor: branch.active ? undefined : 'color-mix(in srgb, var(--status-error) 45%, transparent)' }}
              >
                <div className="space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      {editingCode === branch.code ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="rounded-lg px-2.5 py-1 text-xs outline-none w-36 glass-input"
                            autoFocus
                          />
                          <button type="button" onClick={() => handleRename(branch.code)} className="p-1.5 rounded-lg cursor-pointer btn-glass" style={{ color: 'var(--status-online)' }}>
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button type="button" onClick={() => setEditingCode(null)} className="p-1.5 rounded-lg cursor-pointer btn-glass" style={{ color: 'var(--text-muted)' }}>
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-extrabold" style={{ color: 'var(--text-primary)' }}>{branch.name || branch.code}</h3>
                          <span className="text-xs font-mono font-bold" style={{ color: 'var(--cyan)' }}>
                            {branch.code}
                          </span>
                          {!isManager && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCode(branch.code);
                                setEditName(branch.name || branch.code);
                              }}
                              className="p-1 rounded-lg cursor-pointer opacity-75 hover:opacity-100"
                              style={{ color: 'var(--gold)' }}
                              title={tr(english, 'تعديل اسم الفرع', 'Rename branch')}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[11px]">
                        <span className="inline-flex items-center gap-1 font-bold" style={{ color: isOnline ? 'var(--status-online)' : 'var(--status-error)' }}>
                          {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                          {isOnline ? 'Online' : 'Offline'}
                        </span>
                        <span style={{ color: 'var(--text-muted)' }}>·</span>
                        <span className="inline-flex items-center gap-1 font-bold" style={{ color: branch.active ? 'var(--status-online)' : 'var(--status-error)' }}>
                          {branch.active ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                          {branch.active ? tr(english, 'نشط', 'Active') : tr(english, 'متوقف', 'Stopped')}
                        </span>
                      </div>
                    </div>

                    {!isManager && (
                      <button
                        type="button"
                        onClick={() => handleToggleActive(branch)}
                        className={`w-11 h-6 rounded-full transition-colors relative cursor-pointer shrink-0 ${branch.active ? 'bg-emerald-500' : 'bg-zinc-600'}`}
                        title={branch.active ? tr(english, 'إيقاف الفرع', 'Stop branch') : tr(english, 'تفعيل الفرع', 'Activate branch')}
                      >
                        <span className={`block w-4 h-4 rounded-full bg-white absolute top-1 transition-all ${branch.active ? 'end-1' : 'start-1'}`} />
                      </button>
                    )}
                  </div>

                  {/* Sales numbers */}
                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <div className="p-3 rounded-xl glass-inset">
                      <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'مبيعات اليوم', "Today's Sales")}</div>
                      <div className="font-extrabold text-sm mt-0.5 tabular-nums" style={{ color: 'var(--gold)' }}>{money(branch.todaySales ?? 0)}</div>
                    </div>
                    <div className="p-3 rounded-xl glass-inset">
                      <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي المبيعات', 'Total Sales')}</div>
                      <div className="font-extrabold text-sm mt-0.5 tabular-nums" style={{ color: 'var(--cyan)' }}>{money(branch.totalSales ?? 0)}</div>
                    </div>
                  </div>

                  <div className="text-[11px] space-y-1" style={{ color: 'var(--text-muted)' }}>
                    <div>
                      {tr(english, 'آخر مزامنة:', 'Last sync:')}{' '}
                      <span className="font-mono" style={{ color: 'var(--text-primary)' }}>
                        {branch.lastSyncOk ? formatDateTime(branch.lastSyncOk) : '—'}
                      </span>
                    </div>
                    <div>
                      {tr(english, 'أخطاء 24س:', 'Errors 24h:')}{' '}
                      <strong className="tabular-nums" style={{ color: branch.errors24h > 0 ? 'var(--status-error)' : 'var(--status-online)' }}>
                        {branch.errors24h}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-3 border-t" style={{ borderColor: 'var(--hairline)' }}>
                  <button
                    type="button"
                    onClick={() => onOpenBranch(branch.code)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-glass"
                    style={{ color: 'var(--gold)', borderColor: 'color-mix(in srgb, var(--gold) 35%, var(--border))' }}
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    {tr(english, 'فتح بيانات الفرع', 'Open branch data')}
                  </button>
                  {!isManager && (
                    <button
                      type="button"
                      onClick={() => handleRotate(branch)}
                      className="p-2 rounded-xl cursor-pointer btn-glass"
                      style={{ color: 'var(--cyan)' }}
                      title={tr(english, 'تدوير مفتاح الفرع', 'Rotate key')}
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {keyModal && (
        <div className="fixed inset-0 z-50 bg-black/15 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-3xl p-6 border glass-modal space-y-4" style={{ borderColor: 'color-mix(in srgb, var(--gold) 50%, var(--border))' }}>
            <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>{keyModal.title}</h3>
            {keyModal.note && <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{keyModal.note}</p>}
            <div className="p-3.5 rounded-2xl font-mono text-xs break-all glass-inset" style={{ color: 'var(--cyan)' }}>
              {keyModal.key}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => copyKey(keyModal.key)} className="inline-flex items-center gap-1 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass" style={{ color: 'var(--cyan)' }}>
                <Copy className="w-3.5 h-3.5" />
                {copied ? tr(english, 'تم النسخ', 'Copied') : tr(english, 'نسخ', 'Copy')}
              </button>
              <button type="button" onClick={() => setKeyModal(null)} className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
                {tr(english, 'إغلاق', 'Close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
