import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Check, CheckCircle2, Copy, FolderOpen, KeyRound, Pencil, Plus, RefreshCw, Search, ShieldAlert, Wifi, WifiOff, X, XCircle } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, SessionData, StatusResponse, SyncLogEntry } from '../types';
import { formatDateTime12, money } from '../utils/events';
import { canManageBranches, canViewBranches, isOwnerOrAdmin } from '../utils/permissions';

interface Props {
  session: SessionData;
  english: boolean;
  onSessionUpdate: (s: SessionData | null) => void;
  onOpenBranch: (code: string) => void;
}

interface PriceApprovalRow {
  id: number;
  barcode: string;
  name: string;
  old_price: number;
  new_price: number;
  branch_code: string;
}

function encodePairingCode(url: string, company: string, key: string, branch: string, name: string): string {
  const json = JSON.stringify({ url, company, key, branch, name });
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return `CGPAIR1:${btoa(bin)}`;
}

export const BranchesView: React.FC<Props> = ({
  session,
  english,
  onSessionUpdate,
  onOpenBranch,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [prices, setPrices] = useState<PriceApprovalRow[]>([]);
  const [logs, setLogs] = useState<SyncLogEntry[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [saving, setSaving] = useState(false);
  const [keyModal, setKeyModal] = useState<{ title: string; key: string; pairing: string; note?: string } | null>(null);
  const [copied, setCopied] = useState<'key' | 'pairing' | null>(null);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const canManage = canManageBranches(session.role, session.username);
  const canApprovePrices = isOwnerOrAdmin(session.role);
  const canView = canViewBranches(session.role);
  const baseServerUrl = (session.serverUrl || window.location.origin).replace(/\/+$/, '');

  const load = useCallback(async () => {
    if (!canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [st, logRes] = await Promise.all([
        client.status(),
        client.syncLogs(undefined, 60).catch(() => ({ log: [] })),
      ]);
      setStatus(st);
      setLogs(logRes.log || []);
      try {
        const data = await client.pendingPrices('pending');
        setPrices(data.changes || []);
      } catch {
        // ignore if unavailable for read-only
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    } finally {
      setLoading(false);
    }
  }, [client, english, canView]);

  useEffect(() => {
    load();
  }, [load]);

  const branches = (status?.branches ?? []).filter((b) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (b.name || '').toLowerCase().includes(q) || b.code.toLowerCase().includes(q);
  });
  const maxSales = Math.max(1, ...branches.map((b) => Math.max(0, b.totalSales ?? 0)));

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setSaving(true);
    setError(null);
    try {
      const res = await client.createBranch(newCode, newName);
      const pairing = encodePairingCode(baseServerUrl, session.companyCode, res.key, res.code, res.name);
      setShowAdd(false);
      setNewCode('');
      setNewName('');
      setKeyModal({
        title: `${tr(english, 'مفتاح الفرع', 'Branch key')} — ${res.name} (${res.code})`,
        key: res.key,
        pairing,
        note: res.note || tr(english, 'انسخ كود الربط السريع وضعه في جهاز الفرع.', 'Copy the quick pairing code into the branch settings.'),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (branch: BranchStatus) => {
    if (!canManage) return;
    try {
      await client.updateBranch(branch.code, { active: !branch.active });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    }
  };

  const handleRename = async (code: string) => {
    if (!canManage) return;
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
    if (!canManage) return;
    try {
      const res = await client.rotateBranchKey(branch.code);
      const pairing = encodePairingCode(baseServerUrl, session.companyCode, res.key, branch.code, branch.name);
      setKeyModal({
        title: `${tr(english, 'تدوير مفتاح الفرع', 'Rotate branch key')} — ${branch.name} (${branch.code})`,
        key: res.key,
        pairing,
        note: res.note || tr(english, 'تم توليد مفتاح جديد؛ انسخ كود الربط السريع لجهاز الفرع.', 'New key generated; copy the pairing code.'),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    }
  };

  const decidePrice = async (id: number, verb: 'approve' | 'reject') => {
    if (!canApprovePrices) return;
    setError(null);
    setMessage(null);
    try {
      await client.decidePrice(id, verb);
      setMessage(
        verb === 'approve'
          ? tr(english, 'تم اعتماد السعر وتعميمه.', 'Price approved.')
          : tr(english, 'تم رفض طلب السعر.', 'Price request rejected.')
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذر تنفيذ القرار', 'Failed to decide price'));
    }
  };

  const copyText = async (text: string, which: 'key' | 'pairing') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      // ignore
    }
  };

  if (!canView) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <div className="rounded-2xl p-6 border glass-card text-center space-y-2">
          <h2 className="text-lg font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'صفحة الفروع لصاحب الشركة أو مدير النظام فقط', 'Branches page is restricted to Owner and System Admin')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'صلاحية عرض الفروع متاحة لصاحب الشركة (للقراءة فقط)، والتحكم الكامل لمدير النظام الأساسي فقط.', 'Viewing branches is available to Owner (read-only), and full management to System Admin only.')}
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
            {canManage
              ? tr(english, 'إدارة الفروع، توليد أكواد الربط السريع، اعتماد الأسعار ومراقبة المزامنة', 'Manage branches, quick pairing codes, pending price approvals & sync health')
              : tr(english, 'عرض بيانات الفروع واعتماد أسعار البيع الموحدة؛ إدارة الفروع لمدير النظام فقط', 'View branches and approve shared sale prices; branch administration is restricted to System Admin')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr(english, 'بحث عن فرع...', 'Search branch...')}
              className="rounded-xl ps-8 pe-3 py-2 text-xs outline-none glass-input w-40"
            />
          </div>
          {canManage && (
            <button
              type="button"
              onClick={() => setShowAdd(true)}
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

      {!canManage && (
        <div
          className="rounded-2xl p-4 border glass-card-gold flex items-center gap-3 text-xs"
          style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)' }}
        >
          <ShieldAlert className="w-5 h-5 shrink-0" style={{ color: 'var(--gold)' }} />
          <div>
            <strong style={{ color: 'var(--gold)' }}>
              {tr(english, 'صلاحيات إدارة محددة:', 'Limited Management Permissions:')}
            </strong>{' '}
            <span style={{ color: 'var(--text-primary)' }}>
              {tr(
                english,
                'إضافة الفروع وتعديلها وتفعيلها وتدوير مفاتيحها متاح لمدير النظام (gold) فقط. اعتماد سعر البيع الموحد متاح لصاحب الشركة أو مدير النظام.',
                'Adding, editing, activating branches and rotating keys are restricted to gold System Admin. Approving shared sale prices is available to the Company Owner or System Admin.'
              )}
            </span>
          </div>
        </div>
      )}

      {message && (
        <div className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-online) 50%, transparent)', color: 'var(--status-online)' }}>
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="p-1.5 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0" aria-label={tr(english, 'إغلاق', 'Dismiss')}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-2xl border text-xs glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1.5 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0" aria-label={tr(english, 'إغلاق', 'Dismiss')}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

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
                      {canManage && editingCode === branch.code ? (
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
                          <button type="button" onClick={() => setEditingCode(null)} className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-extrabold" style={{ color: 'var(--text-primary)' }}>{branch.name || branch.code}</h3>
                          <span className="text-xs font-mono font-bold" style={{ color: 'var(--cyan)' }}>
                            {branch.code}
                          </span>
                          {canManage && (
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

                    {canManage && (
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
                        {branch.lastSyncOk ? formatDateTime12(branch.lastSyncOk, english) : '—'}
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
                  {canManage && (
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

      {/* Pending Price Approvals Card */}
      <div className="rounded-2xl border p-4 space-y-3 glass-card">
        <h3 className="text-sm font-extrabold" style={{ color: 'var(--gold)' }}>
          {tr(english, 'طلبات اعتماد الأسعار والمنتجات الجديدة', 'Pending Price & Product Approvals')}
        </h3>
        <div className="rounded-xl overflow-x-auto glass-inset">
          <table className="w-full text-xs glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الباركود', 'Barcode')}</th>
                <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'المنتج', 'Product')}</th>
                <th className="py-2.5 px-3 text-center font-bold">{tr(english, 'الحالي', 'Old')}</th>
                <th className="py-2.5 px-3 text-center font-bold">{tr(english, 'المطلوب', 'Requested')}</th>
                <th className="py-2.5 px-3 text-center font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                {canApprovePrices && <th className="py-2.5 px-3 text-center font-bold">{tr(english, 'القرار', 'Decision')}</th>}
              </tr>
            </thead>
            <tbody>
              {prices.length === 0 ? (
                <tr>
                  <td colSpan={canApprovePrices ? 6 : 5} className="py-5 text-center" style={{ color: 'var(--text-muted)' }}>
                    {tr(english, 'لا توجد طلبات اعتماد معلّقة.', 'No pending requests.')}
                  </td>
                </tr>
              ) : (
                prices.map((pr) => (
                  <tr key={pr.id}>
                    <td className="py-2.5 px-3 font-mono">{pr.barcode}</td>
                    <td className="py-2.5 px-3 font-semibold">{pr.name}</td>
                    <td className="py-2.5 px-3 text-center">{pr.old_price || tr(english, 'جديد', 'New')}</td>
                    <td className="py-2.5 px-3 text-center font-bold" style={{ color: 'var(--gold)' }}>{pr.new_price}</td>
                    <td className="py-2.5 px-3 text-center font-mono">{pr.branch_code}</td>
                    {canApprovePrices && (
                      <td className="py-2.5 px-3 text-center">
                        <div className="inline-flex gap-1.5">
                          <button type="button" onClick={() => decidePrice(pr.id, 'approve')} className="px-2.5 py-1 rounded-lg font-bold cursor-pointer btn-glass" style={{ color: 'var(--status-online)' }}>
                            ✓ {tr(english, 'اعتماد', 'Approve')}
                          </button>
                          <button type="button" onClick={() => decidePrice(pr.id, 'reject')} className="px-2.5 py-1 rounded-lg font-bold cursor-pointer btn-glass" style={{ color: 'var(--status-error)' }}>
                            ✕ {tr(english, 'رفض', 'Reject')}
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sync Log Summary */}
      <div className="rounded-2xl border glass-card overflow-hidden">
        <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--hairline)' }}>
          <h3 className="text-sm font-extrabold">{tr(english, 'آخر سجلات المزامنة', 'Recent Sync Logs')}</h3>
          <span className="text-xs font-bold tabular-nums" style={{ color: 'var(--text-muted)' }}>{logs.length}</span>
        </div>
        <div className="overflow-x-auto max-h-60">
          <table className="w-full text-xs glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-2.5 px-3 text-start">{tr(english, 'الوقت', 'Time')}</th>
                <th className="py-2.5 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-2.5 px-3 text-start">{tr(english, 'النوع', 'Entity')}</th>
                <th className="py-2.5 px-3 text-start">{tr(english, 'الحالة', 'Result')}</th>
              </tr>
            </thead>
            <tbody>
              {logs.slice(0, 20).map((l) => (
                <tr key={l.id}>
                  <td className="py-2 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(l.ts, english)}</td>
                  <td className="py-2 px-3 font-mono">{l.branch_code || '—'}</td>
                  <td className="py-2 px-3">{l.entity_type || l.direction}</td>
                  <td className="py-2 px-3 font-bold" style={{ color: l.result === 'ok' ? 'var(--status-online)' : 'var(--status-error)' }}>{l.result}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dedicated Add Branch Overlay Modal (gold only) */}
      {canManage && showAdd && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowAdd(false)}>
          <form
            onSubmit={handleCreate}
            className="w-full max-w-md rounded-3xl p-6 border mobile-modal space-y-4"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 50%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
                {tr(english, 'إضافة فرع جديد للشركة', 'Add New Company Branch')}
              </h3>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25"
                aria-label={tr(english, 'إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <input required value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder={tr(english, 'كود الفرع (مثال: BR4)', 'Branch code (e.g. BR4)')} className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none glass-input font-mono" />
              <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={tr(english, 'اسم الفرع', 'Branch name')} className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none glass-input" />
            </div>
            <button type="submit" disabled={saving} className="w-full py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
              {saving ? tr(english, 'جاري الإنشاء...', 'Creating...') : tr(english, 'إنشاء الفرع', 'Create Branch')}
            </button>
          </form>
        </div>
      )}

      {/* Solid Android Key + Quick Pairing Modal */}
      {keyModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setKeyModal(null)}>
          <div className="w-full max-w-lg rounded-3xl p-6 border mobile-modal space-y-3.5" style={{ borderColor: 'color-mix(in srgb, var(--gold) 50%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>{keyModal.title}</h3>
              <button
                type="button"
                onClick={() => setKeyModal(null)}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0"
                aria-label={tr(english, 'إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {keyModal.note && <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{keyModal.note}</p>}
            <div className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              {tr(english, '① كود الربط السريع:', '1) Quick Pairing Code:')}
            </div>
            <textarea dir="ltr" readOnly rows={2} value={keyModal.pairing} className="w-full rounded-xl p-2.5 text-[11px] font-mono outline-none glass-input" />
            <div className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
              {tr(english, '② المفتاح الخام:', '2) Raw Key:')}
            </div>
            <div className="p-3 rounded-2xl font-mono text-xs break-all glass-inset" style={{ color: 'var(--cyan)' }}>
              {keyModal.key}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => copyText(keyModal.pairing, 'pairing')} className="inline-flex items-center gap-1 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
                <Copy className="w-3.5 h-3.5" />
                {copied === 'pairing' ? tr(english, 'تم النسخ', 'Copied') : tr(english, 'نسخ كود الربط السريع', 'Copy pairing code')}
              </button>
              <button type="button" onClick={() => copyText(keyModal.key, 'key')} className="inline-flex items-center gap-1 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass" style={{ color: 'var(--cyan)' }}>
                <Copy className="w-3.5 h-3.5" />
                {copied === 'key' ? tr(english, 'تم النسخ', 'Copied') : tr(english, 'نسخ المفتاح فقط', 'Copy key only')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

