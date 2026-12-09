import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, RefreshCw, Shield, Trash2, User, X } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, SessionData, UserSummary } from '../types';
import { canManageUsers } from '../utils/permissions';

interface Props {
  session: SessionData;
  english: boolean;
  onSessionUpdate: (s: SessionData | null) => void;
}

export const UsersView: React.FC<Props> = ({ session, english, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [users, setUsers] = useState<UserSummary[]>([]);
  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);

  // Add user form
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'Owner' | 'Manager' | 'Cashier'>('Manager');
  const [branchCode, setBranchCode] = useState('');
  const [saving, setSaving] = useState(false);

  // Edit user modal
  const [editing, setEditing] = useState<UserSummary | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState('Owner');
  const [editBranch, setEditBranch] = useState('');

  // Confirm delete modal
  const [deletingUser, setDeletingUser] = useState<UserSummary | null>(null);

  const canManage = canManageUsers(session.role);
  const isManager = !canManage;

  const load = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [uRes, stRes] = await Promise.all([client.users(), client.status()]);
      setUsers(uRes.users);
      setBranches(stRes.branches);
      if (role !== 'Owner' && !branchCode && stRes.branches[0]?.code) {
        setBranchCode(stRes.branches[0].code);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    } finally {
      setLoading(false);
    }
  }, [branchCode, canManage, client, english, role]);

  useEffect(() => {
    load();
  }, [load]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveBranch = branchCode.trim() || (role !== 'Owner' ? branches[0]?.code || '' : '');
    if (role !== 'Owner' && !effectiveBranch) {
      setError(tr(english, 'يجب تحديد فرع لحساب المدير أو الكاشير.', 'Please select a branch for Manager or Cashier.'));
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await client.createUser({
        username: username.trim(),
        password,
        displayName: displayName.trim() || username.trim(),
        role,
        branchCode: effectiveBranch || undefined,
      });
      setMessage(tr(english, `تم إضافة المستخدم ${username.trim()} بصلاحية ${role}`, `User ${username.trim()} added.`));
      setShowAddForm(false);
      setUsername('');
      setDisplayName('');
      setPassword('');
      setRole('Manager');
      setBranchCode(branches[0]?.code || '');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (u: UserSummary) => {
    setError(null);
    try {
      await client.updateUser(u.username, { active: !u.active });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    }
  };

  const handleEditSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    if (editRole !== 'Owner' && !editBranch.trim()) {
      setError(tr(english, 'يجب تحديد فرع لحساب المدير أو الكاشير.', 'Manager and Cashier accounts require an assigned branch.'));
      return;
    }
    setError(null);
    try {
      await client.updateUser(editing.username, {
        displayName: editName.trim() || editing.username,
        role: editRole,
        branchCode: editBranch,
      });
      setEditing(null);
      setMessage(tr(english, 'تم تحديث بيانات المستخدم وصلاحياته.', 'User updated.'));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    }
  };

  const handleDelete = async () => {
    if (!deletingUser) return;
    setError(null);
    try {
      await client.deleteUser(deletingUser.username);
      setMessage(tr(english, `تم حذف المستخدم ${deletingUser.username}.`, `Deleted ${deletingUser.username}.`));
      setDeletingUser(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر الحذف', 'Delete failed'));
      setDeletingUser(null);
    }
  };

  const roleBadge = (r: string) => {
    const low = r.toLowerCase();
    if (low === 'owner') return { label: tr(english, 'صاحب الشركة (Owner)', 'Owner'), color: 'var(--gold)' };
    if (low === 'manager') return { label: tr(english, 'مدير فرع (Manager)', 'Manager'), color: 'var(--cyan)' };
    return { label: tr(english, 'كاشير (Cashier)', 'Cashier'), color: 'var(--status-online)' };
  };

  if (!canManage) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <div className="rounded-2xl p-6 border glass-card text-center space-y-2">
          <h2 className="text-lg font-extrabold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'إدارة المستخدمين لصاحب الشركة أو مدير النظام فقط', 'Users & Permissions restricted to Owner or Admin')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'صلاحية إضافة أو تعديل أو حذف الحسابات متاحة لصاحب الشركة (Owner) أو مدير النظام فقط.', 'Only Company Owners or System Admins can add, edit, or delete user accounts.')}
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
            {tr(english, 'المستخدمون والصلاحيات', 'Users & Permissions')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, `إدارة حسابات الملاك والمديرين والكاشير لشركة ${session.companyCode}`, `Manage owners, managers & cashiers for company ${session.companyCode}`)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!isManager && (
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {tr(english, 'إضافة مستخدم', 'Add User')}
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

      {/* Gold system admin protection banner */}
      <div className="rounded-2xl p-4 border glass-card-gold flex items-center gap-3 text-xs">
        <Shield className="w-5 h-5 shrink-0" style={{ color: 'var(--gold)' }} />
        <div>
          <strong style={{ color: 'var(--gold)' }}>
            {tr(english, 'حماية حساب مدير النظام الأساسي (gold):', 'System Admin Protection (gold):')}
          </strong>{' '}
          <span style={{ color: 'var(--text-muted)' }}>
            {tr(
              english,
              'حساب مدير النظام الأساسي محمي ومعزول بالكامل ولا يمكن تعديله أو حذفه أو تعطيله من مستخدمي الشركات.',
              'The primary system administrator account (gold) is strictly protected from modification or deletion.'
            )}
          </span>
        </div>
      </div>

      {message && (
        <div className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-online) 50%, transparent)', color: 'var(--status-online)' }}>
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="p-1.5 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0" aria-label={tr(english, 'إغلاق', 'Dismiss')}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1.5 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0" aria-label={tr(english, 'إغلاق', 'Dismiss')}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Users list */}
      <div className="space-y-3">
        {users.length === 0 && !loading ? (
          <div className="p-8 text-center rounded-2xl border glass-card text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'لا يوجد مستخدمون مسجلون', 'No users found')}
          </div>
        ) : (
          users.map((u) => {
            const b = roleBadge(u.role);
            const isSelf = u.username.toLowerCase() === session.username.toLowerCase();
            return (
              <div
                key={u.username}
                className="rounded-2xl p-4 border glass-card flex flex-wrap items-center gap-3.5"
              >
                <div className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 glass-inset" style={{ borderColor: `color-mix(in srgb, ${b.color} 35%, transparent)` }}>
                  <User className="w-5 h-5" style={{ color: b.color }} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-extrabold text-sm" style={{ color: 'var(--text-primary)' }}>
                      {u.display_name || u.username}
                    </span>
                    <span style={{ color: 'var(--text-muted)' }}>·</span>
                    <span className="font-bold" style={{ color: b.color }}>
                      {b.label}
                    </span>
                    <span style={{ color: 'var(--text-muted)' }}>·</span>
                    <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {u.branch_code ? `${tr(english, 'فرع:', 'Branch:')} ${u.branch_code}` : tr(english, 'جميع الفروع', 'All branches')}
                    </span>
                    {!u.active && (
                      <>
                        <span style={{ color: 'var(--text-muted)' }}>·</span>
                        <span className="font-bold" style={{ color: 'var(--status-error)' }}>
                          {tr(english, 'موقوف', 'Disabled')}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="text-xs font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    @{u.username}
                  </div>
                </div>

                {!isManager && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(u);
                        setEditName(u.display_name || u.username);
                        setEditRole(u.role);
                        setEditBranch(u.branch_code || '');
                      }}
                      className="p-2 rounded-xl cursor-pointer btn-glass"
                      style={{ color: 'var(--cyan)' }}
                      title={tr(english, 'تعديل البيانات والصلاحية', 'Edit user')}
                    >
                      <Pencil className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      disabled={isSelf}
                      onClick={() => setDeletingUser(u)}
                      className="p-2 rounded-xl cursor-pointer btn-glass disabled:opacity-35"
                      style={{ color: 'var(--status-error)' }}
                      title={tr(english, 'حذف المستخدم', 'Delete user')}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggle(u)}
                      className={`w-11 h-6 rounded-full transition-colors relative cursor-pointer ${u.active ? 'bg-emerald-500' : 'bg-zinc-600'}`}
                      title={u.active ? tr(english, 'إيقاف الحساب', 'Disable') : tr(english, 'تفعيل الحساب', 'Enable')}
                    >
                      <span className={`block w-4 h-4 rounded-full bg-white absolute top-1 transition-all ${u.active ? 'end-1' : 'start-1'}`} />
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Add User Overlay Modal */}
      {!isManager && showAddForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowAddForm(false)}>
          <form onSubmit={handleAdd} className="w-full max-w-md rounded-3xl p-6 border mobile-modal space-y-3.5" style={{ borderColor: 'color-mix(in srgb, var(--gold) 50%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>{tr(english, 'إضافة مستخدم جديد', 'Add New User')}</h3>
              <button type="button" onClick={() => setShowAddForm(false)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25" aria-label={tr(english, 'إغلاق', 'Close')}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <input type="text" required dir="ltr" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} placeholder={tr(english, 'اسم المستخدم', 'Username')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input font-mono" />
              <input type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={tr(english, 'الاسم الظاهر', 'Display name')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input" />
              <input type="password" required minLength={8} dir="ltr" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={tr(english, 'كلمة المرور (8+ أحرف)', 'Password (8+ chars)')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input" />
              <select
                value={role}
                onChange={(e) => {
                  const nextRole = e.target.value as 'Owner' | 'Manager' | 'Cashier';
                  setRole(nextRole);
                  if (nextRole !== 'Owner' && !branchCode && branches[0]?.code) setBranchCode(branches[0].code);
                }}
                className="w-full rounded-xl px-3.5 py-2.5 text-xs font-semibold outline-none glass-input"
              >
                <option value="Owner">{tr(english, 'صاحب الشركة (Owner)', 'Owner')}</option>
                <option value="Manager">{tr(english, 'مدير فرع (Manager)', 'Manager')}</option>
                <option value="Cashier">{tr(english, 'كاشير (Cashier)', 'Cashier')}</option>
              </select>
              <select required={role !== 'Owner'} value={branchCode} onChange={(e) => setBranchCode(e.target.value)} className="w-full rounded-xl px-3.5 py-2.5 text-xs font-semibold outline-none glass-input">
                {role === 'Owner' ? (
                  <option value="">{tr(english, 'كل الفروع (للمالك)', 'All branches (Owner)')}</option>
                ) : (
                  <option value="" disabled>{tr(english, 'اختر الفرع التابع له...', 'Select assigned branch...')}</option>
                )}
                {branches.map((b) => (
                  <option key={b.code} value={b.code}>{b.name || b.code} ({b.code})</option>
                ))}
              </select>
            </div>
            <button type="submit" disabled={saving} className="w-full py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss disabled:opacity-50">
              {saving ? tr(english, 'جاري الحفظ...', 'Saving...') : tr(english, 'حفظ المستخدم', 'Save User')}
            </button>
          </form>
        </div>
      )}

      {/* Edit Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setEditing(null)}>
          <form onSubmit={handleEditSave} className="w-full max-w-md rounded-3xl p-6 border mobile-modal space-y-4" style={{ borderColor: 'color-mix(in srgb, var(--gold) 50%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
                {tr(english, 'تعديل المستخدم', 'Edit User')} <span className="font-mono">(@{editing.username})</span>
              </h3>
              <button type="button" onClick={() => setEditing(null)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25" aria-label={tr(english, 'إغلاق', 'Close')}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الاسم الظاهر', 'Display name')}</label>
                <input type="text" required value={editName} onChange={(e) => setEditName(e.target.value)} className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none glass-input" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الدور والصلاحية', 'Role')}</label>
                <select
                  value={editRole}
                  onChange={(e) => {
                    const nextRole = e.target.value;
                    setEditRole(nextRole);
                    if (nextRole !== 'Owner' && !editBranch && branches[0]?.code) setEditBranch(branches[0].code);
                  }}
                  className="w-full rounded-xl px-3.5 py-2.5 text-sm font-semibold outline-none glass-input"
                >
                  <option value="Owner">{tr(english, 'صاحب الشركة (Owner)', 'Owner')}</option>
                  <option value="Manager">{tr(english, 'مدير فرع (Manager)', 'Manager')}</option>
                  <option value="Cashier">{tr(english, 'كاشير (Cashier)', 'Cashier')}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع التابع له', 'Assigned Branch')}</label>
                <select required={editRole !== 'Owner'} value={editBranch} onChange={(e) => setEditBranch(e.target.value)} className="w-full rounded-xl px-3.5 py-2.5 text-sm font-semibold outline-none glass-input">
                  {editRole === 'Owner' ? (
                    <option value="">{tr(english, 'كل الفروع', 'All branches')}</option>
                  ) : (
                    <option value="" disabled>{tr(english, 'اختر الفرع التابع له...', 'Select assigned branch...')}</option>
                  )}
                  {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code} ({b.code})</option>)}
                </select>
              </div>
            </div>
            <button type="submit" className="w-full py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">{tr(english, 'حفظ التعديلات', 'Save')}</button>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingUser && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setDeletingUser(null)}>
          <div className="w-full max-w-sm rounded-3xl p-6 border mobile-modal space-y-4" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--status-error)' }}>{tr(english, 'تأكيد حذف المستخدم', 'Confirm Delete User')}</h3>
              <button type="button" onClick={() => setDeletingUser(null)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25" aria-label={tr(english, 'إغلاق', 'Close')}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-primary)' }}>
              {tr(english, `هل تريد حذف الحساب "${deletingUser.username}" نهائيًا؟`, `Delete user "${deletingUser.username}" permanently?`)}
            </p>
            <button type="button" onClick={handleDelete} className="w-full py-2.5 rounded-xl text-xs font-extrabold cursor-pointer" style={{ backgroundColor: 'var(--status-error)', color: '#fff' }}>{tr(english, 'تأكيد الحذف', 'Delete')}</button>
          </div>
        </div>
      )}
    </div>
  );
};
