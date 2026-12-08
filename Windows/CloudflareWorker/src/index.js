// Cashier Gold central sync service - Cloudflare Worker + D1 (+ optional R2)
// البروتوكول متوافق مع SyncService في البرنامج (push/pull/health) مع إضافات إدارة الفروع والأسعار والنسخ الاحتياطي.
const DISTRIBUTED = new Set(["Product", "Branch"]); // أنواع البيانات المشتركة فقط. المبيعات/المشتريات/المخزون لا تُوزَّع أبدًا.
const OWNER_ONLY = new Set(["Branch"]);
const LIMITS = { requestsPerDay: 100000, d1StorageBytes: 5 * 1024 * 1024 * 1024, d1RowsReadPerDay: 5000000, d1RowsWrittenPerDay: 100000 };
const ONLINE_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_MAX_FAILURES = 10;
const IP_MAX_FAILURES = 30;
const initializedDbs = new WeakSet();

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const now = () => new Date().toISOString();
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, "0")).join("");
const newKey = () => "cg_" + [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");
function safeEq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

async function ensureWorkerSchema(env) {
  if (!env?.DB || initializedDbs.has(env.DB)) return;
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS mobile_return_balances (" +
    "company_code TEXT NOT NULL, branch_code TEXT NOT NULL, invoice_no TEXT NOT NULL, barcode TEXT NOT NULL, " +
    "sold_quantity REAL NOT NULL CHECK(sold_quantity>=0), " +
    "returned_quantity REAL NOT NULL DEFAULT 0 CHECK(returned_quantity>=0 AND returned_quantity<=sold_quantity), " +
    "PRIMARY KEY(company_code,branch_code,invoice_no,barcode))"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS login_attempts (" +
    "key TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0, " +
    "first_fail_ms INTEGER NOT NULL, locked_until_ms INTEGER NOT NULL DEFAULT 0)"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS cloud_backups (" +
    "id TEXT PRIMARY KEY, company_code TEXT NOT NULL, branch_code TEXT, " +
    "kind TEXT NOT NULL DEFAULT 'cloud', label TEXT, encrypted INTEGER NOT NULL DEFAULT 0, " +
    "size_bytes INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, " +
    "created_by TEXT, created_at TEXT NOT NULL)"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS backup_activity (" +
    "id INTEGER PRIMARY KEY AUTOINCREMENT, company_code TEXT NOT NULL, " +
    "op TEXT NOT NULL, status TEXT NOT NULL, user_name TEXT, details TEXT, created_at TEXT NOT NULL)"
  ).run();
  try {
    await env.DB.prepare("ALTER TABLE owner_users ADD COLUMN branch_code TEXT").run();
  } catch (err) {
    if (!/duplicate column/i.test(String(err?.message || err))) throw err;
  }
  initializedDbs.add(env.DB);
}

// Verifies the exact same "PBKDF2$iterations$saltB64$hashB64" format produced by desktop & web.
async function verifyPbkdf2(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "PBKDF2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 120000) return false;
  let salt, expected;
  try { salt = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0)); expected = Uint8Array.from(atob(parts[3]), c => c.charCodeAt(0)); } catch { return false; }
  if (!salt.length || !expected.length || expected.length > 64) return false;
  let derived;
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    derived = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, expected.length * 8));
  } catch {
    // Fallback for >100,000-iteration hashes when WebCrypto caps deriveBits at 100,000
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const input = new Uint8Array(salt.length + 4);
    input.set(salt, 0);
    input.set([0, 0, 0, 1], salt.length);
    let u = new Uint8Array(await crypto.subtle.sign("HMAC", key, input));
    derived = new Uint8Array(u);
    for (let i = 1; i < iterations; i++) {
      u = new Uint8Array(await crypto.subtle.sign("HMAC", key, u));
      for (let j = 0; j < derived.length; j++) derived[j] ^= u[j];
    }
  }
  let diff = derived.length ^ expected.length;
  for (let i = 0; i < Math.min(derived.length, expected.length); i++) diff |= derived[i] ^ expected[i];
  return diff === 0;
}

async function hashPbkdf2(password) {
  const iterations = 100000, salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256));
  const b64 = bytes => btoa(String.fromCharCode(...bytes));
  return `PBKDF2$${iterations}$${b64(salt)}$${b64(derived)}`;
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function b64urlToBytes(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }

async function hmacKey(env) {
  const secret = String(env.JWT_SECRET || "");
  if (secret.length < 40) throw new Error("JWT_SECRET غير مضبوط أو ضعيف");
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function signToken(env, payload) {
  const headerB64 = b64url(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payloadB64 = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const data = headerB64 + "." + payloadB64;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(env), new TextEncoder().encode(data)));
  return data + "." + b64url(sig);
}

async function verifyToken(env, token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  let sig; try { sig = b64urlToBytes(sigB64); } catch { return null; }
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(env), sig, new TextEncoder().encode(headerB64 + "." + payloadB64));
  if (!ok) return null;
  let payload; try { payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(payloadB64))); } catch { return null; }
  if (!payload.exp || Date.now() / 1000 > payload.exp) return null;
  return payload;
}

async function backupAesKey(env, source = "current") {
  const secret = String(source === "backup" ? env.BACKUP_KEY : source === "jwt" ? (env.BACKUP_LEGACY_KEY || env.JWT_SECRET) : (env.BACKUP_KEY || env.JWT_SECRET) || "");
  if (secret.length < 32) throw new Error(source === "backup" ? "BACKUP_KEY غير مضبوط أو أقصر من 32 حرفًا" : "BACKUP_LEGACY_KEY/JWT_SECRET غير مضبوط لفك تشفير النسخة القديمة");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("cg-backup-aes:" + secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptCloudPayload(env, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const keySource = env.BACKUP_KEY ? "backup-key" : "jwt-secret-legacy";
  const key = await backupAesKey(env, keySource === "backup-key" ? "backup" : "jwt");
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext)));
  const b64 = (arr) => {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < arr.length; i += chunk) bin += String.fromCharCode(...arr.subarray(i, i + chunk));
    return btoa(bin);
  };
  return JSON.stringify({
    format: "cashier-gold-aes-256-gcm",
    alg: "AES-256-GCM",
    keySource,
    iv: b64(iv),
    ciphertext: b64(cipher),
    sha256: await sha256(plaintext)
  });
}

async function decryptCloudPayload(env, storedText) {
  const obj = JSON.parse(storedText);
  if (obj && obj.format === "cashier-gold-aes-256-gcm" && obj.iv && obj.ciphertext) {
    const iv = Uint8Array.from(atob(obj.iv), c => c.charCodeAt(0));
    const bin = atob(obj.ciphertext);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    // Explicit keySource keeps new BACKUP_KEY backups independent from JWT rotation.
    // Older records without keySource are tried against both legacy sources.
    const candidates = obj.keySource === "backup-key" ? ["backup"]
      : obj.keySource === "jwt-secret-legacy" ? ["jwt"]
      : ["backup", "jwt"];
    let lastError = null;
    for (const source of candidates) {
      if (source === "backup" && !env.BACKUP_KEY) continue;
      if (source === "jwt" && !env.JWT_SECRET) continue;
      try {
        const key = await backupAesKey(env, source);
        const plainBytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, bytes));
        const plain = new TextDecoder().decode(plainBytes);
        if (obj.sha256) {
          const check = await sha256(plain);
          if (check !== obj.sha256) throw new Error("تلف في بصمة النسخة الاحتياطية");
        }
        return JSON.parse(plain);
      } catch (err) { lastError = err; }
    }
    throw lastError || new Error("مفتاح تشفير النسخة الاحتياطية غير متاح");
  }
  return obj;
}

const newRefreshToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, "0")).join("");
const ACCESS_TOKEN_SECONDS = 30 * 60;
const REFRESH_TOKEN_DAYS = 30;

async function issueSession(env, username, companyCode = "MAIN") {
  const nowMs = Date.now();
  const accessToken = await signToken(env, { sub: username, role: "owner", companyCode, iat: Math.floor(nowMs / 1000), exp: Math.floor(nowMs / 1000) + ACCESS_TOKEN_SECONDS });
  const refreshToken = newRefreshToken();
  const expiresAt = new Date(nowMs + REFRESH_TOKEN_DAYS * 86400000).toISOString();
  await env.DB.prepare("INSERT INTO refresh_tokens(token_hash,username,company_code,created_at,expires_at,revoked) VALUES(?,?,?,?,?,0)").bind(await sha256(refreshToken), username, companyCode, new Date(nowMs).toISOString(), expiresAt).run();
  return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_SECONDS };
}

const ALLOWED_USER_ROLES = new Set(["owner", "admin", "manager", "cashier"]);
const MANAGER_AND_ABOVE_ROLES = new Set(["owner", "admin", "manager"]);
const CASHIER_READ_TYPES = new Set(["Product", "Sale", "Return", "Purchase", "Shift", "ShopPurchase", "TraderPayment"]);
const CASHIER_WRITE_TYPES = new Set(["Product", "Sale", "Return", "Purchase", "Shift", "ShopPurchase", "TraderPayment"]);

function normalizeUserRole(raw) {
  const r = String(raw || "").trim().toLowerCase();
  return r === "employee" ? "cashier" : r;
}

async function lookupUserForCompany(env, username, companyCode) {
  let row = await env.DB.prepare("SELECT username,company_code,password_hash,role,display_name,branch_code,active FROM owner_users WHERE lower(username)=lower(?) AND company_code=?").bind(username, companyCode).first();
  if (!row && String(username || "").trim().toLowerCase() === "gold") {
    row = await env.DB.prepare("SELECT username,company_code,password_hash,role,display_name,branch_code,active FROM owner_users WHERE lower(username)='gold' AND company_code='SYSTEM' AND lower(role)='admin'").first();
  }
  return row;
}

function getClientIp(req) {
  const cfIp = (req.headers.get("CF-Connecting-IP") || "").trim();
  if (cfIp) return cfIp;
  const xff = (req.headers.get("X-Forwarded-For") || "").split(",")[0].trim();
  return xff || null;
}

async function isRateLimited(env, key) {
  if (!key) return false;
  const row = await env.DB.prepare("SELECT failures,first_fail_ms,locked_until_ms FROM login_attempts WHERE key=?").bind(key).first();
  if (!row) return false;
  const nowMs = Date.now();
  if (row.locked_until_ms && row.locked_until_ms > nowMs) return true;
  if (nowMs - Number(row.first_fail_ms || 0) > LOGIN_WINDOW_MS) {
    await env.DB.prepare("DELETE FROM login_attempts WHERE key=?").bind(key).run();
    return false;
  }
  return false;
}

async function recordLoginFailure(env, key, maxFailures) {
  if (!key) return;
  const nowMs = Date.now();
  const row = await env.DB.prepare("SELECT failures,first_fail_ms FROM login_attempts WHERE key=?").bind(key).first();
  if (!row || nowMs - Number(row.first_fail_ms || 0) > LOGIN_WINDOW_MS) {
    const lockedUntil = maxFailures <= 1 ? nowMs + LOGIN_WINDOW_MS : 0;
    await env.DB.prepare("INSERT INTO login_attempts(key,failures,first_fail_ms,locked_until_ms) VALUES(?,1,?,?) ON CONFLICT(key) DO UPDATE SET failures=1,first_fail_ms=?,locked_until_ms=?")
      .bind(key, nowMs, lockedUntil, nowMs, lockedUntil).run();
    return;
  }
  const nextFailures = Number(row.failures || 0) + 1;
  const lockedUntil = nextFailures >= maxFailures ? nowMs + LOGIN_WINDOW_MS : 0;
  await env.DB.prepare("UPDATE login_attempts SET failures=?,locked_until_ms=? WHERE key=?").bind(nextFailures, lockedUntil, key).run();
}

async function clearLoginFailures(env, key) {
  if (!key) return;
  try { await env.DB.prepare("DELETE FROM login_attempts WHERE key=?").bind(key).run(); } catch { }
}

async function handleAuthLogin(req, env) {
  const b = await req.json().catch(() => ({}));
  const username = String(b.username || "").trim(), password = String(b.password || ""), companyCode = String(b.companyCode || "MAIN").trim().toUpperCase();
  if (!username || !password) return { status: 400, body: { error: "اسم المستخدم وكلمة المرور مطلوبان" } };
  if (!/^[A-Z0-9_-]{2,32}$/.test(companyCode)) return { status: 400, body: { error: "كود الشركة غير صحيح" } };

  const acctKey = `u:${companyCode}:${username.toLowerCase()}`;
  const clientIp = getClientIp(req);
  const ipKey = clientIp ? `ip:${clientIp}` : null;
  if ((await isRateLimited(env, acctKey)) || (await isRateLimited(env, ipKey))) {
    await log(env, null, "auth", "Login", 1, "blocked", `rate-limited: ${username}`, companyCode);
    return { status: 429, body: { error: "تم تجاوز الحد المسموح لمحاولات الدخول الفاشلة. حاول مرة أخرى بعد 15 دقيقة." } };
  }

  const company = await env.DB.prepare("SELECT name,active FROM companies WHERE code=?").bind(companyCode).first();
  if (!company || !company.active) {
    await recordLoginFailure(env, acctKey, ACCOUNT_MAX_FAILURES);
    await recordLoginFailure(env, ipKey, IP_MAX_FAILURES);
    return { status: 401, body: { error: "بيانات الدخول غير صحيحة" } };
  }
  const row = await lookupUserForCompany(env, username, companyCode);
  const role = normalizeUserRole(row?.role);
  if (!row || !row.active || !ALLOWED_USER_ROLES.has(role)) {
    await recordLoginFailure(env, acctKey, ACCOUNT_MAX_FAILURES);
    await recordLoginFailure(env, ipKey, IP_MAX_FAILURES);
    await log(env, null, "auth", "Login", 1, "blocked", username, companyCode);
    return { status: 401, body: { error: "بيانات الدخول غير صحيحة أو الصلاحية غير مفعلة" } };
  }
  if (!(await verifyPbkdf2(password, row.password_hash))) {
    await recordLoginFailure(env, acctKey, ACCOUNT_MAX_FAILURES);
    await recordLoginFailure(env, ipKey, IP_MAX_FAILURES);
    await log(env, null, "auth", "Login", 1, "blocked", row.username, companyCode);
    return { status: 401, body: { error: "بيانات الدخول غير صحيحة" } };
  }

  await clearLoginFailures(env, acctKey);
  await clearLoginFailures(env, ipKey);
  const session = await issueSession(env, row.username, companyCode);
  await log(env, null, "auth", "Login", 1, "ok", row.username, companyCode);
  return { status: 200, body: { ...session, displayName: row.display_name || row.username, companyCode, companyName: company.name || companyCode, role: row.role, branchCode: row.branch_code || null } };
}

async function handleAuthRefresh(req, env) {
  const b = await req.json().catch(() => ({}));
  const refreshToken = String(b.refreshToken || "");
  if (!refreshToken) return { status: 400, body: { error: "رمز التجديد مطلوب" } };
  const hash = await sha256(refreshToken);
  const row = await env.DB.prepare("SELECT username,company_code,expires_at,revoked FROM refresh_tokens WHERE token_hash=?").bind(hash).first();
  if (!row || row.revoked || new Date(row.expires_at).getTime() < Date.now()) return { status: 401, body: { error: "انتهت الجلسة، الرجاء تسجيل الدخول مرة أخرى" } };
  // Atomic single-use token rotation: prevents concurrent reuse race conditions.
  const revoked = await env.DB.prepare("UPDATE refresh_tokens SET revoked=1 WHERE token_hash=? AND revoked=0").bind(hash).run();
  if (!revoked?.meta?.changes) return { status: 401, body: { error: "انتهت الجلسة، الرجاء تسجيل الدخول مرة أخرى" } };

  const targetCompany = row.company_code || "MAIN";
  const user = await lookupUserForCompany(env, row.username, targetCompany);
  const role = normalizeUserRole(user?.role);
  if (!user || !user.active || !ALLOWED_USER_ROLES.has(role)) return { status: 401, body: { error: "الحساب غير نشط" } };
  const comp = await env.DB.prepare("SELECT name,active FROM companies WHERE code=?").bind(targetCompany).first();
  if (!comp || !comp.active) return { status: 401, body: { error: "الشركة غير نشطة" } };
  const session = await issueSession(env, user.username, targetCompany);
  return { status: 200, body: { ...session, displayName: user.display_name || user.username, companyCode: targetCompany, companyName: comp?.name || targetCompany, role: user.role, branchCode: user.branch_code || null } };
}

async function handleAuthLogout(req, env) {
  const b = await req.json().catch(() => ({}));
  const refreshToken = String(b.refreshToken || "");
  if (refreshToken) await env.DB.prepare("UPDATE refresh_tokens SET revoked=1 WHERE token_hash=?").bind(await sha256(refreshToken)).run();
  return { status: 200, body: { ok: true } };
}

async function log(env, branch, direction, entity, count, result, detail, companyCode = "MAIN") {
  try { await env.DB.prepare("INSERT INTO sync_log(ts,company_code,branch_code,direction,entity_type,count,result,detail) VALUES(?,?,?,?,?,?,?,?)").bind(now(), companyCode, branch || null, direction, entity || null, count || 0, result, detail ? String(detail).slice(0, 500) : null).run(); } catch { }
}
async function usage(env, bytesIn, bytesOut, isError, companyCode = "MAIN") {
  try { await env.DB.prepare("INSERT INTO usage_daily(day,requests,bytes_in,bytes_out,errors) VALUES(?,1,?,?,?) ON CONFLICT(day) DO UPDATE SET requests=requests+1,bytes_in=bytes_in+?,bytes_out=bytes_out+?,errors=errors+?")
    .bind(now().slice(0, 10), bytesIn, bytesOut, isError ? 1 : 0, bytesIn, bytesOut, isError ? 1 : 0).run(); } catch { }
  try { await env.DB.prepare("INSERT INTO usage_daily_by_company(company_code,day,requests,bytes_in,bytes_out,errors) VALUES(?,?,1,?,?,?) ON CONFLICT(company_code,day) DO UPDATE SET requests=requests+1,bytes_in=bytes_in+?,bytes_out=bytes_out+?,errors=errors+?")
    .bind(companyCode, now().slice(0, 10), bytesIn, bytesOut, isError ? 1 : 0, bytesIn, bytesOut, isError ? 1 : 0).run(); } catch { }
}

async function authenticate(req, env) {
  const authHeader = req.headers.get("Authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const payload = await verifyToken(env, authHeader.slice(7).trim());
    if (!payload || !payload.sub) return { error: "جلسة الدخول غير صالحة أو منتهية", status: 401 };
    const companyCode = String(payload.companyCode || "MAIN").toUpperCase();
    const user = await lookupUserForCompany(env, payload.sub, companyCode);
    const role = normalizeUserRole(user?.role);
    if (!user || !user.active || !ALLOWED_USER_ROLES.has(role))
      return { error: "الحساب غير نشط أو لم تعد لديه الصلاحية", status: 401 };
    const company = await env.DB.prepare("SELECT active FROM companies WHERE code=?").bind(companyCode).first();
    if (!company || !company.active) return { error: "الشركة غير نشطة", status: 401 };
    const assignedBranch = user.branch_code ? String(user.branch_code).trim().toUpperCase() : null;
    return { role: "owner", userRole: role, assignedBranch, viaUserToken: true, username: user.username, companyCode };
  }
  const key = (req.headers.get("X-CashierGold-Key") || "").trim();
  if (!key) return { error: "مفتاح الاتصال مفقود", status: 401 };
  const ownerKey = (env.OWNER_KEY || "").trim();
  if (ownerKey && safeEq(key, ownerKey)) {
    const hdrCompany = (req.headers.get("X-CashierGold-Company") || "").trim().toUpperCase();
    const companyCode = /^[A-Z0-9_-]{2,32}$/.test(hdrCompany) ? hdrCompany : "MAIN";
    return { role: "owner", userRole: "admin", companyCode, viaMasterKey: true };
  }
  const row = await env.DB.prepare("SELECT code,active,company_code FROM branches WHERE key_hash=?").bind(await sha256(key)).first();
  if (!row) return { error: "مفتاح غير صالح", status: 401 };
  if (!row.active) return { error: "هذا الفرع موقوف من صاحب الشركة", status: 403 };
  const company = await env.DB.prepare("SELECT active FROM companies WHERE code=?").bind(row.company_code || "MAIN").first();
  if (!company || !company.active) return { error: "الشركة غير نشطة", status: 403 };
  return { role: "branch", userRole: "branch", code: row.code, companyCode: row.company_code || "MAIN" };
}

function isOwnerOrAdminActor(auth) {
  return !!auth.viaMasterKey || (!!auth.viaUserToken && (auth.userRole === "owner" || auth.userRole === "admin"));
}

function isBranchBoundStaff(auth) {
  return !!auth.viaUserToken && (auth.userRole === "manager" || auth.userRole === "cashier");
}

function isStaffRestrictedToBranch(auth) {
  return isBranchBoundStaff(auth);
}

async function isCompanyBranchValid(env, auth, rawBranch) {
  const code = String(rawBranch || "").trim().toUpperCase();
  if (!code || code.length > 32) return false;
  if (code === "MAIN" && auth.companyCode === "MAIN") return true;
  if (code === "CENTRAL" && isOwnerOrAdminActor(auth)) return true;
  const row = await env.DB.prepare("SELECT 1 x FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(code, auth.companyCode).first();
  return !!row;
}

async function handlePush(req, env, auth) {
  let list;
  try { list = await req.json(); } catch { return { status: 400, body: { error: "JSON غير صالح" } }; }
  if (!Array.isArray(list)) return { status: 400, body: { error: "المتوقع قائمة أحداث" } };
  const accepted = [], rejected = [];
  const ownerOrAdmin = isOwnerOrAdminActor(auth);
  const restrictedStaff = isStaffRestrictedToBranch(auth);

  for (const e of list.slice(0, 500)) {
    const eventId = e.eventId ?? e.EventId, branch = e.branchCode ?? e.BranchCode, type = e.entityType ?? e.EntityType,
      op = e.operation ?? e.Operation, payload = e.payload ?? e.Payload ?? "", device = e.deviceId ?? e.DeviceId, company = e.companyCode ?? e.CompanyCode, created = e.createdAt ?? e.CreatedAt;
    if (!eventId || !branch || !type || !op) { rejected.push({ eventId, reason: "حقول ناقصة" }); continue; }
    if (auth.viaUserToken && auth.userRole === "cashier" && !CASHIER_WRITE_TYPES.has(String(type))) {
      rejected.push({ eventId, reason: "هذه العملية غير متاحة لصلاحية الكاشير" });
      await log(env, auth.assignedBranch || String(branch), "push", type, 1, "blocked", "محاولة كاشير لإرسال نوع عملية غير مسموح", auth.companyCode);
      continue;
    }
    const upperBranch = String(branch).trim().toUpperCase();
    if (auth.role === "branch" && auth.code.toUpperCase() !== upperBranch) {
      rejected.push({ eventId, reason: "فرع آخر" });
      await log(env, auth.code, "push", type, 1, "blocked", `محاولة إرسال بيانات باسم الفرع ${branch}`, auth.companyCode);
      continue;
    }
    if (restrictedStaff && (!auth.assignedBranch || auth.assignedBranch !== upperBranch)) {
      rejected.push({ eventId, reason: auth.assignedBranch ? "فرع آخر غير مصرح به لهذا الحساب" : "يجب تعيين فرع لحساب المدير/الكاشير" });
      await log(env, auth.assignedBranch || upperBranch, "push", type, 1, "blocked", `محاولة إرسال باسم الفرع ${branch}`, auth.companyCode);
      continue;
    }
    if (company && String(company).trim().toUpperCase() !== auth.companyCode) {
      rejected.push({ eventId, reason: "شركة أخرى" });
      await log(env, auth.code || upperBranch, "push", type, 1, "blocked", "محاولة إرسال بيانات لشركة أخرى", auth.companyCode);
      continue;
    }
    if (auth.viaUserToken && !(await isCompanyBranchValid(env, auth, upperBranch))) {
      rejected.push({ eventId, reason: "الفرع غير مسجل أو موقوف ضمن الشركة" });
      await log(env, upperBranch, "push", type, 1, "blocked", `رفض فرع غير مسجل ${branch}`, auth.companyCode);
      continue;
    }
    if (await env.DB.prepare("SELECT 1 x FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first()) {
      accepted.push(eventId);
      continue;
    }

    let held = 0, note = null;
    if (!ownerOrAdmin && OWNER_ONLY.has(type)) { held = 2; note = "للمالك فقط"; }
    let payloadToStore = payload, priceChange = null;
    if (type === "Product" && held === 0) {
      let p = null; try { p = JSON.parse(payload); } catch { }
      if (p && (p.Barcode ?? p.barcode)) {
        const barcode = String(p.Barcode ?? p.barcode), newPrice = Number(p.SalePrice ?? p.salePrice ?? 0);
        const cur = await env.DB.prepare("SELECT price FROM product_prices_by_company WHERE company_code=? AND barcode=?").bind(auth.companyCode, barcode).first();
        // Only genuine Owner/Admin or MasterKey can publish approved central prices; Manager/Cashier/Branch go through approval queue.
        if (ownerOrAdmin) {
          const decidedBy = auth.username || "owner";
          await env.DB.prepare("INSERT INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by) VALUES(?,?,?,?,?) ON CONFLICT(company_code,barcode) DO UPDATE SET price=?,updated_at=?,decided_by=?").bind(auth.companyCode, barcode, newPrice, now(), decidedBy, newPrice, now(), decidedBy).run();
          if (!cur || cur.price !== newPrice) {
            await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,created_at,decided_at,decided_by) VALUES(?,?,?,?,?,?, 'approved',?,?,?)").bind(auth.companyCode, barcode, p.Name ?? p.name ?? null, cur ? cur.price : null, newPrice, upperBranch, now(), now(), decidedBy).run();
            await env.DB.prepare("UPDATE price_changes SET status='approved',decided_at=?,decided_by=? WHERE company_code=? AND barcode=? AND status='pending'").bind(now(), decidedBy, auth.companyCode, barcode).run();
          }
        } else if (!cur) {
          held = 1; note = "منتج جديد بانتظار اعتماد السعر"; priceChange = { barcode, name: p.Name ?? p.name, old: null, nu: newPrice };
        } else if (cur.price !== newPrice) {
          if (p.SalePrice !== undefined) p.SalePrice = cur.price; else p.salePrice = cur.price;
          payloadToStore = JSON.stringify(p); note = "السعر المعتمد بقي كما هو";
          priceChange = { barcode, name: p.Name ?? p.name, old: cur.price, nu: newPrice };
        }
      }
    }
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .bind(eventId, auth.companyCode, upperBranch, device ?? null, type, op, payloadToStore, created ?? null, now(), held).run();
    const fresh = (ins.meta?.changes ?? 0) > 0;
    if (fresh && priceChange) {
      const row = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first();
      await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,event_row,created_at) VALUES(?,?,?,?,?,?,'pending',?,?)").bind(auth.companyCode, priceChange.barcode, priceChange.name ?? null, priceChange.old, priceChange.nu, upperBranch, row.id, now()).run();
    }
    if (fresh && priceChange && priceChange.old != null) {
      await env.DB.prepare("INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)")
        .bind(auth.companyCode + ":CENTRAL:revert:" + eventId, auth.companyCode, "CENTRAL", "central", "Product", "Upsert", payloadToStore, now(), now()).run();
    }
    if (fresh && held === 2) await log(env, upperBranch, "push", type, 1, "blocked", note, auth.companyCode);
    accepted.push(eventId);
  }
  const bc = auth.role === "branch" ? auth.code : (list[0]?.branchCode ?? list[0]?.BranchCode);
  await log(env, bc, "push", null, accepted.length, rejected.length ? "partial" : "ok", rejected.length ? JSON.stringify(rejected).slice(0, 400) : null, auth.companyCode);
  if (bc) await env.DB.prepare("UPDATE branches SET last_sync_ok=?,last_seen=?,last_error=NULL WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(now(), now(), bc, auth.companyCode).run();
  return { status: 200, body: { accepted: accepted.length, acceptedEventIds: accepted, rejected } };
}

async function handlePull(url, env, auth) {
  const after = Number(url.searchParams.get("afterId") || 0) || 0;
  const branch = String(url.searchParams.get("branchCode") || "").trim();
  const deviceId = url.searchParams.get("deviceId") || "";
  if (!branch) return { status: 400, body: { error: "كود الفرع مطلوب" } };
  if (auth.role === "branch" && auth.code.toUpperCase() !== branch.toUpperCase()) {
    await log(env, auth.code, "pull", null, 0, "blocked", `طلب بيانات الفرع ${branch}`, auth.companyCode);
    return { status: 403, body: { error: "غير مسموح بقراءة بيانات فرع آخر" } };
  }
  if (isStaffRestrictedToBranch(auth) && (!auth.assignedBranch || auth.assignedBranch !== branch.toUpperCase())) {
    await log(env, auth.assignedBranch || branch, "pull", null, 0, "blocked", `طلب بيانات الفرع ${branch}`, auth.companyCode);
    return { status: 403, body: { error: "غير مسموح بقراءة بيانات فرع آخر غير فرعك المعيّن" } };
  }
  const target = await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(branch, auth.companyCode).first();
  if (!target && !(branch.toUpperCase() === "MAIN" && auth.companyCode === "MAIN")) {
    return { status: 403, body: { error: "الفرع غير مسجل ضمن الشركة الحالية" } };
  }
  const rs = await env.DB.prepare(
    "SELECT id,event_id,company,branch_code,device_id,entity_type,operation,payload,created_at FROM events WHERE company=? AND id>? AND held=0 AND (" +
    "(UPPER(branch_code)<>UPPER(?) AND (entity_type IN ('Product','Branch') OR (entity_type='Transfer' AND UPPER(COALESCE(json_extract(payload,'$.ToBranchCode'),''))=UPPER(?))))" +
    " OR " +
    "(entity_type='StockDelta' AND UPPER(branch_code)=UPPER(?) AND COALESCE(device_id,'')<>?)" +
    ") ORDER BY id LIMIT 200"
  ).bind(auth.companyCode, after, branch, branch, branch, deviceId).all();
  const events = (rs.results || []).map(r => ({ serverId: r.id, branchCode: r.branch_code, event: { eventId: r.event_id, companyCode: r.company, deviceId: r.device_id, branchCode: r.branch_code, entityType: r.entity_type, operation: r.operation, payload: r.payload, createdAt: r.created_at } }));
  await log(env, branch, "pull", null, events.length, "ok", null, auth.companyCode);
  if (branch) await env.DB.prepare("UPDATE branches SET last_sync_ok=?,last_seen=? WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(now(), now(), branch, auth.companyCode).run();
  return { status: 200, body: { events } };
}

async function mobileBranch(env, auth, rawCode) {
  const code = String(rawCode || "").trim().toUpperCase();
  if (!code || code.length > 32) return null;
  if (isStaffRestrictedToBranch(auth) && (!auth.assignedBranch || auth.assignedBranch !== code)) return null;
  const row = await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(code, auth.companyCode).first();
  if (row) return row.code;
  return code === "MAIN" && auth.companyCode === "MAIN" ? "MAIN" : null;
}

async function handleMobileSummary(url, env, auth) {
  if (!auth.viaUserToken || !MANAGER_AND_ABOVE_ROLES.has(auth.userRole))
    return { status: 403, body: { error: "لوحة التحكم متاحة لمدير النظام أو صاحب الشركة أو المدير فقط" } };

  const rawBranch = String(url.searchParams.get("branchCode") || "").trim().toUpperCase();
  if (!rawBranch || rawBranch.length > 32)
    return { status: 400, body: { error: "كود الفرع مطلوب" } };
  if (isStaffRestrictedToBranch(auth) && (!auth.assignedBranch || auth.assignedBranch !== rawBranch))
    return { status: 403, body: { error: "غير مصرح لك بعرض تقارير فرع آخر" } };
  const branch = await mobileBranch(env, auth, rawBranch);
  if (!branch)
    return { status: 403, body: { error: "الفرع غير تابع للشركة الحالية" } };

  const requestedDate = String(url.searchParams.get("localDate") || "");
  const today = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : now().slice(0, 10);
  const dayKeys = [];
  const todayDate = new Date(today + "T00:00:00Z");
  if (Number.isNaN(todayDate.getTime())) return { status: 400, body: { error: "التاريخ غير صحيح" } };
  for (let i = 6; i >= 0; i--) {
    const d = new Date(todayDate.getTime() - i * 86400000);
    dayKeys.push(d.toISOString().slice(0, 10));
  }

  const aggregateResult = await env.DB.prepare(
    "SELECT substr(COALESCE(json_extract(payload,'$.Sale.CreatedAt'),json_extract(payload,'$.sale.createdAt'),created_at),1,10) AS sale_day, " +
    "SUM(CASE WHEN entity_type='Return' THEN -ABS(CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL)) " +
    "ELSE CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL) END) AS sale_total, " +
    "SUM(CASE WHEN entity_type='Sale' THEN CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL) ELSE 0 END) AS gross_total, " +
    "SUM(CASE WHEN entity_type='Return' THEN ABS(CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL)) ELSE 0 END) AS returns_total, " +
    "SUM(CASE WHEN entity_type='Sale' THEN 1 ELSE 0 END) AS invoice_count " +
    "FROM events WHERE company=? AND entity_type IN ('Sale','Return') AND operation='Create' AND held=0 AND UPPER(branch_code)=UPPER(?) AND json_valid(payload) " +
    "AND substr(COALESCE(json_extract(payload,'$.Sale.CreatedAt'),json_extract(payload,'$.sale.createdAt'),created_at),1,10) BETWEEN ? AND ? GROUP BY sale_day"
  ).bind(auth.companyCode, branch, dayKeys[0], today).all();
  const dayTotals = new Map(dayKeys.map(d => [d, 0]));
  let todaySales = 0, todayGrossSales = 0, todayReturns = 0, todayInvoices = 0;
  for (const row of (aggregateResult.results || [])) {
    const day = String(row.sale_day || "");
    const total = Number(row.sale_total || 0);
    if (dayTotals.has(day)) dayTotals.set(day, total);
    if (day === today) {
      todaySales = total;
      todayGrossSales = Number(row.gross_total || 0);
      todayReturns = Number(row.returns_total || 0);
      todayInvoices = Number(row.invoice_count || 0);
    }
  }

  // Paginated scan for accurate topProducts & recentSales without truncation at 5,000 rows.
  const recentSales = [];
  const top = new Map();
  let cursorId = Number.MAX_SAFE_INTEGER;
  for (let page = 0; page < 50; page++) {
    const batch = await env.DB.prepare(
      "SELECT id,event_id,entity_type,created_at,payload FROM events WHERE company=? AND entity_type IN ('Sale','Return') AND operation='Create' AND held=0 AND UPPER(branch_code)=UPPER(?) AND id<? ORDER BY id DESC LIMIT 1000"
    ).bind(auth.companyCode, branch, cursorId).all();
    const rows = batch.results || [];
    if (!rows.length) break;
    for (const row of rows) {
      cursorId = Number(row.id);
      let p;
      try { p = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload; } catch { continue; }
      const sale = p?.Sale || p?.sale || p || {};
      const createdAt = String(sale.CreatedAt || sale.createdAt || row.created_at || "");
      const dateKey = createdAt.slice(0, 10);
      const rawTotal = Number(sale.Total ?? sale.total ?? 0);
      const isReturn = row.entity_type === "Return" || sale.IsReturn === true || sale.isReturn === true;
      const total = isReturn ? -Math.abs(rawTotal) : rawTotal;
      if (!Number.isFinite(total)) continue;
      if (recentSales.length < 15) {
        recentSales.push({
          invoice: String(sale.InvoiceNo || sale.invoiceNo || sale.InvoiceNumber || sale.invoiceNumber || row.event_id || "—"),
          originalInvoice: String(p?.OriginalInvoiceNo || p?.originalInvoiceNo || ""),
          isReturn,
          total,
          createdAt,
          dateKey
        });
      }
      const items = Array.isArray(p?.Items) ? p.Items : (Array.isArray(p?.items) ? p.items : []);
      for (const item of items) {
        const barcode = String(item.Barcode || item.barcode || "").trim();
        const quantity = Number(item.Quantity ?? item.quantity ?? 0);
        if (!barcode || !Number.isFinite(quantity)) continue;
        const current = top.get(barcode) || { name: String(item.Name || item.name || barcode), barcode, quantity: 0 };
        current.quantity += isReturn ? -Math.abs(quantity) : quantity;
        top.set(barcode, current);
      }
    }
    if (rows.length < 1000) break;
  }

  // Count latest active products without silent cap
  const latestProducts = new Map();
  let prodCursor = Number.MAX_SAFE_INTEGER;
  for (let page = 0; page < 50; page++) {
    const productResult = await env.DB.prepare(
      "SELECT id,payload FROM events WHERE company=? AND entity_type='Product' AND held=0 AND id<? ORDER BY id DESC LIMIT 1000"
    ).bind(auth.companyCode, prodCursor).all();
    const pRows = productResult.results || [];
    if (!pRows.length) break;
    for (const row of pRows) {
      prodCursor = Number(row.id);
      let product;
      try { product = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload; } catch { continue; }
      const barcode = String(product?.Barcode || product?.barcode || "").trim();
      if (!barcode || latestProducts.has(barcode)) continue;
      latestProducts.set(barcode, product?.IsActive !== false && product?.isActive !== false);
    }
    if (pRows.length < 1000) break;
  }

  // Query today's purchases/expenses & latest shifts separately so many expenses never push out Shift rows
  const todayOps = await env.DB.prepare(
    "SELECT entity_type,created_at,payload FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type IN ('Purchase','Expense','ShopPurchase','TraderPayment') AND held=0 AND substr(COALESCE(created_at,received_at),1,10)=? ORDER BY id DESC"
  ).bind(auth.companyCode, branch, today).all();
  let todayExpenses = 0, todayShopPurchases = 0, todayTraderPayments = 0, purchaseInvoices = 0, purchaseItems = 0, todayPurchasesTotal = 0;
  for (const row of (todayOps.results || [])) {
    let p;
    try { p = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload; } catch { continue; }
    const entity = row.entity_type === "Purchase" ? (p?.Purchase || p?.purchase || p || {}) : row.entity_type === "Expense" ? (p?.Expense || p?.expense || p || {}) : p || {};
    const amount = Number(entity.Amount ?? entity.amount ?? entity.Total ?? entity.total ?? 0);
    if (row.entity_type === "Purchase") {
      purchaseInvoices++;
      const pTotal = Number(entity.Total ?? entity.total ?? 0);
      if (Number.isFinite(pTotal)) todayPurchasesTotal += pTotal;
      for (const item of (Array.isArray(p?.Items) ? p.Items : (Array.isArray(p?.items) ? p.items : []))) {
        const quantity = Number(item.Quantity ?? item.quantity ?? 0);
        if (Number.isFinite(quantity)) purchaseItems += quantity;
      }
    } else if (row.entity_type === "ShopPurchase" && Number.isFinite(amount)) {
      todayShopPurchases += amount;
      todayExpenses += amount;
    } else if (row.entity_type === "TraderPayment" && Number.isFinite(amount)) {
      todayTraderPayments += amount;
      todayExpenses += amount;
    } else if (row.entity_type === "Expense" && Number.isFinite(amount)) {
      todayExpenses += amount;
      const category = String(p?.Category || p?.category || "");
      const description = String(entity.Description || entity.description || "");
      if (category === "ShopPurchase" || description.startsWith("شراء منتج للمحل:")) todayShopPurchases += amount;
      else if (category === "TraderPayment" || description.startsWith("دفع فاتورة لتاجر:")) todayTraderPayments += amount;
    }
  }

  const shiftRows = await env.DB.prepare(
    "SELECT operation,created_at,payload FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Shift' AND held=0 ORDER BY id DESC LIMIT 100"
  ).bind(auth.companyCode, branch).all();
  let shiftsStarted = 0, latestShift = null, userLatestShift = null;
  for (const row of (shiftRows.results || [])) {
    let p;
    try { p = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload; } catch { continue; }
    const entity = p?.Shift || p?.shift || p || {};
    const shiftTime = String(entity.ClosedAt || entity.closedAt || entity.StartedAt || entity.startedAt || row.created_at || "");
    if (row.operation === "Start" && shiftTime.slice(0, 10) === today) shiftsStarted++;
    const shiftObj = {
      userName: String(p?.UserName || p?.userName || ""),
      status: String(entity.Status || entity.status || (row.operation === "Close" ? "Closed" : "Open")),
      startedAt: String(entity.StartedAt || entity.startedAt || ""),
      closedAt: String(entity.ClosedAt || entity.closedAt || ""),
      cashSales: Number(entity.CashSales ?? entity.cashSales ?? 0),
      cardSales: Number(entity.CardSales ?? entity.cardSales ?? 0),
      traderPayments: Number(entity.TraderPayments ?? entity.traderPayments ?? 0),
      shopPurchases: Number(entity.ShopPurchases ?? entity.shopPurchases ?? 0)
    };
    if (!latestShift) latestShift = shiftObj;
    if (!userLatestShift && shiftObj.userName.toLowerCase() === String(auth.username || "").toLowerCase()) {
      userLatestShift = shiftObj;
    }
  }

  let lastSync = null;
  let branchName = branch;
  try {
    const syncRow = await env.DB.prepare("SELECT name,last_sync_ok FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(branch, auth.companyCode).first();
    lastSync = syncRow?.last_sync_ok || null;
    if (syncRow?.name) branchName = syncRow.name;
  } catch { }

  const fmtTime = value => value.length >= 16 ? value.slice(11, 16) : value;
  return { status: 200, body: {
    companyCode: auth.companyCode,
    branchCode: branch,
    branchName,
    todaySales: Math.round((todaySales + Number.EPSILON) * 100) / 100,
    todayGrossSales: Math.round((todayGrossSales + Number.EPSILON) * 100) / 100,
    todayReturns: Math.round((todayReturns + Number.EPSILON) * 100) / 100,
    todayInvoices,
    purchaseInvoices,
    purchaseItems: Math.round((purchaseItems + Number.EPSILON) * 1000) / 1000,
    todayPurchasesTotal: Math.round((todayPurchasesTotal + Number.EPSILON) * 100) / 100,
    todayExpenses: Math.round((todayExpenses + Number.EPSILON) * 100) / 100,
    todayShopPurchases: Math.round((todayShopPurchases + Number.EPSILON) * 100) / 100,
    todayTraderPayments: Math.round((todayTraderPayments + Number.EPSILON) * 100) / 100,
    shiftsStarted,
    latestShift,
    userLatestShift,
    products: [...latestProducts.values()].filter(Boolean).length,
    sevenDays: dayKeys.map(d => ({ day: d.slice(5), total: Math.round(((dayTotals.get(d) || 0) + Number.EPSILON) * 100) / 100 })),
    recentSales: recentSales.slice(0, 10).map(s => ({ invoice: s.invoice, originalInvoice: s.originalInvoice || null, isReturn: s.isReturn, total: s.total, time: `${s.dateKey} ${fmtTime(s.createdAt)}`.trim() })),
    topProducts: [...top.values()].filter(p => p.quantity > 0).sort((a, b) => b.quantity - a.quantity).slice(0, 10),
    lastSync
  } };
}

const MOBILE_READ_TYPES = new Set(["Product", "Sale", "Return", "Purchase", "Expense", "Shift", "Transfer", "StockAdjustment", "ShopPurchase", "TraderPayment"]);
const MOBILE_WRITE_TYPES = new Set(["Product", "Sale", "Return", "Purchase", "Expense", "Shift", "Transfer", "StockAdjustment", "ShopPurchase", "TraderPayment"]);
function eventPayload(value) { try { return typeof value === "string" ? JSON.parse(value) : value; } catch { return {}; } }

async function handleMobileOperations(req, url, env, auth) {
  if (!auth.viaUserToken || !ALLOWED_USER_ROLES.has(auth.userRole)) return { status: 403, body: { error: "عمليات التطبيق تتطلب تسجيل دخول مستخدم" } };
  const isCashier = auth.userRole === "cashier";
  const restrictedStaff = isStaffRestrictedToBranch(auth);
  const b = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  const rawBranch = req.method === "POST" ? b.branchCode : (url.searchParams.get("branchCode") || (restrictedStaff ? auth.assignedBranch : "MAIN"));
  const requestedUpper = String(rawBranch || "").trim().toUpperCase();
  const isAllBranches = req.method === "GET" && requestedUpper === "ALL";
  if (restrictedStaff && (!auth.assignedBranch || isAllBranches || requestedUpper !== auth.assignedBranch)) {
    return { status: 403, body: { error: auth.assignedBranch ? "هذا الحساب مقصور على الفرع المعيّن له فقط" : "حساب المدير/الكاشير يجب أن يكون مرتبطًا بفرع محدد" } };
  }
  const branch = isAllBranches ? "ALL" : await mobileBranch(env, auth, rawBranch);
  if (!branch) return { status: 403, body: { error: "الفرع غير تابع للشركة الحالية أو موقوف" } };

  if (req.method === "GET") {
    const type = String(url.searchParams.get("type") || "").trim();
    if (type && !MOBILE_READ_TYPES.has(type)) return { status: 400, body: { error: "نوع البيانات غير مدعوم" } };
    if (isCashier && type && !CASHIER_READ_TYPES.has(type)) {
      return { status: 403, body: { error: "هذه البيانات غير متاحة لصلاحية الكاشير" } };
    }
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 300) || 300, 1), 1000);
    const beforeId = Math.max(0, Number(url.searchParams.get("beforeId") || 0) || 0);
    const fromDate = String(url.searchParams.get("fromDate") || "").trim();
    const toDate = String(url.searchParams.get("toDate") || "").trim();

    const where = ["company=?", "held=0"];
    const args = [auth.companyCode];
    if (beforeId > 0) {
      where.push("id<?");
      args.push(beforeId);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      where.push("substr(COALESCE(created_at,received_at),1,10)>=?");
      args.push(fromDate);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      where.push("substr(COALESCE(created_at,received_at),1,10)<=?");
      args.push(toDate);
    }

    if (type === "Product") {
      where.push("entity_type='Product'");
    } else if (type === "ShopPurchase") {
      if (!isAllBranches) { where.push("UPPER(branch_code)=UPPER(?)"); args.push(branch); }
      where.push("(entity_type='ShopPurchase' OR (entity_type='Expense' AND (json_extract(payload,'$.Category')='ShopPurchase' OR json_extract(payload,'$.Expense.Description') LIKE 'شراء منتج للمحل:%')))");
    } else if (type === "TraderPayment") {
      if (!isAllBranches) { where.push("UPPER(branch_code)=UPPER(?)"); args.push(branch); }
      where.push("(entity_type='TraderPayment' OR (entity_type='Expense' AND (json_extract(payload,'$.Category')='TraderPayment' OR json_extract(payload,'$.Expense.Description') LIKE 'دفع فاتورة لتاجر:%')))");
    } else if (type === "Transfer") {
      where.push("entity_type='Transfer'");
      if (!isAllBranches) {
        where.push("(UPPER(branch_code)=UPPER(?) OR UPPER(COALESCE(json_extract(payload,'$.ToBranchCode'),json_extract(payload,'$.DestinationBranchCode'),''))=UPPER(?))");
        args.push(branch, branch);
      }
    } else if (type) {
      if (!isAllBranches) { where.push("UPPER(branch_code)=UPPER(?)"); args.push(branch); }
      where.push("entity_type=?");
      args.push(type);
    } else {
      if (!isAllBranches) { where.push("UPPER(branch_code)=UPPER(?)"); args.push(branch); }
      if (isCashier) {
        where.push("entity_type IN ('Sale','Return','Purchase','Shift','ShopPurchase','TraderPayment')");
      } else {
        where.push("entity_type IN ('Sale','Return','Purchase','Expense','Shift','Transfer','StockAdjustment','ShopPurchase','TraderPayment')");
      }
    }

    args.push(limit + 1);
    const rs = await env.DB.prepare(
      `SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`
    ).bind(...args).all();

    const rawRows = rs.results || [];
    const hasMore = rawRows.length > limit;
    const sliced = hasMore ? rawRows.slice(0, limit) : rawRows;
    const nextBeforeId = hasMore && sliced.length ? Number(sliced[sliced.length - 1].id) : null;
    const mapped = sliced.map(e => ({ id: e.id, eventId: e.event_id, branchCode: e.branch_code, entityType: e.entity_type, operation: e.operation, payload: eventPayload(e.payload), createdAt: e.created_at }));
    return { status: 200, body: { branchCode: branch, events: mapped, hasMore, nextBeforeId } };
  }

  if (req.method !== "POST") return { status: 405, body: { error: "طريقة الطلب غير مدعومة" } };
  const type = String(b.entityType || "").trim(), operation = String(b.operation || "").trim();
  if (!MOBILE_WRITE_TYPES.has(type)) return { status: 400, body: { error: "نوع العملية غير مسموح من التطبيق" } };
  if (isCashier && !CASHIER_WRITE_TYPES.has(type)) {
    return { status: 403, body: { error: "هذه العملية غير متاحة لصلاحية الكاشير" } };
  }
  if ((type === "Shift" && !["Start", "Close"].includes(operation)) || (type !== "Shift" && operation !== (type === "Product" ? "Upsert" : "Create")))
    return { status: 400, body: { error: "نوع الحدث غير صالح" } };
  if (!b.payload || typeof b.payload !== "object" || Array.isArray(b.payload)) return { status: 400, body: { error: "بيانات العملية غير صالحة" } };
  if (type === "Product") {
    const bc = String(b.payload.Barcode || b.payload.barcode || "").trim();
    const nm = String(b.payload.Name || b.payload.name || "").trim();
    if (!bc || !nm) return { status: 400, body: { error: "اسم المنتج والباركود مطلوبان" } };
    if (isCashier) {
      const existingPrice = await env.DB.prepare("SELECT 1 x FROM product_prices_by_company WHERE company_code=? AND barcode=?").bind(auth.companyCode, bc).first();
      const existingEvent = existingPrice
        ? existingPrice
        : await env.DB.prepare("SELECT 1 x FROM events WHERE company=? AND entity_type='Product' AND held=0 AND (json_extract(payload,'$.Barcode')=? OR json_extract(payload,'$.barcode')=?) LIMIT 1").bind(auth.companyCode, bc, bc).first();
      if (existingEvent) {
        return { status: 403, body: { error: "الكاشير يمكنه إضافة منتج جديد أثناء المشتريات فقط ولا يمكنه تعديل المنتجات الحالية" } };
      }
    }
  }
  if (type === "Sale") {
    const items = Array.isArray(b.payload.Items) ? b.payload.Items : (Array.isArray(b.payload.items) ? b.payload.items : []);
    if (items.length === 0 || items.some(i => !(Number(i.Quantity ?? i.quantity) > 0))) {
      return { status: 400, body: { error: "أضف أصنافًا وكميات صحيحة إلى فاتورة البيع" } };
    }
  }
  if (type === "Return") {
    const items = Array.isArray(b.payload.Items) ? b.payload.Items : (Array.isArray(b.payload.items) ? b.payload.items : []);
    if (items.length === 0 || items.some(i => !(Number(i.Quantity ?? i.quantity) > 0))) {
      return { status: 400, body: { error: "أضف أصنافًا وكميات صحيحة إلى فاتورة المرتجع" } };
    }
  }
  if (type === "Expense" && (!(Number(b.payload.Expense?.Amount ?? b.payload.Amount ?? b.payload.amount) > 0))) return { status: 400, body: { error: "مبلغ المصروف غير صالح" } };
  if (type === "ShopPurchase" && (!(Number(b.payload.Total ?? b.payload.Amount ?? b.payload.Price ?? 0) > 0) || !String(b.payload.ProductName || b.payload.Name || "").trim())) return { status: 400, body: { error: "اسم المنتج والمبلغ مطلوبان" } };
  if (type === "TraderPayment" && (!(Number(b.payload.Amount ?? 0) > 0) || !String(b.payload.TraderName || b.payload.SupplierName || "").trim())) return { status: 400, body: { error: "اسم التاجر والمبلغ مطلوبان" } };
  if (type === "Purchase" && (!Array.isArray(b.payload.Items) || b.payload.Items.length === 0 || b.payload.Items.some(i => !(Number(i.Quantity) > 0)))) return { status: 400, body: { error: "أضف أصنافًا وكميات صحيحة إلى فاتورة الاستلام" } };
  if (type === "Transfer") {
    const destRaw = String(b.payload.ToBranchCode || b.payload.DestinationBranchCode || "").trim().toUpperCase();
    const destRow = destRaw ? await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(destRaw, auth.companyCode).first() : null;
    const destination = destRow ? destRow.code : (destRaw === "MAIN" && auth.companyCode === "MAIN" ? "MAIN" : null);
    if (!destination || destination === branch) return { status: 403, body: { error: "فرع التحويل غير صالح أو خارج الشركة" } };
    if (!Array.isArray(b.payload.Items) || b.payload.Items.length === 0 || b.payload.Items.some(i => !String(i.Barcode || i.barcode || "").trim() || !(Number(i.Quantity ?? i.quantity) > 0))) return { status: 400, body: { error: "أضف صنفًا وكمية صحيحة للتحويل" } };
    b.payload.ToBranchCode = destination;
  }
  if (type === "StockAdjustment" && !Number.isFinite(Number(b.payload.delta ?? b.payload.Delta))) return { status: 400, body: { error: "فرق المخزون غير صالح" } };
  if (type === "Shift") {
    const userName = String(b.payload.UserName || b.payload.userName || auth.username).trim();
    const latestShift = await env.DB.prepare("SELECT operation FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Shift' AND held=0 AND COALESCE(json_extract(payload,'$.UserName'),json_extract(payload,'$.userName'),'')=? ORDER BY id DESC LIMIT 1").bind(auth.companyCode, branch, userName).first();
    if (operation === "Start" && latestShift?.operation === "Start") return { status: 409, body: { error: "يوجد شيفت مفتوح لهذا المستخدم" } };
    if (operation === "Close" && latestShift?.operation !== "Start") return { status: 409, body: { error: "لا يوجد شيفت مفتوح لإغلاقه" } };
  }
  const clientRequestId = String(b.requestId || "").trim();
  const eventId = clientRequestId ? (auth.companyCode + ":MOBILE:" + clientRequestId) : (auth.companyCode + ":MOBILE:" + crypto.randomUUID());
  if (await env.DB.prepare("SELECT 1 x FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first()) return { status: 200, body: { accepted: true, eventId, duplicate: true } };
  const targetPushBranch = type === "Product" && isOwnerOrAdminActor(auth) ? "CENTRAL" : branch;
  const envelope = { eventId, companyCode: auth.companyCode, deviceId: "android:" + auth.username, branchCode: targetPushBranch, entityType: type, operation, payload: JSON.stringify(b.payload), createdAt: now() };
  const result = await handlePush(new Request("https://worker.local/api/sync/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([envelope]) }), env, auth);
  if (!result.body?.acceptedEventIds?.includes(eventId)) return { status: 409, body: { error: "تعذر حفظ العملية", rejected: result.body?.rejected || [] } };
  return { status: 201, body: { accepted: true, eventId, entityType: type, branchCode: branch } };
}

const roundReturnQty = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

async function handleMobileReturn(req, env, auth) {
  if (!auth.viaUserToken || !ALLOWED_USER_ROLES.has(auth.userRole)) return { status: 403, body: { error: "تنفيذ المرتجع يتطلب تسجيل دخول مستخدم" } };
  const b = await req.json().catch(() => ({}));
  if (isStaffRestrictedToBranch(auth) && (!auth.assignedBranch || String(b.branchCode || "").trim().toUpperCase() !== auth.assignedBranch)) {
    return { status: 403, body: { error: "غير مصرح بتسجيل مرتجع لفرع آخر غير فرعك المعيّن" } };
  }
  const branch = await mobileBranch(env, auth, b.branchCode);
  const originalInvoiceNo = String(b.originalInvoiceNo || "").trim(), requestId = String(b.requestId || "").trim();
  if (!branch || !originalInvoiceNo || !requestId || !Array.isArray(b.items) || !b.items.length) return { status: 400, body: { error: "الفرع والفاتورة والأصناف مطلوبة" } };
  const eventId = auth.companyCode + ":MOBILE_RETURN:" + requestId;
  const duplicate = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first();
  if (duplicate) return { status: 200, body: { accepted: true, eventId, duplicate: true } };

  let saleRow = null, original = null, saleItems = [], sold = new Map();
  let saleCursor = Number.MAX_SAFE_INTEGER;
  for (let page = 0; page < 50 && !saleRow; page++) {
    const sales = await env.DB.prepare("SELECT id,event_id,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Sale' AND operation='Create' AND held=0 AND id<? ORDER BY id DESC LIMIT 1000").bind(auth.companyCode, branch, saleCursor).all();
    const rows = sales.results || [];
    if (!rows.length) break;
    for (const row of rows) {
      saleCursor = Number(row.id);
      const p = eventPayload(row.payload), sale = p.Sale || p.sale || p;
      const invNo = String(sale.InvoiceNo ?? sale.invoiceNo ?? sale.InvoiceNumber ?? sale.invoiceNumber ?? p.InvoiceNo ?? p.invoiceNo ?? row.event_id ?? "").trim();
      if (invNo !== originalInvoiceNo) continue;
      saleRow = row;
      original = { ...sale, CreatedAt: sale.CreatedAt || sale.createdAt || row.created_at };
      saleItems = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
      for (const item of saleItems) {
        const barcode = String(item.Barcode ?? item.barcode ?? "").trim();
        const qty = Number(item.Quantity ?? item.quantity ?? 0);
        if (barcode && Number.isFinite(qty) && qty > 0) sold.set(barcode, roundReturnQty((sold.get(barcode) || 0) + qty));
      }
      break;
    }
    if (rows.length < 1000) break;
  }
  if (!saleRow || !original || !sold.size) return { status: 404, body: { error: "فاتورة البيع الأصلية غير موجودة" } };

  const returnedEvents = await env.DB.prepare("SELECT payload FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Return' AND held=0 ORDER BY id DESC LIMIT 10000").bind(auth.companyCode, branch).all();
  const returned = new Map();
  for (const row of (returnedEvents.results || [])) {
    const p = eventPayload(row.payload);
    const refInv = String(p.OriginalInvoiceNo ?? p.originalInvoiceNo ?? "").trim();
    if (refInv !== originalInvoiceNo) continue;
    const rItems = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
    for (const item of rItems) {
      const barcode = String(item.Barcode ?? item.barcode ?? "").trim();
      const qty = Math.abs(Number(item.Quantity ?? item.quantity ?? 0));
      if (barcode && Number.isFinite(qty) && qty > 0) returned.set(barcode, roundReturnQty((returned.get(barcode) || 0) + qty));
    }
  }

  const balRows = await env.DB.prepare("SELECT barcode,returned_quantity FROM mobile_return_balances WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND invoice_no=?").bind(auth.companyCode, branch, originalInvoiceNo).all();
  const balReturned = new Map();
  for (const br of (balRows.results || [])) {
    const bc = String(br.barcode || "").trim();
    const rq = Number(br.returned_quantity || 0);
    if (bc && Number.isFinite(rq) && rq > 0) balReturned.set(bc, roundReturnQty(Math.max(balReturned.get(bc) || 0, rq)));
  }

  const seen = new Set(), lines = [];
  for (const item of b.items) {
    const barcode = String(item.barcode ?? item.Barcode ?? "").trim();
    const rawQty = Number(item.quantity ?? item.Quantity);
    if (!barcode || !Number.isFinite(rawQty) || rawQty <= 0 || seen.has(barcode)) {
      return { status: 400, body: { error: "باركود أو كمية المرتجع غير صالحة" } };
    }
    seen.add(barcode);
    const soldQty = sold.get(barcode) || 0;
    const alreadyQty = roundReturnQty(Math.max(returned.get(barcode) || 0, balReturned.get(barcode) || 0));
    const remaining = roundReturnQty(Math.max(0, soldQty - alreadyQty));
    if (rawQty > remaining + 1e-6 || remaining <= 0) {
      return { status: 409, body: { error: "كمية المرتجع أكبر من الكمية المتبقية", barcode, remaining } };
    }
    const quantity = roundReturnQty(Math.min(rawQty, remaining));
    if (!(quantity > 0)) {
      return { status: 409, body: { error: "كمية المرتجع أكبر من الكمية المتبقية", barcode, remaining } };
    }
    const source = saleItems.find(x => String(x.Barcode ?? x.barcode ?? "").trim() === barcode) || {};
    const unitPrice = Number(source.UnitPrice ?? source.unitPrice ?? source.Price ?? source.price ?? 0) || 0;
    const lineTotal = Math.round((quantity * unitPrice + Number.EPSILON) * 100) / 100;
    lines.push({ Barcode: barcode, Name: String(source.Name ?? source.name ?? barcode), Quantity: quantity, UnitPrice: unitPrice, Total: lineTotal });
  }

  const total = Math.round((lines.reduce((sum, x) => sum + x.Total, 0) + Number.EPSILON) * 100) / 100;
  const timestamp = now(), invoice = "R-MOB-" + Date.now();
  const salePayloadObj = eventPayload(saleRow.payload);
  const payload = {
    Sale: { InvoiceNo: invoice, CreatedAt: timestamp, Total: total, Subtotal: total, Discount: 0, Tax: 0, PaymentMethod: String(original.PaymentMethod || original.paymentMethod || "Cash"), CashierName: auth.username, IsReturn: true },
    OriginalInvoiceNo: originalInvoiceNo,
    EmployeeName: auth.username,
    BranchCode: branch,
    WarehouseName: String(salePayloadObj.WarehouseName || salePayloadObj.warehouseName || ""),
    Items: lines
  };

  const statements = [];
  for (const line of lines) {
    const lineSold = roundReturnQty(sold.get(line.Barcode) || 0);
    const lineReturned = Math.min(lineSold, roundReturnQty(returned.get(line.Barcode) || 0));
    statements.push(
      env.DB.prepare(
        "INSERT INTO mobile_return_balances(company_code,branch_code,invoice_no,barcode,sold_quantity,returned_quantity) VALUES(?,?,?,?,?,?) " +
        "ON CONFLICT(company_code,branch_code,invoice_no,barcode) DO UPDATE SET sold_quantity=excluded.sold_quantity,returned_quantity=MIN(excluded.sold_quantity,MAX(returned_quantity,excluded.returned_quantity))"
      ).bind(auth.companyCode, branch, originalInvoiceNo, line.Barcode, lineSold, lineReturned)
    );
  }
  for (const line of lines) {
    statements.push(
      env.DB.prepare(
        "UPDATE mobile_return_balances SET returned_quantity=CASE " +
        "WHEN (returned_quantity+?)>sold_quantity AND (returned_quantity+?)<=sold_quantity+0.0005 THEN sold_quantity " +
        "ELSE ROUND(returned_quantity+?,4) END " +
        "WHERE company_code=? AND branch_code=? AND invoice_no=? AND barcode=?"
      ).bind(line.Quantity, line.Quantity, line.Quantity, auth.companyCode, branch, originalInvoiceNo, line.Barcode)
    );
  }
  statements.push(
    env.DB.prepare("INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)")
      .bind(eventId, auth.companyCode, branch, "android:" + auth.username, "Return", "Create", JSON.stringify(payload), timestamp, timestamp)
  );

  try {
    await env.DB.batch(statements);
  } catch (err) {
    const existing = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first();
    if (existing) return { status: 200, body: { accepted: true, eventId, duplicate: true } };
    await log(env, branch, "mobile", "Return", lines.length, "error", err?.message || "return batch failed", auth.companyCode);
    return { status: 409, body: { error: "كمية المرتجع تجاوزت المتبقي أو تعذر حفظه" } };
  }
  await log(env, branch, "mobile", "Return", lines.length, "ok", "مرتجع من تطبيق Android", auth.companyCode);
  return { status: 201, body: { accepted: true, eventId, invoiceNo: invoice, total, originalInvoiceNo } };
}

async function buildCompanyBackupSnapshot(env, companyCode) {
  const company = await env.DB.prepare("SELECT code,name,active,created_at FROM companies WHERE code=?").bind(companyCode).first();
  const branchesRes = await env.DB.prepare("SELECT code,company_code,name,active,created_at,last_seen,last_sync_ok,last_error FROM branches WHERE company_code=? ORDER BY code").bind(companyCode).all();
  const usersRes = await env.DB.prepare("SELECT username,company_code,role,display_name,branch_code,active,updated_at FROM owner_users WHERE company_code=? ORDER BY username").bind(companyCode).all();
  const pricesRes = await env.DB.prepare("SELECT barcode,price,updated_at,decided_by FROM product_prices_by_company WHERE company_code=? ORDER BY barcode").bind(companyCode).all();
  const priceChangesRes = await env.DB.prepare(
    "SELECT pc.barcode,pc.name,pc.old_price,pc.new_price,pc.branch_code,pc.status,pc.created_at,pc.decided_at,pc.decided_by,e.event_id " +
    "FROM price_changes pc LEFT JOIN events e ON e.id=pc.event_row AND e.company=pc.company_code " +
    "WHERE pc.company_code=? ORDER BY pc.id"
  ).bind(companyCode).all();
  const events = [];
  let afterId = 0;
  while (true) {
    const rs = await env.DB.prepare("SELECT id,event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held FROM events WHERE company=? AND id>? ORDER BY id ASC LIMIT 1000").bind(companyCode, afterId).all();
    const rows = rs.results || [];
    if (!rows.length) break;
    for (const r of rows) {
      events.push(r);
      afterId = Number(r.id);
    }
    if (rows.length < 1000) break;
  }
  return {
    app: "Cashier Gold",
    schemaVersion: 3,
    exportedAt: now(),
    companyCode,
    companyName: company?.name || companyCode,
    branches: (branchesRes.results || []).map(b => ({ ...b, active: !!b.active })),
    users: (usersRes.results || []).map(u => ({ ...u, active: !!u.active })),
    productPrices: pricesRes.results || [],
    priceChanges: priceChangesRes.results || [],
    eventsCount: events.length,
    events
  };
}

async function recordBackupActivity(env, companyCode, op, status, userName, details) {
  try {
    await env.DB.prepare("INSERT INTO backup_activity(company_code,op,status,user_name,details,created_at) VALUES(?,?,?,?,?,?)")
      .bind(companyCode, String(op), String(status), String(userName || "owner"), String(details || "").slice(0, 500), now()).run();
  } catch { }
}

async function storeBackupArtifact(env, { id, companyCode, branchCode, kind, label, snapshotText, encrypted, createdBy }) {
  const payloadToStore = encrypted ? await encryptCloudPayload(env, snapshotText) : snapshotText;
  const sizeBytes = new TextEncoder().encode(payloadToStore).length;
  let storedRef = payloadToStore;
  if (env.BACKUP_BUCKET) {
    const r2Key = `${companyCode}/${kind}/${id}.json`;
    await env.BACKUP_BUCKET.put(r2Key, payloadToStore, { httpMetadata: { contentType: "application/json" } });
    storedRef = `r2:${r2Key}`;
  }
  await env.DB.prepare("INSERT INTO cloud_backups(id,company_code,branch_code,kind,label,encrypted,size_bytes,payload,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .bind(id, companyCode, branchCode || "ALL", kind, label, encrypted ? 1 : 0, sizeBytes, storedRef, createdBy || "owner", now()).run();
  return { sizeBytes, encrypted: !!encrypted, storage: env.BACKUP_BUCKET ? "r2" : "d1" };
}

async function readBackupArtifact(env, row) {
  let raw = row.payload;
  if (typeof raw === "string" && raw.startsWith("r2:")) {
    if (!env.BACKUP_BUCKET) throw new Error("تخزين R2 غير مربوط في هذا الخادم");
    const obj = await env.BACKUP_BUCKET.get(raw.slice(3));
    if (!obj) throw new Error("ملف النسخة الاحتياطية غير موجود في R2");
    raw = await obj.text();
  }
  return decryptCloudPayload(env, raw);
}

async function pruneOldCloudBackups(env, companyCode, branchKey, keep = 2) {
  const rs = await env.DB.prepare("SELECT id,payload FROM cloud_backups WHERE company_code=? AND kind='cloud' AND COALESCE(branch_code,'ALL')=? ORDER BY created_at DESC").bind(companyCode, branchKey).all();
  const rows = rs.results || [];
  if (rows.length <= keep) return;
  for (const victim of rows.slice(keep)) {
    if (typeof victim.payload === "string" && victim.payload.startsWith("r2:") && env.BACKUP_BUCKET) {
      try { await env.BACKUP_BUCKET.delete(victim.payload.slice(3)); } catch { }
    }
    await env.DB.prepare("DELETE FROM cloud_backups WHERE id=? AND company_code=?").bind(victim.id, companyCode).run();
  }
}


async function pruneR2ArchiveBackups(env, companyCode, branchCode, keep = 2) {
  const rs = await env.DB.prepare("SELECT id,payload FROM cloud_backups WHERE company_code=? AND kind='r2-archive' AND branch_code=? ORDER BY created_at DESC,id DESC").bind(companyCode, branchCode).all();
  const rows = rs.results || [];
  for (const victim of rows.slice(keep)) {
    const key = typeof victim.payload === "string" && victim.payload.startsWith("r2:") ? victim.payload.slice(3) : null;
    if (key) {
      try { await env.BACKUP_BUCKET.delete(key); }
      catch { continue; } // Keep metadata when the object could not be removed.
    }
    await env.DB.prepare("DELETE FROM cloud_backups WHERE id=? AND company_code=? AND kind='r2-archive'").bind(victim.id, companyCode).run();
  }
}

function r2BackupAccess(auth) {
  return auth.role === "branch" || isOwnerOrAdminActor(auth);
}

async function resolveR2BackupBranch(req, env, auth) {
  if (auth.role === "branch") return String(auth.code || "").trim().toUpperCase();
  if (!isOwnerOrAdminActor(auth)) return null;
  const requested = String(req.headers.get("X-CashierGold-Branch") || "ALL").trim().toUpperCase();
  if (requested === "ALL") return "ALL";
  if (!/^[A-Z0-9_-]{2,20}$/.test(requested)) return null;
  if (requested === "MAIN" && auth.companyCode === "MAIN") return requested;
  const row = await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(requested, auth.companyCode).first();
  return row?.code || null;
}

async function handleR2BackupUpload(req, env, auth) {
  if (!env.BACKUP_BUCKET) return { status: 503, body: { error: "تخزين Cloudflare R2 غير مربوط على الخادم" } };
  if (!r2BackupAccess(auth)) return { status: 403, body: { error: "رفع النسخ السحابية متاح لصاحب الشركة أو مفتاح الفرع فقط" } };
  if (req.headers.get("X-CashierGold-Backup-Has-Data") !== "true") {
    return { status: 422, body: { error: "تم رفض نسخة فارغة أو غير متحققة؛ النسخ السحابية السابقة محفوظة" } };
  }
  const contentLength = Number(req.headers.get("content-length") || 0);
  const maxBytes = 50 * 1024 * 1024;
  if (contentLength > maxBytes) return { status: 413, body: { error: "حجم النسخة أكبر من الحد المسموح (50 MB)" } };
  if (!String(req.headers.get("content-type") || "").toLowerCase().startsWith("application/octet-stream")) {
    return { status: 415, body: { error: "صيغة رفع النسخة غير مدعومة" } };
  }
  const branchCode = await resolveR2BackupBranch(req, env, auth);
  if (!branchCode) return { status: 403, body: { error: "الفرع المحدد غير نشط أو لا يتبع هذه الشركة" } };
  if (auth.role === "branch" && branchCode !== String(auth.code || "").toUpperCase()) {
    return { status: 403, body: { error: "مفتاح الفرع لا يرفع نسخة لفرع آخر" } };
  }
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength < 32 || bytes.byteLength > maxBytes) return { status: 400, body: { error: "ملف النسخة غير صالح أو حجمه خارج الحدود" } };
  if (bytes[0] !== 0x43 || bytes[1] !== 0x47 || bytes[2] !== 0x42 || bytes[3] !== 0x41) {
    return { status: 400, body: { error: "الملف ليس بتنسيق النسخة المشفرة CGBA؛ تم رفض رفع بيانات غير مشفرة" } };
  }
  const id = "r2_" + Date.now() + "_" + crypto.randomUUID().slice(0, 10);
  const key = `${auth.companyCode}/archives/${branchCode}/${id}.cgba`;
  const label = String(req.headers.get("X-CashierGold-Backup-Label") || `CashierGold_${branchCode}_${now().slice(0, 10)}`).slice(0, 120);
  await env.BACKUP_BUCKET.put(key, bytes, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata: { companyCode: auth.companyCode, branchCode, encrypted: "true", format: "CGBA" }
  });
  try {
    await env.DB.prepare("INSERT INTO cloud_backups(id,company_code,branch_code,kind,label,encrypted,size_bytes,payload,created_by,created_at) VALUES(?,?,?,'r2-archive',?,1,?,?,?,?)")
      .bind(id, auth.companyCode, branchCode, label, bytes.byteLength, "r2:" + key, auth.username || (auth.role === "branch" ? auth.code : "owner"), now()).run();
  } catch (err) {
    try { await env.BACKUP_BUCKET.delete(key); } catch { }
    throw err;
  }
  await pruneR2ArchiveBackups(env, auth.companyCode, branchCode, 2);
  await recordBackupActivity(env, auth.companyCode, "رفع نسخة قاعدة بيانات مشفرة إلى R2", "نجاح", auth.username || auth.code || "owner", `${branchCode} · ${bytes.byteLength} bytes`);
  return { status: 201, body: { ok: true, id, branchCode, encrypted: true, storage: "r2", sizeBytes: bytes.byteLength, createdAt: now() } };
}


async function handleR2BackupList(req, env, auth) {
  if (!env.BACKUP_BUCKET) return { status: 503, body: { error: "تخزين Cloudflare R2 غير مربوط على الخادم" } };
  if (!r2BackupAccess(auth)) return { status: 403, body: { error: "عرض النسخ السحابية غير متاح لهذه الصلاحية" } };
  const branchCode = await resolveR2BackupBranch(req, env, auth);
  if (!branchCode) return { status: 403, body: { error: "الفرع المحدد غير نشط أو لا يتبع هذه الشركة" } };
  const rs = await env.DB.prepare("SELECT id,branch_code,label,size_bytes,created_at FROM cloud_backups WHERE company_code=? AND kind='r2-archive' AND branch_code=?").bind(auth.companyCode, branchCode).all();
  const backups = (rs.results || [])
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")) || String(b.id || "").localeCompare(String(a.id || "")))
    .slice(0, 2)
    .map(row => ({ id: row.id, branchCode: row.branch_code, label: row.label, sizeBytes: Number(row.size_bytes || 0), createdAt: row.created_at, encrypted: true }));
  return { status: 200, body: { backups } };
}

async function handleR2BackupLatest(req, env, auth) {
  if (!env.BACKUP_BUCKET) return { status: 503, body: { error: "تخزين Cloudflare R2 غير مربوط على الخادم" } };
  if (!r2BackupAccess(auth)) return { status: 403, body: { error: "عرض النسخ السحابية غير متاح لهذه الصلاحية" } };
  const branchCode = await resolveR2BackupBranch(req, env, auth);
  if (!branchCode) return { status: 403, body: { error: "الفرع المحدد غير نشط أو لا يتبع هذه الشركة" } };
  const rs = await env.DB.prepare("SELECT id,branch_code,label,size_bytes,created_at FROM cloud_backups WHERE company_code=? AND kind='r2-archive' AND branch_code=?").bind(auth.companyCode, branchCode).all();
  const row = (rs.results || []).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")) || String(b.id || "").localeCompare(String(a.id || "")))[0];
  if (!row) return { status: 404, body: { error: "لا توجد نسخة R2 محفوظة لهذا الفرع", companyCode: auth.companyCode, branchCode } };
  return { status: 200, body: { id: row.id, branchCode: row.branch_code, label: row.label, sizeBytes: Number(row.size_bytes || 0), createdAt: row.created_at, encrypted: true } };
}

async function handleR2BackupDownload(req, env, auth, id) {
  if (!env.BACKUP_BUCKET) return json({ error: "تخزين Cloudflare R2 غير مربوط على الخادم" }, 503);
  if (!r2BackupAccess(auth)) return json({ error: "تنزيل النسخ السحابية غير متاح لهذه الصلاحية" }, 403);
  const row = await env.DB.prepare("SELECT id,branch_code,payload,size_bytes FROM cloud_backups WHERE id=? AND company_code=? AND kind='r2-archive'").bind(id, auth.companyCode).first();
  if (!row) return json({ error: "النسخة غير موجودة داخل الشركة" }, 404);
  if (auth.role === "branch" && String(row.branch_code).toUpperCase() !== String(auth.code || "").toUpperCase()) {
    return json({ error: "لا يمكن لفرع تنزيل نسخة فرع آخر" }, 403);
  }
  const key = String(row.payload || "").startsWith("r2:") ? String(row.payload).slice(3) : "";
  if (!key) return json({ error: "مسار النسخة غير صالح" }, 500);
  const object = await env.BACKUP_BUCKET.get(key);
  if (!object) return json({ error: "ملف النسخة غير موجود في R2" }, 404);
  return new Response(object.body, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(row.size_bytes || object.size || 0),
      "Content-Disposition": `attachment; filename="${id}.cgba"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

async function handleAdmin(req, url, env, auth) {
  if (auth.role !== "owner") return { status: 403, body: { error: "هذه العملية لصاحب الشركة أو مدير النظام فقط" } };
  const path = url.pathname, m = req.method;
  const isAdminActor = auth.viaMasterKey || auth.userRole === "admin";
  const isOwnerActor = isAdminActor || auth.userRole === "owner";
  const isBranchAdminPath = path === "/api/admin/branches" || /^\/api\/admin\/branches\//.test(path);
  if (isBranchAdminPath && !isOwnerActor) {
    return { status: 403, body: { error: "إدارة الفروع متاحة لصاحب الشركة أو مدير النظام فقط" } };
  }
  const isPriceAdminPath = path === "/api/admin/prices" || /^\/api\/admin\/prices\//.test(path);
  if (isPriceAdminPath && !isOwnerActor) {
    return { status: 403, body: { error: "اعتماد الأسعار متاح لصاحب الشركة أو مدير النظام فقط" } };
  }
  const isStaffStatusPath = m === "GET" && path === "/api/admin/status";
  if (!isStaffStatusPath && !isOwnerActor) {
    return { status: 403, body: { error: "هذه الصلاحية متاحة لصاحب الشركة أو مدير النظام فقط" } };
  }

  if (path === "/api/admin/companies" && m === "POST") {
    if (!auth.viaMasterKey) return { status: 403, body: { error: "إنشاء الشركات متاح بمفتاح الإدارة المركزي فقط" } };
    const b = await req.json().catch(() => ({}));
    const code = String(b.code || "").trim().toUpperCase(), name = String(b.name || "").trim();
    if (!/^[A-Z0-9_-]{2,32}$/.test(code) || !name || name.length > 120) return { status: 400, body: { error: "كود الشركة واسمها مطلوبان" } };
    if (await env.DB.prepare("SELECT 1 x FROM companies WHERE code=?").bind(code).first()) return { status: 409, body: { error: "كود الشركة موجود بالفعل" } };
    await env.DB.prepare("INSERT INTO companies(code,name,active,created_at) VALUES(?,?,1,?)").bind(code, name, now()).run();
    await log(env, null, "admin", "Company", 1, "ok", "إنشاء شركة " + code, auth.companyCode);
    return { status: 200, body: { code, name, active: true } };
  }

  if (path === "/api/admin/status" && m === "GET") {
    const restricted = isStaffRestrictedToBranch(auth);
    if (restricted && !auth.assignedBranch) {
      return { status: 403, body: { error: "حساب المدير/الكاشير يجب أن يكون مرتبطًا بفرع محدد" } };
    }
    const comp = await env.DB.prepare("SELECT code,name FROM companies WHERE code=?").bind(auth.companyCode).first();
    const br = (await env.DB.prepare("SELECT code,name,active,created_at,last_seen,last_sync_ok,last_error FROM branches WHERE company_code=? ORDER BY code").bind(auth.companyCode).all()).results || [];
    const visibleBranches = restricted ? br.filter(b => b.code.toUpperCase() === auth.assignedBranch) : br;
    const t = Date.now();
    // Cashiers only receive minimal branch directory needed for POS without company/financial/usage telemetry.
    if (auth.viaUserToken && auth.userRole === "cashier") {
      const safeBranches = visibleBranches.map(b => ({
        code: b.code,
        name: b.name,
        active: !!b.active,
        online: !!b.active && !!b.last_seen && t - Date.parse(b.last_seen) < ONLINE_WINDOW_MS
      }));
      return {
        status: 200,
        body: {
          service: "ok",
          time: now(),
          companyCode: auth.companyCode,
          companyName: comp?.name || auth.companyCode,
          branches: safeBranches,
          connected: safeBranches.filter(b => b.online).length,
          disconnected: safeBranches.filter(b => !b.online).length,
          lastGeneralSync: null
        }
      };
    }
    const today = now().slice(0, 10), month = today.slice(0, 7);
    const list = [];
    for (const b of visibleBranches) {
      const held = await env.DB.prepare("SELECT COUNT(*) c FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND held=1").bind(auth.companyCode, b.code).first();
      const ev = await env.DB.prepare("SELECT COUNT(*) c FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?)").bind(auth.companyCode, b.code).first();
      const err = await env.DB.prepare("SELECT COUNT(*) c FROM sync_log WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND result IN ('blocked','partial','error') AND ts>?").bind(auth.companyCode, b.code, new Date(t - 86400000).toISOString()).first();
      const brSales = await env.DB.prepare(
        "SELECT " +
        "COALESCE(SUM(CASE WHEN entity_type='Return' THEN -ABS(CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL)) ELSE CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL) END),0) AS totalSales, " +
        "COALESCE(SUM(CASE WHEN substr(COALESCE(json_extract(payload,'$.Sale.CreatedAt'),json_extract(payload,'$.sale.createdAt'),created_at),1,10)=? THEN (CASE WHEN entity_type='Return' THEN -ABS(CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL)) ELSE CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL) END) ELSE 0 END),0) AS todaySales, " +
        "SUM(CASE WHEN entity_type='Sale' THEN 1 ELSE 0 END) AS invoiceCount " +
        "FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type IN ('Sale','Return') AND operation='Create' AND held=0 AND json_valid(payload)"
      ).bind(today, auth.companyCode, b.code).first();
      list.push({
        ...b,
        active: !!b.active,
        online: !!b.active && !!b.last_seen && t - Date.parse(b.last_seen) < ONLINE_WINDOW_MS,
        eventsReceived: ev.c,
        heldEvents: held.c,
        errors24h: err.c,
        todaySales: Math.round(((Number(brSales?.todaySales || 0)) + Number.EPSILON) * 100) / 100,
        totalSales: Math.round(((Number(brSales?.totalSales || 0)) + Number.EPSILON) * 100) / 100,
        invoiceCount: Number(brSales?.invoiceCount || 0)
      });
    }
    // Managers are restricted to one branch. Do not return company-wide usage or event totals.
    if (restricted) {
      const lastBranchSync = list.map(b => b.last_sync_ok).filter(Boolean).sort().pop() || null;
      return {
        status: 200,
        body: {
          service: "ok",
          time: now(),
          companyCode: auth.companyCode,
          companyName: comp?.name || auth.companyCode,
          branches: list,
          connected: list.filter(b => b.online).length,
          disconnected: list.filter(b => !b.online).length,
          lastGeneralSync: lastBranchSync
        }
      };
    }
    const u = await env.DB.prepare("SELECT requests,bytes_in,bytes_out,errors FROM usage_daily_by_company WHERE company_code=? AND day=?").bind(auth.companyCode, today).first() || { requests: 0, bytes_in: 0, bytes_out: 0, errors: 0 };
    const um = await env.DB.prepare("SELECT COALESCE(SUM(requests),0) r,COALESCE(SUM(bytes_in),0) i,COALESCE(SUM(bytes_out),0) o FROM usage_daily_by_company WHERE company_code=? AND day LIKE ?").bind(auth.companyCode, month + "%").first();
    const tot = await env.DB.prepare("SELECT COUNT(*) c FROM events WHERE company=?").bind(auth.companyCode).first();
    const pend = isOwnerActor ? await env.DB.prepare("SELECT COUNT(*) c FROM price_changes WHERE company_code=? AND status='pending'").bind(auth.companyCode).first() : { c: 0 };
    const lastAny = list.map(b => b.last_sync_ok).filter(Boolean).sort().pop() || null;
    return { status: 200, body: { service: "ok", time: now(), companyCode: auth.companyCode, companyName: comp?.name || auth.companyCode, branches: list, connected: list.filter(b => b.online).length, disconnected: list.filter(b => !b.online).length, lastGeneralSync: lastAny,
      usage: { today: { requests: u.requests, bytesIn: u.bytes_in, bytesOut: u.bytes_out, errors: u.errors }, month: { requests: um.r, bytesIn: um.i, bytesOut: um.o }, totalEvents: tot.c, pendingPriceApprovals: pend.c },
      limits: LIMITS } };
  }

  if (path === "/api/admin/branches" && m === "POST") {
    const b = await req.json().catch(() => ({})); const code = String(b.code || "").trim().toUpperCase(), name = String(b.name || "").trim();
    if (!/^[A-Z0-9_-]{2,20}$/.test(code) || !name) return { status: 400, body: { error: "كود الفرع (حروف/أرقام) واسم الفرع مطلوبان" } };
    if (await env.DB.prepare("SELECT 1 x FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(code, auth.companyCode).first()) {
      return { status: 409, body: { error: "كود الفرع مستخدم بالفعل داخل الشركة." } };
    }
    const key = newKey();
    try {
      await env.DB.prepare("INSERT INTO branches(code,company_code,name,key_hash,active,created_at) VALUES(?,?,?,?,1,?)").bind(code, auth.companyCode, name, await sha256(key), now()).run();
    } catch {
      return { status: 409, body: { error: "كود الفرع مستخدم بالفعل. استخدم كودًا فريدًا." } };
    }
    await log(env, code, "admin", null, 0, "ok", "إنشاء فرع", auth.companyCode);
    return { status: 200, body: { code, name, key, note: "احفظ المفتاح الآن؛ لن يظهر مرة أخرى." } };
  }

  const bm = path.match(/^\/api\/admin\/branches\/([^/]+)(\/rotate-key)?$/);
  if (bm) {
    const code = decodeURIComponent(bm[1]).toUpperCase();
    const row = await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(code, auth.companyCode).first();
    if (!row) return { status: 404, body: { error: "فرع غير موجود" } };
    if (bm[2] && m === "POST") { const key = newKey(); await env.DB.prepare("UPDATE branches SET key_hash=? WHERE code=? AND company_code=?").bind(await sha256(key), row.code, auth.companyCode).run(); await log(env, row.code, "admin", null, 0, "ok", "تغيير مفتاح الفرع", auth.companyCode); return { status: 200, body: { code: row.code, key, note: "احفظ المفتاح الجديد؛ المفتاح القديم لم يعد يعمل." } }; }
    if (m === "PATCH") {
      const b = await req.json().catch(() => ({}));
      if (typeof b.name === "string" && b.name.trim()) await env.DB.prepare("UPDATE branches SET name=? WHERE code=? AND company_code=?").bind(b.name.trim(), row.code, auth.companyCode).run();
      if (typeof b.active === "boolean") await env.DB.prepare("UPDATE branches SET active=? WHERE code=? AND company_code=?").bind(b.active ? 1 : 0, row.code, auth.companyCode).run();
      await log(env, row.code, "admin", null, 0, "ok", "تعديل الفرع " + JSON.stringify({ name: b.name, active: b.active }), auth.companyCode);
      return { status: 200, body: { ok: true } };
    }
  }

  if (path === "/api/admin/users" && m === "GET") {
    const rs = await env.DB.prepare("SELECT username,role,display_name,branch_code,active,updated_at FROM owner_users WHERE company_code=? AND lower(username)<>'gold' AND lower(role)<>'admin' ORDER BY username").bind(auth.companyCode).all();
    return { status: 200, body: { companyCode: auth.companyCode, users: (rs.results || []).map(u => ({ ...u, active: !!u.active })) } };
  }

  if (path === "/api/admin/users" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    const username = String(b.username || "").trim(), password = String(b.password || ""), roleRaw = String(b.role || "owner").trim().toLowerCase();
    const rawBranch = b.branchCode ? String(b.branchCode).trim().toUpperCase() : null;
    const companyCode = auth.viaMasterKey ? String(b.companyCode || auth.companyCode || "MAIN").trim().toUpperCase() : auth.companyCode;
    const roleMap = { owner: "Owner", manager: "Manager", cashier: "Cashier" };
    const storedRole = roleMap[roleRaw];
    if (!username || username.length > 64 || password.length < 8 || !storedRole)
      return { status: 400, body: { error: "بيانات المستخدم غير صحيحة (كلمة المرور 8 أحرف على الأقل والدور مالك/مدير/كاشير)" } };
    if ((roleRaw === "manager" || roleRaw === "cashier") && !rawBranch)
      return { status: 400, body: { error: "يجب تحديد الفرع المعيّن لحساب المدير أو الكاشير" } };
    if (username.toLowerCase() === "gold") return { status: 403, body: { error: "حساب مدير النظام gold محمي" } };
    const company = await env.DB.prepare("SELECT active FROM companies WHERE code=?").bind(companyCode).first();
    if (!company || !company.active) return { status: 404, body: { error: "الشركة غير موجودة أو موقوفة" } };
    if (rawBranch && !(rawBranch === "MAIN" && companyCode === "MAIN")) {
      const br = await env.DB.prepare("SELECT 1 x FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(rawBranch, companyCode).first();
      if (!br) return { status: 400, body: { error: "الفرع المحدد غير مسجل أو موقوف داخل الشركة" } };
    }
    if (await env.DB.prepare("SELECT 1 x FROM owner_users WHERE lower(username)=lower(?) AND company_code=?").bind(username, companyCode).first()) {
      return { status: 409, body: { error: "اسم المستخدم موجود بالفعل في الشركة" } };
    }
    const passwordHash = await hashPbkdf2(password), displayName = String(b.displayName || "").trim() || username;
    try {
      await env.DB.prepare("INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,1,?)")
        .bind(username, companyCode, passwordHash, storedRole, displayName, rawBranch, now()).run();
    } catch {
      return { status: 409, body: { error: "اسم المستخدم موجود بالفعل" } };
    }
    await log(env, rawBranch, "admin", "OwnerUser", 1, "ok", `إضافة حساب: ${username} (${storedRole})`, companyCode);
    return { status: 201, body: { username, role: storedRole, displayName, branch_code: rawBranch, active: true } };
  }

  if (path === "/api/admin/users/upsert" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    let username = String(b.username || "").trim();
    const passwordHash = String(b.passwordHash || "");
    const roleRaw = normalizeUserRole(b.role);
    const roleMap = { owner: "Owner", admin: "Admin", manager: "Manager", cashier: "Cashier" };
    const storedRole = roleMap[roleRaw];
    if (roleRaw === "admin" && !auth.viaMasterKey) {
      return { status: 403, body: { error: "ترقية الحساب إلى مدير النظام متاحة لمفتاح الإدارة المركزي فقط" } };
    }
    const hasBranch = Object.prototype.hasOwnProperty.call(b, "branchCode");
    const branchCode = b.branchCode ? String(b.branchCode).trim().toUpperCase() : null;
    const displayName = String(b.displayName || "").trim() || username, active = (b.active === false) ? 0 : 1;
    if (!username || username.length > 64 || !passwordHash || !storedRole) return { status: 400, body: { error: "بيانات المستخدم ناقصة أو الدور غير مسموح" } };
    const companyCode = auth.viaMasterKey ? String(b.companyCode || auth.companyCode || "MAIN").trim().toUpperCase() : auth.companyCode;
    const company = await env.DB.prepare("SELECT active FROM companies WHERE code=?").bind(companyCode).first();
    if (!company || !company.active) return { status: 404, body: { error: "الشركة غير موجودة أو موقوفة" } };
    const isGold = username.toLowerCase() === "gold";
    if (isGold) {
      username = "gold";
      const protectedUser = await env.DB.prepare("SELECT username FROM owner_users WHERE lower(username)='gold' LIMIT 1").first();
      if (protectedUser) {
        await log(env, null, "admin", "OwnerUser", 0, "ok", "تجاهل تحديث حساب مدير النظام المحمي gold");
        return { status: 200, body: { ok: true, protected: true } };
      }
    }
    const existingInCompany = await env.DB.prepare("SELECT username,company_code,role,active,branch_code FROM owner_users WHERE lower(username)=lower(?) AND company_code=? LIMIT 1").bind(username, companyCode).first();
    const targetUsername = existingInCompany ? existingInCompany.username : username;
    if (existingInCompany && String(existingInCompany.role).toLowerCase() === "owner" && existingInCompany.active && (active === 0 || storedRole !== "Owner")) {
      const ownerRows = await env.DB.prepare("SELECT role,active FROM owner_users WHERE company_code=?").bind(companyCode).all();
      const activeOwners = (ownerRows.results || []).filter(u => String(u.role).toLowerCase() === "owner" && !!u.active).length;
      if (activeOwners <= 1) return { status: 409, body: { error: "لا يمكن تعطيل أو تخفيض صلاحية آخر مالك نشط في الشركة" } };
    }
    const nextBranch = hasBranch ? branchCode : (existingInCompany?.branch_code ?? null);
    if ((roleRaw === "manager" || roleRaw === "cashier") && !nextBranch) {
      return { status: 400, body: { error: "يجب تحديد الفرع المعيّن لحساب المدير أو الكاشير" } };
    }
    if (nextBranch && !(nextBranch === "MAIN" && companyCode === "MAIN")) {
      const branchRow = await env.DB.prepare("SELECT 1 x FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(nextBranch, companyCode).first();
      if (!branchRow) return { status: 400, body: { error: "الفرع المحدد غير مسجل أو موقوف داخل الشركة" } };
    }
    if (existingInCompany) {
      await env.DB.prepare("UPDATE owner_users SET password_hash=?,role=?,display_name=?,branch_code=?,active=?,updated_at=? WHERE username=? AND company_code=?")
        .bind(passwordHash, storedRole, displayName, nextBranch, active, now(), targetUsername, companyCode).run();
    } else {
      try {
        await env.DB.prepare("INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,?,?)")
          .bind(targetUsername, companyCode, passwordHash, storedRole, displayName, nextBranch, active, now()).run();
      } catch {
        return { status: 409, body: { error: "اسم المستخدم مستخدم بالفعل" } };
      }
    }
    await log(env, nextBranch, "admin", "OwnerUser", 1, "ok", `تحديث حساب دخول الموبايل: ${targetUsername}`, companyCode);
    return { status: 200, body: { ok: true, branchCode: nextBranch } };
  }

  const um = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (um && m === "PATCH") {
    const username = decodeURIComponent(um[1]).trim();
    if (!username) return { status: 400, body: { error: "اسم المستخدم مطلوب" } };
    if (username.toLowerCase() === "gold") return { status: 403, body: { error: "حساب مدير النظام gold محمي ولا يمكن تعديله" } };
    const user = await env.DB.prepare("SELECT username,role,active,branch_code FROM owner_users WHERE lower(username)=lower(?) AND company_code=?").bind(username, auth.companyCode).first();
    if (!user) return { status: 404, body: { error: "المستخدم غير موجود" } };
    if (String(user.role).toLowerCase() === "admin") return { status: 403, body: { error: "حساب الأدمن ثابت ومحمي ولا يظهر ضمن إدارة المستخدمين" } };
    const b = await req.json().catch(() => ({}));
    const roleRaw = typeof b.role === "string" ? b.role.trim().toLowerCase() : null;
    if (roleRaw === "admin" && !auth.viaMasterKey) return { status: 403, body: { error: "لا يمكن ترقية حساب إلى دور مدير النظام" } };
    const roleMap = auth.viaMasterKey
      ? { owner: "Owner", admin: "Admin", manager: "Manager", cashier: "Cashier" }
      : { owner: "Owner", manager: "Manager", cashier: "Cashier" };
    if (roleRaw !== null && !roleMap[roleRaw]) return { status: 400, body: { error: "الدور المحدد غير مسموح" } };
    const nextRole = roleRaw ? roleMap[roleRaw] : null;
    if (String(user.role).toLowerCase() === "owner" && user.active && (b.active === false || (nextRole && nextRole !== "Owner"))) {
      const ownerRows = await env.DB.prepare("SELECT role,active FROM owner_users WHERE company_code=?").bind(auth.companyCode).all();
      const activeOwners = (ownerRows.results || []).filter(u => String(u.role).toLowerCase() === "owner" && !!u.active).length;
      if (activeOwners <= 1) return { status: 409, body: { error: "لا يمكن تعطيل أو تخفيض صلاحية آخر مالك نشط في الشركة" } };
    }
    const displayName = typeof b.displayName === "string" ? (b.displayName.trim() || user.username) : null;
    let nextBranchCode = user.branch_code ?? null;
    if (Object.prototype.hasOwnProperty.call(b, "branchCode")) {
      if (b.branchCode === null || b.branchCode === "") {
        nextBranchCode = null;
      } else if (typeof b.branchCode === "string") {
        const bcUpper = b.branchCode.trim().toUpperCase();
        if (bcUpper && !(bcUpper === "MAIN" && auth.companyCode === "MAIN")) {
          const br = await env.DB.prepare("SELECT 1 x FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(bcUpper, auth.companyCode).first();
          if (!br) return { status: 400, body: { error: "الفرع المحدد غير مسجل داخل الشركة" } };
        }
        nextBranchCode = bcUpper || null;
      }
    }
    let nextPasswordHash = null;
    if (typeof b.password === "string" && b.password.length > 0) {
      if (b.password.length < 8) return { status: 400, body: { error: "كلمة المرور يجب أن تكون 8 أحرف على الأقل" } };
      nextPasswordHash = await hashPbkdf2(b.password);
    }
    const effectiveRole = (nextRole || user.role || "").toLowerCase();
    if ((effectiveRole === "manager" || effectiveRole === "cashier") && !nextBranchCode) {
      return { status: 400, body: { error: "لا يمكن إزالة الفرع المعيّن لحساب المدير أو الكاشير" } };
    }
    await env.DB.prepare("UPDATE owner_users SET active=COALESCE(?,active),display_name=COALESCE(?,display_name),role=COALESCE(?,role),branch_code=?,password_hash=COALESCE(?,password_hash),updated_at=? WHERE username=? AND company_code=?")
      .bind(typeof b.active === "boolean" ? (b.active ? 1 : 0) : null, displayName, nextRole, nextBranchCode, nextPasswordHash, now(), user.username, auth.companyCode).run();
    await log(env, nextBranchCode, "admin", "OwnerUser", 1, "ok", `تعديل حساب: ${user.username}`, auth.companyCode);
    return { status: 200, body: { ok: true, branch_code: nextBranchCode } };
  }

  if (um && m === "DELETE") {
    const username = decodeURIComponent(um[1]).trim();
    if (!username) return { status: 400, body: { error: "اسم المستخدم مطلوب" } };
    if (username.toLowerCase() === "gold") return { status: 403, body: { error: "حساب مدير النظام gold محمي ولا يمكن حذفه" } };
    if (auth.username && auth.username.toLowerCase() === username.toLowerCase()) return { status: 409, body: { error: "لا يمكن حذف الحساب المسجل دخوله حاليًا" } };
    const user = await env.DB.prepare("SELECT username,role,active FROM owner_users WHERE lower(username)=lower(?) AND company_code=?").bind(username, auth.companyCode).first();
    if (!user) return { status: 404, body: { error: "المستخدم غير موجود" } };
    if (String(user.role).toLowerCase() === "admin") return { status: 403, body: { error: "حساب الأدمن محمي ولا يمكن حذفه" } };
    if (String(user.role).toLowerCase() === "owner" && user.active) {
      const ownerRows = await env.DB.prepare("SELECT role,active FROM owner_users WHERE company_code=?").bind(auth.companyCode).all();
      const activeOwners = (ownerRows.results || []).filter(u => String(u.role).toLowerCase() === "owner" && !!u.active).length;
      if (activeOwners <= 1) return { status: 409, body: { error: "لا يمكن حذف آخر مالك نشط في الشركة" } };
    }
    await env.DB.prepare("DELETE FROM owner_users WHERE username=? AND company_code=?").bind(user.username, auth.companyCode).run();
    await env.DB.prepare("UPDATE refresh_tokens SET revoked=1 WHERE lower(username)=lower(?) AND company_code=?").bind(user.username, auth.companyCode).run();
    await log(env, null, "admin", "OwnerUser", 1, "ok", `حذف حساب: ${user.username}`, auth.companyCode);
    return { status: 200, body: { ok: true } };
  }

  if (path === "/api/admin/log" && m === "GET") {
    const limit = Math.min(Number(url.searchParams.get("limit") || 100) || 100, 500), br = url.searchParams.get("branch");
    const rs = br ? await env.DB.prepare("SELECT * FROM sync_log WHERE company_code=? AND branch_code=? ORDER BY id DESC LIMIT ?").bind(auth.companyCode, br, limit).all() : await env.DB.prepare("SELECT * FROM sync_log WHERE company_code=? ORDER BY id DESC LIMIT ?").bind(auth.companyCode, limit).all();
    return { status: 200, body: { log: rs.results || [] } };
  }

  if (path === "/api/admin/prices" && m === "GET") {
    const st = url.searchParams.get("status") || "pending";
    const rs = await env.DB.prepare("SELECT * FROM price_changes WHERE company_code=? AND status=? ORDER BY id DESC LIMIT 200").bind(auth.companyCode, st).all();
    return { status: 200, body: { changes: rs.results || [] } };
  }

  const pm = path.match(/^\/api\/admin\/prices\/(\d+)\/(approve|reject)$/);
  if (pm && m === "POST") {
    const id = Number(pm[1]), ch = await env.DB.prepare("SELECT * FROM price_changes WHERE id=? AND company_code=? AND status='pending'").bind(id, auth.companyCode).first();
    if (!ch) return { status: 404, body: { error: "الطلب غير موجود أو تم البت فيه" } };
    if (pm[2] === "reject") {
      await env.DB.prepare("UPDATE price_changes SET status='rejected',decided_at=?,decided_by=? WHERE id=? AND company_code=?").bind(now(), auth.username || "owner", id, auth.companyCode).run();
      if (ch.old_price == null && ch.event_row) await env.DB.prepare("UPDATE events SET held=2 WHERE id=?").bind(ch.event_row).run();
      await log(env, ch.branch_code, "admin", "Price", 1, "ok", `رفض سعر ${ch.barcode}`, auth.companyCode);
      return { status: 200, body: { ok: true } };
    }
    await env.DB.prepare("INSERT INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by) VALUES(?,?,?,?,?) ON CONFLICT(company_code,barcode) DO UPDATE SET price=?,updated_at=?,decided_by=?").bind(auth.companyCode, ch.barcode, ch.new_price, now(), auth.username || "owner", ch.new_price, now(), auth.username || "owner").run();
    await env.DB.prepare("UPDATE price_changes SET status='approved',decided_at=?,decided_by=? WHERE id=? AND company_code=?").bind(now(), auth.username || "owner", id, auth.companyCode).run();
    const ev = ch.event_row ? await env.DB.prepare("SELECT * FROM events WHERE id=?").bind(ch.event_row).first() : null;
    let p = {}; try { p = JSON.parse(ev?.payload || "{}"); } catch { }
    p.Barcode = p.Barcode ?? ch.barcode; p.Name = p.Name ?? ch.name; p.SalePrice = ch.new_price; delete p.salePrice;
    if (ev && ev.held === 1) await env.DB.prepare("UPDATE events SET held=0,payload=? WHERE id=?").bind(JSON.stringify(p), ev.id).run();
    await env.DB.prepare("INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)")
      .bind(auth.companyCode + ":CENTRAL:price:" + id, auth.companyCode, "CENTRAL", "central", "Product", "Upsert", JSON.stringify(p), now(), now()).run();
    await log(env, ch.branch_code, "admin", "Price", 1, "ok", `اعتماد سعر ${ch.barcode} = ${ch.new_price}`, auth.companyCode);
    return { status: 200, body: { ok: true } };
  }

  // ===== Real Encrypted Cloud & Local Backup / Restore =====
  if (path === "/api/admin/backup" && m === "GET") {
    const backupsRes = await env.DB.prepare("SELECT id,company_code,branch_code,kind,label,encrypted,size_bytes,created_by,created_at FROM cloud_backups WHERE company_code=? ORDER BY created_at DESC LIMIT 20").bind(auth.companyCode).all();
    const activityRes = await env.DB.prepare("SELECT id,op,status,user_name,details,created_at FROM backup_activity WHERE company_code=? ORDER BY id DESC LIMIT 40").bind(auth.companyCode).all();
    const backups = (backupsRes.results || []).map(b => ({
      id: b.id, companyCode: b.company_code, branchCode: b.branch_code, kind: b.kind,
      label: b.label, encrypted: !!b.encrypted, sizeBytes: Number(b.size_bytes || 0),
      createdBy: b.created_by, createdAt: b.created_at
    }));
    const latestCloud = backups.find(b => b.kind === "cloud") || null;
    return { status: 200, body: {
      companyCode: auth.companyCode,
      r2Enabled: !!env.BACKUP_BUCKET,
      cloudBackups: backups,
      latestCloud,
      activities: (activityRes.results || []).map(a => ({ id: a.id, op: a.op, status: a.status, user: a.user_name || "owner", details: a.details || "", time: a.created_at }))
    } };
  }

  if (path === "/api/admin/backup/export" && m === "GET") {
    const snapshot = await buildCompanyBackupSnapshot(env, auth.companyCode);
    await recordBackupActivity(env, auth.companyCode, "تصدير نسخة محلية", "نجاح", auth.username || "owner", `${snapshot.branches.length} فروع · ${snapshot.eventsCount} عملية`);
    return { status: 200, body: snapshot };
  }

  if (path === "/api/admin/backup/cloud" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    const branchCode = b.branchCode ? String(b.branchCode).trim().toUpperCase() : "ALL";
    const snapshot = await buildCompanyBackupSnapshot(env, auth.companyCode);
    const snapshotText = JSON.stringify(snapshot);
    if (!snapshotText || snapshotText.length < 20) return { status: 500, body: { error: "تعذر تجهيز بيانات النسخة الاحتياطية" } };
    const id = `bk_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const stored = await storeBackupArtifact(env, {
      id, companyCode: auth.companyCode, branchCode, kind: "cloud",
      label: String(b.label || `Cloud_${auth.companyCode}_${now().slice(0, 10)}`),
      snapshotText, encrypted: true, createdBy: auth.username || "owner"
    });
    await pruneOldCloudBackups(env, auth.companyCode, branchCode, 2);
    await recordBackupActivity(env, auth.companyCode, "رفع سحابي مشفر", "نجاح", auth.username || "owner", `${snapshot.eventsCount} عملية · AES-256-GCM`);
    return { status: 201, body: { ok: true, id, branchCode, ...stored, eventsCount: snapshot.eventsCount, branchesCount: snapshot.branches.length, createdAt: now() } };
  }

  const backupCloudGet = path.match(/^\/api\/admin\/backup\/cloud\/([^/]+)$/);
  if (backupCloudGet && m === "GET") {
    const id = decodeURIComponent(backupCloudGet[1]);
    const row = await env.DB.prepare("SELECT * FROM cloud_backups WHERE id=? AND company_code=?").bind(id, auth.companyCode).first();
    if (!row) return { status: 404, body: { error: "النسخة السحابية غير موجودة" } };
    const snapshot = await readBackupArtifact(env, row);
    return { status: 200, body: { id: row.id, snapshot } };
  }

  if (path === "/api/admin/backup/activity" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    await recordBackupActivity(env, auth.companyCode, b.op || "عملية نسخ", b.status || "نجاح", auth.username || "owner", b.details || "");
    return { status: 200, body: { ok: true } };
  }

  if (path === "/api/admin/backup/restore" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    let snapshot = b.snapshot;
    if (b.source === "cloud") {
      const targetRow = b.backupId
        ? await env.DB.prepare("SELECT * FROM cloud_backups WHERE id=? AND company_code=?").bind(String(b.backupId), auth.companyCode).first()
        : await env.DB.prepare("SELECT * FROM cloud_backups WHERE company_code=? AND kind='cloud' ORDER BY created_at DESC LIMIT 1").bind(auth.companyCode).first();
      if (!targetRow) return { status: 404, body: { error: "لا توجد نسخة سحابية محفوظة للاستعادة" } };
      snapshot = await readBackupArtifact(env, targetRow);
    }
    if (!snapshot || typeof snapshot !== "object") return { status: 400, body: { error: "بيانات الاستعادة غير صالحة" } };
    if (snapshot.app !== "Cashier Gold") return { status: 400, body: { error: "صيغة ملف النسخة غير متوافقة" } };
    if (String(snapshot.companyCode || "").toUpperCase() !== auth.companyCode) {
      return { status: 403, body: { error: "لا يمكن استعادة نسخة تخص شركة أخرى" } };
    }
    if (!Array.isArray(snapshot.branches) || !Array.isArray(snapshot.events)) {
      return { status: 400, body: { error: "الملف لا يحتوي على بيانات الفروع والأحداث" } };
    }

    // A complete restore must include the price approval queue. Older snapshots cannot
    // safely restore pending product approvals or reconnect them to their event rows.
    if (!Array.isArray(snapshot.priceChanges)) {
      return { status: 409, body: { error: "هذه نسخة قديمة لا تحتوي على سجل طلبات اعتماد الأسعار؛ تم إيقاف الاستعادة لحماية البيانات. أنشئ نسخة حديثة أولاً." } };
    }

    // Create mandatory safety backup before applying restore
    const preRestore = await buildCompanyBackupSnapshot(env, auth.companyCode);
    const safetyId = `safety_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    await storeBackupArtifact(env, {
      id: safetyId, companyCode: auth.companyCode, branchCode: "ALL", kind: "safety",
      label: `Safety_Before_Restore_${now().slice(0, 19)}`,
      snapshotText: JSON.stringify(preRestore), encrypted: true, createdBy: auth.username || "owner"
    });

    let restoredBranches = 0, restoredPrices = 0, restoredEvents = 0, restoredUsers = 0;
    const branchPairing = [];
    const restoreStmts = [
      env.DB.prepare("DELETE FROM price_changes WHERE company_code=?").bind(auth.companyCode),
      env.DB.prepare("DELETE FROM mobile_return_balances WHERE company_code=?").bind(auth.companyCode),
      env.DB.prepare("DELETE FROM product_prices_by_company WHERE company_code=?").bind(auth.companyCode),
      env.DB.prepare("DELETE FROM events WHERE company=?").bind(auth.companyCode),
      env.DB.prepare("UPDATE branches SET active=0 WHERE company_code=?").bind(auth.companyCode)
    ];
    if (typeof snapshot.companyName === "string" && snapshot.companyName.trim()) {
      restoreStmts.push(env.DB.prepare("UPDATE companies SET name=? WHERE code=?").bind(snapshot.companyName.trim().slice(0, 120), auth.companyCode));
    }

    for (const br of snapshot.branches) {
      const code = String(br?.code || "").trim().toUpperCase();
      const name = String(br?.name || "").trim();
      if (!/^[A-Z0-9_-]{2,20}$/.test(code) || !name) continue;
      const existingBr = await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(code, auth.companyCode).first();
      if (existingBr) {
        restoreStmts.push(
          env.DB.prepare("UPDATE branches SET name=?,active=?,last_seen=?,last_sync_ok=?,last_error=? WHERE code=? AND company_code=?")
            .bind(name, br.active === false ? 0 : 1, br.last_seen || null, br.last_sync_ok || null, br.last_error || null, existingBr.code, auth.companyCode)
        );
      } else {
        const pairingKey = newKey();
        restoreStmts.push(
          env.DB.prepare("INSERT OR IGNORE INTO branches(code,company_code,name,key_hash,active,created_at,last_seen,last_sync_ok,last_error) VALUES(?,?,?,?,?,?,?,?,?)")
            .bind(code, auth.companyCode, name, await sha256(pairingKey), br.active === false ? 0 : 1, br.created_at || now(), br.last_seen || null, br.last_sync_ok || null, br.last_error || null)
        );
        branchPairing.push({ code, key: pairingKey });
      }
      restoredBranches++;
    }

    // Restore account metadata without exporting or replacing password hashes.
    // Existing users keep their current credentials; newly restored users stay disabled
    // until an owner assigns a new password. The protected gold/Admin accounts are untouched.
    if (Array.isArray(snapshot.users)) {
      restoreStmts.push(
        env.DB.prepare("UPDATE owner_users SET active=0 WHERE company_code=? AND lower(username)<>'gold' AND lower(role)<>'admin'").bind(auth.companyCode),
        env.DB.prepare("UPDATE refresh_tokens SET revoked=1 WHERE company_code=?").bind(auth.companyCode)
      );
      for (const savedUser of snapshot.users) {
        const username = String(savedUser?.username || "").trim();
        const role = normalizeUserRole(savedUser?.role);
        if (!username || username.length > 64 || username.toLowerCase() === "gold" || !["owner", "manager", "cashier"].includes(role)) continue;
        const savedBranch = savedUser?.branch_code ?? savedUser?.branchCode ?? null;
        const branchCode = savedBranch ? String(savedBranch).trim().toUpperCase() : null;
        const branchIsActive = !branchCode ||
          (branchCode === "MAIN" && auth.companyCode === "MAIN") ||
          snapshot.branches.some(x => String(x?.code || "").toUpperCase() === branchCode && x?.active !== false);
        const requestedActive = savedUser?.active === true || savedUser?.active === 1;
        const active = requestedActive && branchIsActive ? 1 : 0;
        const existingUser = await env.DB.prepare("SELECT username,role FROM owner_users WHERE lower(username)=lower(?) AND company_code=?").bind(username, auth.companyCode).first();
        if (existingUser && String(existingUser.role).toLowerCase() === "admin") continue;
        const displayName = String(savedUser?.display_name || savedUser?.displayName || username).trim().slice(0, 120) || username;
        if (existingUser) {
          restoreStmts.push(
            env.DB.prepare("UPDATE owner_users SET role=?,display_name=?,branch_code=?,active=?,updated_at=? WHERE username=? AND company_code=?")
              .bind(role === "owner" ? "Owner" : role === "manager" ? "Manager" : "Cashier", displayName, branchCode, active, now(), existingUser.username, auth.companyCode)
          );
        } else {
          restoreStmts.push(
            env.DB.prepare("INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,0,?)")
              .bind(username, auth.companyCode, "RESTORE_DISABLED$" + crypto.randomUUID(), role === "owner" ? "Owner" : role === "manager" ? "Manager" : "Cashier", displayName, branchCode, now())
          );
        }
        restoredUsers++;
      }
    }

    if (Array.isArray(snapshot.productPrices)) {
      for (const pp of snapshot.productPrices) {
        const bc = String(pp?.barcode || "").trim();
        const price = Number(pp?.price);
        if (!bc || !Number.isFinite(price)) continue;
        restoreStmts.push(
          env.DB.prepare("INSERT INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by) VALUES(?,?,?,?,?) ON CONFLICT(company_code,barcode) DO UPDATE SET price=?,updated_at=?,decided_by=?")
            .bind(auth.companyCode, bc, price, pp.updated_at || now(), pp.decided_by || "restore", price, pp.updated_at || now(), pp.decided_by || "restore")
        );
        restoredPrices++;
      }
    }

    const eventInsertStartIdx = restoreStmts.length;
    for (const ev of snapshot.events) {
      const eid = String(ev?.event_id || ev?.eventId || "").trim();
      const bc = String(ev?.branch_code || ev?.branchCode || "MAIN").trim().toUpperCase();
      const et = String(ev?.entity_type || ev?.entityType || "").trim();
      const op = String(ev?.operation || "").trim();
      if (!eid || !et || !op) continue;
      const payloadStr = typeof ev.payload === "string" ? ev.payload : JSON.stringify(ev.payload || {});
      restoreStmts.push(
        env.DB.prepare("INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,?)")
          .bind(eid, auth.companyCode, bc, ev.device_id || ev.deviceId || null, et, op, payloadStr, ev.created_at || ev.createdAt || null, ev.received_at || now(), Number(ev.held || 0))
      );
    }

    const batchResults = await env.DB.batch(restoreStmts);
    for (let i = eventInsertStartIdx; i < batchResults.length; i++) {
      restoredEvents += Number(batchResults[i]?.meta?.changes || 0);
    }

    let restoredPriceChanges = 0;
    if (Array.isArray(snapshot.priceChanges)) {
      const priceChangeStmts = [];
      for (const pc of snapshot.priceChanges) {
        const barcode = String(pc?.barcode || "").trim();
        const branchCode = String(pc?.branch_code || "").trim().toUpperCase();
        const status = String(pc?.status || "").trim().toLowerCase();
        const newPrice = Number(pc?.new_price);
        if (!barcode || barcode.length > 128 || !branchCode || !["pending", "approved", "rejected"].includes(status) || !Number.isFinite(newPrice)) continue;
        const eventId = String(pc?.event_id || "").trim();
        const eventRow = eventId
          ? await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first()
          : null;
        const oldPrice = pc?.old_price == null ? null : Number(pc.old_price);
        priceChangeStmts.push(
          env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,event_row,created_at,decided_at,decided_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
            .bind(auth.companyCode, barcode, pc.name == null ? null : String(pc.name).slice(0, 160), Number.isFinite(oldPrice) ? oldPrice : null, newPrice, branchCode, status, eventRow?.id ?? null, pc.created_at || now(), pc.decided_at || null, pc.decided_by || null)
        );
      }
      if (priceChangeStmts.length) {
        const priceChangeResults = await env.DB.batch(priceChangeStmts);
        restoredPriceChanges = priceChangeResults.reduce((sum, result) => sum + Number(result?.meta?.changes || 0), 0);
      }
    }

    const detailMsg = `${b.source === "cloud" ? "سحابي" : "محلي"} · أمان: ${safetyId} · فروع: ${restoredBranches} · مستخدمون: ${restoredUsers} · طلبات أسعار: ${restoredPriceChanges} · أحداث مستعادة: ${restoredEvents}`;
    await recordBackupActivity(env, auth.companyCode, b.source === "cloud" ? "استعادة سحابية" : "استعادة محلية", "نجاح", auth.username || "owner", detailMsg);
    await log(env, null, "admin", "BackupRestore", restoredEvents, "ok", detailMsg, auth.companyCode);
    return { status: 200, body: { ok: true, safetyBackupId: safetyId, restoredBranches, restoredUsers, restoredPrices, restoredPriceChanges, restoredEvents, branchPairing } };
  }

  return { status: 404, body: { error: "مسار غير معروف" } };
}


async function runScheduledCloudBackups(env) {
  // Cron never applies schema migrations. Apply the reviewed D1 migrations before deployment.
  const companies = await env.DB.prepare("SELECT code FROM companies WHERE active=1 ORDER BY code").all();
  const results = [];
  for (const company of companies.results || []) {
    const companyCode = String(company.code || "").trim().toUpperCase();
    if (!companyCode) continue;
    try {
      if (!env.BACKUP_BUCKET || !env.BACKUP_KEY) throw new Error("يلزم ربط BACKUP_BUCKET وضبط BACKUP_KEY قبل تشغيل النسخ المجدول");
      const snapshot = await buildCompanyBackupSnapshot(env, companyCode);
      const id = "cron_" + Date.now() + "_" + crypto.randomUUID().slice(0, 10);
      const stored = await storeBackupArtifact(env, {
        id, companyCode, branchCode: "ALL", kind: "cloud",
        label: "Scheduled every 15 minutes",
        snapshotText: JSON.stringify(snapshot),
        encrypted: true,
        createdBy: "Cloudflare Worker"
      });
      await pruneOldCloudBackups(env, companyCode, "ALL", 2);
      await recordBackupActivity(env, companyCode, "نسخ سحابي مجدول كل 15 دقيقة", "نجاح", "Cloudflare Worker", `${snapshot.eventsCount} events · ${stored.storage || "R2"}`);
      results.push({ companyCode, ok: true, id });
    } catch (err) {
      await recordBackupActivity(env, companyCode, "نسخ سحابي مجدول كل 15 دقيقة", "فشل", "Cloudflare Worker", String(err?.message || err).slice(0, 300));
      results.push({ companyCode, ok: false, error: String(err?.message || err) });
    }
  }
  return results;
}

export default {
  async scheduled(controller, env, ctx) {
    const task = runScheduledCloudBackups(env);
    if (ctx?.waitUntil) ctx.waitUntil(task);
    else await task;
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    const bytesIn = Number(req.headers.get("content-length") || 0);
    let res, requestCompany = "MAIN";
    try {
      await ensureWorkerSchema(env);
      if (url.pathname === "/health") res = json({ status: "ok", service: "cashier-gold-sync", time: now() });
      else if (url.pathname === "/api/auth/login" && req.method === "POST") { const b = await req.clone().json().catch(() => ({})); requestCompany = String(b.companyCode || "MAIN").trim().toUpperCase(); const r = await handleAuthLogin(req, env); res = json(r.body, r.status); }
      else if (url.pathname === "/api/auth/refresh" && req.method === "POST") { const b = await req.clone().json().catch(() => ({})); requestCompany = String(b.companyCode || "MAIN").trim().toUpperCase(); const r = await handleAuthRefresh(req, env); requestCompany = r.body?.companyCode || requestCompany; res = json(r.body, r.status); }
      else if (url.pathname === "/api/auth/logout" && req.method === "POST") { const r = await handleAuthLogout(req, env); res = json(r.body, r.status); }
      else {
        const auth = await authenticate(req, env);
        if (auth.error) { await log(env, null, "auth", null, 0, "blocked", auth.error); res = json({ error: auth.error }, auth.status); }
        else {
          requestCompany = auth.companyCode || "MAIN";
          if (url.pathname === "/api/backup/upload" && req.method === "POST") {
            const r = await handleR2BackupUpload(req, env, auth);
            res = json(r.body, r.status);
          } else if (url.pathname === "/api/backup/list" && req.method === "GET") {
            const r = await handleR2BackupList(req, env, auth);
            res = json(r.body, r.status);
          } else if (url.pathname === "/api/backup/latest" && req.method === "GET") {
            const r = await handleR2BackupLatest(req, env, auth);
            res = json(r.body, r.status);
          } else if (url.pathname.startsWith("/api/backup/download/") && req.method === "GET") {
            const id = decodeURIComponent(url.pathname.slice("/api/backup/download/".length));
            res = await handleR2BackupDownload(req, env, auth, id);
          } else {
          let r;
          if (url.pathname === "/api/mobile/summary" && req.method === "GET") r = await handleMobileSummary(url, env, auth);
          else if (url.pathname === "/api/mobile/operations") r = await handleMobileOperations(req, url, env, auth);
          else if (url.pathname === "/api/mobile/returns" && req.method === "POST") r = await handleMobileReturn(req, env, auth);
          else if (url.pathname === "/api/sync/push" && req.method === "POST") r = await handlePush(req, env, auth);
          else if (url.pathname === "/api/sync/pull" && req.method === "GET") r = await handlePull(url, env, auth);
          else if (url.pathname === "/api/whoami" && req.method === "GET") {
            r = { status: 200, body: { role: auth.userRole || auth.role, sessionRole: auth.role, userRole: auth.userRole || (auth.role === "owner" ? "owner" : "branch"), branchCode: auth.code ?? auth.assignedBranch ?? null, companyCode: auth.companyCode } };
          }
          else if (url.pathname.startsWith("/api/admin/")) r = await handleAdmin(req, url, env, auth);
          else r = { status: 404, body: { error: "مسار غير معروف" } };
          res = json(r.body, r.status);
          }
        }
      }
    } catch (e) { await log(env, null, "server", null, 0, "error", e.message); res = json({ error: "خطأ في الخدمة" }, 500); }
    await usage(env, bytesIn, Number(res.headers.get("content-length") || 0), res.status >= 400, requestCompany);
    return res;
  }
};
