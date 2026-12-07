// Cashier Gold central sync service - Cloudflare Worker + D1
// البروتوكول متوافق مع SyncService في البرنامج (push/pull/health) مع إضافات إدارة الفروع والأسعار.
const DISTRIBUTED = new Set(["Product", "Branch"]); // أنواع البيانات المشتركة فقط. المبيعات/المشتريات/المخزون لا تُوزَّع أبدًا.
const OWNER_ONLY = new Set(["Branch"]);
const LIMITS = { requestsPerDay: 100000, d1StorageBytes: 5 * 1024 * 1024 * 1024, d1RowsReadPerDay: 5000000, d1RowsWrittenPerDay: 100000 };
const ONLINE_WINDOW_MS = 10 * 60 * 1000;

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const now = () => new Date().toISOString();
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, "0")).join("");
const newKey = () => "cg_" + [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");
function safeEq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

// ===== FIX85: Cloudflare-compatible PBKDF2 verification + FIX82 mobile login =====
// Verifies the exact same "PBKDF2$iterations$saltB64$hashB64" format already produced by the
// desktop app's PasswordSecurity.HashPassword, so no change to local hashing is needed.
async function verifyPbkdf2(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "PBKDF2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 120000) return false;
  let salt, expected;
  try { salt = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0)); expected = Uint8Array.from(atob(parts[3]), c => c.charCodeAt(0)); } catch { return false; }
  if (!salt.length || !expected.length || expected.length > 64) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, expected.length * 8);
  const derived = new Uint8Array(bits);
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
// Minimal signed session token (HS256 JWT) — no library needed, Workers' Web Crypto does HMAC natively.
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
const newRefreshToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, "0")).join("");
const ACCESS_TOKEN_SECONDS = 30 * 60; // 30 دقيقة: التوكن الفعلي المستخدم في كل طلب
const REFRESH_TOKEN_DAYS = 30; // رمز التجديد: يبقى جوه التطبيق بس ويجدد التوكن تلقائيًا من غير تسجيل دخول متكرر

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

async function handleAuthLogin(req, env) {
  const b = await req.json().catch(() => ({}));
  const username = String(b.username || "").trim(), password = String(b.password || ""), companyCode = String(b.companyCode || "MAIN").trim().toUpperCase();
  if (!username || !password) return { status: 400, body: { error: "اسم المستخدم وكلمة المرور مطلوبان" } };
  if (!/^[A-Z0-9_-]{2,32}$/.test(companyCode)) return { status: 400, body: { error: "كود الشركة غير صحيح" } };
  const company = await env.DB.prepare("SELECT name,active FROM companies WHERE code=?").bind(companyCode).first();
  if (!company || !company.active) return { status: 401, body: { error: "بيانات الدخول غير صحيحة" } };
  const row = await lookupUserForCompany(env, username, companyCode);
  const role = normalizeUserRole(row?.role);
  if (!row || !row.active || !ALLOWED_USER_ROLES.has(role)) { await log(env, null, "auth", "Login", 1, "blocked", username); return { status: 401, body: { error: "بيانات الدخول غير صحيحة أو الصلاحية غير مفعلة" } }; }
  if (!(await verifyPbkdf2(password, row.password_hash))) { await log(env, null, "auth", "Login", 1, "blocked", username); return { status: 401, body: { error: "بيانات الدخول غير صحيحة" } }; }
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
  const targetCompany = row.company_code || "MAIN";
  const user = await lookupUserForCompany(env, row.username, targetCompany);
  const role = normalizeUserRole(user?.role);
  if (!user || !user.active || !ALLOWED_USER_ROLES.has(role)) return { status: 401, body: { error: "الحساب غير نشط" } };
  const comp = await env.DB.prepare("SELECT name,active FROM companies WHERE code=?").bind(targetCompany).first();
  if (!comp || !comp.active) return { status: 401, body: { error: "الشركة غير نشطة" } };
  await env.DB.prepare("UPDATE refresh_tokens SET revoked=1 WHERE token_hash=?").bind(hash).run(); // دوران رمز التجديد
  const session = await issueSession(env, user.username, targetCompany);
  return { status: 200, body: { ...session, displayName: user.display_name || user.username, companyCode: targetCompany, companyName: comp?.name || targetCompany, role: user.role, branchCode: user.branch_code || null } };
}

async function handleAuthLogout(req, env) {
  const b = await req.json().catch(() => ({}));
  const refreshToken = String(b.refreshToken || "");
  if (refreshToken) await env.DB.prepare("UPDATE refresh_tokens SET revoked=1 WHERE token_hash=?").bind(await sha256(refreshToken)).run();
  return { status: 200, body: { ok: true } };
}
// ===== end FIX82 additions =====

async function log(env, branch, direction, entity, count, result, detail, companyCode = "MAIN") {
  try { await env.DB.prepare("INSERT INTO sync_log(ts,company_code,branch_code,direction,entity_type,count,result,detail) VALUES(?,?,?,?,?,?,?,?)").bind(now(), companyCode, branch || null, direction, entity || null, count || 0, result, detail ? String(detail).slice(0, 500) : null).run(); } catch { }
}
async function usage(env, bytesIn, bytesOut, isError, companyCode = "MAIN") {
  try { await env.DB.prepare("INSERT INTO usage_daily(day,requests,bytes_in,bytes_out,errors) VALUES(?,1,?,?,?) ON CONFLICT(day) DO UPDATE SET requests=requests+1,bytes_in=bytes_in+?,bytes_out=bytes_out+?,errors=errors+?")
    .bind(now().slice(0, 10), bytesIn, bytesOut, isError ? 1 : 0, bytesIn, bytesOut, isError ? 1 : 0).run(); } catch { }
  try { await env.DB.prepare("INSERT INTO usage_daily_by_company(company_code,day,requests,bytes_in,bytes_out,errors) VALUES(?,?,1,?,?,?) ON CONFLICT(company_code,day) DO UPDATE SET requests=requests+1,bytes_in=bytes_in+?,bytes_out=bytes_out+?,errors=errors+?")
    .bind(companyCode, now().slice(0, 10), bytesIn, bytesOut, isError ? 1 : 0, bytesIn, bytesOut, isError ? 1 : 0).run(); } catch { }
}

// يرجع { role: "owner" } أو { role: "branch", code } أو { error, status }
async function authenticate(req, env) {
  // تطبيق الموبايل والويب: جلسة دخول بتوكن (Authorization: Bearer ...) مع تمرير الصلاحية الفعلية userRole.
  const authHeader = req.headers.get("Authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const payload = await verifyToken(env, authHeader.slice(7).trim());
    if (!payload || !payload.sub) return { error: "جلسة الدخول غير صالحة أو منتهية", status: 401 };
    // تحقق من حالة الحساب وصلاحيته في كل طلب، حتى يُسحب الوصول فور تعطيل الحساب أو تغيير دوره.
    const companyCode = String(payload.companyCode || "MAIN").toUpperCase();
    const user = await lookupUserForCompany(env, payload.sub, companyCode);
    const role = normalizeUserRole(user?.role);
    if (!user || !user.active || !ALLOWED_USER_ROLES.has(role))
      return { error: "الحساب غير نشط أو لم تعد لديه الصلاحية", status: 401 };
    const company = await env.DB.prepare("SELECT active FROM companies WHERE code=?").bind(companyCode).first();
    if (!company || !company.active) return { error: "الشركة غير نشطة", status: 401 };
    return { role: "owner", userRole: role, assignedBranch: user.branch_code || null, viaUserToken: true, username: user.username, companyCode };
  }
  const key = (req.headers.get("X-CashierGold-Key") || "").trim();
  if (!key) return { error: "مفتاح الاتصال مفقود", status: 401 };
  const ownerKey = (env.OWNER_KEY || "").trim();
  if (ownerKey && safeEq(key, ownerKey)) {
    const hdrCompany = (req.headers.get("X-CashierGold-Company") || "").trim().toUpperCase();
    const companyCode = /^[A-Z0-9_-]{2,32}$/.test(hdrCompany) ? hdrCompany : "MAIN";
    return { role: "owner", companyCode, viaMasterKey: true };
  }
  const row = await env.DB.prepare("SELECT code,active,company_code FROM branches WHERE key_hash=?").bind(await sha256(key)).first();
  if (!row) return { error: "مفتاح غير صالح", status: 401 };
  if (!row.active) return { error: "هذا الفرع موقوف من صاحب الشركة", status: 403 };
  const company = await env.DB.prepare("SELECT active FROM companies WHERE code=?").bind(row.company_code || "MAIN").first();
  if (!company || !company.active) return { error: "الشركة غير نشطة", status: 403 };
  return { role: "branch", code: row.code, companyCode: row.company_code || "MAIN" };
}

async function handlePush(req, env, auth) {
  let list;
  try { list = await req.json(); } catch { return { status: 400, body: { error: "JSON غير صالح" } }; }
  if (!Array.isArray(list)) return { status: 400, body: { error: "المتوقع قائمة أحداث" } };
  const accepted = [], rejected = [];
  for (const e of list.slice(0, 500)) {
    const eventId = e.eventId ?? e.EventId, branch = e.branchCode ?? e.BranchCode, type = e.entityType ?? e.EntityType,
      op = e.operation ?? e.Operation, payload = e.payload ?? e.Payload ?? "", device = e.deviceId ?? e.DeviceId, company = e.companyCode ?? e.CompanyCode, created = e.createdAt ?? e.CreatedAt;
    if (!eventId || !branch || !type || !op) { rejected.push({ eventId, reason: "حقول ناقصة" }); continue; }
    if (auth.role === "branch" && auth.code.toUpperCase() !== String(branch).toUpperCase()) {
      rejected.push({ eventId, reason: "فرع آخر" });
      await log(env, auth.code, "push", type, 1, "blocked", `محاولة إرسال بيانات باسم الفرع ${branch}`);
      continue;
    }
    if (company && String(company).trim().toUpperCase() !== auth.companyCode) {
      rejected.push({ eventId, reason: "شركة أخرى" });
      await log(env, auth.code, "push", type, 1, "blocked", "محاولة إرسال بيانات لشركة أخرى", auth.companyCode);
      continue;
    }
    let held = 0, note = null;
    if (auth.role !== "owner" && OWNER_ONLY.has(type)) { held = 2; note = "للمالك فقط"; }
    let payloadToStore = payload, priceChange = null;
    if (type === "Product" && held === 0) {
      let p = null; try { p = JSON.parse(payload); } catch { }
      if (p && (p.Barcode ?? p.barcode)) {
        const barcode = String(p.Barcode ?? p.barcode), newPrice = Number(p.SalePrice ?? p.salePrice ?? 0);
        const cur = await env.DB.prepare("SELECT price FROM product_prices_by_company WHERE company_code=? AND barcode=?").bind(auth.companyCode, barcode).first();
        if (auth.role === "owner") {
          await env.DB.prepare("INSERT INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by) VALUES(?,?,?,?,?) ON CONFLICT(company_code,barcode) DO UPDATE SET price=?,updated_at=?,decided_by=?").bind(auth.companyCode, barcode, newPrice, now(), "owner", newPrice, now(), "owner").run();
          if (!cur || cur.price !== newPrice) await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,created_at,decided_at,decided_by) VALUES(?,?,?,?,?,?, 'approved',?,?,'owner')").bind(auth.companyCode, barcode, p.Name ?? p.name ?? null, cur ? cur.price : null, newPrice, branch, now(), now()).run();
        } else if (!cur) { held = 1; note = "منتج جديد بانتظار اعتماد السعر"; priceChange = { barcode, name: p.Name ?? p.name, old: null, nu: newPrice }; }
        else if (cur.price !== newPrice) {
          if (p.SalePrice !== undefined) p.SalePrice = cur.price; else p.salePrice = cur.price;
          payloadToStore = JSON.stringify(p); note = "السعر المعتمد بقي كما هو";
          priceChange = { barcode, name: p.Name ?? p.name, old: cur.price, nu: newPrice };
        }
      }
    }
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .bind(eventId, auth.companyCode, branch, device ?? null, type, op, payloadToStore, created ?? null, now(), held).run();
    const fresh = (ins.meta?.changes ?? 0) > 0;
    if (fresh && priceChange) {
      const row = await env.DB.prepare("SELECT id FROM events WHERE event_id=?").bind(eventId).first();
      await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,event_row,created_at) VALUES(?,?,?,?,?,?,'pending',?,?)").bind(auth.companyCode, priceChange.barcode, priceChange.name ?? null, priceChange.old, priceChange.nu, branch, row.id, now()).run();
    }
    if (fresh && priceChange && priceChange.old != null) {
      // يعيد السعر المعتمد إلى الفرع الذي حاول تغييره (وبقية الفروع تتلقاه بدون أثر) حتى لا يبقى عنده سعر غير معتمد.
      await env.DB.prepare("INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)")
        .bind(auth.companyCode + ":CENTRAL:revert:" + eventId, auth.companyCode, "CENTRAL", "central", "Product", "Upsert", payloadToStore, now(), now()).run();
    }
    if (fresh && held === 2) await log(env, branch, "push", type, 1, "blocked", note, auth.companyCode);
    accepted.push(eventId);
  }
  const bc = auth.role === "branch" ? auth.code : (list[0]?.branchCode ?? list[0]?.BranchCode);
  await log(env, bc, "push", null, accepted.length, rejected.length ? "partial" : "ok", rejected.length ? JSON.stringify(rejected).slice(0, 400) : null, auth.companyCode);
  if (bc) await env.DB.prepare("UPDATE branches SET last_sync_ok=?,last_seen=?,last_error=NULL WHERE code=? AND company_code=?").bind(now(), now(), bc, auth.companyCode).run();
  return { status: 200, body: { accepted: accepted.length, acceptedEventIds: accepted, rejected } };
}

async function handlePull(url, env, auth) {
  const after = Number(url.searchParams.get("afterId") || 0) || 0;
  const branch = url.searchParams.get("branchCode") || "";
  const deviceId = url.searchParams.get("deviceId") || "";
  if (auth.role === "branch" && auth.code.toUpperCase() !== branch.toUpperCase()) {
    await log(env, auth.code, "pull", null, 0, "blocked", `طلب بيانات الفرع ${branch}`, auth.companyCode);
    return { status: 403, body: { error: "غير مسموح بقراءة بيانات فرع آخر" } };
  }
  const target = await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(branch, auth.companyCode).first();
  if (!target) return { status: 403, body: { error: "الفرع غير مسجل ضمن الشركة الحالية" } };
  // شرطان منفصلان: (أ) أحداث فروع أخرى كالمعتاد (منتجات/فروع/تحويلات موجّهة لي)،
  // (ب) أحداث "StockDelta" (مشاركة رصيد مخزن بين أكثر من كاشير بنفس الفرع) من نفس فرعي، من جهاز غيري فقط.
  const rs = await env.DB.prepare(
    "SELECT id,event_id,company,branch_code,device_id,entity_type,operation,payload,created_at FROM events WHERE company=? AND id>? AND held=0 AND (" +
    "(UPPER(branch_code)<>UPPER(?) AND (entity_type IN ('Product','Branch') OR (entity_type='Transfer' AND UPPER(COALESCE(json_extract(payload,'$.ToBranchCode'),''))=UPPER(?))))" +
    " OR " +
    "(entity_type='StockDelta' AND UPPER(branch_code)=UPPER(?) AND COALESCE(device_id,'')<>?)" +
    ") ORDER BY id LIMIT 200"
  ).bind(auth.companyCode, after, branch, branch, branch, deviceId).all();
  const events = (rs.results || []).map(r => ({ serverId: r.id, branchCode: r.branch_code, event: { eventId: r.event_id, companyCode: r.company, deviceId: r.device_id, branchCode: r.branch_code, entityType: r.entity_type, operation: r.operation, payload: r.payload, createdAt: r.created_at } }));
  await log(env, branch, "pull", null, events.length, "ok", null, auth.companyCode);
  if (branch) await env.DB.prepare("UPDATE branches SET last_sync_ok=?,last_seen=? WHERE code=? AND company_code=?").bind(now(), now(), branch, auth.companyCode).run();
  return { status: 200, body: { events } };
}

// FIX84: read-only dashboard projection for authenticated mobile owner sessions.
// Sales are already uploaded as Sale/Create events by the desktop sync queue; this endpoint
// only aggregates those events and never changes branch or sales records.
async function handleMobileSummary(url, env, auth) {
  if (!auth.viaUserToken || !MANAGER_AND_ABOVE_ROLES.has(auth.userRole))
    return { status: 403, body: { error: "لوحة التحكم متاحة لمدير النظام أو صاحب الشركة أو المدير فقط" } };

  const branch = String(url.searchParams.get("branchCode") || "").trim().toUpperCase();
  if (!branch || branch.length > 32)
    return { status: 400, body: { error: "كود الفرع مطلوب" } };
  const branchRow = await env.DB.prepare("SELECT active FROM branches WHERE code=? AND company_code=?").bind(branch, auth.companyCode).first();
  if (!branchRow && !(branch === "MAIN" && auth.companyCode === "MAIN"))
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

  // Aggregate all sales in the requested seven-day window in D1, so dashboard KPIs
  // are not truncated by the separate recent-items query limit.
  const aggregateResult = await env.DB.prepare(
    "SELECT substr(COALESCE(json_extract(payload,'$.Sale.CreatedAt'),json_extract(payload,'$.sale.createdAt'),created_at),1,10) AS sale_day, " +
    "SUM(CASE WHEN entity_type='Return' THEN -ABS(CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL)) " +
    "ELSE CAST(COALESCE(json_extract(payload,'$.Sale.Total'),json_extract(payload,'$.sale.total'),0) AS REAL) END) AS sale_total, " +
    "SUM(CASE WHEN entity_type='Sale' THEN 1 ELSE 0 END) AS invoice_count " +
    "FROM events WHERE company=? AND entity_type IN ('Sale','Return') AND operation='Create' AND held=0 AND UPPER(branch_code)=? AND json_valid(payload) " +
    "AND substr(COALESCE(json_extract(payload,'$.Sale.CreatedAt'),json_extract(payload,'$.sale.createdAt'),created_at),1,10) BETWEEN ? AND ? GROUP BY sale_day"
  ).bind(auth.companyCode, branch, dayKeys[0], today).all();
  const dayTotals = new Map(dayKeys.map(d => [d, 0]));
  let todaySales = 0, todayInvoices = 0;
  for (const row of (aggregateResult.results || [])) {
    const day = String(row.sale_day || "");
    const total = Number(row.sale_total || 0);
    if (dayTotals.has(day)) dayTotals.set(day, total);
    if (day === today) { todaySales = total; todayInvoices = Number(row.invoice_count || 0); }
  }

  const salesResult = await env.DB.prepare(
    "SELECT id,event_id,entity_type,created_at,payload FROM events WHERE company=? AND entity_type IN ('Sale','Return') AND operation='Create' AND held=0 AND UPPER(branch_code)=? ORDER BY id DESC LIMIT 5000"
  ).bind(auth.companyCode, branch).all();
  const sales = [];
  for (const row of (salesResult.results || [])) {
    let p;
    try { p = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload; } catch { continue; }
    const sale = p?.Sale || p?.sale || p || {};
    const createdAt = String(sale.CreatedAt || sale.createdAt || row.created_at || "");
    const dateKey = createdAt.slice(0, 10);
    const rawTotal = Number(sale.Total ?? sale.total ?? 0);
    const isReturn = row.entity_type === "Return" || sale.IsReturn === true || sale.isReturn === true;
    const total = isReturn ? -Math.abs(rawTotal) : rawTotal;
    if (!Number.isFinite(total)) continue;
    sales.push({
      id: Number(row.id),
      invoice: String(sale.InvoiceNo || sale.invoiceNo || sale.InvoiceNumber || sale.invoiceNumber || row.event_id || "—"),
      originalInvoice: String(p?.OriginalInvoiceNo || p?.originalInvoiceNo || ""),
      isReturn,
      total,
      createdAt,
      dateKey,
      items: Array.isArray(p?.Items) ? p.Items : (Array.isArray(p?.items) ? p.items : [])
    });
  }

  const top = new Map();
  for (const sale of sales) {
    for (const item of sale.items) {
      const barcode = String(item.Barcode || item.barcode || "").trim();
      const quantity = Number(item.Quantity ?? item.quantity ?? 0);
      if (!barcode || !Number.isFinite(quantity)) continue;
      const current = top.get(barcode) || { name: String(item.Name || item.name || barcode), barcode, quantity: 0 };
      current.quantity += sale.isReturn ? -Math.abs(quantity) : quantity;
      top.set(barcode, current);
    }
  }

  // Product events represent the shared catalogue. Keep only the newest event per barcode.
  const productResult = await env.DB.prepare(
    "SELECT payload FROM events WHERE company=? AND entity_type='Product' AND held=0 ORDER BY id DESC LIMIT 10000"
  ).bind(auth.companyCode).all();
  const latestProducts = new Map();
  for (const row of (productResult.results || [])) {
    let product;
    try { product = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload; } catch { continue; }
    const barcode = String(product?.Barcode || product?.barcode || "").trim();
    if (!barcode || latestProducts.has(barcode)) continue;
    latestProducts.set(barcode, product?.IsActive !== false && product?.isActive !== false);
  }

  let todayGrossSales = 0, todayReturns = 0;
  for (const s of sales) {
    if (s.dateKey === today) {
      if (s.isReturn) todayReturns += Math.abs(s.total);
      else todayGrossSales += Math.abs(s.total);
    }
  }

  const opsResult = await env.DB.prepare(
    "SELECT entity_type,operation,created_at,payload FROM events WHERE company=? AND UPPER(branch_code)=? AND entity_type IN ('Purchase','Expense','Shift','ShopPurchase','TraderPayment') AND held=0 ORDER BY id DESC LIMIT 5000"
  ).bind(auth.companyCode, branch).all();
  let todayExpenses = 0, todayShopPurchases = 0, todayTraderPayments = 0, purchaseInvoices = 0, purchaseItems = 0, todayPurchasesTotal = 0, shiftsStarted = 0;
  let latestShift = null;
  for (const row of (opsResult.results || [])) {
    let p;
    try { p = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload; } catch { continue; }
    const entity = row.entity_type === "Purchase" ? (p?.Purchase || p?.purchase || p || {}) : row.entity_type === "Expense" ? (p?.Expense || p?.expense || p || {}) : row.entity_type === "Shift" ? (p?.Shift || p?.shift || p || {}) : p || {};
    const createdAt = String(entity.CreatedAt || entity.createdAt || row.created_at || "");
    const amount = Number(entity.Amount ?? entity.amount ?? entity.Total ?? entity.total ?? 0);
    if (row.entity_type === "Purchase" && createdAt.slice(0, 10) === today) {
      purchaseInvoices++;
      const pTotal = Number(entity.Total ?? entity.total ?? 0);
      if (Number.isFinite(pTotal)) todayPurchasesTotal += pTotal;
      for (const item of (Array.isArray(p?.Items) ? p.Items : (Array.isArray(p?.items) ? p.items : []))) {
        const quantity = Number(item.Quantity ?? item.quantity ?? 0);
        if (Number.isFinite(quantity)) purchaseItems += quantity;
      }
    } else if (row.entity_type === "ShopPurchase" && createdAt.slice(0, 10) === today && Number.isFinite(amount)) {
      todayShopPurchases += amount;
      todayExpenses += amount;
    } else if (row.entity_type === "TraderPayment" && createdAt.slice(0, 10) === today && Number.isFinite(amount)) {
      todayTraderPayments += amount;
      todayExpenses += amount;
    } else if (row.entity_type === "Expense" && createdAt.slice(0, 10) === today && Number.isFinite(amount)) {
      todayExpenses += amount;
      const category = String(p?.Category || p?.category || "");
      const description = String(entity.Description || entity.description || "");
      if (category === "ShopPurchase" || description.startsWith("شراء منتج للمحل:")) todayShopPurchases += amount;
      else if (category === "TraderPayment" || description.startsWith("دفع فاتورة لتاجر:")) todayTraderPayments += amount;
    } else if (row.entity_type === "Shift") {
      const shiftTime = String(entity.ClosedAt || entity.closedAt || entity.StartedAt || entity.startedAt || createdAt);
      if (row.operation === "Start" && shiftTime.slice(0, 10) === today) shiftsStarted++;
      if (!latestShift) latestShift = {
        userName: String(p?.UserName || p?.userName || ""),
        status: String(entity.Status || entity.status || (row.operation === "Close" ? "Closed" : "Open")),
        startedAt: String(entity.StartedAt || entity.startedAt || ""),
        closedAt: String(entity.ClosedAt || entity.closedAt || ""),
        cashSales: Number(entity.CashSales ?? entity.cashSales ?? 0),
        cardSales: Number(entity.CardSales ?? entity.cardSales ?? 0),
        traderPayments: Number(entity.TraderPayments ?? entity.traderPayments ?? 0),
        shopPurchases: Number(entity.ShopPurchases ?? entity.shopPurchases ?? 0)
      };
    }
  }

  let lastSync = null;
  let branchName = branch;
  try {
    const syncRow = await env.DB.prepare("SELECT name,last_sync_ok FROM branches WHERE code=? AND company_code=?").bind(branch, auth.companyCode).first();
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
    products: [...latestProducts.values()].filter(Boolean).length,
    sevenDays: dayKeys.map(d => ({ day: d.slice(5), total: Math.round(((dayTotals.get(d) || 0) + Number.EPSILON) * 100) / 100 })),
    recentSales: sales.slice(0, 10).map(s => ({ invoice: s.invoice, originalInvoice: s.originalInvoice || null, isReturn: s.isReturn, total: s.total, time: `${s.dateKey} ${fmtTime(s.createdAt)}`.trim() })),
    topProducts: [...top.values()].filter(p => p.quantity > 0).sort((a, b) => b.quantity - a.quantity).slice(0, 10),
    lastSync
  } };
}

async function mobileBranch(env, auth, rawCode) {
  const code = String(rawCode || "").trim().toUpperCase();
  if (!code || code.length > 32) return null;
  const row = await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(code, auth.companyCode).first();
  if (row) return row.code;
  return code === "MAIN" && auth.companyCode === "MAIN" ? "MAIN" : null;
}

const MOBILE_READ_TYPES = new Set(["Product", "Sale", "Return", "Purchase", "Expense", "Shift", "Transfer", "StockAdjustment", "ShopPurchase", "TraderPayment"]);
const MOBILE_WRITE_TYPES = new Set(["Product", "Sale", "Return", "Purchase", "Expense", "Shift", "Transfer", "StockAdjustment", "ShopPurchase", "TraderPayment"]);
function eventPayload(value) { try { return typeof value === "string" ? JSON.parse(value) : value; } catch { return {}; } }
async function handleMobileOperations(req, url, env, auth) {
  if (!auth.viaUserToken || !ALLOWED_USER_ROLES.has(auth.userRole)) return { status: 403, body: { error: "عمليات التطبيق تتطلب تسجيل دخول مستخدم" } };
  const isCashier = auth.userRole === "cashier";
  const b = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  const rawBranch = req.method === "POST" ? b.branchCode : (url.searchParams.get("branchCode") || "MAIN");
  const isAllBranches = req.method === "GET" && String(rawBranch || "").trim().toUpperCase() === "ALL";
  const branch = isAllBranches ? "ALL" : await mobileBranch(env, auth, rawBranch);
  if (!branch) return { status: 403, body: { error: "الفرع غير تابع للشركة الحالية أو موقوف" } };
  if (req.method === "GET") {
    const type = String(url.searchParams.get("type") || "").trim();
    if (type && !MOBILE_READ_TYPES.has(type)) return { status: 400, body: { error: "نوع البيانات غير مدعوم" } };
    if (isCashier && type && !CASHIER_READ_TYPES.has(type)) {
      return { status: 403, body: { error: "هذه البيانات غير متاحة لصلاحية الكاشير" } };
    }
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 300) || 300, 1), 1000);
    const fromDate = String(url.searchParams.get("fromDate") || "").trim();
    const toDate = String(url.searchParams.get("toDate") || "").trim();
    let rs;
    if (type === "Product") rs = await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND entity_type='Product' AND held=0 ORDER BY id DESC LIMIT ?").bind(auth.companyCode, limit).all();
    else if (type === "ShopPurchase") rs = isAllBranches
      ? await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND held=0 AND (entity_type='ShopPurchase' OR (entity_type='Expense' AND (json_extract(payload,'$.Category')='ShopPurchase' OR json_extract(payload,'$.Expense.Description') LIKE 'شراء منتج للمحل:%'))) ORDER BY id DESC LIMIT ?").bind(auth.companyCode, limit).all()
      : await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND held=0 AND (entity_type='ShopPurchase' OR (entity_type='Expense' AND (json_extract(payload,'$.Category')='ShopPurchase' OR json_extract(payload,'$.Expense.Description') LIKE 'شراء منتج للمحل:%'))) ORDER BY id DESC LIMIT ?").bind(auth.companyCode, branch, limit).all();
    else if (type === "TraderPayment") rs = isAllBranches
      ? await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND held=0 AND (entity_type='TraderPayment' OR (entity_type='Expense' AND (json_extract(payload,'$.Category')='TraderPayment' OR json_extract(payload,'$.Expense.Description') LIKE 'دفع فاتورة لتاجر:%'))) ORDER BY id DESC LIMIT ?").bind(auth.companyCode, limit).all()
      : await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND held=0 AND (entity_type='TraderPayment' OR (entity_type='Expense' AND (json_extract(payload,'$.Category')='TraderPayment' OR json_extract(payload,'$.Expense.Description') LIKE 'دفع فاتورة لتاجر:%'))) ORDER BY id DESC LIMIT ?").bind(auth.companyCode, branch, limit).all();
    else if (type === "Transfer") rs = isAllBranches
      ? await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND entity_type='Transfer' AND held=0 ORDER BY id DESC LIMIT ?").bind(auth.companyCode, limit).all()
      : await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND entity_type='Transfer' AND held=0 AND (UPPER(branch_code)=UPPER(?) OR UPPER(COALESCE(json_extract(payload,'$.ToBranchCode'),json_extract(payload,'$.DestinationBranchCode'),''))=UPPER(?)) ORDER BY id DESC LIMIT ?").bind(auth.companyCode, branch, branch, limit).all();
    else if (type) rs = isAllBranches
      ? await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND entity_type=? AND held=0 ORDER BY id DESC LIMIT ?").bind(auth.companyCode, type, limit).all()
      : await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type=? AND held=0 ORDER BY id DESC LIMIT ?").bind(auth.companyCode, branch, type, limit).all();
    else if (isCashier) rs = isAllBranches
      ? await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND entity_type IN ('Sale','Return','Purchase','Shift','ShopPurchase','TraderPayment') AND held=0 ORDER BY id DESC LIMIT ?").bind(auth.companyCode, limit).all()
      : await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type IN ('Sale','Return','Purchase','Shift','ShopPurchase','TraderPayment') AND held=0 ORDER BY id DESC LIMIT ?").bind(auth.companyCode, branch, limit).all();
    else rs = isAllBranches
      ? await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND entity_type IN ('Sale','Return','Purchase','Expense','Shift','Transfer','StockAdjustment','ShopPurchase','TraderPayment') AND held=0 ORDER BY id DESC LIMIT ?").bind(auth.companyCode, limit).all()
      : await env.DB.prepare("SELECT id,event_id,branch_code,entity_type,operation,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type IN ('Sale','Return','Purchase','Expense','Shift','Transfer','StockAdjustment','ShopPurchase','TraderPayment') AND held=0 ORDER BY id DESC LIMIT ?").bind(auth.companyCode, branch, limit).all();
    let mapped = (rs.results || []).map(e => ({ id: e.id, eventId: e.event_id, branchCode: e.branch_code, entityType: e.entity_type, operation: e.operation, payload: eventPayload(e.payload), createdAt: e.created_at }));
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      mapped = mapped.filter(e => String(e.createdAt || "").slice(0, 10) >= fromDate);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      mapped = mapped.filter(e => String(e.createdAt || "").slice(0, 10) <= toDate);
    }
    return { status: 200, body: { branchCode: branch, events: mapped } };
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
    const destination = await mobileBranch(env, auth, b.payload.ToBranchCode || b.payload.DestinationBranchCode);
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
  const eventId = String(b.requestId || "").trim() || (auth.companyCode + ":MOBILE:" + crypto.randomUUID());
  if (await env.DB.prepare("SELECT 1 x FROM events WHERE event_id=?").bind(eventId).first()) return { status: 200, body: { accepted: true, eventId, duplicate: true } };
  const envelope = { eventId, companyCode: auth.companyCode, deviceId: "android:" + auth.username, branchCode: branch, entityType: type, operation, payload: JSON.stringify(b.payload), createdAt: now() };
  const result = await handlePush(new Request("https://worker.local/api/sync/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([envelope]) }), env, auth);
  if (!result.body?.acceptedEventIds?.includes(eventId)) return { status: 409, body: { error: "تعذر حفظ العملية", rejected: result.body?.rejected || [] } };
  return { status: 201, body: { accepted: true, eventId, entityType: type, branchCode: branch } };
}

const roundReturnQty = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
async function ensureMobileReturnBalancesTable(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS mobile_return_balances (" +
    "company_code TEXT NOT NULL, branch_code TEXT NOT NULL, invoice_no TEXT NOT NULL, barcode TEXT NOT NULL, " +
    "sold_quantity REAL NOT NULL CHECK(sold_quantity>=0), " +
    "returned_quantity REAL NOT NULL DEFAULT 0 CHECK(returned_quantity>=0 AND returned_quantity<=sold_quantity), " +
    "PRIMARY KEY(company_code,branch_code,invoice_no,barcode))"
  ).run();
}

async function handleMobileReturn(req, env, auth) {
  if (!auth.viaUserToken || !ALLOWED_USER_ROLES.has(auth.userRole)) return { status: 403, body: { error: "تنفيذ المرتجع يتطلب تسجيل دخول مستخدم" } };
  const b = await req.json().catch(() => ({})), branch = await mobileBranch(env, auth, b.branchCode);
  const originalInvoiceNo = String(b.originalInvoiceNo || "").trim(), requestId = String(b.requestId || "").trim();
  if (!branch || !originalInvoiceNo || !requestId || !Array.isArray(b.items) || !b.items.length) return { status: 400, body: { error: "الفرع والفاتورة والأصناف مطلوبة" } };
  const eventId = auth.companyCode + ":MOBILE_RETURN:" + requestId;
  const duplicate = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first();
  if (duplicate) return { status: 200, body: { accepted: true, eventId, duplicate: true } };

  const sales = await env.DB.prepare("SELECT event_id,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Sale' AND operation='Create' AND held=0 ORDER BY id DESC LIMIT 10000").bind(auth.companyCode, branch).all();
  let saleRow = null, original = null, saleItems = [], sold = new Map();
  for (const row of (sales.results || [])) {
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
  if (!saleRow || !original || !sold.size) return { status: 404, body: { error: "فاتورة البيع الأصلية غير موجودة" } };

  await ensureMobileReturnBalancesTable(env);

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

async function handleAdmin(req, url, env, auth) {
  if (auth.role !== "owner") return { status: 403, body: { error: "هذه العملية لصاحب الشركة أو مدير النظام فقط" } };
  const path = url.pathname, m = req.method;
  const isAdminActor = auth.viaMasterKey || auth.userRole === "admin";
  const isOwnerActor = isAdminActor || auth.userRole === "owner";
  const isBranchOrPriceAdminPath = path === "/api/admin/branches" || /^\/api\/admin\/branches\//.test(path) || path === "/api/admin/prices" || /^\/api\/admin\/prices\//.test(path);
  if (isBranchOrPriceAdminPath && !isAdminActor) {
    return { status: 403, body: { error: "إدارة الفروع واعتماد الأسعار متاحة لمدير النظام فقط" } };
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
    const comp = await env.DB.prepare("SELECT code,name FROM companies WHERE code=?").bind(auth.companyCode).first();
    const br = (await env.DB.prepare("SELECT code,name,active,created_at,last_seen,last_sync_ok,last_error FROM branches WHERE company_code=? ORDER BY code").bind(auth.companyCode).all()).results || [];
    const t = Date.now();
    const today = now().slice(0, 10), month = today.slice(0, 7);
    const list = [];
    for (const b of br) {
      const held = await env.DB.prepare("SELECT COUNT(*) c FROM events WHERE company=? AND branch_code=? AND held=1").bind(auth.companyCode, b.code).first();
      const ev = await env.DB.prepare("SELECT COUNT(*) c FROM events WHERE company=? AND branch_code=?").bind(auth.companyCode, b.code).first();
      const err = await env.DB.prepare("SELECT COUNT(*) c FROM sync_log WHERE company_code=? AND branch_code=? AND result IN ('blocked','partial','error') AND ts>?").bind(auth.companyCode, b.code, new Date(t - 86400000).toISOString()).first();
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
    const u = await env.DB.prepare("SELECT requests,bytes_in,bytes_out,errors FROM usage_daily_by_company WHERE company_code=? AND day=?").bind(auth.companyCode, today).first() || { requests: 0, bytes_in: 0, bytes_out: 0, errors: 0 };
    const um = await env.DB.prepare("SELECT COALESCE(SUM(requests),0) r,COALESCE(SUM(bytes_in),0) i,COALESCE(SUM(bytes_out),0) o FROM usage_daily_by_company WHERE company_code=? AND day LIKE ?").bind(auth.companyCode, month + "%").first();
    const tot = await env.DB.prepare("SELECT COUNT(*) c FROM events WHERE company=?").bind(auth.companyCode).first();
    const pend = await env.DB.prepare("SELECT COUNT(*) c FROM price_changes WHERE company_code=? AND status='pending'").bind(auth.companyCode).first();
    const lastAny = list.map(b => b.last_sync_ok).filter(Boolean).sort().pop() || null;
    return { status: 200, body: { service: "ok", time: now(), companyCode: auth.companyCode, companyName: comp?.name || auth.companyCode, branches: list, connected: list.filter(b => b.online).length, disconnected: list.filter(b => !b.online).length, lastGeneralSync: lastAny,
      usage: { today: { requests: u.requests, bytesIn: u.bytes_in, bytesOut: u.bytes_out, errors: u.errors }, month: { requests: um.r, bytesIn: um.i, bytesOut: um.o }, totalEvents: tot.c, pendingPriceApprovals: pend.c },
      limits: LIMITS } };
  }
  if (path === "/api/admin/branches" && m === "POST") {
    const b = await req.json().catch(() => ({})); const code = String(b.code || "").trim().toUpperCase(), name = String(b.name || "").trim();
    if (!/^[A-Z0-9_-]{2,20}$/.test(code) || !name) return { status: 400, body: { error: "كود الفرع (حروف/أرقام) واسم الفرع مطلوبان" } };
    if (await env.DB.prepare("SELECT 1 x FROM branches WHERE code=?").bind(code).first()) return { status: 409, body: { error: "كود الفرع مستخدم بالفعل. استخدم كودًا فريدًا لكل شركة." } };
    const key = newKey();
    await env.DB.prepare("INSERT INTO branches(code,company_code,name,key_hash,active,created_at) VALUES(?,?,?,?,1,?)").bind(code, auth.companyCode, name, await sha256(key), now()).run();
    await log(env, code, "admin", null, 0, "ok", "إنشاء فرع", auth.companyCode);
    return { status: 200, body: { code, name, key, note: "احفظ المفتاح الآن؛ لن يظهر مرة أخرى." } };
  }
  const bm = path.match(/^\/api\/admin\/branches\/([^/]+)(\/rotate-key)?$/);
  if (bm) {
    const code = decodeURIComponent(bm[1]).toUpperCase();
    const row = await env.DB.prepare("SELECT code FROM branches WHERE code=? AND company_code=?").bind(code, auth.companyCode).first();
    if (!row) return { status: 404, body: { error: "فرع غير موجود" } };
    if (bm[2] && m === "POST") { const key = newKey(); await env.DB.prepare("UPDATE branches SET key_hash=? WHERE code=? AND company_code=?").bind(await sha256(key), code, auth.companyCode).run(); await log(env, code, "admin", null, 0, "ok", "تغيير مفتاح الفرع", auth.companyCode); return { status: 200, body: { code, key, note: "احفظ المفتاح الجديد؛ المفتاح القديم لم يعد يعمل." } }; }
    if (m === "PATCH") {
      const b = await req.json().catch(() => ({}));
      if (typeof b.name === "string" && b.name.trim()) await env.DB.prepare("UPDATE branches SET name=? WHERE code=? AND company_code=?").bind(b.name.trim(), code, auth.companyCode).run();
      if (typeof b.active === "boolean") await env.DB.prepare("UPDATE branches SET active=? WHERE code=? AND company_code=?").bind(b.active ? 1 : 0, code, auth.companyCode).run();
      await log(env, code, "admin", null, 0, "ok", "تعديل الفرع " + JSON.stringify({ name: b.name, active: b.active }), auth.companyCode);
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
    const branchCode = b.branchCode ? String(b.branchCode).trim().toUpperCase() : null;
    const companyCode = auth.viaMasterKey ? String(b.companyCode || auth.companyCode || "MAIN").trim().toUpperCase() : auth.companyCode;
    const roleMap = { owner: "Owner", manager: "Manager", cashier: "Cashier" };
    const storedRole = roleMap[roleRaw];
    if (!username || username.length > 64 || password.length < 8 || !storedRole)
      return { status: 400, body: { error: "بيانات المستخدم غير صحيحة (كلمة المرور 8 أحرف على الأقل والدور مالك/مدير/كاشير)" } };
    if (username.toLowerCase() === "gold") return { status: 403, body: { error: "حساب مدير النظام gold محمي" } };
    const company = await env.DB.prepare("SELECT active FROM companies WHERE code=?").bind(companyCode).first();
    if (!company || !company.active) return { status: 404, body: { error: "الشركة غير موجودة أو موقوفة" } };
    if (await env.DB.prepare("SELECT 1 x FROM owner_users WHERE lower(username)=lower(?)").bind(username).first()) return { status: 409, body: { error: "اسم المستخدم موجود بالفعل" } };
    const passwordHash = await hashPbkdf2(password), displayName = String(b.displayName || "").trim() || username;
    await env.DB.prepare("INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,1,?)")
      .bind(username, companyCode, passwordHash, storedRole, displayName, branchCode, now()).run();
    await log(env, branchCode, "admin", "OwnerUser", 1, "ok", `إضافة حساب: ${username} (${storedRole})`, companyCode);
    return { status: 201, body: { username, role: storedRole, displayName, branch_code: branchCode, active: true } };
  }
  if (path === "/api/admin/users/upsert" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    let username = String(b.username || "").trim();
    const passwordHash = String(b.passwordHash || "");
    const roleRaw = normalizeUserRole(b.role);
    const roleMap = { owner: "Owner", admin: "Admin", manager: "Manager", cashier: "Cashier" };
    const storedRole = roleMap[roleRaw];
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
    const existingAny = await env.DB.prepare("SELECT username,company_code,role,active FROM owner_users WHERE lower(username)=lower(?) LIMIT 1").bind(username).first();
    if (existingAny && existingAny.company_code !== companyCode) return { status: 409, body: { error: "اسم المستخدم مستخدم في شركة أخرى؛ اختر اسمًا فريدًا" } };
    const targetUsername = existingAny ? existingAny.username : username;
    if (existingAny && String(existingAny.role).toLowerCase() === "owner" && existingAny.active && (active === 0 || storedRole !== "Owner")) {
      const ownerRows = await env.DB.prepare("SELECT role,active FROM owner_users WHERE company_code=?").bind(companyCode).all();
      const activeOwners = (ownerRows.results || []).filter(u => String(u.role).toLowerCase() === "owner" && !!u.active).length;
      if (activeOwners <= 1) return { status: 409, body: { error: "لا يمكن تعطيل أو تخفيض صلاحية آخر مالك نشط في الشركة" } };
    }
    await env.DB.prepare(
      "INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,?,?) " +
      "ON CONFLICT(username) DO UPDATE SET password_hash=?,role=?,display_name=?,branch_code=COALESCE(?,branch_code),active=?,updated_at=?"
    ).bind(targetUsername, companyCode, passwordHash, storedRole, displayName, branchCode, active, now(), passwordHash, storedRole, displayName, branchCode, active, now()).run();
    await log(env, branchCode, "admin", "OwnerUser", 1, "ok", `تحديث حساب دخول الموبايل: ${targetUsername}`, companyCode);
    return { status: 200, body: { ok: true } };
  }
  const um = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (um && m === "PATCH") {
    const username = decodeURIComponent(um[1]).trim();
    if (!username) return { status: 400, body: { error: "اسم المستخدم مطلوب" } };
    if (username.toLowerCase() === "gold") return { status: 403, body: { error: "حساب مدير النظام gold محمي ولا يمكن تعديله" } };
    const user = await env.DB.prepare("SELECT username,role,active FROM owner_users WHERE lower(username)=lower(?) AND company_code=?").bind(username, auth.companyCode).first();
    if (!user) return { status: 404, body: { error: "المستخدم غير موجود" } };
    if (String(user.role).toLowerCase() === "admin") return { status: 403, body: { error: "حساب الأدمن ثابت ومحمي ولا يظهر ضمن إدارة المستخدمين" } };
    const b = await req.json().catch(() => ({}));
    const roleRaw = typeof b.role === "string" ? b.role.trim().toLowerCase() : null;
    const roleMap = { owner: "Owner", manager: "Manager", cashier: "Cashier" };
    if (roleRaw !== null && !roleMap[roleRaw]) return { status: 400, body: { error: "الدور المحدد غير مسموح" } };
    const nextRole = roleRaw ? roleMap[roleRaw] : null;
    if (String(user.role).toLowerCase() === "owner" && user.active && (b.active === false || (nextRole && nextRole !== "Owner"))) {
      const ownerRows = await env.DB.prepare("SELECT role,active FROM owner_users WHERE company_code=?").bind(auth.companyCode).all();
      const activeOwners = (ownerRows.results || []).filter(u => String(u.role).toLowerCase() === "owner" && !!u.active).length;
      if (activeOwners <= 1) return { status: 409, body: { error: "لا يمكن تعطيل أو تخفيض صلاحية آخر مالك نشط في الشركة" } };
    }
    const displayName = typeof b.displayName === "string" ? (b.displayName.trim() || user.username) : null;
    const branchCode = b.branchCode === "" ? "" : (typeof b.branchCode === "string" ? b.branchCode.trim().toUpperCase() : null);
    let nextPasswordHash = null;
    if (typeof b.password === "string" && b.password.length > 0) {
      if (b.password.length < 8) return { status: 400, body: { error: "كلمة المرور يجب أن تكون 8 أحرف على الأقل" } };
      nextPasswordHash = await hashPbkdf2(b.password);
    }
    await env.DB.prepare("UPDATE owner_users SET active=COALESCE(?,active),display_name=COALESCE(?,display_name),role=COALESCE(?,role),branch_code=CASE WHEN ? IS NULL THEN branch_code WHEN ?='' THEN NULL ELSE ? END,password_hash=COALESCE(?,password_hash),updated_at=? WHERE username=? AND company_code=?")
      .bind(typeof b.active === "boolean" ? (b.active ? 1 : 0) : null, displayName, nextRole, branchCode, branchCode, branchCode, nextPasswordHash, now(), user.username, auth.companyCode).run();
    await log(env, null, "admin", "OwnerUser", 1, "ok", `تعديل حساب: ${user.username}`, auth.companyCode);
    return { status: 200, body: { ok: true } };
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
      await env.DB.prepare("UPDATE price_changes SET status='rejected',decided_at=?,decided_by='owner' WHERE id=? AND company_code=?").bind(now(), id, auth.companyCode).run();
      if (ch.old_price == null && ch.event_row) await env.DB.prepare("UPDATE events SET held=2 WHERE id=?").bind(ch.event_row).run();
      await log(env, ch.branch_code, "admin", "Price", 1, "ok", `رفض سعر ${ch.barcode}`, auth.companyCode);
      return { status: 200, body: { ok: true } };
    }
    await env.DB.prepare("INSERT INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by) VALUES(?,?,?,?,'owner') ON CONFLICT(company_code,barcode) DO UPDATE SET price=?,updated_at=?,decided_by='owner'").bind(auth.companyCode, ch.barcode, ch.new_price, now(), ch.new_price, now()).run();
    await env.DB.prepare("UPDATE price_changes SET status='approved',decided_at=?,decided_by='owner' WHERE id=? AND company_code=?").bind(now(), id, auth.companyCode).run();
    const ev = ch.event_row ? await env.DB.prepare("SELECT * FROM events WHERE id=?").bind(ch.event_row).first() : null;
    let p = {}; try { p = JSON.parse(ev?.payload || "{}"); } catch { }
    p.Barcode = p.Barcode ?? ch.barcode; p.Name = p.Name ?? ch.name; p.SalePrice = ch.new_price; delete p.salePrice;
    if (ev && ev.held === 1) await env.DB.prepare("UPDATE events SET held=0,payload=? WHERE id=?").bind(JSON.stringify(p), ev.id).run();
    // حدث مركزي يوزّع السعر المعتمد على كل الفروع (بما فيها الفرع الذي طلبه)
    await env.DB.prepare("INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)")
      .bind(auth.companyCode + ":CENTRAL:price:" + id, auth.companyCode, "CENTRAL", "central", "Product", "Upsert", JSON.stringify(p), now(), now()).run();
    await log(env, ch.branch_code, "admin", "Price", 1, "ok", `اعتماد سعر ${ch.barcode} = ${ch.new_price}`, auth.companyCode);
    return { status: 200, body: { ok: true } };
  }
  return { status: 404, body: { error: "مسار غير معروف" } };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const bytesIn = Number(req.headers.get("content-length") || 0);
    let res, requestCompany = "MAIN";
    try {
      if (url.pathname === "/health") res = json({ status: "ok", service: "cashier-gold-sync", time: now() });
      else if (url.pathname === "/api/auth/login" && req.method === "POST") { const b = await req.clone().json().catch(() => ({})); requestCompany = String(b.companyCode || "MAIN").trim().toUpperCase(); const r = await handleAuthLogin(req, env); res = json(r.body, r.status); }
      else if (url.pathname === "/api/auth/refresh" && req.method === "POST") { const b = await req.clone().json().catch(() => ({})); requestCompany = String(b.companyCode || "MAIN").trim().toUpperCase(); const r = await handleAuthRefresh(req, env); requestCompany = r.body?.companyCode || requestCompany; res = json(r.body, r.status); }
      else if (url.pathname === "/api/auth/logout" && req.method === "POST") { const r = await handleAuthLogout(req, env); res = json(r.body, r.status); }
      else {
        const auth = await authenticate(req, env);
        if (auth.error) { await log(env, null, "auth", null, 0, "blocked", auth.error); res = json({ error: auth.error }, auth.status); }
        else {
          requestCompany = auth.companyCode || "MAIN";
          let r;
          if (url.pathname === "/api/mobile/summary" && req.method === "GET") r = await handleMobileSummary(url, env, auth);
          else if (url.pathname === "/api/mobile/operations") r = await handleMobileOperations(req, url, env, auth);
          else if (url.pathname === "/api/mobile/returns" && req.method === "POST") r = await handleMobileReturn(req, env, auth);
          else if (url.pathname === "/api/sync/push" && req.method === "POST") r = await handlePush(req, env, auth);
          else if (url.pathname === "/api/sync/pull" && req.method === "GET") r = await handlePull(url, env, auth);
          else if (url.pathname === "/api/whoami" && req.method === "GET") r = { status: 200, body: { role: auth.role, branchCode: auth.code ?? null, companyCode: auth.companyCode } };
          else if (url.pathname.startsWith("/api/admin/")) r = await handleAdmin(req, url, env, auth);
          else r = { status: 404, body: { error: "مسار غير معروف" } };
          res = json(r.body, r.status);
        }
      }
    } catch (e) { await log(env, null, "server", null, 0, "error", e.message); res = json({ error: "خطأ في الخدمة" }, 500); }
    await usage(env, bytesIn, Number(res.headers.get("content-length") || 0), res.status >= 400, requestCompany);
    return res;
  }
};

