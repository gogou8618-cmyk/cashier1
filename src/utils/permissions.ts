import { tr } from '../i18n';

export type NormalizedRole = 'admin' | 'owner' | 'manager' | 'cashier';

export function normalizeRole(role?: string | null): NormalizedRole {
  const r = String(role || '').trim().toLowerCase();
  if (r === 'admin') return 'admin';
  if (r === 'owner') return 'owner';
  if (r === 'manager') return 'manager';
  if (r === 'cashier' || r === 'employee') return 'cashier';
  return 'cashier';
}

export function isAdminRole(role?: string | null): boolean {
  return normalizeRole(role) === 'admin';
}

export function isOwnerOrAdmin(role?: string | null): boolean {
  const r = normalizeRole(role);
  return r === 'admin' || r === 'owner';
}

export function isManagerOrAbove(role?: string | null): boolean {
  const r = normalizeRole(role);
  return r === 'admin' || r === 'owner' || r === 'manager';
}

export const CASHIER_ROUTES = new Set<string>([
  'pos',
  'returns',
  'purchases',
  'shop_purchases',
  'trader_payments',
]);

export const MANAGER_ROUTES = new Set<string>([
  'dashboard',
  'pos',
  'returns',
  'stock',
  'purchases',
  'transfers',
  'shop_purchases',
  'trader_payments',
  'sales',
  'analytics',
  'expense',
]);

export const OWNER_ROUTES = new Set<string>([
  ...MANAGER_ROUTES,
  'expenses_log',
  'branches',
  'users',
  'settings',
  'backup',
]);

export const ADMIN_ROUTES = new Set<string>([
  ...OWNER_ROUTES,
  'branches',
]);

export function isGoldAdmin(role?: string | null, username?: string | null): boolean {
  return isAdminRole(role) && String(username || '').trim().toLowerCase() === 'gold';
}

export function canAccessRoute(
  role: string | undefined | null,
  route: string,
  platform: 'windows' | 'mobile' = 'windows',
  username?: string | null
): boolean {
  if (route === 'backup') return platform !== 'mobile' && isGoldAdmin(role, username);
  if (platform === 'mobile' && route === 'pos') {
    return false;
  }
  const r = normalizeRole(role);
  if (r === 'admin') return ADMIN_ROUTES.has(route);
  if (r === 'owner') return OWNER_ROUTES.has(route);
  if (r === 'manager') return MANAGER_ROUTES.has(route);
  return CASHIER_ROUTES.has(route);
}

export function getDefaultRoute(role?: string | null, platform: 'windows' | 'mobile' = 'windows'): string {
  if (normalizeRole(role) === 'cashier') {
    return platform === 'mobile' ? 'returns' : 'pos';
  }
  return 'dashboard';
}

export function canManageBranches(role?: string | null, username?: string | null): boolean {
  return isGoldAdmin(role, username);
}

export function canViewBranches(role?: string | null): boolean {
  return isOwnerOrAdmin(role);
}

export function canManageUsers(role?: string | null): boolean {
  return isOwnerOrAdmin(role);
}

export function canAccessSettings(role?: string | null): boolean {
  return isOwnerOrAdmin(role);
}

export function canAccessBackup(
  role?: string | null,
  platform: 'windows' | 'mobile' = 'windows',
  username?: string | null
): boolean {
  if (platform === 'mobile') return false;
  return isGoldAdmin(role, username);
}

export function getRoleLabel(role: string | undefined | null, english: boolean): string {
  const r = normalizeRole(role);
  if (r === 'admin') return tr(english, 'مدير النظام', 'System Admin');
  if (r === 'owner') return tr(english, 'صاحب الشركة', 'Owner');
  if (r === 'manager') return tr(english, 'المدير', 'Manager');
  return tr(english, 'كاشير', 'Cashier');
}
