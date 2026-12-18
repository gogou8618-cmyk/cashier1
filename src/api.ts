import { Capacitor } from '@capacitor/core';
import type {
  BackupOverviewResponse,
  BackupRestoreResponse,
  BackupSnapshotPayload,
  BackupUploadResponse,
  CreateBranchResponse,
  MobileEventsResponse,
  MobileReturnResponse,
  MobileSummary,
  RotateKeyResponse,
  SessionData,
  StatusResponse,
  SyncLogEntry,
  UsersResponse,
} from './types';

const inFlightRefreshes = new Map<string, Promise<SessionData | null>>();

const STORAGE_KEY = 'cashier_gold_session_v1';

// The session (including the access/refresh tokens) is kept in sessionStorage, not
// localStorage: localStorage has no expiry at all and is readable by any script that ever
// runs on this origin for as long as the device exists, while sessionStorage is cleared
// once this tab/app instance ends. A legacy session saved by an older build (localStorage)
// is migrated into sessionStorage once, then removed from localStorage, so nobody already
// logged in gets silently signed out by this change; every session saved from here on only
// ever goes into sessionStorage.
export function loadSession(): SessionData | null {
  try {
    let raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const legacy = localStorage.getItem(STORAGE_KEY);
      if (legacy) {
        sessionStorage.setItem(STORAGE_KEY, legacy);
        localStorage.removeItem(STORAGE_KEY);
        raw = legacy;
      }
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionData;
    if (!parsed.accessToken || !parsed.refreshToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveSession(session: SessionData | null): void {
  localStorage.removeItem(STORAGE_KEY);
  if (!session) {
    sessionStorage.removeItem(STORAGE_KEY);
  } else {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  }
}

function normalizeServerUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  const normalized = trimmed || window.location.origin;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new ApiError('رابط الخادم غير صالح. أدخل رابط HTTPS صحيحًا.', 0);
  }
  if (Capacitor.isNativePlatform() && parsed.protocol !== 'https:') {
    throw new ApiError('تطبيق Cashier Gold على Android يتطلب رابط خادم آمن يبدأ بـ https://؛ روابط HTTP غير مدعومة.', 0);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new ApiError('رابط الخادم لا يجب أن يحتوي على بيانات دخول أو معاملات أو جزء إضافي.', 0);
  }
  return normalized;
}

async function transportFetch(base: string, path: string, init: RequestInit = {}): Promise<Response> {
  const url = `${base}${path}`;
  const isSameOrigin = typeof window !== 'undefined' && base === window.location.origin;

  if (!Capacitor.isNativePlatform() && typeof window !== 'undefined' && !isSameOrigin) {
    const reqHeaders: Record<string, string> = {};
    new Headers(init.headers || {}).forEach((value, key) => {
      reqHeaders[key] = value;
    });
    return fetch('/api/remote-proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetUrl: url,
        method: init.method || 'GET',
        headers: reqHeaders,
        body: typeof init.body === 'string' ? init.body : undefined,
      }),
    });
  }

  return fetch(url, init);
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function parseError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data?.error) return data.error;
  } catch {
    // ignore JSON error
  }
  switch (res.status) {
    case 401:
      return 'بيانات الدخول غير صحيحة أو انتهت الجلسة.';
    case 403:
      return 'هذه العملية لصاحب الشركة أو الأدمن فقط.';
    case 404:
      return 'العنصر المطلوب غير موجود.';
    case 409:
      return 'الكود موجود مسبقًا أو تعارضت البيانات.';
    default:
      return `فشل الطلب (رمز ${res.status}).`;
  }
}

async function authedFetch<T>(
  session: SessionData,
  onSessionUpdate: (s: SessionData | null) => void,
  path: string,
  init: RequestInit = {},
  retry = true
): Promise<T> {
  const base = normalizeServerUrl(session.serverUrl);
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${session.accessToken}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await transportFetch(base, path, { ...init, headers });

  if (res.status === 401 && retry && session.refreshToken) {
    const tokenKey = session.refreshToken;
    let refreshPromise = inFlightRefreshes.get(tokenKey);
    if (!refreshPromise) {
      refreshPromise = (async () => {
        const refreshRes = await transportFetch(base, '/api/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            refreshToken: tokenKey,
            companyCode: session.companyCode,
          }),
        });
        if (!refreshRes.ok) {
          saveSession(null);
          onSessionUpdate(null);
          return null;
        }
        const refreshed = (await refreshRes.json()) as {
          accessToken: string;
          refreshToken: string;
          expiresIn: number;
          displayName: string;
          companyCode: string;
          companyName?: string;
          role?: string;
          branchCode?: string | null;
        };
        const next: SessionData = {
          ...session,
          accessToken: refreshed.accessToken,
          refreshToken: refreshed.refreshToken,
          expiresIn: refreshed.expiresIn,
          displayName: refreshed.displayName,
          companyCode: refreshed.companyCode,
          companyName: refreshed.companyName || session.companyName,
          role: refreshed.role || session.role,
          branchCode: refreshed.branchCode !== undefined ? refreshed.branchCode : session.branchCode,
        };
        saveSession(next);
        onSessionUpdate(next);
        return next;
      })().finally(() => {
        inFlightRefreshes.delete(tokenKey);
      });
      inFlightRefreshes.set(tokenKey, refreshPromise);
    }

    const next = await refreshPromise;
    if (next) {
      return authedFetch<T>(next, onSessionUpdate, path, init, false);
    }
    throw new ApiError('انتهت الجلسة، الرجاء تسجيل الدخول مرة أخرى.', 401);
  }

  if (!res.ok) {
    throw new ApiError(await parseError(res), res.status);
  }

  return (await res.json()) as T;
}

export async function login(
  serverUrl: string,
  companyCode: string,
  username: string,
  password: string
): Promise<SessionData> {
  const base = normalizeServerUrl(serverUrl);
  const cleanCompany = (companyCode.trim() || 'MAIN').toUpperCase();
  const cleanUser = username.trim();

  let res: Response;
  try {
    res = await transportFetch(base, '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: cleanUser,
        password,
        companyCode: cleanCompany,
      }),
    });
  } catch {
    throw new ApiError('تعذّر الاتصال بالخادم. تأكد من رابط السيرفر.', 0);
  }

  if (!res.ok) {
    throw new ApiError(await parseError(res), res.status);
  }

  const data = (await res.json()) as {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    displayName: string;
    companyCode: string;
    companyName?: string;
    role?: string;
    branchCode?: string | null;
  };

  const session: SessionData = {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    expiresIn: data.expiresIn,
    displayName: data.displayName || cleanUser,
    companyCode: data.companyCode || cleanCompany,
    companyName: data.companyName || cleanCompany,
    role: data.role || 'Owner',
    branchCode: data.branchCode ?? null,
    serverUrl: base,
    username: cleanUser,
  };
  saveSession(session);
  return session;
}

export async function logout(session: SessionData): Promise<void> {
  const base = normalizeServerUrl(session.serverUrl);
  try {
    await transportFetch(base, '/api/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: session.refreshToken }),
    });
  } catch {
    // ignore
  } finally {
    saveSession(null);
  }
}

export function createClient(session: SessionData, onSessionUpdate: (s: SessionData | null) => void) {
  return {
    health: async () => {
      const base = normalizeServerUrl(session.serverUrl);
      const r = await transportFetch(base, '/health');
      return r.ok;
    },
    whoami: () =>
      authedFetch<{
        role: string;
        sessionRole?: string;
        userRole?: string;
        branchCode?: string | null;
        companyCode: string;
        username?: string | null;
        displayName?: string | null;
      }>(session, onSessionUpdate, '/api/whoami'),
    status: () => authedFetch<StatusResponse>(session, onSessionUpdate, '/api/admin/status'),
    mobileSummary: (branchCode: string, localDate?: string) => {
      const today = new Date();
      const localToday = [
        today.getFullYear(),
        String(today.getMonth() + 1).padStart(2, '0'),
        String(today.getDate()).padStart(2, '0'),
      ].join('-');
      const dateStr = localDate || localToday;
      const q = new URLSearchParams({ branchCode: branchCode.trim().toUpperCase(), localDate: dateStr });
      return authedFetch<MobileSummary>(session, onSessionUpdate, `/api/mobile/summary?${q.toString()}`);
    },
    mobileOperations: (
      branchCode: string,
      type?: string,
      opts?: { fromDate?: string; toDate?: string; fromTime?: string; toTime?: string; userName?: string; limit?: number; beforeId?: number }
    ) => {
      const q = new URLSearchParams({ branchCode: branchCode.trim().toUpperCase() });
      if (type) q.set('type', type);
      if (opts?.fromDate) q.set('fromDate', opts.fromDate);
      if (opts?.toDate) q.set('toDate', opts.toDate);
      if (opts?.fromTime) q.set('fromTime', opts.fromTime);
      if (opts?.toTime) q.set('toTime', opts.toTime);
      if (opts?.userName) q.set('userName', opts.userName);
      if (opts?.limit) q.set('limit', String(opts.limit));
      if (opts?.beforeId) q.set('beforeId', String(opts.beforeId));
      return authedFetch<MobileEventsResponse>(session, onSessionUpdate, `/api/mobile/operations?${q.toString()}`);
    },
    createMobileOperation: (body: {
      requestId: string;
      branchCode: string;
      entityType: string;
      operation: string;
      payload: Record<string, unknown>;
    }) =>
      authedFetch<{ accepted: boolean; eventId: string }>(session, onSessionUpdate, '/api/mobile/operations', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    createMobileReturn: (body: {
      requestId: string;
      branchCode: string;
      originalInvoiceNo: string;
      items: Array<{ barcode: string; quantity: number }>;
    }) =>
      authedFetch<MobileReturnResponse>(session, onSessionUpdate, '/api/mobile/returns', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    createBranch: (code: string, name: string) =>
      authedFetch<CreateBranchResponse>(session, onSessionUpdate, '/api/admin/branches', {
        method: 'POST',
        body: JSON.stringify({ code: code.trim().toUpperCase(), name: name.trim() }),
      }),
    updateBranch: (code: string, patch: { active?: boolean; name?: string }) =>
      authedFetch<{ ok: boolean }>(
        session,
        onSessionUpdate,
        `/api/admin/branches/${encodeURIComponent(code)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      ),
    rotateBranchKey: (code: string) =>
      authedFetch<RotateKeyResponse>(
        session,
        onSessionUpdate,
        `/api/admin/branches/${encodeURIComponent(code)}/rotate-key`,
        { method: 'POST' }
      ),
    users: () => authedFetch<UsersResponse>(session, onSessionUpdate, '/api/admin/users'),
    createUser: (payload: {
      username: string;
      password: string;
      displayName: string;
      role: string;
      branchCode?: string;
    }) =>
      authedFetch<{ ok: boolean; username: string }>(session, onSessionUpdate, '/api/admin/users', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateUser: (
      username: string,
      patch: { active?: boolean; displayName?: string; role?: string; branchCode?: string; password?: string }
    ) =>
      authedFetch<{ ok: boolean }>(
        session,
        onSessionUpdate,
        `/api/admin/users/${encodeURIComponent(username)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      ),
    deleteUser: (username: string) =>
      authedFetch<{ ok: boolean }>(
        session,
        onSessionUpdate,
        `/api/admin/users/${encodeURIComponent(username)}`,
        { method: 'DELETE' }
      ),
    syncLogs: (branch?: string, limit = 100) => {
      const q = new URLSearchParams({ limit: String(limit) });
      if (branch) q.set('branch', branch);
      return authedFetch<{ log: SyncLogEntry[] }>(session, onSessionUpdate, `/api/admin/log?${q.toString()}`);
    },
    backupOverview: () =>
      authedFetch<BackupOverviewResponse>(session, onSessionUpdate, '/api/admin/backup'),
    backupExport: () =>
      authedFetch<BackupSnapshotPayload>(session, onSessionUpdate, '/api/admin/backup/export'),
    backupUploadCloud: (payload?: { branchCode?: string; label?: string }) =>
      authedFetch<BackupUploadResponse>(session, onSessionUpdate, '/api/admin/backup/cloud', {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }),
    backupDownloadCloud: (id: string) =>
      authedFetch<{ id: string; snapshot: BackupSnapshotPayload }>(
        session,
        onSessionUpdate,
        `/api/admin/backup/cloud/${encodeURIComponent(id)}`
      ),
    backupRestore: (payload: { source: 'local' | 'cloud'; backupId?: string; snapshot?: BackupSnapshotPayload }) =>
      authedFetch<BackupRestoreResponse>(session, onSessionUpdate, '/api/admin/backup/restore', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    backupRecordActivity: (payload: { op: string; status: string; details: string }) =>
      authedFetch<{ ok: boolean }>(session, onSessionUpdate, '/api/admin/backup/activity', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    pendingPrices: (status = 'pending') =>
      authedFetch<{
        changes: Array<{
          id: number;
          barcode: string;
          name: string;
          old_price: number;
          new_price: number;
          branch_code: string;
          status?: string;
          created_at?: string;
        }>;
      }>(session, onSessionUpdate, `/api/admin/prices?status=${encodeURIComponent(status)}`),
    decidePrice: (id: number, verb: 'approve' | 'reject') =>
      authedFetch<{ ok: boolean; status?: string; barcode?: string; newPrice?: number }>(
        session,
        onSessionUpdate,
        `/api/admin/prices/${encodeURIComponent(String(id))}/${verb}`,
        { method: 'POST' }
      ),
  };
}
