import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, RefreshCw, Shield, Trash2, User } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, SessionData, UserSummary } from '../types';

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

  const isManager = String(session.role || '').toLowerCase() === 'manager';

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [uRes, stRes] = await Promise.all([client.users(), client.status()]);
      setUsers(uRes.users);
      setBranches(stRes.branches);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّرت العملية', 'Action failed'));
    } finally {
      setLoading(false);
    }
  }, [client, english]);

  useEffect(() => {
    load();
  }, [load]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await client.createUser({
        username: username.trim(),
        password,
        displayName: displayName.trim() || username.trim(),
        role,
        branchCode: branchCode || undefined,
      });
      setMessage(tr(english, `تم إضافة المستخدم ${username.trim()} بصلاحية ${role}`, `User ${username.trim()} added.`));
      setUsername('');
      setDisplayName('');
      setPassword('');
      setRole('Manager');
      setBranchCode('');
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

  return (
    <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'المستخدمون والصلاحيات', 'Users & Permissions')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'إدارة حسابات الملاك والمديرين والكاشير وتحديد الفرع التابع لكل مستخدم', 'Manage company owners, branch managers & cashiers with branch assignments')}
          </p>
        </div>

        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="p-2.5 rounded-xl border cursor-pointer glass-card"
          style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Gold system admin protection banner */}
      <div
        className="rounded-2xl p-3.5 border glass-card flex items-center gap-3 text-xs"
        style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)' }}
      >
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

      {/* Add User Form */}
      {isManager ? (
        <div className="p-4 rounded-2xl border glass-card text-xs" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
          {tr(english, 'إضافة أو تعديل المستخدمين متاحة لصاحب الشركة أو مدير النظام فقط.', 'Only Owners or Admins can add or edit users.')}
        </div>
      ) : (
        <form onSubmit={handleAdd} className="rounded-2xl p-4 border glass-card space-y-3" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-sm font-bold" style={{ color: 'var(--gold)' }}>
            {tr(english, 'إضافة مستخدم جديد', 'Add New User')}
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={tr(english, 'اسم المستخدم', 'Username')}
              className="rounded-xl px-3 py-2 text-xs border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={tr(english, 'الاسم الظاهر', 'Display name')}
              className="rounded-xl px-3 py-2 text-xs border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={tr(english, 'كلمة المرور (8+ أحرف)', 'Password (8+ chars)')}
              className="rounded-xl px-3 py-2 text-xs border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as 'Owner' | 'Manager' | 'Cashier')}
              className="rounded-xl px-3 py-2 text-xs font-semibold border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            >
              <option value="Owner">{tr(english, 'صاحب الشركة (Owner)', 'Owner')}</option>
              <option value="Manager">{tr(english, 'مدير فرع (Manager)', 'Manager')}</option>
              <option value="Cashier">{tr(english, 'كاشير (Cashier)', 'Cashier')}</option>
            </select>
            <select
              value={branchCode}
              onChange={(e) => setBranchCode(e.target.value)}
              className="rounded-xl px-3 py-2 text-xs font-semibold border outline-none"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            >
              <option value="">{tr(english, 'كل الفروع (للمالك)', 'All branches (Owner)')}</option>
              {branches.map((b) => (
                <option key={b.code} value={b.code}>
                  {b.name || b.code} ({b.code})
                </option>
              ))}
            </select>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'إضافة المستخدم', 'Add User')}
          </button>
        </form>
      )}

      {message && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-online)', color: 'var(--status-online)' }}>{message}</div>}
      {error && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-error)', color: 'var(--status-error)' }}>{error}</div>}

      {/* Users list */}
      <div className="space-y-2.5">
        {users.length === 0 && !loading ? (
          <div className="p-6 text-center rounded-2xl border glass-card text-xs" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
            {tr(english, 'لا يوجد مستخدمون مسجلون', 'No users found')}
          </div>
        ) : (
          users.map((u) => {
            const b = roleBadge(u.role);
            const isSelf = u.username.toLowerCase() === session.username.toLowerCase();
            return (
              <div
                key={u.username}
                className="rounded-2xl p-4 border glass-card flex flex-wrap items-center gap-3"
                style={{ borderColor: 'var(--border)' }}
              >
                <div className="w-10 h-10 rounded-full flex items-center justify-center shrink-0" style={{ backgroundColor: 'color-mix(in srgb, var(--gold) 18%, transparent)' }}>
                  <User className="w-5 h-5" style={{ color: 'var(--gold)' }} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-sm" style={{ color: 'var(--text-primary)' }}>
                      {u.display_name || u.username}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold" style={{ backgroundColor: `color-mix(in srgb, ${b.color} 18%, transparent)`, color: b.color }}>
                      {b.label}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px]" style={{ backgroundColor: 'color-mix(in srgb, var(--border) 60%, transparent)', color: 'var(--text-primary)' }}>
                      {u.branch_code ? `${tr(english, 'فرع:', 'Branch:')} ${u.branch_code}` : tr(english, 'جميع الفروع', 'All branches')}
                    </span>
                    {!u.active && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold" style={{ backgroundColor: 'color-mix(in srgb, var(--status-error) 18%, transparent)', color: 'var(--status-error)' }}>
                        {tr(english, 'موقوف', 'Disabled')}
                      </span>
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
                      className="p-2 rounded-xl border cursor-pointer"
                      style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
                      title={tr(english, 'تعديل البيانات والصلاحية', 'Edit user')}
                    >
                      <Pencil className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      disabled={isSelf}
                      onClick={() => setDeletingUser(u)}
                      className="p-2 rounded-xl border cursor-pointer disabled:opacity-35"
                      style={{ borderColor: 'var(--border)', color: 'var(--status-error)' }}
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

      {/* Edit Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleEditSave} className="w-full max-w-md rounded-2xl p-5 border glass-card space-y-4" style={{ borderColor: 'var(--gold)', backgroundColor: 'var(--surface)' }}>
            <h3 className="text-base font-bold" style={{ color: 'var(--gold)' }}>
              {tr(english, 'تعديل المستخدم', 'Edit User')} (@{editing.username})
            </h3>
            <div className="space-y-3">
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الاسم الظاهر', 'Display name')}</label>
                <input type="text" required value={editName} onChange={(e) => setEditName(e.target.value)} className="w-full rounded-xl px-3.5 py-2.5 text-sm border outline-none" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الدور والصلاحية', 'Role')}</label>
                <select value={editRole} onChange={(e) => setEditRole(e.target.value)} className="w-full rounded-xl px-3.5 py-2.5 text-sm border outline-none" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                  <option value="Owner">{tr(english, 'صاحب الشركة (Owner)', 'Owner')}</option>
                  <option value="Manager">{tr(english, 'مدير فرع (Manager)', 'Manager')}</option>
                  <option value="Cashier">{tr(english, 'كاشير (Cashier)', 'Cashier')}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع التابع له', 'Assigned Branch')}</label>
                <select value={editBranch} onChange={(e) => setEditBranch(e.target.value)} className="w-full rounded-xl px-3.5 py-2.5 text-sm border outline-none" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                  <option value="">{tr(english, 'كل الفروع', 'All branches')}</option>
                  {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code} ({b.code})</option>)}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(null)} className="px-4 py-2 rounded-xl text-xs border cursor-pointer" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>{tr(english, 'إلغاء', 'Cancel')}</button>
              <button type="submit" className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer" style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}>{tr(english, 'حفظ التعديلات', 'Save')}</button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingUser && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl p-5 border glass-card space-y-4" style={{ borderColor: 'var(--status-error)', backgroundColor: 'var(--surface)' }}>
            <h3 className="text-base font-bold" style={{ color: 'var(--status-error)' }}>{tr(english, 'تأكيد حذف المستخدم', 'Confirm Delete User')}</h3>
            <p className="text-xs" style={{ color: 'var(--text-primary)' }}>
              {tr(english, `هل تريد حذف الحساب "${deletingUser.username}" نهائيًا؟`, `Delete user "${deletingUser.username}" permanently?`)}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeletingUser(null)} className="px-4 py-2 rounded-xl text-xs border cursor-pointer" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>{tr(english, 'إلغاء', 'Cancel')}</button>
              <button type="button" onClick={handleDelete} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer" style={{ backgroundColor: 'var(--status-error)', color: '#fff' }}>{tr(english, 'تأكيد الحذف', 'Delete')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
