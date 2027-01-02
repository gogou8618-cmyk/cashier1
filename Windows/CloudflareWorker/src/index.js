// Cashier Gold central sync service - Cloudflare Worker + D1
// البروتوكول متوافق مع SyncService في البرنامج (push/pull/health) مع إضافات إدارة الفروع والأسعار والنسخ الاحتياطي.
const DISTRIBUTED = new Set(["Product", "Branch"]); // أنواع البيانات المشتركة فقط. المبيعات/المشتريات/المخزون لا تُوزَّع أبدًا.
const OWNER_ONLY = new Set(["Branch"]);
const LIMITS = { requestsPerDay: 100000, d1StorageBytes: 5 * 1024 * 1024 * 1024, d1RowsReadPerDay: 5000000, d1RowsWrittenPerDay: 100000 };
const ONLINE_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_MAX_FAILURES = 10;
const IP_MAX_FAILURES = 30;
const initializedDbs = new WeakSet();
// No real sale/purchase/transfer/stock-adjustment line should ever need a quantity (or
// stock-adjustment delta) above this. It exists only to catch an obvious data-entry/typo
// mistake (eg. an extra zero, or a barcode scanner glitch feeding digits into a quantity
// field) before it is accepted and synced everywhere as real stock/sales data — not as a
// real-world ceiling on legitimate business volume.
const MAX_REASONABLE_QUANTITY = 1_000_000;
// مراجعة خارجية تاسعة (تجربة حية، بند 10): مصروف بمبلغ مليار كان يُقبل بلا أي فحص - غلطة كتابة
// واحدة (999999 بدل 999.99) كانت كفيلة تبوّظ تقرير الشفت كله. سقف معقول (خمسة ملايين) يسمح بأي
// عملية تجارية حقيقية (حتى معاملات ذهب كبيرة) مع رفض أي مبلغ بهذا الحجم غير الواقعي - نفس مبدأ
// MAX_REASONABLE_QUANTITY أعلاه، مش سقف تشغيلي حقيقي.
const MAX_REASONABLE_MONEY_AMOUNT = 5_000_000;
// مراجعة خارجية خامسة أكّدت إن بدء شفت بتاريخ مستقبلي كان يُقبل من الخادم بلا أي رفض (لو ساعة
// الجهاز متقدمة بالخطأ، كل حسابات الشفت/المبيعات/المصاريف المرتبطة بيه تتبوّظ). نسمح بفارق بسيط
// (دقيقتين) لاختلاف ساعات الأجهزة الطبيعي، ونرفض أي بداية شفت أبعد من كده في المستقبل.
const SHIFT_FUTURE_TOLERANCE_MS = 2 * 60 * 1000;
const roundMoney = n => Math.round((n + Number.EPSILON) * 100) / 100;

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const now = () => new Date().toISOString();
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, "0")).join("");
const newKey = () => "cg_" + [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");
function safeEq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

async function ensureWorkerSchema(env) {
  if (!env?.DB || initializedDbs.has(env.DB)) return;
  // مخزون مركزي على الخادم (بند B - مراجعة سابعة الحيّة، "مفيش رصيد مخزون مركزي حي يُقفل عليه
  // لحظة البيع"): قبل كده، المخزون كان بالكامل محسوبًا من كل جهاز لوحده من تراكم الأحداث - فجهازين
  // باعوا آخر وحدة في نفس اللحظة (تجربة حية أثبتت: وحدة واحدة متاحة + جهازين باعوا 5 كل واحد =
  // السيرفر قبل الاتنين والمخزون نزل -9). هنا جدول رصيد حقيقي (company_code, branch_code,
  // warehouse_name, barcode) بيتحدّث بعملية UPDATE ذرّية واحدة تتحقق من كفاية الرصيد وتخصم في نفس
  // الوقت (WHERE quantity+delta>=0) - فلا يمكن لعمليتين متزامنتين تخصمان من نفس الرصيد تتجاوزان
  // الكمية المتاحة أبدًا، حتى لو وصلتا للخادم في نفس اللحظة بالظبط. الجدول بيتأسس تدريجيًا:
  // أول حركة موجبة (مشتريات/مرتجع) لصنف/مخزن معيّن بتنشئ صفه، وأي خصم (بيع/تحويل خارج) قبل
  // ما يتأسس صف له بيتجاهل الفحص (يسمح بالعملية زي قبل، من غير رفض خاطئ لصنف لسه مش متتبَّع) -
  // ده قرار متعمّد عشان نشر هذا التغيير لأول مرة ما يرفضش كل عملية بيع بالخطأ قبل ما تتعمل إعادة
  // بناء الرصيد التاريخي (أداة إدارية منفصلة، غير مربوطة تلقائيًا هنا). تحديث لاحق: Sale/Return/
  // Purchase/Transfer كانت أول جولة ربط، وبعدها (نفس الجولة اللي فيها إصلاح سباق الفاتورة
  // TOCTOU) تم ربط PurchaseEdit وStockDelta القديم (Legacy) كمان - وتحديث أداة إعادة البناء
  // الإدارية لتحسب الأنواع الستة كلها بنفس المنطق، عشان نتيجة إعادة البناء تطابق دايمًا ما كان
  // سيُحسب لحظيًا.
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS stock_ledger (" +
    "company_code TEXT NOT NULL, branch_code TEXT NOT NULL, warehouse_name TEXT NOT NULL, barcode TEXT NOT NULL, " +
    "quantity REAL NOT NULL, updated_at TEXT, " +
    "PRIMARY KEY(company_code,branch_code,warehouse_name,barcode))"
  ).run();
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
  try {
    // Legacy column from an earlier time-based logout-revocation design; superseded by
    // token_epoch below (kept only so any already-deployed database doesn't error on
    // re-running this migration; no code reads or writes it anymore).
    await env.DB.prepare("ALTER TABLE owner_users ADD COLUMN token_invalidated_at_ms INTEGER NOT NULL DEFAULT 0").run();
  } catch (err) {
    if (!/duplicate column/i.test(String(err?.message || err))) throw err;
  }
  try {
    // Backs logout-time access-token revocation via a monotonic counter instead of a
    // timestamp: every access token embeds the epoch that was current when it was issued;
    // logout increments the user's epoch, instantly invalidating every token issued before
    // it. Unlike a millisecond timestamp compared against a whole-second JWT `iat`, this
    // has no clock-precision edge case — a token issued in the very same instant as a
    // logout (even the same millisecond) is correctly classified by which side of the
    // increment it was issued on, not by comparing two differently-rounded clock readings.
    await env.DB.prepare("ALTER TABLE owner_users ADD COLUMN token_epoch INTEGER NOT NULL DEFAULT 0").run();
  } catch (err) {
    if (!/duplicate column/i.test(String(err?.message || err))) throw err;
  }
  try {
    // مراجعة سابعة الحيّة (بند إضافي): فحص تكرار رقم الفاتورة فوق (حول السطر 623) كان من نوع
    // "اقرأ ثم اكتب" (SELECT فحص وجود مكرر، ثم INSERT لاحقًا) - فطلبان متزامنان بنفس رقم الفاتورة
    // لكن بـeventId مختلف (نفس السيناريو اللي أثبت سباق المخزون) كان ممكن الاتنين يعدّوا الفحص
    // بنجاح قبل ما أي حد منهم يسجّل، فيتسجّلوا الاتنين فعلًا كفاتورتين منفصلتين. هنا عمود
    // invoice_dedup_key (قيمة رقم الفاتورة بعد UPPER+TRIM، أو NULL لغير Sale/Return/Purchase أو
    // لفاتورة فاضية) + فهرس UNIQUE جزئي عليه (مع company/branch_code/entity_type) بيخلي قاعدة
    // البيانات نفسها ترفض ذريًا ثاني إدراج لنفس الفاتورة، حتى لو الاتنين عدّوا فحص SELECT بنجاح.
    await env.DB.prepare("ALTER TABLE events ADD COLUMN invoice_dedup_key TEXT").run();
  } catch (err) {
    if (!/duplicate column/i.test(String(err?.message || err))) throw err;
  }
  await env.DB.prepare(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_events_invoice_dedup ON events(company, branch_code, entity_type, invoice_dedup_key) WHERE invoice_dedup_key IS NOT NULL"
  ).run();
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

async function backupAesKeyFromSecret(secret) {
  const value = String(secret || "");
  if (value.length < 32) throw new Error("مفتاح النسخ الاحتياطي يجب أن يحتوي على 32 حرفًا على الأقل");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("cg-backup-aes:" + value));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function backupAesKey(env) {
  return backupAesKeyFromSecret(env.BACKUP_KEY || env.JWT_SECRET || "");
}

async function encryptCloudPayload(env, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await backupAesKey(env);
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
    keyId: env.BACKUP_KEY ? "backup-key" : "jwt-fallback",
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
    const preferred = obj.keyId === "jwt-fallback"
      ? [env.JWT_SECRET, env.JWT_SECRET_OLD, env.BACKUP_KEY, env.BACKUP_KEY_OLD]
      : [env.BACKUP_KEY, env.BACKUP_KEY_OLD, env.JWT_SECRET, env.JWT_SECRET_OLD];
    const candidates = [...new Set(preferred.map(x => String(x || "")).filter(x => x.length >= 32))];
    let lastError = null;
    for (const secret of candidates) {
      try {
        const key = await backupAesKeyFromSecret(secret);
        const plainBytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, bytes));
        const plain = new TextDecoder().decode(plainBytes);
        if (obj.sha256 && await sha256(plain) !== obj.sha256) throw new Error("تلف في بصمة النسخة الاحتياطية");
        return JSON.parse(plain);
      } catch (err) { lastError = err; }
    }
    throw new Error("تعذر فك تشفير النسخة: تحقق من BACKUP_KEY وBACKUP_KEY_OLD وJWT_SECRET" + (lastError?.message ? " (" + lastError.message + ")" : ""));
  }
  return obj;
}

const newRefreshToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, "0")).join("");
const ACCESS_TOKEN_SECONDS = 30 * 60;
const REFRESH_TOKEN_DAYS = 30;

async function issueSession(env, username, companyCode = "MAIN", tokenEpoch = 0) {
  const nowMs = Date.now();
  const accessToken = await signToken(env, { sub: username, role: "owner", companyCode, epoch: Number(tokenEpoch) || 0, iat: Math.floor(nowMs / 1000), exp: Math.floor(nowMs / 1000) + ACCESS_TOKEN_SECONDS });
  const refreshToken = newRefreshToken();
  const expiresAt = new Date(nowMs + REFRESH_TOKEN_DAYS * 86400000).toISOString();
  await env.DB.prepare("INSERT INTO refresh_tokens(token_hash,username,company_code,created_at,expires_at,revoked) VALUES(?,?,?,?,?,0)").bind(await sha256(refreshToken), username, companyCode, new Date(nowMs).toISOString(), expiresAt).run();
  return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_SECONDS };
}

const ALLOWED_USER_ROLES = new Set(["owner", "admin", "manager", "cashier"]);
const MANAGER_AND_ABOVE_ROLES = new Set(["owner", "admin", "manager"]);
const CASHIER_READ_TYPES = new Set(["Product", "Sale", "Return", "Purchase", "PurchaseEdit", "Shift", "ShopPurchase", "TraderPayment"]);
// "PurchaseEdit" مقصودًا غير موجود هنا: صاحب المشروع أكّد إن تعديل كمية فاتورة مشتريات موجودة
// لازم يكون للمدير فما فوق بس، زي تطبيق الويندوز بالظبط (Session.IsManager)، مش للكاشير. غيابه
// عن هذه القائمة كافٍ: الفحص العام "isCashier && !CASHIER_WRITE_TYPES.has(type)" بالأسفل بيرفض
// أي محاولة من الكاشير برسالة واضحة ("هذه العملية غير متاحة لصلاحية الكاشير").
const CASHIER_WRITE_TYPES = new Set(["Product", "Sale", "Purchase", "Shift", "ShopPurchase", "TraderPayment"]);

function isAllowedMobileWriteOperation(type, operation) {
  if (type === "Shift") return operation === "Start" || operation === "Close";
  return operation === (type === "Product" ? "Upsert" : "Create");
}

function normalizeUserRole(raw) {
  const r = String(raw || "").trim().toLowerCase();
  return r === "employee" ? "cashier" : r;
}

async function lookupUserForCompany(env, username, companyCode) {
  const cleanUser = String(username || "").trim();
  if (!cleanUser) return null;
  if (cleanUser.toLowerCase() === "gold") {
    let row = await env.DB.prepare("SELECT username,company_code,password_hash,role,display_name,branch_code,active,token_epoch FROM owner_users WHERE lower(username)='gold' AND company_code='SYSTEM' AND lower(role)='admin'").first();
    if (!row) {
      // Never resolve a tenant's ordinary "gold" user as the global system administrator.
      // The legacy system account lives in MAIN; newer deployments may use the dedicated SYSTEM row above.
      row = await env.DB.prepare("SELECT username,company_code,password_hash,role,display_name,branch_code,active,token_epoch FROM owner_users WHERE lower(username)='gold' AND company_code='MAIN' ORDER BY CASE WHEN lower(role)='admin' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1").first();
    }
    if (row) return { ...row, role: "Admin" };
    return null;
  }
  return await env.DB.prepare("SELECT username,company_code,password_hash,role,display_name,branch_code,active,token_epoch FROM owner_users WHERE lower(username)=lower(?) AND company_code=?").bind(cleanUser, companyCode).first();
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
  const session = await issueSession(env, row.username, companyCode, row.token_epoch);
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
  const session = await issueSession(env, user.username, targetCompany, user.token_epoch);
  return { status: 200, body: { ...session, displayName: user.display_name || user.username, companyCode: targetCompany, companyName: comp?.name || targetCompany, role: user.role, branchCode: user.branch_code || null } };
}

async function handleAuthLogout(req, env) {
  const b = await req.json().catch(() => ({}));
  const refreshToken = String(b.refreshToken || "");
  let epochBumped = false;
  if (refreshToken) {
    const hash = await sha256(refreshToken);
    const tokenRow = await env.DB.prepare("SELECT username,company_code FROM refresh_tokens WHERE token_hash=?").bind(hash).first();
    await env.DB.prepare("UPDATE refresh_tokens SET revoked=1 WHERE token_hash=?").bind(hash).run();
    // Also invalidate any still-live access token for this user/company, so logout
    // actually ends the session instead of leaving a stateless JWT valid for up to
    // its remaining ~30-minute lifetime.
    if (tokenRow?.username) {
      // Bump the account's token epoch: every access token embeds the epoch that was
      // current when it was issued, and authenticate() rejects any token whose embedded
      // epoch is behind the account's current one. This instantly invalidates every
      // still-live access token for the account, with no dependency on clock precision
      // (a prior design compared timestamps and had a same-second false-positive bug: a
      // brand-new login issued right after this logout, even in the same millisecond,
      // would still correctly read the already-bumped epoch and stay valid).
      //
      // Third external review (claim E1): tokenRow.company_code is the REQUESTED/operational
      // company this session logged into (e.g. "MAIN"), which can differ from the company_code
      // the owner_users ROW actually lives under for the dedicated "gold" master account -
      // lookupUserForCompany() resolves "gold" under company_code='SYSTEM' first (falling back to
      // 'MAIN') REGARDLESS of which company was requested. Binding tokenRow.company_code directly
      // here could update zero rows (or the wrong row, if a legacy MAIN-scoped "gold" row also
      // exists), leaving the real SYSTEM row's token_epoch un-bumped - the "logged out" access
      // token then stays valid until it naturally expires (~30 minutes). Re-resolve through the
      // SAME lookup used at login/refresh so we always bump the row that was actually
      // authenticated, not the row the request happens to name.
      const ownerRow = await lookupUserForCompany(env, tokenRow.username, tokenRow.company_code || "MAIN");
      if (ownerRow) {
        await env.DB.prepare("UPDATE owner_users SET token_epoch=token_epoch+1 WHERE lower(username)=lower(?) AND company_code=?")
          .bind(ownerRow.username, ownerRow.company_code).run();
        epochBumped = true;
      }
    }
  }
  // مراجعة خارجية تاسعة (بند 12): تسجيل الخروج بلا refreshToken (مثلًا عميل أرسل الطلب بدونه، أو
  // فقد الـرifresh توكن محليًا) كان يرجّع "success" بصمت دون أي إلغاء فعلي - التوكن القديم يفضل
  // صالحًا حتى نهاية عمره الطبيعي (~30 دقيقة). إذا لسه ما تم إلغاء أي epoch (مفيش refreshToken، أو
  // معاملته فشلت)، نحاول نستخرج هوية المستخدم من نفس الـAccess Token المُرسَل في الـHeader (حتى لو
  // كان صالحًا وقت الطلب) ونُلغيه بنفس آلية رفع الـepoch - فيبقى تسجيل الخروج فعّالًا دايمًا بغض
  // النظر عمّا أرسله العميل في جسم الطلب.
  if (!epochBumped) {
    const authHeader = req.headers.get("Authorization") || "";
    if (authHeader.startsWith("Bearer ")) {
      const payload = await verifyToken(env, authHeader.slice(7).trim());
      if (payload && payload.sub) {
        const companyCode = String(payload.companyCode || "MAIN").toUpperCase();
        const ownerRow = await lookupUserForCompany(env, payload.sub, companyCode);
        if (ownerRow) {
          await env.DB.prepare("UPDATE owner_users SET token_epoch=token_epoch+1 WHERE lower(username)=lower(?) AND company_code=?")
            .bind(ownerRow.username, ownerRow.company_code).run();
        }
      }
    }
  }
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
    // Reject access tokens issued before the user's most recent logout: a stateless
    // 30-minute JWT would otherwise stay valid after logout for its remaining lifetime.
    // Compared as a monotonic epoch counter, not a timestamp, so there is no clock-precision
    // edge case for a token issued in the same instant as a logout.
    const tokenEpoch = Number(payload.epoch) || 0;
    const userEpoch = Number(user.token_epoch) || 0;
    if (tokenEpoch < userEpoch)
      return { error: "جلسة الدخول غير صالحة أو منتهية", status: 401 };
    const company = await env.DB.prepare("SELECT active FROM companies WHERE code=?").bind(companyCode).first();
    if (!company || !company.active) return { error: "الشركة غير نشطة", status: 401 };
    const assignedBranch = user.branch_code ? String(user.branch_code).trim().toUpperCase() : null;
    return { role: "owner", userRole: role, assignedBranch, viaUserToken: true, username: user.username, displayName: user.display_name || user.username, companyCode };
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

function isGoldAdmin(auth) {
  return !!auth.viaMasterKey || (!!auth.viaUserToken && auth.userRole === "admin" && String(auth.username || "").trim().toLowerCase() === "gold");
}

function isShiftScopedExpenseEvent(entityType, p) {
  if (entityType === "ShopPurchase" || entityType === "TraderPayment") return true;
  if (entityType !== "Expense") return false;
  const category = String(p?.Category || p?.category || "").trim();
  const desc = String(p?.Expense?.Description || p?.expense?.description || p?.Description || p?.description || "").trim();
  return category === "ShopPurchase" || category === "TraderPayment" ||
    desc.startsWith("شراء منتج للمحل:") || desc.startsWith("دفع فاتورة لتاجر:");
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

function ledgerKeyPart(s) { return String(s ?? "").trim().toUpperCase(); }

// مراجعة خارجية تاسعة (تجربة حية، بند 2 - أخطر بند بعد الخصم السالب): حركات المخزون (بيع/مرتجع/
// مشتريات/تعديل مشتريات) كانت بتتجاهل بالكامل (لا رفض، لا تسجيل) لو الحدث مفيهوش "WarehouseName" -
// وده بالظبط شكل كل مبيعات الموبايل/الويب (واجهتهم مبتبعتش اسم مخزن أصلًا). النتيجة: مبيعات
// الموبايل (أ) ما كانتش بترفض حتى لو الرصيد صفر، و(ب) ما كانتش بتتسجل في الدفتر خالص - فحتى حماية
// الويندوز بتشتغل بعدها على رقم رصيد غلط (الدفتر مش شايف مبيعات الموبايل). الحل: لو اسم المخزن غايب
// من الحدث، نستنتج "مخزن افتراضي" للفرع من stock_ledger نفسه بدل ما نتجاهل الحركة تمامًا:
//  - لو فيه اسم مخزن واحد بس مسجّل لهذا الفرع فعلًا → نستخدمه (الحالة الشائعة: فرع بمخزن واحد).
//  - لو مفيش أي اسم مسجّل لسه (فرع جديد كليًا) → نستخدم اسمًا ثابتًا معروفًا كمخزن افتراضي.
//  - لو فيه أكتر من اسم (فرع متعدد المخازن فعليًا) → تخمين (الأكبر رصيدًا إجماليًا، الأرجح يكون هو
//    الرئيسي) - حالة نادرة ومحدودة، تحسين كبير عن التجاهل الكامل السابق لكنه مش حل نهائي 100% لهذه
//    الحالة تحديدًا (تحتاج الموبايل يبعت اسم مخزن صريح مستقبلًا لحسمها بدقة كاملة).
const DEFAULT_FALLBACK_WAREHOUSE_NAME = "الرئيسي";
// تقرير الفحص العميق (اثنا عشر، الخطأ 2): WarehouseName:"" (نص فاضي صريح، مش مفتاح غايب) كان بيفرّق
// عن المفتاح الغايب - "?? " بترجع للـfallback بس لما القيمة undefined/null، مش لما تكون "" بعد
// التريم. فأي حدث فيه اسم مخزن فاضي صريح كان بيتخطى الـfallback تمامًا ويفضل من غير اسم مخزن
// صالح أصلًا، وده كان بيطفي حماية دفتر المخزون بالكامل لنفس الحدث. برنامج الويندوز نفسه بيبعت ""
// رسميًا في بعض الحالات (مش مجرد قيمة غايبة)، فالفحص لازم يعامل "" زي ما لو كانت غايبة تمامًا.
function normalizeWarehouseName(raw) {
  const s = String(raw ?? "").trim();
  return s ? s : null;
}
async function resolveFallbackWarehouseName(env, companyCode, branchCode) {
  const bc = ledgerKeyPart(branchCode);
  const rows = await env.DB.prepare(
    "SELECT warehouse_name, SUM(quantity) qty FROM stock_ledger WHERE company_code=? AND branch_code=? GROUP BY warehouse_name"
  ).bind(companyCode, bc).all();
  const results = rows.results || [];
  if (results.length === 0) return DEFAULT_FALLBACK_WAREHOUSE_NAME;
  if (results.length === 1) return results[0].warehouse_name;
  let best = results[0].warehouse_name, bestQty = -Infinity;
  for (const r of results) { const q = Number(r.qty) || 0; if (q > bestQty) { bestQty = q; best = r.warehouse_name; } }
  return best;
}

// تقرير خامس عشر (بندان 1 و2 - سباق تزامن المرتجعات): حجز كمية مرتجع لكل باركود عبر فاتورة واحدة
// بشكل ذرّي حقيقي. المشكلة القديمة: الفحص ("هل المتبقي يكفي؟") كان بيقرأ mobile_return_balances
// قبل أي تحديث، وبعدين التحديث النهائي كان إما غير مشروط خالص (handlePush، بنفس منطق MIN البسيط
// اللي بيقصّ الرقم المخزَّن فقط) أو مشروط بتفاوت تقريب ضيق (handleMobileReturn) - في الحالتين
// مفيش شرط حقيقي في جملة UPDATE نفسها يمنع تجاوز sold_quantity عند التنفيذ الفعلي. طلبان مختلفان
// (requestId/eventId مختلف) بيقدروا يقروا نفس "المتبقي" قبل ما أي منهم يكتب، فيعدّوا الفحص
// الاثنين، ويُقبل الحدثان بالكامل (بمبلغ استرداد وحركة مخزون لكل واحد) حتى لو إجمالي المطلوب
// تعدّى المباع فعليًا. الإصلاح: تحديث واحد مشروط (atomic conditional UPDATE) بيتأكد وقت التنفيذ
// الفعلي (مش من قراءة سابقة) إن الكمية الجديدة لسه جوه الحد - لو فشل (غيّره طلب متزامن آخر بينا
// وبين لحظة التنفيذ)، بنرجّع (نعوّض) أي أسطر سابقة في نفس الطلب كانت نجحت، ونرجّع فشل بالكامل
// عشان الطلب/الحدث يُرفض ككل بدل ما يتسجل بأرقام غير صحيحة. لازم يتنفّذ هذا الحجز *قبل* إدراج حدث
// المرتجع نفسه في events (مش بعده)، عشان لو فشل الحجز يبقى الحدث مارفضش كمقبول أصلًا.
async function reserveReturnQuantities(env, companyCode, branchForInsert, branchForMatch, invoiceNo, lines) {
  const reserved = [];
  for (const { barcode, qty, soldQty } of lines) {
    if (!barcode || !Number.isFinite(qty) || qty <= 0) continue;
    // يضمن وجود الصف بـsold_quantity محدَّث، من غير ما يلمس returned_quantity لو الصف موجود
    // بالفعل (عشان ميمحيش تقدّم محاولات متزامنة سابقة ناجحة لنفس الفاتورة/الباركود).
    await env.DB.prepare(
      "INSERT INTO mobile_return_balances(company_code,branch_code,invoice_no,barcode,sold_quantity,returned_quantity) VALUES(?,?,?,?,?,0) " +
      "ON CONFLICT(company_code,branch_code,invoice_no,barcode) DO UPDATE SET sold_quantity=excluded.sold_quantity"
    ).bind(companyCode, branchForInsert, invoiceNo, barcode, soldQty || 0).run();
    const upd = await env.DB.prepare(
      "UPDATE mobile_return_balances SET returned_quantity=ROUND(returned_quantity+?,4) " +
      "WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND UPPER(invoice_no)=UPPER(?) AND barcode=? AND ROUND(returned_quantity+?,4)<=sold_quantity+0.0005"
    ).bind(qty, companyCode, branchForMatch, invoiceNo, barcode, qty).run();
    if ((upd.meta?.changes ?? 0) === 0) {
      for (const r of reserved.slice().reverse()) {
        await env.DB.prepare(
          "UPDATE mobile_return_balances SET returned_quantity=ROUND(MAX(0,returned_quantity-?),4) WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND UPPER(invoice_no)=UPPER(?) AND barcode=?"
        ).bind(r.qty, companyCode, branchForMatch, invoiceNo, r.barcode).run();
      }
      return { ok: false, barcode };
    }
    reserved.push({ barcode, qty });
  }
  return { ok: true, undo: async () => {
    for (const r of reserved.slice().reverse()) {
      await env.DB.prepare(
        "UPDATE mobile_return_balances SET returned_quantity=ROUND(MAX(0,returned_quantity-?),4) WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND UPPER(invoice_no)=UPPER(?) AND barcode=?"
      ).bind(r.qty, companyCode, branchForMatch, invoiceNo, r.barcode).run();
    }
  } };
}

// يطبّق مجموعة حركات مخزون (بيع/مرتجع/مشتريات/تحويل) تخص حدثًا واحدًا على stock_ledger بشكل ذرّي.
// كل حركة = {branchCode, warehouseName, barcode, delta} (دلتا سالبة = خصم، موجبة = إضافة).
// بيرجع {ok:true} لو كل الحركات اتطبقت، أو {ok:false, insufficientBarcode} لو حركة خصم لقت رصيد
// غير كافٍ - وفي الحالة دي بيرجّع (يعوّض) كل حركات نفس الحدث اللي كانت اتطبقت قبلها، عشان الحدث
// كله يُرفض ككتلة واحدة (مفيش نصف فاتورة تتطبق على المخزون ونصها لأ).
async function applyLedgerMovements(env, companyCode, movements) {
  const applied = [];
  for (const m of movements) {
    const branchCode = ledgerKeyPart(m.branchCode), wh = ledgerKeyPart(m.warehouseName), barcode = ledgerKeyPart(m.barcode);
    const delta = Number(m.delta);
    if (!branchCode || !wh || !barcode || !Number.isFinite(delta) || delta === 0) continue;
    const existing = await env.DB.prepare(
      "SELECT quantity FROM stock_ledger WHERE company_code=? AND branch_code=? AND warehouse_name=? AND barcode=?"
    ).bind(companyCode, branchCode, wh, barcode).first();
    if (!existing) {
      if (delta > 0) {
        await env.DB.prepare(
          "INSERT INTO stock_ledger(company_code,branch_code,warehouse_name,barcode,quantity,updated_at) VALUES(?,?,?,?,?,?) " +
          "ON CONFLICT(company_code,branch_code,warehouse_name,barcode) DO UPDATE SET quantity=quantity+excluded.quantity,updated_at=excluded.updated_at"
        ).bind(companyCode, branchCode, wh, barcode, delta, now()).run();
        applied.push({ branchCode, warehouseName: wh, barcode, delta });
      }
      // دلتا سالبة ومفيش صف بعد لهذا الصنف/المخزن - لسه مش متتبَّع مركزيًا، فنسمح بالعملية زي
      // قبل (لا رفض) بدل ما نخمّن أو نرفض بالخطأ قبل ما يتأسس رصيد حقيقي له.
      continue;
    }
    if (delta < 0) {
      const upd = await env.DB.prepare(
        "UPDATE stock_ledger SET quantity=quantity+?,updated_at=? WHERE company_code=? AND branch_code=? AND warehouse_name=? AND barcode=? AND quantity+?>=0"
      ).bind(delta, now(), companyCode, branchCode, wh, barcode, delta).run();
      if ((upd.meta?.changes ?? 0) === 0) {
        for (const a of applied.slice().reverse()) {
          await env.DB.prepare(
            "UPDATE stock_ledger SET quantity=quantity-?,updated_at=? WHERE company_code=? AND branch_code=? AND warehouse_name=? AND barcode=?"
          ).bind(a.delta, now(), companyCode, a.branchCode, a.warehouseName, a.barcode).run();
        }
        return { ok: false, insufficientBarcode: m.barcode };
      }
      applied.push({ branchCode, warehouseName: wh, barcode, delta });
    } else {
      await env.DB.prepare(
        "UPDATE stock_ledger SET quantity=quantity+?,updated_at=? WHERE company_code=? AND branch_code=? AND warehouse_name=? AND barcode=?"
      ).bind(delta, now(), companyCode, branchCode, wh, barcode).run();
      applied.push({ branchCode, warehouseName: wh, barcode, delta });
    }
  }
  return { ok: true };
}

async function handlePush(req, env, auth, internalFromMobile = false) {
  let list;
  try { list = await req.json(); } catch { return { status: 400, body: { error: "JSON غير صالح" } }; }
  if (!Array.isArray(list)) return { status: 400, body: { error: "المتوقع قائمة أحداث" } };
  const accepted = [], rejected = [];
  const ownerOrAdmin = isOwnerOrAdminActor(auth);
  const restrictedStaff = isStaffRestrictedToBranch(auth);

  for (const e of list.slice(0, 500)) {
    const eventId = e.eventId ?? e.EventId, branch = e.branchCode ?? e.BranchCode, type = e.entityType ?? e.EntityType,
      op = e.operation ?? e.Operation, payload = e.payload ?? e.Payload ?? "", device = e.deviceId ?? e.DeviceId, company = e.companyCode ?? e.CompanyCode, created = e.createdAt ?? e.CreatedAt;
    const rawEventId = String(eventId || "").trim();
    if (!rawEventId || rawEventId.length > 200 || !branch || !type || !op) { rejected.push({ eventId, reason: "حقول ناقصة أو رقم عملية غير صالح" }); continue; }
    // event_id is globally unique in the legacy D1 schema. Namespace new IDs on the server
    // so two companies cannot suppress one another by reusing a client-supplied event ID.
    const companyPrefix = auth.companyCode + ":";
    const storedEventId = rawEventId.toUpperCase().startsWith(companyPrefix.toUpperCase())
      ? companyPrefix + rawEventId.slice(companyPrefix.length)
      : companyPrefix + rawEventId;
    // تقرير رابع عشر (الجذر الموحّد لمعظم الأبواب الحمراء): authenticate() بيرجع role:"owner" لأي
    // توكن دخول (JWT) صالح - بغض النظر عن رتبة المستخدم الحقيقية (كاشير/مدير) - فكل فحوص التزييف
    // المضافة طول المشروع (مرساة الشفت، رفض الإقفال بدون إعادة حساب، سقوف الفلوس والكميات، تاريخ
    // فاتورة المشتريات الأصلية، التأريخ القديم، سعر المرتجع) كانت كلها مشروطة بـ auth.role==="branch"
    // فقط - فكاشير أو مدير داخل بتوكنه العادي (من غير أي مفتاح) كان بيتخطاها كلها ويتعامل كمالك.
    // ملحوظة مهمة: صاحب الشركة/مدير النظام اللي بيسجل دخول بتوكن (مش مفتاح خام) فعلاً مسار شرعي
    // ومُختبَر (مثلاً ACME عبر acmeAccess) وموثوق بالفعل لأن isOwnerOrAdminActor بتفحص الرتبة
    // الحقيقية (userRole) مش role المغلوط - فمالك/مدير نظام بتوكن لسه "owner" فعلي وملوش داعي
    // لأي فحص إضافي هنا. المشكلة بالتحديد في الكاشير والمدير (isBranchBoundStaff) اللي بياخدوا
    // role:"owner" رغم إنهم مش مالكين، وده اللي بيخليهم يتخطوا فحوص auth.role==="branch". اتأكدنا
    // بالفحص إن مفيش أي عميل شرعي حي (لا الويندوز ولا الموبايل/الويب) بيبعت توكن كاشير/مدير مباشرة
    // لمسار /api/sync/push من برّه: الموبايل دايمًا بيستخدم /api/mobile/operations و/api/mobile/return
    // (اللي بيفرض الهوية من التوكن صح وعنده كل فحوص القيمة دي بالفعل) - حتى لو handleMobileOperations
    // بتنادي handlePush داخليًا لإعادة استخدام منطق التخزين، فده استدعاء داخلي بعد ما الفحوص الحقيقية
    // خلصت (internalFromMobile===true)، مش طلب HTTP خارجي جديد. والويندوز (AddHeaders في
    // AuthAndSyncServices.cs) بيبعت X-CashierGold-Key بس، مفيش Authorization:Bearer خالص لمسار push.
    // يبقى وصول توكن كاشير/مدير لمسار /api/sync/push **من برّه مباشرة** مش مسار استخدام حقيقي أبدًا -
    // هو باب خلفي غير مقصود وغير محمي بنفس فحوص مسار الموبايل. بدل تكرار كل فحص قيمة موجود بالفرع
    // ده كمان، أبسط وأضمن إصلاح (زي ما اقترح التقرير نفسه): توكنات الكاشير/المدير مايدخلوش push من
    // برّه خالص.
    if (auth.viaUserToken && isBranchBoundStaff(auth) && !internalFromMobile) {
      rejected.push({ eventId, reason: "هذا المسار لا يقبل تسجيل دخول الكاشير/المدير مباشرة - استخدم مزامنة تطبيق الموبايل" });
      await log(env, auth.assignedBranch || String(branch), "push", String(type).trim(), 1, "blocked", "رفض توكن كاشير/مدير مباشرة عبر /api/sync/push (مسار غير مخصص لأي عميل شرعي خارجي)", auth.companyCode);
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
    const duplicateEvent = await env.DB.prepare("SELECT event_id FROM events WHERE company=? AND (event_id=? OR event_id=?) LIMIT 1")
      .bind(auth.companyCode, storedEventId, rawEventId).first();
    if (duplicateEvent) {
      accepted.push(rawEventId);
      continue;
    }

    // مراجعة خارجية تاسعة (تجربة حية، بند 4 - حقن مخزون مجاني): حدث "StockDelta" (مسار احتياطي/
    // قديم بحمولة مسطّحة) كان يُقبل من أي جهاز يحمل مفتاح الفرع، بدون أي قيد صلاحية، ويزيد/ينقص
    // الدفتر المركزي مباشرة بأي كمية - أي جهاز بالفرع كان يقدر يخترع مخزون بلا حدود. نفس القيد
    // المطبَّق أصلًا على Transfer (صاحب الشركة/مدير النظام فقط) - التعديلات العادية للمخزون المفروض
    // تمر عبر Purchase/PurchaseEdit/StockAdjustment الموثّقة، لا عبر هذا المسار الاحتياطي.
    if (type === "StockDelta" && !ownerOrAdmin) {
      rejected.push({ eventId, reason: "تعديل المخزون المباشر غير متاح إلا لصاحب الشركة أو مدير النظام" });
      await log(env, upperBranch, "push", type, 1, "blocked", "محاولة StockDelta بدون صلاحية المالك/المدير", auth.companyCode);
      continue;
    }

    if (type === "Transfer" && !ownerOrAdmin) {
      rejected.push({ eventId, reason: "التحويل بين الفروع متاح لصاحب الشركة أو مدير النظام فقط" });
      await log(env, upperBranch, "push", type, 1, "blocked", "محاولة تحويل بين الفروع بدون صلاحية المالك", auth.companyCode);
      continue;
    }

    // الخطأ 6 (تقرير ثلاثة عشر، "الجرد = حقن مخزون فوري"): حدث StockAdjustment كان يتقبل من أي
    // جهاز يحمل مفتاح الفرع الخام (auth.role==="branch"، بدون أي تسجيل دخول مستخدم) بلا أي قيد
    // صلاحية خالص - الرصيد يقفز فورًا بأي كمية. تأكدنا بالفحص (StockPage.xaml.cs وباقي كود
    // الويندوز) إن تطبيق الويندوز الحقيقي ماعندوش أي مسار مزامنة حي بيبعت EntityType=
    // "StockAdjustment" خالص (الجرد المحلي بيتطبق على الجهاز بس وبيترحّل وقت الاستعادة/الباك أب
    // فقط عبر handleRestoreReplay، وده مسار منفصل وله فحوصه الخاصة). المصدر الشرعي الوحيد اللحظي
    // لهذا النوع هو الموبايل/الويب عبر توكن مستخدم (auth.viaUserToken)، وده مُقيَّد بالفعل أعلاه
    // بقائمة CASHIER_WRITE_TYPES. فأي StockAdjustment بيوصل عبر مفتاح الفرع الخام (auth.viaUserToken
    // غير موجود) يبقى مفبرك مية بالمية - نرفضه تمامًا.
    if (type === "StockAdjustment" && !auth.viaUserToken) {
      rejected.push({ eventId, reason: "تسوية الجرد غير متاحة عبر مزامنة الفرع المباشرة - استخدم تطبيق الموبايل بصلاحية مناسبة" });
      await log(env, upperBranch, "push", type, 1, "blocked", "رفض StockAdjustment عبر مفتاح الفرع الخام (لا يوجد مسار شرعي حي لهذا النوع من الويندوز)", auth.companyCode);
      continue;
    }

    // مراجعة خارجية خامسة أكّدت (بالتجربة الفعلية عبر /api/mobile/operations، اللي بينتهي هنا في
    // handlePush بعد تغليف الحدث) إن إرسال نفس رقم الفاتورة (Sale/Return/Purchase) أكتر من مرة،
    // كل مرة بـ eventId/requestId مختلف، كان بيُنشئ سجلات منفصلة فعليًا (مش مجرد "تم الاستلام
    // بالفعل" - فحص duplicateEvent فوق بيقارن بالـ eventId بس، مش برقم الفاتورة نفسه). ده كان
    // بيؤدي لتكرار حقيقي في المبيعات/المشتريات وتكرار خصم/إضافة المخزون لنفس العملية الفعلية. هنا
    // نتأكد إن نفس رقم الفاتورة في نفس الفرع والشركة متسجلش قبل كده كحدث "Create" فعلي (held=0)،
    // ولو موجود بالفعل: الحدث الجديد يُعتبر "تم استلامه" (idempotent) من غير ما يتسجل تاني ولا
    // يأثر على المخزون/المبيعات مرة إضافية - بالظبط زي منطق استعادة النسخة الاحتياطية الموجود أصلًا.
    // ملاحظة (بند TOCTOU الإضافي، مراجعة سابعة): invoiceDedupKey بتتحدد هنا (لو الفاتورة
    // موجودة) وتتبعت لاحقًا كقيمة لعمود invoice_dedup_key في الإدراج النهائي (حوالي السطر 781)،
    // عشان فهرس UNIQUE الجزئي على الجدول (المُضاف في ensureWorkerSchema) يرفض ذريًا أي محاولة
    // ثانية لنفس رقم الفاتورة حتى لو فحص SELECT تحت ده عدّى بنجاح لطلبين متزامنين. فحص الـSELECT
    // هنا لسه مفيد كمسار سريع (بيرفض من غير ما ينفّذ حركات المخزون أصلًا في الحالة الشائعة غير
    // المتزامنة)، لكن الفهرس هو الضمانة الحقيقية ضد السباق.
    let invoiceDedupKey = null;
    if ((type === "Sale" || type === "Return" || type === "Purchase") && op === "Create") {
      let invoiceCheckPayload = null;
      try { invoiceCheckPayload = JSON.parse(payload); } catch { invoiceCheckPayload = null; }
      if (invoiceCheckPayload && typeof invoiceCheckPayload === "object") {
        const entity = type === "Purchase"
          ? (invoiceCheckPayload.Purchase ?? invoiceCheckPayload.purchase ?? invoiceCheckPayload)
          : (invoiceCheckPayload.Sale ?? invoiceCheckPayload.sale ?? invoiceCheckPayload);
        const invoiceNo = String(entity?.InvoiceNo ?? entity?.invoiceNo ?? entity?.InvoiceNumber ?? entity?.invoiceNumber ?? "").trim();
        if (invoiceNo) {
          invoiceDedupKey = invoiceNo.toUpperCase();
          // مراجعة خارجية سادسة (بند 8): المقارنة كانت حرفية (حساسة لحالة الأحرف وبدون قص مسافات
          // القيمة المخزَّنة)، وما كانتش بتغطي حقل "InvoiceNumber/invoiceNumber" رغم إن استخراج
          // الفاتورة بالـJS فوق بيغطيه فعلًا - فاتورة محفوظة بهذا الحقل بس كانت ممكن متتكتشفش
          // كمكررة. هنا بنطبّع المقارنة بـUPPER+TRIM على الجانبين، وبنضيف الحقول الناقصة للـCOALESCE.
          const invoiceDuplicate = await env.DB.prepare(
            "SELECT id FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type=? AND operation='Create' AND held=0 AND json_valid(payload) AND UPPER(TRIM(COALESCE(json_extract(payload,'$.Sale.InvoiceNo'),json_extract(payload,'$.sale.invoiceNo'),json_extract(payload,'$.Sale.InvoiceNumber'),json_extract(payload,'$.sale.invoiceNumber'),json_extract(payload,'$.Purchase.InvoiceNo'),json_extract(payload,'$.purchase.invoiceNo'),json_extract(payload,'$.Purchase.InvoiceNumber'),json_extract(payload,'$.purchase.invoiceNumber'),json_extract(payload,'$.InvoiceNo'),json_extract(payload,'$.invoiceNo'),json_extract(payload,'$.InvoiceNumber'),json_extract(payload,'$.invoiceNumber'))))=UPPER(TRIM(?)) LIMIT 1"
          ).bind(auth.companyCode, upperBranch, type, invoiceNo).first();
          if (invoiceDuplicate) {
            accepted.push(rawEventId);
            await log(env, upperBranch, "push", type, 1, "blocked", `رقم فاتورة ${type} مكرر (${invoiceNo}) داخل نفس الفرع - تم تجاهل التكرار والحفاظ على السجل الأصلي`, auth.companyCode);
            continue;
          }
        }
      }
    }

    // مراجعة خارجية سابعة (تجربة حية) أكّدت إن فاتورة بيع/مرتجع بتاريخ "CreatedAt" قديم (مثلاً
    // "أمس") كان يُقبل بلا أي رفض، وتخصم المخزون وتُسجَّل كإيراد فعلي، لكنها تختفي من تقرير إقفال
    // شفت الويندوز (Close() في Services.cs بيفلتر بـ CreatedAt >= StartedAt && <= now) - ثغرة
    // اختلاس حقيقية: كاشير ممكن يسجّل بيع بتاريخ سابق على بدء شفته الحالي فيتقبض ثمنه نقدًا لكنه
    // ما يظهرش ضمن "صافي الشفت" اللي بيسلّمه. ملاحظة: البيع بتاريخ مستقبلي يفضل يُحتسب بشكل صحيح
    // (مش بالخطأ) - الفحص هنا غير متماثل عمدًا: يرفض فقط تاريخًا سابقًا على بدء شفت المستخدم
    // المفتوح حاليًا (بهامش بسيط لاختلاف ساعات الأجهزة)، ولا يلمس تاريخًا مستقبليًا إطلاقًا.
    // الهوية هنا مأخوذة من داخل حمولة الحدث نفسها (CashierName/UserName) لأن مصادقة هذا المسار
    // العام (مفتاح الفرع من الويندوز) لا تحمل هوية مستخدم محددة زي توكن الموبايل.
    //
    // ملاحظة إضافية بعد التقرير التاسع: فحص الخصم/الضريبة/الإجمالي السالب (بند 1) كان اتضاف فقط
    // في مسار الموبايل (handleMobileOperations) - مسار مزامنة الويندوز المباشر (هنا في handlePush)
    // ما كانش بيتحقق من صحة الإجمالي إطلاقًا، يعني نفس الاستغلال (خصم أكبر من قيمة الأصناف ينتج
    // إجمالي سالب) كان لسه ممكن عن طريق تطبيق سطح المكتب نفسه أو أي جهاز يحمل مفتاح الفرع. هنا
    // نطبّق نفس فحص بند 1 بالظبط على هذا المسار كمان (الخصم مايكونش سالب أو أكبر من قيمة الأصناف،
    // الضريبة مايكونش سالبة، الإجمالي النهائي مايكونش سالب).
    if (type === "Sale" && op === "Create") {
      let saleCheckPayload = null;
      try { saleCheckPayload = JSON.parse(payload); } catch { saleCheckPayload = null; }
      if (saleCheckPayload && typeof saleCheckPayload === "object") {
        const saleEntity = saleCheckPayload.Sale ?? saleCheckPayload.sale;
        const saleItems = Array.isArray(saleCheckPayload.Items) ? saleCheckPayload.Items : (Array.isArray(saleCheckPayload.items) ? saleCheckPayload.items : []);
        if (saleEntity && typeof saleEntity === "object") {
          const computedSubtotal = saleItems.reduce((sum, i) => {
            const qty = Number(i.Quantity ?? i.quantity) || 0;
            const unitPrice = Number(i.UnitPrice ?? i.unitPrice ?? i.Price ?? i.price);
            const lineTotal = Number.isFinite(unitPrice) ? qty * unitPrice : (Number(i.Total ?? i.total) || 0);
            return sum + lineTotal;
          }, 0);
          const discount = Number(saleEntity.Discount ?? saleEntity.discount ?? 0) || 0;
          const tax = Number(saleEntity.Tax ?? saleEntity.tax ?? 0) || 0;
          const declaredTotal = Number(saleEntity.Total ?? saleEntity.total ?? saleCheckPayload.Total ?? 0) || 0;
          let saleRejectReason = null;
          if (discount < 0) saleRejectReason = "الخصم لا يمكن أن يكون سالبًا";
          else if (discount > computedSubtotal + 0.5) saleRejectReason = `الخصم (${discount}) أكبر من إجمالي الأصناف (${computedSubtotal})`;
          else if (tax < 0) saleRejectReason = "الضريبة لا يمكن أن تكون سالبة";
          else if (roundMoney(declaredTotal) < 0) saleRejectReason = "إجمالي الفاتورة لا يمكن أن يكون سالبًا";
          else if (computedSubtotal > 0) {
            // تقرير عاشر (بند 3): الفحص فوق كان بيرفض الإجمالي السالب بس - فاتورة بأصناف قيمتها
            // 100 وإجمالي مُفبرَك (مليار مثلًا) كانت تتقبل من غير أي مطابقة حسابية، لأن الفحص هنا ما
            // كانش بيتأكد إن الإجمالي المُعلَن فعلًا = الأصناف - الخصم + الضريبة (نفس الفحص اللي
            // مطبَّق أصلًا في handleMobileOperations للموبايل). أي جهاز بمفتاح الفرع كان يقدر يضخّم
            // أي شفت بأي مبلغ عن طريق تعديل ملف المزامنة أو تلاعب بتطبيق الويندوز نفسه. (الفحص مقصور
            // على فواتير فعلًا ليها سعر مُستنتَج من أصنافها (UnitPrice/Total) - فاتورة/حدث اختبار
            // بأصناف بكمية بس بلا أي معلومة سعر إطلاقًا مالهاش "مجموع أصناف" حقيقي يُقاس عليه
            // الإجمالي، فنسيبها زي سلوكها الأصلي بدل رفض زائف.)
            const expectedTotal = roundMoney(computedSubtotal - discount + tax);
            if (Math.abs(expectedTotal - roundMoney(declaredTotal)) > 0.5) {
              saleRejectReason = `إجمالي الفاتورة (${declaredTotal}) لا يطابق مجموع الأصناف بعد الخصم والضريبة (المتوقع ${expectedTotal})`;
            }
          }
          if (saleRejectReason) {
            rejected.push({ eventId, reason: saleRejectReason });
            await log(env, upperBranch, "push", type, 1, "blocked", `رفض بيع (مزامنة ويندوز) بخصم/ضريبة/إجمالي غير منطقي: ${saleRejectReason}`, auth.companyCode);
            continue;
          }
          // تقرير رابع عشر (بند 11 - قرار سياسة تجارية صريح من صاحب المشروع): الفحوص فوق بتتأكد إن
          // (الأصناف - الخصم + الضريبة = الإجمالي) رياضيًا، لكن مفيش ولا فحص يقارن سعر وحدة البيع
          // الفعلي (UnitPrice) بالسعر المعتمد من الكتالوج (SalePrice المحفوظ بحدث Product) - فأي
          // كاشير (موبايل أو ويندوز) يقدر يبيع صنف معتمد بسعر أقل بكتير (حتى صفر تقريبًا) من غير أي
          // رفض، طالما الحساب الداخلي للفاتورة متسق. اتعرض الأمر صراحة على صاحب المشروع (مع بند 12
          // المماثل بتسامح سعر المرتجع) وجاء القرار: "سيبها من غير تغيير دلوقتي" - يعني مفيش سقف
          // خصم/موافقة مطلوب حاليًا، والبيع بأي سعر يبقى مسموحًا عمدًا وليس سهوًا. لو القرار ده
          // يتغيّر مستقبلًا، الفحص المطلوب إضافته هنا: جلب آخر SalePrice معتمد للباركود من أحدث حدث
          // Product واستخدامه كحد أدنى (بهامش خصم مسموح) لمقارنة lineUnitPrice لكل صنف.
        }
      }
    }

    // تقرير عاشر (بندان 1 و6): مسار مزامنة الويندوز هنا ما كانش بيتحقق من صحة حدث المرتجع إطلاقًا -
    // مرتجع بكمية أكبر من المباع، مرتجع لفاتورة غير موجودة أصلًا، مرتجع مكرر كامل لنفس الفاتورة
    // أكتر من مرة، وإجمالي مرتجع مُفبرَك (سالب أو مبالغ فيه) - كل ده كان يُقبل بصمت ويزيد المخزون
    // مجانًا (أي جهاز بمفتاح الفرع). نطبّق هنا نفس منطق handleMobileReturn (الفاتورة الأصلية لازم
    // تكون حدث Sale حقيقي بنفس الشركة والفرع، والكمية المرتجعة لكل صنف ميتجاوزش "المباع - المرتجع
    // سابقًا" بالجمع بين أحداث Return سابقة وجدول mobile_return_balances سوا، عشان مساري الويندوز
    // والموبايل يتحاسبوا على نفس الأساس ومايفوتش حدّ التاني)، زائد فحص تطابق الإجمالي (نفس فحص
    // Sale فوق بالظبط لكن للمرتجع).
    // تقرير خامس عشر (بند 2): هولدر للحجز الذرّي (reserveReturnQuantities) - لو الحدث اتفحص صحيح
    // وتحجز له الكمية بنجاح، لكن اترفض بعدين (تاريخ قديم، كمية خارجة عن المعقول، أو خسر سباق
    // invoice_dedup_key/event_id عند الإدراج النهائي)، لازم نعوّض (نرجّع) الحجز في كل نقطة رفض
    // ممكنة بعد نجاحه - وإلا فضل الحجز "مُطبَّق" لحدث اترفض فعليًا، فيمنع مرتجع حقيقي تاني بالخطأ.
    let returnReservation = null;
    if (type === "Return" && op === "Create") {
      let returnCheckPayload = null;
      try { returnCheckPayload = JSON.parse(payload); } catch { returnCheckPayload = null; }
      if (returnCheckPayload && typeof returnCheckPayload === "object") {
        // تقرير الفحص العميق (اثنا عشر، ملاحظة 3): مطابقة رقم الفاتورة هنا كانت حساسة لحالة
        // الأحرف تمامًا (invNo !== originalInvoiceNo بالحرف) - مرتجع لـ"inv-123" بدل "INV-123"
        // (نفس الفاتورة فعليًا، اختلاف بسيط في الكتابة) كان يُرفض بـ"فاتورة غير موجودة" رغم إنها
        // مسجَّلة فعلًا. طبّعنا المقارنة والبحث (هنا وفي استعلامات SQL تحت) لتكون غير حساسة لحالة
        // الأحرف، بدون تغيير الشكل المخزَّن فعليًا في الأحداث نفسها.
        const originalInvoiceNo = String(returnCheckPayload.OriginalInvoiceNo ?? returnCheckPayload.originalInvoiceNo ?? "").trim().toUpperCase();
        const returnItems = Array.isArray(returnCheckPayload.Items) ? returnCheckPayload.Items : (Array.isArray(returnCheckPayload.items) ? returnCheckPayload.items : []);
        if (!originalInvoiceNo || returnItems.length === 0) {
          rejected.push({ eventId, reason: "رقم الفاتورة الأصلية وأصناف المرتجع مطلوبة" });
          await log(env, upperBranch, "push", type, 1, "blocked", "رفض مرتجع ويندوز بلا رقم فاتورة أصلية أو أصناف", auth.companyCode);
          continue;
        }
        let saleRow = null, saleItems = [], sold = new Map();
        // تقرير الفحص العميق (اثنا عشر، الخطأ 3): فحص مطابقة إجمالي المرتجع كان بيقارن "الإجمالي"
        // مع "مجموع أسعار أصناف المرتجع" - بس الأسعار نفسها (UnitPrice/Total) المذكورة في المرتجع
        // بيتيقة فيها الخادم زي ما العميل كتبها، من غير أي ربط بسعر نفس الصنف في فاتورة البيع
        // الأصلية. فكاشير يقدر يعمل مرتجع "شكليًا متوافق" (الإجمالي بيطابق الأصناف) لكن بسعر وحدة
        // أعلى بكتير من اللي اتباع بيه فعليًا، وياخد الفرق نقدًا من الدرج. نبني هنا خريطة سعر الوحدة
        // الحقيقي لكل باركود من فاتورة البيع الأصلية نفسها، ونستخدمها بعدين كسقف أعلى لسعر أي سطر
        // مرتجع لنفس الباركود.
        const soldUnitPrice = new Map();
        let saleCursor = Number.MAX_SAFE_INTEGER;
        const SALE_SEARCH_MAX_PAGES = 500;
        for (let page = 0; page < SALE_SEARCH_MAX_PAGES && !saleRow; page++) {
          const sales = await env.DB.prepare("SELECT id,event_id,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Sale' AND operation='Create' AND held=0 AND id<? ORDER BY id DESC LIMIT 1000").bind(auth.companyCode, upperBranch, saleCursor).all();
          const rows = sales.results || [];
          if (!rows.length) break;
          for (const row of rows) {
            saleCursor = Number(row.id);
            const p = eventPayload(row.payload), saleEntityRow = p.Sale || p.sale || p;
            const invNo = String(saleEntityRow.InvoiceNo ?? saleEntityRow.invoiceNo ?? saleEntityRow.InvoiceNumber ?? saleEntityRow.invoiceNumber ?? p.InvoiceNo ?? p.invoiceNo ?? row.event_id ?? "").trim();
            if (invNo.toUpperCase() !== originalInvoiceNo) continue;
            saleRow = row;
            saleItems = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
            for (const item of saleItems) {
              const ibc = String(item.Barcode ?? item.barcode ?? "").trim();
              const iq = Number(item.Quantity ?? item.quantity ?? 0);
              if (ibc && Number.isFinite(iq) && iq > 0) {
                sold.set(ibc, roundReturnQty((sold.get(ibc) || 0) + iq));
                {
                  // ملاحظة 2 (تقرير ثلاثة عشر): كان بيتسجّل سعر وحدة واحد بس لكل باركود (أول سطر
                  // يظهر بيه في الفاتورة)، حتى لو نفس الصنف اتباع بأكتر من سعر مختلف في أكتر من
                  // سطر بنفس الفاتورة (خصم جزئي، تغيير سعر منتصف البيع، إلخ). فلو السطر الأول
                  // المسجَّل مصادفة كان بأقل سعر، مرتجع شرعي 100% لنفس الصنف بالسعر الأعلى الحقيقي
                  // كان يُرفض خطأ باعتباره "سعر مفبرك". نحتفظ بأعلى سعر وحدة حقيقي شُوهد لنفس
                  // الباركود عبر كل أسطر الفاتورة (مش أول سطر بالصدفة) - ده السقف الصحيح الوحيد
                  // اللي يمنع التلاعب (سعر أعلى من أي سعر بيع حقيقي) من غير ما يرفض مرتجعات شرعية
                  // لسطر بيع حقيقي بسعر أعلى.
                  const iu = Number(item.UnitPrice ?? item.unitPrice ?? item.Price ?? item.price);
                  const iTotal = Number(item.Total ?? item.total);
                  const perUnit = Number.isFinite(iu) ? iu : (Number.isFinite(iTotal) ? iTotal / iq : null);
                  if (perUnit !== null && Number.isFinite(perUnit) && perUnit >= 0) {
                    soldUnitPrice.set(ibc, Math.max(soldUnitPrice.get(ibc) ?? -Infinity, perUnit));
                  }
                }
              }
            }
            break;
          }
          if (rows.length < 1000) break;
        }
        if (!saleRow || !sold.size) {
          rejected.push({ eventId, reason: `فاتورة البيع الأصلية "${originalInvoiceNo}" غير موجودة - لا يمكن تسجيل مرتجع لفاتورة غير مسجَّلة` });
          await log(env, upperBranch, "push", type, 1, "blocked", `رفض مرتجع ويندوز لفاتورة غير موجودة (${originalInvoiceNo})`, auth.companyCode);
          continue;
        }
        // تقرير الفحص العميق (حادي عشر، بند 2): LIMIT 10000 ثابت كان ممكن يسيب مرتجعات سابقة حقيقية
        // لنفس الفاتورة خارج الحساب لو تجاوز عددها الحد (نظريًا فقط، مش مُثبَت في الاستخدام العادي)،
        // فيبقى حساب "المتبقي" غير دقيق. استبدلناه بصفحات مُجمَّعة بالكامل (بدل قطع صامت) مع سقف
        // أمان مسجَّل لو اتخطّى.
        const returned = new Map();
        {
          let retCursor = Number.MAX_SAFE_INTEGER;
          const RETURN_SEARCH_MAX_PAGES = 50;
          for (let page = 0; page < RETURN_SEARCH_MAX_PAGES; page++) {
            const retRows = await env.DB.prepare(
              "SELECT id,payload FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Return' AND held=0 AND json_valid(payload) AND UPPER(COALESCE(json_extract(payload,'$.OriginalInvoiceNo'),json_extract(payload,'$.originalInvoiceNo')))=UPPER(?) AND id<? ORDER BY id DESC LIMIT 2000"
            ).bind(auth.companyCode, upperBranch, originalInvoiceNo, retCursor).all();
            const rrows = retRows.results || [];
            if (!rrows.length) break;
            for (const row of rrows) {
              retCursor = Number(row.id);
              const p = eventPayload(row.payload);
              const rItems = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
              for (const item of rItems) {
                const ibc = String(item.Barcode ?? item.barcode ?? "").trim();
                const iq = Math.abs(Number(item.Quantity ?? item.quantity ?? 0));
                if (ibc && Number.isFinite(iq) && iq > 0) returned.set(ibc, roundReturnQty((returned.get(ibc) || 0) + iq));
              }
            }
            if (rrows.length < 2000) break;
            if (page === RETURN_SEARCH_MAX_PAGES - 1) {
              await log(env, upperBranch, "push", type, 1, "partial", `استنفد البحث عن مرتجعات سابقة لفاتورة ${originalInvoiceNo} الحد الأقصى (${RETURN_SEARCH_MAX_PAGES} صفحة) - راجع يدويًا`, auth.companyCode);
            }
          }
        }
        const balRows = await env.DB.prepare("SELECT barcode,returned_quantity FROM mobile_return_balances WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND UPPER(invoice_no)=UPPER(?)").bind(auth.companyCode, upperBranch, originalInvoiceNo).all();
        const balReturned = new Map();
        for (const br of (balRows.results || [])) {
          const bc2 = String(br.barcode || "").trim();
          const rq = Number(br.returned_quantity || 0);
          if (bc2 && Number.isFinite(rq) && rq > 0) balReturned.set(bc2, roundReturnQty(Math.max(balReturned.get(bc2) || 0, rq)));
        }
        let returnRejectReason = null;
        // تقرير الفحص العميق (حادي عشر، بند 1): لو نفس الباركود اتكرر على أكتر من سطر داخل نفس
        // حدث المرتجع، كل سطر كان بيتفحص لوحده مقابل "المتبقي" - فسطرين بـ2 لكل واحد على فاتورة
        // باعت 2 بس كانوا بيعدّوا الفحص الاثنين (كل سطر فرادى لا يتجاوز المتبقي=2)، رغم إن إجمالي
        // المرتجع 4 بيتعدى الكمية المباعة فعليًا. لازم نجمع الكمية المطلوبة لكل باركود عبر كل
        // أسطر الحدث الحالي الأول، وبعدين نقارن الإجمالي المجمّع بالمتبقي، مش كل سطر لوحده.
        const requestedByBarcode = new Map();
        for (const item of returnItems) {
          const barcode = String(item.Barcode ?? item.barcode ?? "").trim();
          const qty = Math.abs(Number(item.Quantity ?? item.quantity ?? 0));
          if (!barcode || !Number.isFinite(qty) || qty <= 0) { returnRejectReason = `باركود أو كمية المرتجع غير صالحة (${barcode || "?"})`; break; }
          // تقرير الفحص العميق (اثنا عشر، الخطأ 3): سعر وحدة سطر المرتجع ميفترضش يتعدى سعر وحدة نفس
          // الصنف في فاتورة البيع الأصلية (بتفاوت بسيط للتقريب) - لو الفاتورة الأصلية أصلًا ملهاش
          // سعر معروف لنفس الصنف (مجرد كمية) نتجاهل الفحص ده بالتحديد (زي باقي الفحوصات المشابهة).
          const lineUnitPriceRaw = item.UnitPrice ?? item.unitPrice ?? item.Price ?? item.price;
          const lineTotalRaw = item.Total ?? item.total;
          const lineUnitPrice = Number.isFinite(Number(lineUnitPriceRaw)) ? Number(lineUnitPriceRaw)
            : (Number.isFinite(Number(lineTotalRaw)) ? Math.abs(Number(lineTotalRaw)) / qty : null);
          const originalUnitPrice = soldUnitPrice.get(barcode);
          if (lineUnitPrice !== null && Number.isFinite(lineUnitPrice) && originalUnitPrice !== undefined && Number.isFinite(originalUnitPrice)) {
            // ملاحظة 2 (تقرير ثلاثة عشر): السقف هنا بقى أعلى سعر وحدة حقيقي شُوهد للباركود ده عبر كل
            // أسطر الفاتورة الأصلية (مش أول سطر بالصدفة - راجع تعليق بناء soldUnitPrice فوق). لسه
            // فاضل جزء من نفس الملاحظة متعمَّد عدم تنفيذه: "نسبة 2% ممكن تكون متساهلة زيادة للأصناف
            // غالية القيمة" - قرار سياسة تجارية (كام وحدة عملة أقصى فرق مقبول؟) مش حقيقة تقنية، ومحل
            // ذهب أصناله عالية القيمة أصلًا جزء من طبيعة النشاط نفسه. سايبينها زي ما هي لحد ما صاحب
            // المشروع يحدد رقم سقف مطلق واضح بدل تخمينه.
            // إعادة تأكيد صريحة (تقرير رابع عشر، بند 12): اتعرض السؤال ده صراحة على صاحب المشروع
            // (مع بند 11 المماثل - سعر البيع الأصلي بلا سقف معتمد) وجاء القرار: "سيبها من غير تغيير
            // دلوقتي" - يعني نسبة الـ2% الحالية تبقى كما هي عمدًا، مش سهوًا أو نسيانًا.
            const priceTolerance = Math.max(0.5, originalUnitPrice * 0.02);
            if (lineUnitPrice > originalUnitPrice + priceTolerance) {
              returnRejectReason = `سعر وحدة المرتجع (${lineUnitPrice}) للصنف (${barcode}) أعلى من سعر بيعه الفعلي في الفاتورة الأصلية (${originalUnitPrice})`;
              break;
            }
          }
          requestedByBarcode.set(barcode, roundReturnQty((requestedByBarcode.get(barcode) || 0) + qty));
        }
        if (!returnRejectReason) for (const [barcode, qty] of requestedByBarcode) {
          const soldQty = sold.get(barcode) || 0;
          const alreadyQty = roundReturnQty(Math.max(returned.get(barcode) || 0, balReturned.get(barcode) || 0));
          const remaining = roundReturnQty(Math.max(0, soldQty - alreadyQty));
          if (soldQty <= 0 || qty > remaining + 1e-6) { returnRejectReason = `كمية المرتجع (${qty}) أكبر من الكمية المتبقية (${remaining}) للصنف (${barcode})`; break; }
        }
        if (returnRejectReason) {
          rejected.push({ eventId, reason: returnRejectReason });
          await log(env, upperBranch, "push", type, 1, "blocked", `رفض مرتجع ويندوز غير صالح للفاتورة ${originalInvoiceNo}: ${returnRejectReason}`, auth.companyCode);
          continue;
        }
        const returnSaleEntity = returnCheckPayload.Sale ?? returnCheckPayload.sale;
        if (returnSaleEntity && typeof returnSaleEntity === "object") {
          const computedSubtotal = returnItems.reduce((sum, i) => {
            const qty = Math.abs(Number(i.Quantity ?? i.quantity)) || 0;
            const unitPrice = Number(i.UnitPrice ?? i.unitPrice ?? i.Price ?? i.price);
            const lineTotal = Number.isFinite(unitPrice) ? qty * unitPrice : Math.abs(Number(i.Total ?? i.total) || 0);
            return sum + lineTotal;
          }, 0);
          // لازم نفرّق بين "الإجمالي اتبعت صراحةً" و"الحقل أصلًا مش موجود" (null/undefined) - حدث
          // مرتجع قديم/بلا حقل Total إطلاقًا (مجرد سجل أساسي) ميتفحصش بنفس منطق فاتورة فعلًا
          // بتعلن إجمالي مُفبرَك، وإلا كنا رفضنا مرتجعات سليمة بالكامل من غير أي داعٍ.
          const rawDeclaredTotal = returnSaleEntity.Total ?? returnSaleEntity.total ?? returnCheckPayload.Total;
          const declaredTotal = Number(rawDeclaredTotal ?? 0) || 0;
          const expectedTotal = roundMoney(computedSubtotal);
          let returnTotalRejectReason = null;
          if (rawDeclaredTotal !== undefined && rawDeclaredTotal !== null) {
            if (roundMoney(declaredTotal) < 0) returnTotalRejectReason = "إجمالي المرتجع لا يمكن أن يكون سالبًا";
            else if (computedSubtotal > 0 && Math.abs(expectedTotal - roundMoney(declaredTotal)) > 0.5) returnTotalRejectReason = `إجمالي المرتجع (${declaredTotal}) لا يطابق مجموع الأصناف (المتوقع ${expectedTotal})`;
          }
          if (returnTotalRejectReason) {
            rejected.push({ eventId, reason: returnTotalRejectReason });
            await log(env, upperBranch, "push", type, 1, "blocked", `رفض مرتجع ويندوز بإجمالي غير منطقي للفاتورة ${originalInvoiceNo}: ${returnTotalRejectReason}`, auth.companyCode);
            continue;
          }
        }
        // تقرير خامس عشر (بند 2 - سباق تزامن المرتجعات): الفحص فوق (returnRejectReason) بيقارن
        // بقراءة سابقة لـmobile_return_balances - ممكن تبقى قديمة لو مرتجع تاني لنفس الفاتورة
        // اتنفّذ بالتوازي. الحجز الذرّي هنا هو الضمان الحقيقي: بيتنفّذ *قبل* قبول الحدث، وبيتأكد
        // وقت الكتابة الفعلية (مش من القراءة القديمة) إن الإجمالي لسه جوه حد المباع. لو فشل، الحدث
        // يُرفض بالكامل (مش بس يتقصّ الرقم المخزَّن) - وده الفرق الجوهري عن السلوك القديم.
        const requestedLines = Array.from(requestedByBarcode, ([barcode, qty]) => ({ barcode, qty, soldQty: sold.get(barcode) || 0 }));
        const reservation = await reserveReturnQuantities(env, auth.companyCode, upperBranch, upperBranch, originalInvoiceNo, requestedLines);
        if (!reservation.ok) {
          rejected.push({ eventId, reason: `كمية المرتجع تجاوزت الكمية المتبقية فعليًا للصنف (${reservation.barcode}) - على الأرجح بسبب مرتجع متزامن آخر لنفس الفاتورة` });
          await log(env, upperBranch, "push", type, 1, "blocked", `رفض مرتجع ويندوز للفاتورة ${originalInvoiceNo}: خسر سباق الحجز الذرّي على الصنف (${reservation.barcode})`, auth.companyCode);
          continue;
        }
        returnReservation = reservation; // نجح الحجز - لازم يتعوَّض لو الحدث اترفض بعد كده لأي سبب تاني قبل الإدراج النهائي
      }
    }

    // مراجعة خارجية تاسعة (تجربة حية، بندين 3 و5): هذا الفحص كان (أ) مقصورًا على Sale/Return بس -
    // المصروف ومشتريات المحل ومدفوعات التجار كانت تهرب منه بالكامل بتاريخ قديم، و(ب) كان بيعتمد
    // كليًا على اسم الكاشير المذكور داخل الحدث - اسم فاضي، أو اسم شخص (مدير مثلًا) ملوش شفت مفتوح
    // أصلًا، كانا الاتنين بيخلّوا الفحص يتخطّى بالكامل (مفيش حتى رفض). دلوقتي: (أ) الفحص بيغطي
    // Expense/ShopPurchase/TraderPayment كمان بنفس المنطق، و(ب) لو مفيش اسم أو الاسم المذكور ملوش
    // شفت مفتوح، بنستخدم أقرب (أبكر) شفت مفتوح في الفرع ككل كخط دفاع احتياطي (getEarliestOpenShiftStartForBranch)
    // بدل ما نسيب الفحص يتخطّى بصمت.
    if ((type === "Sale" || type === "Return" || type === "Expense" || type === "ShopPurchase" || type === "TraderPayment") && op === "Create") {
      let dateCheckPayload = null;
      try { dateCheckPayload = JSON.parse(payload); } catch { dateCheckPayload = null; }
      if (dateCheckPayload && typeof dateCheckPayload === "object") {
        const createdAtRaw = extractEventTimestamp(type, dateCheckPayload, null);
        const actorName = extractEventActor({ device_id: device }, dateCheckPayload);
        if (createdAtRaw) {
          const createdMs = Date.parse(createdAtRaw);
          if (Number.isFinite(createdMs)) {
            let startedMs = null, startedAtRawForLog = null, baselineKind = null;
            if (actorName) {
              const pseudoAuth = { companyCode: auth.companyCode, username: actorName, displayName: actorName };
              const openShift = await getOpenShiftForUser(env, pseudoAuth, upperBranch);
              if (openShift) {
                startedMs = Date.parse(openShift.startedAt);
                startedAtRawForLog = openShift.startedAtRaw;
                baselineKind = `شفت ${actorName}`;
              }
            }
            if (startedMs === null || !Number.isFinite(startedMs)) {
              const branchBaseline = await getEarliestOpenShiftStartForBranch(env, auth.companyCode, upperBranch);
              if (branchBaseline) {
                startedMs = branchBaseline.startedAtMs;
                startedAtRawForLog = new Date(branchBaseline.startedAtMs).toISOString();
                baselineKind = "أقرب شفت مفتوح في الفرع (لا يوجد اسم كاشير صالح أو شفت مفتوح له)";
              }
            }
            // تقرير عاشر (بند 7): لو مفيش أي شفت مفتوح في الفرع إطلاقًا في هذه اللحظة (كل الشفتات
            // مقفولة)، الاتنين فوق يرجعوا null والفحص كان بيتجاهَل بصمت - ثغرة تسمح بإقفال كل
            // الشفتات، تسجيل حدث بتاريخ قديم، ثم فتح شفت جديد. آخر حدث شفت في الفرع (مفتوح أو
            // مقفول) هو خط الأساس الأخير.
            if (startedMs === null || !Number.isFinite(startedMs)) {
              const latestBoundary = await getLatestShiftBoundaryForBranch(env, auth.companyCode, upperBranch);
              if (latestBoundary) {
                startedMs = latestBoundary.boundaryMs;
                startedAtRawForLog = new Date(latestBoundary.boundaryMs).toISOString();
                baselineKind = "آخر حدث شفت معروف في الفرع (لا يوجد شفت مفتوح إطلاقًا حاليًا)";
              }
            }
            if (startedMs !== null && Number.isFinite(startedMs) && (startedMs - createdMs) > SHIFT_FUTURE_TOLERANCE_MS) {
              if (returnReservation) await returnReservation.undo(); // تقرير خامس عشر (بند 2): الحدث اترفض بعد نجاح الحجز - لازم يتعوّض
              rejected.push({ eventId, reason: "لا يمكن تسجيل عملية بتاريخ سابق على بدء الشفت الحالي - تحقق من ساعة الجهاز وتوقيته" });
              await log(env, upperBranch, "push", type, 1, "blocked", `رفض ${type} بتاريخ سابق على بدء ${baselineKind} (${createdAtRaw} قبل ${startedAtRawForLog})`, auth.companyCode);
              continue;
            }
          }
        }
      }
    }

    // الخطأ 11 (تقرير ثلاثة عشر، "مصاريف/مشتريات/تجار ملفّقة باسم أي حد"): جهاز بمفتاح الفرع الخام
    // بس (بلا تسجيل دخول مستخدم) يقدر يبعت مصروف/شراء محل/دفعة تاجر منسوبة لاسم أي كاشير حقيقي
    // بأي مبلغ، وتتحسب فعليًا في صافي شفته. اتفحصت إمكانية إضافة قيد صلاحية هنا (تحقق من أن الاسم
    // المرسَل مستخدم حقيقي موجود في owner_users، ومش كاشير إلا لو عنده شفت مفتوح دلوقتي - بنفس
    // الشرط اللي تطبيق الويندوز نفسه بيفرضه محليًا في ExpensePage/ShopPurchasePage/TraderPaymentPage
    // قبل ما يسمح بإنشاء أي منهم: Session.IsOwner أو عنده ShiftService.OpenShift مفتوح)، لكن اتضح
    // إن القيد ده هيكسر وظيفة شرعية موجودة فعلًا: 1) تطبيق الويندوز نفسه بيسمح لأي حساب مسجّل دخول
    // (بما فيه الكاشير) يسجّل مصروف عام/شراء محل/دفعة تاجر (Session.Can("ShopPurchase")=>IsLoggedIn،
    // بلا أي تمييز صلاحية) - فمنع الكاشير من النوع ده هيرفض مزامنة بيانات حقيقية دخلها كاشير شرعي
    // عادي، وده يُعتبر حذف لوظيفة قائمة (ممنوع حسب القيود الثابتة). 2) حقل UserName/EmployeeName
    // على هذا المسار تاريخيًا اختياري/وصفي بس (مش هوية موثّقة) - اختبارات قائمة وناجحة فعليًا بتبعت
    // هذه الأنواع الثلاثة بمفتاح الفرع الخام من غير أي UserName خالص، أو باسم غير مسجَّل في
    // owner_users أصلًا، وده سلوك مقصود ومدعوم من النظام من قبل كده. فتطبيق فحص وجود/صلاحية/شفت
    // مفتوح هنا هيرفض كمية كبيرة من الحركة الشرعية القائمة فعلًا. القيد الجذري الحقيقي إن قناة
    // الدفع الخام دي مبنية على مفتاح مشترك للفرع (مش هوية موثّقة لكل مستخدم/جهاز على حدة) - فمفيش
    // طريقة نتحقق بيها فعليًا إن الحدث جه من جلسة المستخدم المذكور بالاسم فعلًا، حتى لو الاسم حقيقي
    // وعنده شفت مفتوح دلوقتي. حل جذري حقيقي محتاج تحويل قناة مزامنة الويندوز لهوية موثّقة لكل جهاز/
    // مستخدم بدل مفتاح مشترك للفرع - وده تغيير معماري خارج نطاق إصلاح الأخطاء ده، ومتسق مع سابقة
    // "ثقة مفتاح الذهب/الماستر في أرقام إقفال الشفت" الموثّقة (ملاحظة 1، تقرير ثلاثة عشر). اللي
    // فعليًا اتطبق هنا (ويقفل جزء حقيقي من المسار) هو سقف المبلغ المنطقي تحت مباشرة.

    // مراجعة خارجية تاسعة (تجربة حية، بند 10): سقف منطقي أعلى لمبلغ المصروف/مشتريات المحل/مدفوعات
    // التجار - كان مفيش أي حد أقصى، فمصروف بمليار كان يُقبل ويبوّظ تقرير الشفت كله بمجرد غلطة كتابة.
    // (تقرير ثلاثة عشر، الخطأ 11): الحد كان بـ"أكبر من" (>) بس، فقيمة مطابقة تمامًا للحد الأقصى
    // (5,000,000 بالظبط - وهو الرقم اللي استُخدم فعليًا في مثال التقرير) كانت تعدّي من غير رفض.
    // اتشدد الحد لـ"أكبر من أو يساوي" (>=) عشان يقفل حالة الحد بالظبط دي كمان.
    if (op === "Create" && (type === "Expense" || type === "ShopPurchase" || type === "TraderPayment")) {
      let amtPayload = null;
      try { amtPayload = JSON.parse(payload); } catch { amtPayload = null; }
      if (amtPayload && typeof amtPayload === "object") {
        const expense = amtPayload.Expense ?? amtPayload.expense ?? amtPayload;
        const rawAmount = expense.Amount ?? expense.amount ?? amtPayload.Amount ?? amtPayload.amount ?? amtPayload.Total ?? amtPayload.total ?? amtPayload.Price ?? amtPayload.price;
        const amount = Number(rawAmount ?? 0);
        // تقرير عاشر (ملاحظتان صغيرتان 1 و2، دفاع إضافي على مسار الويندوز كمان): "1e309" كنص
        // بيتحوّل لـ Infinity واستثناء isFinite هنا كان بيسيبه يعدّي بلا رفض؛ true/false كقيمة
        // بيتحوّل لـ1/0. لازم القيمة الخام تكون رقم JS حقيقي ومحدود الأساس.
        if (rawAmount !== undefined && (typeof rawAmount !== "number" || !Number.isFinite(rawAmount))) {
          rejected.push({ eventId, reason: "المبلغ يجب أن يكون رقمًا صحيحًا" });
          await log(env, upperBranch, "push", type, 1, "blocked", `رفض ${type} بمبلغ غير رقمي أو غير منتهٍ (${JSON.stringify(rawAmount)})`, auth.companyCode);
          continue;
        }
        if (Number.isFinite(amount) && Math.abs(amount) >= MAX_REASONABLE_MONEY_AMOUNT) {
          rejected.push({ eventId, reason: `المبلغ (${amount}) أكبر من الحد المنطقي المسموح به` });
          await log(env, upperBranch, "push", type, 1, "blocked", `رفض ${type} بمبلغ غير منطقي (${amount})`, auth.companyCode);
          continue;
        }
      }
    }

    // مراجعة خارجية خامسة أكّدت (بالتجربة الفعلية) إن بدء شفت بتاريخ مستقبلي كان يُقبل بلا أي
    // رفض من الخادم. لو ساعة الجهاز (ويندوز أو موبايل) متقدمة، الشفت بيتسجل بتاريخ بدء وهمي في
    // المستقبل، وده بيبوّظ كل حساب لاحق مبني على نطاق وقت الشفت (مبيعات/مصاريف/مشتريات محل/
    // مدفوعات تجار خاصة بيه). نسمح بفارق بسيط (دقيقتين) لاختلاف ساعات الأجهزة الطبيعي بس.
    // ملاحظة: حدث Shift بييجي بـ Operation="Upsert" من مزامنة ويندوز المباشرة، لكن بـ
    // Operation="Start"/"Close" لما يوصل من handleMobileOperations (الموبايل/الويب) - فالفحص هنا
    // لازم يغطي الاتنين، والفحص الداخلي على shiftStatus!=="closed" كفيل باستبعاد حدث الإغلاق.
    let shiftTotalsOverridePayload = null;
    if (type === "Shift" && (op === "Upsert" || op === "Start" || op === "Close")) {
      let shiftCheckPayload = null;
      try { shiftCheckPayload = JSON.parse(payload); } catch { shiftCheckPayload = null; }
      if (shiftCheckPayload && typeof shiftCheckPayload === "object") {
        const shiftEntity = shiftCheckPayload.Shift ?? shiftCheckPayload.shift ?? shiftCheckPayload;
        const shiftStatus = String(shiftEntity?.Status ?? shiftEntity?.status ?? "").trim().toLowerCase();
        const startedAtRaw = String(shiftEntity?.StartedAt ?? shiftEntity?.startedAt ?? "");
        if (shiftStatus !== "closed" && startedAtRaw) {
          const startedMs = Date.parse(startedAtRaw);
          if (Number.isFinite(startedMs) && (startedMs - Date.now()) > SHIFT_FUTURE_TOLERANCE_MS) {
            rejected.push({ eventId, reason: "لا يمكن بدء شفت بتاريخ مستقبلي - تحقق من ساعة الجهاز وتوقيته" });
            await log(env, upperBranch, "push", type, 1, "blocked", `رفض بدء شفت بتاريخ مستقبلي (${startedAtRaw})`, auth.companyCode);
            continue;
          }
        }
        // تقرير الفحص العميق (ثلاثة عشر، الخطأ 1 - الأخطر): "إعادة حساب إقفال الشفت" تحت بتعتمد
        // على getOpenShiftForUser، اللي بيرجّع آخر حدث "فتح شفت" (Upsert/Start غير مُقفل) لنفس
        // المستخدم - مش أول واحد. أي حد واخد مفتاح الفرع يقدر يبعت حدث "فتح شفت" مزيّف فوق شفت
        // حقيقي شغّال فعلًا (بتاريخ بدء بعد بداية الشفت الحقيقي، قبل إقفاله) - الحدث المزيّف ده
        // بيبقى هو "المرساة" الجديدة، وأي بيع حقيقي حصل قبله (لكن بعد بداية الشفت الحقيقي) بيتشال
        // تمامًا من حساب الإقفال. تجربة حية في التقرير: كاشير باع 300، حد بعت فتح شفت مزيّف
        // بمفتاح الفرع، قفل الشفت من الموبايل → التقرير اتخزن بصفر بدل 300.
        // الحل: زي ما الموبايل بالفعل بيرفض فتح شفت جديد لمستخدم ليه شفت مفتوح أصلًا ("شفت مفتوح
        // بالفعل")، نطبّق نفس القاعدة هنا على مسار الويندوز: لو فيه شفت مفتوح بالفعل لنفس
        // المستخدم وبتاريخ بدء مختلف عن اللي جاي في الحدث الجديد (مش مجرد إعادة إرسال لنفس فتح
        // الشفت، بتسامح دقيقة للفروق الطبيعية)، الحدث الجديد يترفض بدل ما يتقبل ويبقى "مرساة"
        // بديلة. ده بيقفل الثغرة من جذرها (مفيش فرصة لوجود فتحين متتاليين بلا إقفال بينهم أصلًا).
        if (shiftStatus !== "closed" && auth.role === "branch") {
          const shiftUserNameForOpen = String(shiftCheckPayload?.UserName ?? shiftCheckPayload?.userName ?? shiftEntity?.UserName ?? shiftEntity?.userName ?? "").trim();
          if (shiftUserNameForOpen) {
            const pseudoAuthForOpen = { companyCode: auth.companyCode, username: shiftUserNameForOpen, displayName: shiftUserNameForOpen };
            const existingOpenShift = await getOpenShiftForUser(env, pseudoAuthForOpen, upperBranch);
            if (existingOpenShift) {
              const existingStartMs = Date.parse(existingOpenShift.startedAtRaw || existingOpenShift.startedAt);
              const newStartMs = Date.parse(startedAtRaw);
              const sameShift = Number.isFinite(existingStartMs) && Number.isFinite(newStartMs) && Math.abs(existingStartMs - newStartMs) < 60000;
              if (!sameShift) {
                rejected.push({ eventId, reason: "يوجد شفت مفتوح بالفعل لهذا المستخدم - يجب إقفاله أولًا قبل بدء شفت جديد" });
                await log(env, upperBranch, "push", type, 1, "blocked", `رفض فتح شفت جديد لمستخدم (${shiftUserNameForOpen}) له شفت مفتوح بالفعل بدأ في (${existingOpenShift.startedAtRaw || existingOpenShift.startedAt})`, auth.companyCode);
                continue;
              }
            }
          }
        }
        // تقرير الفحص العميق (اثنا عشر، الخطأ 4): إقفال الشفت من مسار الويندوز كان بيخزّن أرقام
        // النقدية/البطاقات/المصاريف زي ما العميل بعتها حرفيًا من غير أي إعادة حساب من الخادم - مسار
        // الموبايل بالفعل بيعيد الحساب بالكامل من الأحداث الحقيقية (calculateShiftTotalsForUser) قبل
        // القفل. أي جهاز واخد مفتاح الفرع كان يقدر يقفل أي شفت بأي أرقام مفبركة. دلوقتي نفس إعادة
        // الحساب تتطبق هنا: لو الحدث بيقفل شفت (status=closed)، نلاقي الشفت المفتوح الحقيقي لنفس
        // المستخدم ونعيد حساب كل الأرقام من الأحداث الفعلية، ونطغى على أي قيم بعتها العميل.
        // الإعادة الحسابية دي بتتطبق بس على مفتاح فرع عادي (auth.role==="branch") - نفس ناقل الهجوم
        // المذكور في التقرير حرفيًا ("أي حد واخد مفتاح الفرع"). مفتاح gold/الإدارة العام (owner-secret)
        // معاملته زي باقي الكود موضع ثقة أعلى أصلًا (مثلًا بيتخطى فحص اعتماد سعر المنتج)، وبرضه
        // بيُستخدم في اختبارات كتير كأداة حقن بيانات خام لاختبار شاشات تانية (مش محاكاة جهاز حقيقي)
        // فمفيش داعي نكسرها.
        if (shiftStatus === "closed" && auth.role === "branch") {
          const shiftUserName = String(shiftCheckPayload?.UserName ?? shiftCheckPayload?.userName ?? shiftEntity?.UserName ?? shiftEntity?.userName ?? "").trim();
          // تقرير الفحص العميق (ثلاثة عشر، الخطأين 2 و3): لو الإقفال بلا اسم مستخدم، أو فيه اسم
          // بس مفيش شفت مفتوح نلاقيه له (إقفال مزدوج: قفل حقيقي بعده قفل تاني بنفس الاسم)، الكود
          // القديم كان "يسيب" الحدث يعدّي زي ما هو (شيفتTotalsOverridePayload يفضل null، فـ
          // payloadToStore تحت بيرجع لـ"payload" الخام اللي بعته العميل) - يعني أرقام مفبركة
          // بالكامل (777,777 أو 555,555 في تجربة التقرير) كانت تتخزن وتتوزّع على كل أجهزة الفرع
          // وكأنها حقيقية. دلوقتي: مفيش تحقق = رفض الحدث بالكامل، مش قبوله بأرقام غير موثوقة.
          if (!shiftUserName) {
            rejected.push({ eventId, reason: "لا يمكن إقفال شفت بدون تحديد اسم المستخدم - تحقق من بيانات الجهاز" });
            await log(env, upperBranch, "push", type, 1, "blocked", "رفض إقفال شفت بلا اسم مستخدم (لا يمكن التحقق من الأرقام الحقيقية)", auth.companyCode);
            continue;
          }
          const pseudoAuth = { companyCode: auth.companyCode, username: shiftUserName, displayName: shiftUserName };
          const openShiftForClose = await getOpenShiftForUser(env, pseudoAuth, upperBranch);
          if (!openShiftForClose) {
            rejected.push({ eventId, reason: `لا يوجد شفت مفتوح للمستخدم (${shiftUserName}) ليُقفل - ربما تم إقفاله بالفعل` });
            await log(env, upperBranch, "push", type, 1, "blocked", `رفض إقفال شفت مزدوج/بلا شفت مفتوح للمستخدم (${shiftUserName}) (لا يمكن التحقق من الأرقام الحقيقية)`, auth.companyCode);
            continue;
          }
          const totals = await calculateShiftTotalsForUser(env, pseudoAuth, upperBranch, openShiftForClose.startedAtRaw || openShiftForClose.startedAt, openShiftForClose.id);
          shiftEntity.StartedAt = openShiftForClose.startedAtRaw || openShiftForClose.startedAt;
          if (Object.prototype.hasOwnProperty.call(shiftEntity, "startedAt")) shiftEntity.startedAt = shiftEntity.StartedAt;
          shiftEntity.CashSales = totals.cashSales;
          shiftEntity.CardSales = totals.cardSales;
          shiftEntity.TraderPayments = totals.traderPayments;
          shiftEntity.ShopPurchases = totals.shopPurchases;
          shiftEntity.GeneralExpenses = totals.otherExpenses;
          shiftEntity.OtherExpenses = totals.otherExpenses;
          shiftEntity.GeneralExpensesTotal = totals.generalExpenses;
          shiftEntity.TotalExpenses = totals.totalExpenses;
          shiftEntity.NetAfterExpenses = totals.cashSales + totals.cardSales - totals.totalExpenses;
          shiftTotalsOverridePayload = JSON.stringify(shiftCheckPayload);
        }
      }
    }

    // مخزون مركزي على الخادم (بند B - مراجعة سابعة): خصم/إضافة ذرّية على stock_ledger لأحداث
    // البيع/المرتجع/المشتريات/التحويل قبل قبول الحدث - لو صنف في فاتورة بيع أو جانب "من" في
    // تحويل مفيهوش رصيد كافٍ (لصنف ومخزن متتبَّعين فعلًا)، يُرفض الحدث بالكامل هنا ومايتسجلش في
    // events أصلًا، فمينفعش المخزون ينزل تحت الصفر بسبب عمليتين متزامنتين على نفس الصنف.
    let appliedLedgerMovements = null;
    // مراجعة خارجية تاسعة (تجربة حية، بند 8): الجرد (StockAdjustment) ما كانش متوصّل بالدفتر
    // المركزي إطلاقًا - لما مدير يصحّح كمية بالجرد، الدفتر كان فاضل على رقمه القديم، فحماية
    // البيع-فوق-الموجود كانت بتشتغل برقم غلط. دلوقتي StockAdjustment بيتوصّل بنفس طريقة بقية
    // الأنواع (راجع فرعه تحت).
    if (op === "Create" && (type === "Sale" || type === "Return" || type === "Purchase" || type === "Transfer" || type === "PurchaseEdit" || type === "StockDelta" || type === "StockAdjustment")) {
      let ledgerPayload = null;
      try { ledgerPayload = JSON.parse(payload); } catch { ledgerPayload = null; }
      if (ledgerPayload && typeof ledgerPayload === "object") {
        let movements = [];
        if (type === "Transfer") {
          const fromBranch = ledgerPayload.FromBranchCode ?? ledgerPayload.fromBranchCode ?? upperBranch;
          const toBranch = ledgerPayload.ToBranchCode ?? ledgerPayload.toBranchCode ?? upperBranch;
          const barcode = ledgerPayload.Barcode ?? ledgerPayload.barcode;
          const qty = Number(ledgerPayload.Quantity ?? ledgerPayload.quantity);
          // تقرير الفحص العميق (اثنا عشر، الخطأ 2): اسم مخزن فاضٍ "" صريح (مش مفتاح غايب) كان بيخلي
          // الحدث يتقبل ويتوزع على الأجهزة لكن بدون أي تسجيل حقيقي في دفتر المخزون - الحركة كانت
          // بتتسجل على "مخزن" اسمه حرفيًا "" (صف شبح محدش هيشوفه في أي شاشة). نطبّع "" لنفس معاملة
          // المفتاح الغايب (fallback للمخزن الفعلي لكل فرع على حدة) قبل أي مقارنة أو تطبيق.
          const fromWh = barcode ? (normalizeWarehouseName(ledgerPayload.FromWarehouseName ?? ledgerPayload.fromWarehouseName) ?? await resolveFallbackWarehouseName(env, auth.companyCode, ledgerPayload.FromBranchCode ?? ledgerPayload.fromBranchCode ?? upperBranch)) : (ledgerPayload.FromWarehouseName ?? ledgerPayload.fromWarehouseName);
          const toWh = barcode ? (normalizeWarehouseName(ledgerPayload.ToWarehouseName ?? ledgerPayload.toWarehouseName) ?? await resolveFallbackWarehouseName(env, auth.companyCode, ledgerPayload.ToBranchCode ?? ledgerPayload.toBranchCode ?? upperBranch)) : (ledgerPayload.ToWarehouseName ?? ledgerPayload.toWarehouseName);
          // مراجعة عاشرة (بند 5): تحويل بكمية سالبة/صفر، أو من مكان لنفسه (نفس الفرع والمخزن)،
          // كان الدفتر بيتجاهله بصمت (movements تفضل فاضية) لكن الحدث نفسه كان يُقبل ويتوزّع على
          // كل الأجهزة - وجهاز العميل بيطبّق الكمية الخام زي ما هي من غير أي تحقق، فتنعكس الحركة
          // عنده (الفرع المستلم ينقص، الفرع المرسل يزيد). لازم نرفض الحدث بالكامل هنا من الأساس.
          // ملحوظة: شكل الحمولة القديم (Items[] بلا Barcode/Quantity على المستوى الأعلى) ما كانش
          // بيتوصّل بالدفتر المركزي أصلًا من زمان (لا تحقق ولا تطبيق) - نسيبه زي ما هو هنا برضه
          // (barcode فاضي = نتجاهل التحقق الجديد) عشان منكسرش التحويلات القديمة اللي شكلها مختلف؛
          // التحقق الجديد (بند 5) يخص بالتحديد شكل الحمولة اللي فعليًا بتوصل بالدفتر (Barcode/Quantity
          // على المستوى الأعلى) وهو نفس الشكل اللي التقرير العاشر جرّب عليه الثغرة.
          if (barcode) {
            const sameLocation = String(fromBranch).trim().toUpperCase() === String(toBranch).trim().toUpperCase() &&
              String(fromWh ?? "").trim().toUpperCase() === String(toWh ?? "").trim().toUpperCase();
            if (!Number.isFinite(qty) || qty <= 0 || sameLocation) {
              const reason = sameLocation
                ? "لا يمكن تسجيل تحويل من نفس المكان (الفرع والمخزن) إلى نفسه"
                : "كمية التحويل يجب أن تكون أكبر من صفر";
              rejected.push({ eventId, reason });
              await log(env, upperBranch, "push", type, 1, "blocked", `رفض تحويل غير صالح (كمية=${qty}, من=${fromBranch}/${fromWh}, إلى=${toBranch}/${toWh})`, auth.companyCode);
              continue;
            }
            movements = [
              { branchCode: fromBranch, warehouseName: fromWh, barcode, delta: -qty },
              { branchCode: toBranch, warehouseName: toWh, barcode, delta: qty }
            ];
          }
        } else if (type === "PurchaseEdit") {
          // مراجعة خارجية تاسعة (تجربة حية، بند 4 - حقن مخزون مجاني، الطريق الأول): تعديل فاتورة
          // مشتريات برقم فاتورة مش موجود أصلًا كان يُقبل ويزيد الدفتر مباشرة من غير أي تحقق - أي
          // جهاز بمفتاح الفرع يقدر يخترع مخزون بلا حدود. لازم نتأكد إن الفاتورة الأصلية (حدث
          // Purchase/Create حقيقي بنفس الرقم في نفس الفرع) موجودة فعلًا قبل قبول أي تعديل عليها.
          const peInvoiceEntity = ledgerPayload.Purchase ?? ledgerPayload.purchase ?? ledgerPayload;
          const peInvoiceNo = String(peInvoiceEntity?.InvoiceNo ?? peInvoiceEntity?.invoiceNo ?? peInvoiceEntity?.InvoiceNumber ?? peInvoiceEntity?.invoiceNumber ?? "").trim();
          if (!peInvoiceNo) {
            rejected.push({ eventId, reason: "رقم فاتورة المشتريات الأصلية مطلوب لتعديلها" });
            await log(env, upperBranch, "push", type, 1, "blocked", "رفض PurchaseEdit بلا رقم فاتورة أصلية", auth.companyCode);
            continue;
          }
          const originalPurchase = await env.DB.prepare(
            "SELECT id FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Purchase' AND operation='Create' AND held=0 AND json_valid(payload) AND UPPER(TRIM(COALESCE(json_extract(payload,'$.Purchase.InvoiceNo'),json_extract(payload,'$.purchase.invoiceNo'),json_extract(payload,'$.Purchase.InvoiceNumber'),json_extract(payload,'$.purchase.invoiceNumber'),json_extract(payload,'$.InvoiceNo'),json_extract(payload,'$.invoiceNo'))))=UPPER(TRIM(?)) LIMIT 1"
          ).bind(auth.companyCode, upperBranch, peInvoiceNo).first();
          if (!originalPurchase) {
            rejected.push({ eventId, reason: `فاتورة المشتريات الأصلية "${peInvoiceNo}" غير موجودة - لا يمكن تعديل فاتورة غير مسجَّلة` });
            await log(env, upperBranch, "push", type, 1, "blocked", `رفض PurchaseEdit لفاتورة غير موجودة (${peInvoiceNo})`, auth.companyCode);
            continue;
          }
          // الحمولة (PurchasesHistory.cs) بقت تحمل WarehouseName + Adjustments:[{Barcode,Delta}]
          // (فرق الكمية بعلامته - موجب = زيادة بالفاتورة = زيادة مخزون، سالب = تنقيص). لو
          // WarehouseName ناقص (موبايل/ويب، أو إصدار ويندوز أقدم)، نستنتج مخزنًا افتراضيًا بدل
          // التجاهل الكامل (مراجعة تاسعة - بند 2).
          const warehouseName = normalizeWarehouseName(ledgerPayload.WarehouseName ?? ledgerPayload.warehouseName) ?? await resolveFallbackWarehouseName(env, auth.companyCode, upperBranch);
          const adjustments = Array.isArray(ledgerPayload.Adjustments) ? ledgerPayload.Adjustments : (Array.isArray(ledgerPayload.adjustments) ? ledgerPayload.adjustments : []);
          if (warehouseName) {
            movements = adjustments
              .map(a => ({ branchCode: upperBranch, warehouseName, barcode: a.Barcode ?? a.barcode, delta: Number(a.Delta ?? a.delta) }))
              .filter(m => m.barcode && Number.isFinite(m.delta) && m.delta !== 0);
          }
        } else if (type === "StockDelta") {
          // حدث قديم/احتياطي (راجع التعليق في AuthAndSyncServices.cs) - حمولة مسطّحة
          // {Barcode, Quantity, WarehouseName} بلا تغليف. Quantity هنا فرق مباشر بعلامته (مش
          // "كمية بيع" محتاجة قلب إشارة)، فمطابقة تمامًا لنفس دلالة التطبيق المحلي. (تقييد الصلاحية
          // لهذا النوع - بند 4، مراجعة تاسعة - مفروض فوق في فحص mallWriteOps/isOwnerOrAdminActor.)
          const warehouseName = normalizeWarehouseName(ledgerPayload.WarehouseName ?? ledgerPayload.warehouseName) ?? await resolveFallbackWarehouseName(env, auth.companyCode, upperBranch);
          const barcode = ledgerPayload.Barcode ?? ledgerPayload.barcode;
          const qty = Number(ledgerPayload.Quantity ?? ledgerPayload.quantity);
          if (warehouseName && barcode && Number.isFinite(qty) && qty !== 0) {
            movements = [{ branchCode: upperBranch, warehouseName, barcode, delta: qty }];
          }
        } else if (type === "StockAdjustment") {
          // الجرد (تسوية المخزون - بند 8، مراجعة تاسعة): حمولة مسطّحة {Barcode, delta} بلا اسم
          // مخزن إطلاقًا (الواجهة الحالية ما بتبعتوش) - نفس مبدأ resolveFallbackWarehouseName.
          const warehouseName = normalizeWarehouseName(ledgerPayload.WarehouseName ?? ledgerPayload.warehouseName) ?? await resolveFallbackWarehouseName(env, auth.companyCode, upperBranch);
          const barcode = ledgerPayload.Barcode ?? ledgerPayload.barcode;
          const qty = Number(ledgerPayload.delta ?? ledgerPayload.Delta);
          if (warehouseName && barcode && Number.isFinite(qty) && qty !== 0) {
            movements = [{ branchCode: upperBranch, warehouseName, barcode, delta: qty }];
          }
        } else {
          const items = Array.isArray(ledgerPayload.Items) ? ledgerPayload.Items : (Array.isArray(ledgerPayload.items) ? ledgerPayload.items : []);
          // مراجعة خارجية تاسعة (تجربة حية، أخطر بند بعد الخصم السالب - بند 2): واجهة الموبايل/الويب
          // لا ترسل WarehouseName إطلاقًا، فكل مبيعاتها كانت تتجاهل هنا بالكامل (لا رفض عند نقص
          // الرصيد، ولا تسجيل في الدفتر) - راجع resolveFallbackWarehouseName أعلاه لتفاصيل الاستنتاج.
          const warehouseName = normalizeWarehouseName(ledgerPayload.WarehouseName ?? ledgerPayload.warehouseName) ?? await resolveFallbackWarehouseName(env, auth.companyCode, upperBranch);
          const sign = type === "Sale" ? -1 : 1; // بيع = خصم، مرتجع/مشتريات = إضافة
          // مراجعة عاشرة (بند 4): كمية سالبة في صنف بفاتورة مشتريات (أو بيع/مرتجع) كانت بتتقبل من
          // غير أي تحقق، فتنعكس إشارة الحركة (مثلًا مشتريات بكمية سالبة = سحب من المخزون مجانًا
          // متنكّر في صورة استلام بضاعة عادي). أي صنف بكمية غير موجبة أو غير رقمية يرفض الحدث كله.
          // تقرير رابع عشر (بند 3): نفس الفحص ما كانش فيه سقف أعلى (MAX_REASONABLE_QUANTITY) - مسار
          // push الحي (هنا) كان الوحيد اللي بيسمح بكمية مهما كانت ضخمة (اتجرّب حيًا: 2,000,000,000
          // وحدة اتقبلت فورًا بمفتاح الفرع)، رغم إن نفس السقف مطبَّق أصلًا على الموبايل والاستعادة.
          // بنضيف نفس السقف هنا كمان عشان يتطابق المسار الثلاثة.
          const invalidQtyItem = items.find(it => {
            const q = Number(it.Quantity ?? it.quantity);
            return !(it.Barcode ?? it.barcode) || !Number.isFinite(q) || q <= 0 || q > MAX_REASONABLE_QUANTITY;
          });
          if (items.length > 0 && invalidQtyItem) {
            if (returnReservation) await returnReservation.undo(); // تقرير خامس عشر (بند 2): تعويض احتياطي - نادر الحدوث لمرتجع اجتاز فحص المتبقي بالفعل
            const qRaw = Number(invalidQtyItem.Quantity ?? invalidQtyItem.quantity);
            const reason = Number.isFinite(qRaw) && qRaw > MAX_REASONABLE_QUANTITY
              ? `كمية غير منطقية للصنف (${invalidQtyItem.Barcode ?? invalidQtyItem.barcode ?? "?"}) - تتجاوز الحد الأقصى المعقول (${MAX_REASONABLE_QUANTITY})`
              : `كمية غير صالحة للصنف (${invalidQtyItem.Barcode ?? invalidQtyItem.barcode ?? "?"}) - يجب أن تكون الكمية أكبر من صفر`;
            rejected.push({ eventId, reason });
            await log(env, upperBranch, "push", type, 1, "blocked", `رفض ${type} لوجود كمية غير موجبة أو فلكية في أحد الأصناف`, auth.companyCode);
            continue;
          }
          movements = items.map(it => ({
            branchCode: upperBranch, warehouseName,
            barcode: it.Barcode ?? it.barcode,
            delta: sign * Number(it.Quantity ?? it.quantity)
          }));
        }
        if (movements.length > 0) {
          const ledgerResult = await applyLedgerMovements(env, auth.companyCode, movements);
          if (!ledgerResult.ok) {
            rejected.push({ eventId, reason: `الرصيد المتاح غير كافٍ للصنف (${ledgerResult.insufficientBarcode}) - راجع المخزون قبل إعادة المحاولة` });
            await log(env, upperBranch, "push", type, 1, "blocked", `رفض ${type} لعدم كفاية رصيد المخزون المركزي لصنف ${ledgerResult.insufficientBarcode}`, auth.companyCode);
            continue;
          }
          // بنحتفظ بالحركات اللي اتطبّقت فعلًا هنا عشان لو الإدراج النهائي (تحت) فشل بسبب سباق
          // على نفس رقم الفاتورة (فهرس invoice_dedup_key) أو نفس event_id، نرجّع أثرها على
          // المخزون - الحدث ده خسر السباق، فمفروض ميأثرش على المخزون نهائيًا، والنسخة اللي كسبت
          // السباق هي اللي أثرها يفضل.
          appliedLedgerMovements = movements;
        }
      }
    }

    // تقرير خامس عشر (بند 3): لو حصل خطأ غير متوقَّع (انقطاع مؤقت في D1، تايم أوت، استثناء غير
    // متوقَّع) في أي خطوة من هنا لحد الإدراج النهائي للحدث - يعني بعد ما حركة المخزون فوق (لو
    // وُجدت) اتطبّقت وانحفظت فعليًا كمعاملة مستقلة (كل await هنا ده commit منفصل في D1، مش جزء من
    // معاملة واحدة بتلف كل الكتلة) - كانت النتيجة: حركة المخزون اتسجّلت بدل دائم في stock_ledger
    // لكن الحدث نفسه ضاع بالكامل (الاستثناء بيوصل لـcatch العام في fetch() تحت ويرجّع 500 للعميل
    // من غير ما يدخل accepted ولا rejected). العميل (بتصميمه الصحيح للمرونة) هيعيد إرسال نفس
    // event_id تلقائيًا، فتتطبّق حركة المخزون مرة تانية لمعاملة حقيقية واحدة بس - ازدواج مخزون
    // صامت. تم إثبات هذا فعليًا بحقن استثناء مُتحكَّم فيه في الإدراج النهائي أثناء هذا الإصلاح.
    // الحل: تغليف كل الخطوات من هنا لحد الإدراج (وتفريغاته) في try/catch واحد - لو حصل أي
    // استثناء، نرجّع (compensate) أي حركة مخزون أو حجز مرتجع كان اتطبّق بالفعل لهذا الحدث بالذات،
    // ونرفض الحدث برسالة واضحة بدل ما نسيب الاستثناء يوصل للـcatch العام (اللي كان بيقتل الـresponse
    // كله ويُسقط حتى الأحداث التانية المقبولة فعلًا في نفس الدفعة من تقرير acceptedEventIds).
    let held = 0, note = null, payloadToStore = shiftTotalsOverridePayload ?? payload, priceChange = null, fresh = false;
    try {
      if (!ownerOrAdmin && OWNER_ONLY.has(type)) { held = 2; note = "للمالك فقط"; }
      if (type === "Product" && held === 0) {
        let p = null; try { p = JSON.parse(payload); } catch { }
        if (p && (p.Barcode ?? p.barcode)) {
          const barcode = String(p.Barcode ?? p.barcode), rawPriceInput = p.SalePrice ?? p.salePrice;
          const newPrice = Number(rawPriceInput ?? 0);
          // تقرير عاشر (ملاحظة صغيرة 4): سعر سالب أو فلكي (99 مليار) كان يُقبل عند تعريف المنتج -
          // فحوص البيع نفسها بتحمي من ضرر مادي مباشر، لكن كتالوج فيه تعريفات منتجات سخيفة (سعر
          // سالب أو فلكي) بيبوّظ أي تقرير/شاشة بتعرض السعر المعتمد من الكتالوج مباشرة. سعر غير
          // منطقي = رفض الحدث كله (صفر أو قيمة غير موجودة مسموح - منتج بدون سعر معتمد بعد).
          if (rawPriceInput !== undefined && rawPriceInput !== null && rawPriceInput !== "") {
            if (typeof rawPriceInput !== "number" && typeof rawPriceInput !== "string") {
              rejected.push({ eventId, reason: "سعر المنتج غير صالح" });
              await log(env, upperBranch, "push", type, 1, "blocked", `رفض تعريف منتج بسعر غير صالح (${barcode})`, auth.companyCode);
              continue;
            }
            if (!Number.isFinite(newPrice) || newPrice < 0 || newPrice > MAX_REASONABLE_MONEY_AMOUNT) {
              rejected.push({ eventId, reason: `سعر المنتج (${rawPriceInput}) غير منطقي - يجب أن يكون بين 0 و${MAX_REASONABLE_MONEY_AMOUNT}` });
              await log(env, upperBranch, "push", type, 1, "blocked", `رفض تعريف منتج بسعر غير منطقي (${barcode}: ${rawPriceInput})`, auth.companyCode);
              continue;
            }
          }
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
      const ins = await env.DB.prepare("INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held,invoice_dedup_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .bind(storedEventId, auth.companyCode, upperBranch, device ?? null, type, op, payloadToStore, created ?? null, now(), held, invoiceDedupKey).run();
      fresh = (ins.meta?.changes ?? 0) > 0;
      if (!fresh && returnReservation) {
        // تقرير خامس عشر (بند 2): نفس منطق تراجع حركة المخزون جنبه - الحجز اتطبّق فعلًا، لكن الحدث
        // خسر سباق الإدراج النهائي (مكرر حقيقي أو تعارض invoice_dedup_key) فمش هيتسجّل أصلًا - يبقى
        // لازم نرجّع الحجز وإلا فضل مستهلك بلا أي حدث حقيقي يقابله.
        await returnReservation.undo();
      }
      if (!fresh && appliedLedgerMovements) {
        // الإدراج اتجاهل (OR IGNORE) - إما نفس event_id اتسجّل قبل كده (إعادة محاولة عادية) أو
        // (الحالة اللي بنعالجها هنا تحديدًا) خسر سباقًا على فهرس invoice_dedup_key لصالح حدث آخر
        // بـevent_id مختلف لنفس رقم الفاتورة وصل وسُجّل أولًا بين لحظة تطبيق حركات المخزون فوق
        // ولحظة الإدراج هنا. في الحالتين الحدث ده "مش حقيقي" (مكرر)، فلازم نرجّع أثر حركات
        // المخزون اللي كنا طبّقناها له بالخطأ قبل ما نعرف إنه خسر - وإلا كان هيتخصم/يتضاف مرتين.
        const reverseMovements = appliedLedgerMovements.map(m => ({ ...m, delta: -m.delta }));
        const reverseResult = await applyLedgerMovements(env, auth.companyCode, reverseMovements);
        if (!reverseResult.ok) {
          await log(env, upperBranch, "push", type, 1, "blocked", `تحذير: فشل تراجع تلقائي عن حركة مخزون لحدث خسر سباق فاتورة مكررة (${storedEventId}) - راجع stock_ledger يدويًا لصنف ${reverseResult.insufficientBarcode}`, auth.companyCode);
        }
      }
    } catch (eventStorageErr) {
      // استثناء غير متوقَّع في أي خطوة من الكتلة فوق - نعتبر هذا الحدث بالذات لم يُسجَّل أصلًا
      // ونرجّع فورًا أي أثر جانبي كان اتطبّق له فعلًا (حجز مرتجع و/أو حركة مخزون)، بدل ما نسيبه
      // يفضل orphan ويتسبب في ازدواج عند إعادة محاولة العميل بنفس event_id.
      if (returnReservation) { try { await returnReservation.undo(); } catch { } }
      if (appliedLedgerMovements) {
        try {
          const reverseMovements = appliedLedgerMovements.map(m => ({ ...m, delta: -m.delta }));
          const reverseResult = await applyLedgerMovements(env, auth.companyCode, reverseMovements);
          if (!reverseResult.ok) {
            await log(env, upperBranch, "push", type, 1, "blocked", `تحذير: فشل التراجع التلقائي عن حركة مخزون بعد خطأ غير متوقَّع أثناء حفظ حدث (${storedEventId}) - راجع stock_ledger يدويًا`, auth.companyCode);
          }
        } catch { }
      }
      rejected.push({ eventId, reason: "تعذر حفظ الحدث بسبب خطأ غير متوقَّع أثناء الحفظ - تم التراجع التلقائي عن أي أثر على المخزون، ويمكن إعادة المحاولة بأمان" });
      await log(env, upperBranch, "push", type, 1, "error", `خطأ غير متوقَّع أثناء حفظ حدث (${storedEventId}) بعد تطبيق حركة المخزون/الحجز - تم التراجع التلقائي: ${eventStorageErr?.message || eventStorageErr}`, auth.companyCode);
      continue;
    }
    if (fresh && priceChange) {
      const row = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company=?").bind(storedEventId, auth.companyCode).first();
      await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,event_row,created_at) VALUES(?,?,?,?,?,?,'pending',?,?)").bind(auth.companyCode, priceChange.barcode, priceChange.name ?? null, priceChange.old, priceChange.nu, upperBranch, row.id, now()).run();
    }
    if (fresh && priceChange && priceChange.old != null) {
      await env.DB.prepare("INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)")
        .bind(auth.companyCode + ":CENTRAL:revert:" + storedEventId, auth.companyCode, "CENTRAL", "central", "Product", "Upsert", payloadToStore, now(), now()).run();
    }
    if (fresh && held === 2) await log(env, upperBranch, "push", type, 1, "blocked", note, auth.companyCode);
    // تقرير عاشر (بند 1 - اتساق عبر المسارين): مسار الويندوز هنا ما كانش بيحدّث جدول
    // mobile_return_balances إطلاقًا (ده كان مقصورًا على استعادة النسخة الاحتياطية وبعض نقاط
    // أخرى) - فمرتجع موبايل بعد بيع ويندوز، أو العكس، كان ممكن يتحاسب على أساس ناقص. نحدّثه هنا
    // كمان بنفس منطق handleRestoreReplay عشان المساري يتحاسبوا دايمًا على نفس الأساس المشترك.
    if (fresh && type === "Sale" && op === "Create") {
      let saleBalPayload = null;
      try { saleBalPayload = JSON.parse(payloadToStore); } catch { saleBalPayload = null; }
      const saleEntityForBal = saleBalPayload?.Sale ?? saleBalPayload?.sale ?? saleBalPayload;
      const invoiceForBal = String(saleEntityForBal?.InvoiceNo ?? saleEntityForBal?.invoiceNo ?? "").trim();
      const itemsForBal = Array.isArray(saleBalPayload?.Items) ? saleBalPayload.Items : (Array.isArray(saleBalPayload?.items) ? saleBalPayload.items : []);
      if (invoiceForBal) for (const item of itemsForBal) {
        const ibc = String(item.Barcode ?? item.barcode ?? "").trim(), iq = Number(item.Quantity ?? item.quantity ?? 0);
        if (ibc && Number.isFinite(iq) && iq > 0) {
          await env.DB.prepare("INSERT OR IGNORE INTO mobile_return_balances(company_code,branch_code,invoice_no,barcode,sold_quantity,returned_quantity) VALUES(?,?,?,?,?,0)")
            .bind(auth.companyCode, upperBranch, invoiceForBal, ibc, iq).run();
        }
      }
    }
    // تقرير خامس عشر (بند 2): الكتلة القديمة هنا (تحديث mobile_return_balances لحدث Return بعد
    // الإدراج، بتحديث MIN غير مشروط وقت الكتابة) اتشالت - الحجز الذرّي (reserveReturnQuantities)
    // أعلاه بقى بيطبّق نفس التحديث لكن *قبل* قبول الحدث وبضمان ذرّي حقيقي بدل تحديث غير مشروط.
    accepted.push(rawEventId);
  }
  const bc = auth.role === "branch" ? auth.code : (list[0]?.branchCode ?? list[0]?.BranchCode);
  await log(env, bc, "push", null, accepted.length, rejected.length ? "partial" : "ok", rejected.length ? JSON.stringify(rejected).slice(0, 400) : null, auth.companyCode);
  if (bc) await env.DB.prepare("UPDATE branches SET last_sync_ok=?,last_seen=?,last_error=NULL WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(now(), now(), bc, auth.companyCode).run();
  return { status: 200, body: { accepted: accepted.length, acceptedEventIds: accepted, rejected } };
}

async function handleRestoreReplay(req, env, auth) {
  if (auth.role === "owner" && !isGoldAdmin(auth))
    return { status: 403, body: { error: "إعادة نشر النسخة المستعادة متاحة لحساب gold فقط" } };
  if (auth.role !== "owner" && auth.role !== "branch")
    return { status: 403, body: { error: "غير مصرح بإعادة نشر بيانات الاستعادة" } };

  let list;
  try { list = await req.json(); } catch { return { status: 400, body: { error: "JSON غير صالح" } }; }
  if (!Array.isArray(list) || list.length > 100)
    return { status: 400, body: { error: "يجب إرسال دفعة من 1 إلى 100 حدث" } };

  const acceptedEventIds = [], rejected = [], skipped = [];
  const touchedBranches = new Set();
  // ملاحظة إضافية (مربوطة ببند PurchaseEdit/StockDelta الحالي): "PurchaseEdit" كان غائبًا عن هذه
  // القائمة رغم كونه نوع حدث فعلي معتمَد في كل مكان آخر بالكود (CASHIER_READ_TYPES،
  // MOBILE_READ/WRITE_TYPES، ومعالج الويندوز المحلي) - فأي نسخة احتياطية محلية فيها أحداث تعديل
  // فواتير مشتريات قديمة كانت تُرفض بالكامل هنا عند إعادة النشر من حساب gold، بصمت تقريبًا (سبب
  // الرفض "نوع غير مدعوم" لم يكن واضحًا للمستخدم). تمت إضافته هنا ليطابق بقية الكود.
  const allowed = new Set(["Product", "Branch", "Sale", "Return", "Purchase", "PurchaseEdit", "Expense", "Shift", "Transfer", "StockAdjustment", "ShopPurchase", "TraderPayment", "StockDelta"]);
  for (const e of list) {
    const rawId = String(e?.eventId ?? e?.EventId ?? "").trim();
    const rawBranch = String(e?.branchCode ?? e?.BranchCode ?? "").trim().toUpperCase();
    const type = String(e?.entityType ?? e?.EntityType ?? "").trim();
    const op = String(e?.operation ?? e?.Operation ?? "").trim();
    const device = String(e?.deviceId ?? e?.DeviceId ?? "").trim();
    const company = String(e?.companyCode ?? e?.CompanyCode ?? auth.companyCode).trim().toUpperCase();
    const created = e?.createdAt ?? e?.CreatedAt ?? now();
    let payload = e?.payload ?? e?.Payload ?? {};
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload); } catch { rejected.push({ eventId: rawId, reason: "محتوى الحدث غير صالح" }); continue; }
    }
    if (!rawId || rawId.length > 200 || !rawBranch || !allowed.has(type) || !op || !payload || typeof payload !== "object" || Array.isArray(payload)) {
      rejected.push({ eventId: rawId || null, reason: "حقول الاستعادة ناقصة أو غير صالحة" }); continue;
    }
    if (company !== auth.companyCode) {
      rejected.push({ eventId: rawId, reason: "شركة أخرى" }); continue;
    }
    const payloadBranch = String(payload.BranchCode ?? payload.branchCode ?? payload.FromBranchCode ?? payload.fromBranchCode ?? "").trim().toUpperCase();
    const branch = payloadBranch || rawBranch;
    if (auth.role === "branch" && branch !== auth.code.toUpperCase()) {
      rejected.push({ eventId: rawId, reason: "مفتاح الفرع لا يسمح بإعادة نشر بيانات فرع آخر" }); continue;
    }
    if (branch === "CENTRAL" && !isGoldAdmin(auth)) {
      rejected.push({ eventId: rawId, reason: "بيانات الكتالوج المركزي تتطلب صلاحية gold" }); continue;
    }
    if (!(await isCompanyBranchValid(env, auth, branch))) {
      rejected.push({ eventId: rawId, reason: "الفرع غير مسجل أو موقوف داخل الشركة" }); continue;
    }
    if (branch !== "CENTRAL") touchedBranches.add(branch);
    if (type === "Transfer") {
      if (!isOwnerOrAdminActor(auth)) {
        rejected.push({ eventId: rawId, reason: "التحويل بين الفروع متاح لصاحب الشركة أو مدير النظام فقط" });
        continue;
      }
      const destination = String(payload.ToBranchCode ?? payload.toBranchCode ?? "").trim().toUpperCase();
      if (!destination || !(await isCompanyBranchValid(env, auth, destination))) {
        rejected.push({ eventId: rawId, reason: "فرع وجهة التحويل غير مسجل أو موقوف داخل الشركة" }); continue;
      }
    }
    const validOperation = (type === "Product" && op === "Upsert") ||
      (type === "Branch" && op === "Upsert") ||
      (type === "Shift" && op === "Upsert") ||
      (type === "StockDelta" && op === "Create") ||
      (type !== "Product" && type !== "Branch" && type !== "Shift" && type !== "StockDelta" && op === "Create");
    if (!validOperation) {
      rejected.push({ eventId: rawId, reason: "نوع العملية غير مدعوم في الاستعادة" }); continue;
    }

    // تقرير الفحص العميق (اثنا عشر، الخطأ 1 - الأخطر): مسار إعادة نشر الاستعادة (handleRestoreReplay)
    // كان يقبل أي حدث Sale/Return/Expense/ShopPurchase/TraderPayment من مفتاح فرع عادي بلا أي فحص
    // من اللي مطبَّق فعلًا في مسار المزامنة الحي (handlePush) أعلاه: لا مطابقة إجمالي فاتورة البيع
    // مع أصنافها، لا فحص مرتجع (كمية متبقية/سعر وحدة مرتبط بفاتورة البيع الأصلية/إجمالي)، لا سقف
    // منطقي لمبلغ المصروف أو مشتريات المحل أو مدفوعات التجار، ولا فحص تاريخ سابق على بدء الشفت
    // الحالي (تأريخ بالمقلوب). تجربة حية في التقرير أثبتت إن جهازًا واخد مفتاح فرع بس يقدر "يستعيد"
    // دفعة فيها بيع حقيقي بـ100 جنيه لكن شفت مقفول بإجمالي نقدي مفبرك ومصاريف وهمية بمليارات - كل
    // ده كان يتقبل هنا بصمت تام لأن الفحوصات دي كانت موجودة بس في handlePush، مش هنا. نطبّق هنا
    // بالظبط نفس الفحوصات الأربعة (منسوخة حرفيًا من المنطق فوق، مع تعديل بسيط: payload هنا كائن
    // مُحلَّل بالفعل مش نص JSON خام زي فوق)، مقصورة على auth.role==="branch" فقط - نفس ناقل الهجوم
    // المذكور في التقرير حرفيًا ("أي جهاز/حد واخد مفتاح الفرع")، وبما يتوافق مع سابقة موجودة في
    // الكود أصلًا (إصلاح إعادة احتساب إقفال الشفت في handlePush) بمعاملة حساب gold/الإدارة العام
    // كمصدر أعلى ثقة يُستخدم أصلًا في اختبارات كتير لحقن بيانات خام، مش لمحاكاة جهاز حقيقي.
    //
    // ملاحظة مهمة (تم توثيقها عمدًا، مش نسيان): هذا المسار لسه ما بيطبّقش applyLedgerMovements على
    // المخزون لأي نوع حدث (Sale/Return/Purchase/PurchaseEdit/Transfer/StockAdjustment/StockDelta) -
    // ده فجوة ثانوية مذكورة في نفس التقرير (أرقام المخزون بتتغيّر فجأة أول مرة حد يعمل "إعادة بناء
    // دفتر المخزون" بعد أي استعادة). قررنا عمدًا تأجيل ربط حركة المخزون الحية هنا في هذه الجولة،
    // لأن: (أ) ترتيب إعادة النشر مش بالضرورة نفس الترتيب الزمني الحقيقي اللي حصل بيه على جهاز
    // الويندوز، فتطبيقه حيًا هنا ممكن يرفض أحداث استعادة شرعية برسالة "مخزون غير كافٍ" رغم إنها
    // صحيحة تمامًا تاريخيًا، و(ب) نقطة /api/admin/stock-ledger/rebuild الموجودة أصلًا بتعيد حساب
    // دفتر المخزون بالكامل من تاريخ الأحداث وبتنتج أرقامًا صحيحة في النهاية بغض النظر عن ترتيب
    // الاستعادة. الفحوصات الأربعة تحت هي الأولوية الحقيقية المطلوبة: سد ثغرة تزوير الأرقام المالية
    // نفسها (الإجمالي/السعر/المبلغ/التاريخ)، مش تزامن لحظي لحركة المخزون.
    if (auth.role === "branch") {
      // تقرير الفحص العميق (ثلاثة عشر، الأخطاء 4 و5): مسار الاستعادة كان من غير إعادة حساب إقفال
      // الشفت (الخطأ الاتناشر رقم 4 اللي اتصلح في handlePush) ومن غير فحص الشفت المستقبلي. أي
      // حد واخد مفتاح الفرع كان يقدر "يستعيد" حدث إقفال شفت بأرقام مفبركة بالكامل (999,999 في
      // تجربة التقرير) فيتقبل الحدث ويتخزن بأرقامه الخام، وكمان شفت المستخدم الحقيقي المفتوح
      // يتقفل بيه فعليًا (الكاشير بعدها يلاقي "لا يوجد شفت مفتوح"). نفس منطق handlePush (بما فيه
      // حماية المرساة من التزييف - الخطأ 1 - والرفض عند عدم وجود شفت مفتوح/اسم مستخدم - الخطآن 2
      // و3) مطبَّق هنا بنفس الصياغة بالظبط.
      if (type === "Shift" && (op === "Upsert" || op === "Start" || op === "Close")) {
        const shiftEntity = payload.Shift ?? payload.shift ?? payload;
        const shiftStatus = String(shiftEntity?.Status ?? shiftEntity?.status ?? "").trim().toLowerCase();
        const startedAtRaw = String(shiftEntity?.StartedAt ?? shiftEntity?.startedAt ?? "");
        if (shiftStatus !== "closed" && startedAtRaw) {
          const startedMs = Date.parse(startedAtRaw);
          if (Number.isFinite(startedMs) && (startedMs - Date.now()) > SHIFT_FUTURE_TOLERANCE_MS) {
            rejected.push({ eventId: rawId, reason: "لا يمكن بدء شفت بتاريخ مستقبلي - تحقق من ساعة الجهاز وتوقيته" });
            await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة بدء شفت بتاريخ مستقبلي (${startedAtRaw})`, auth.companyCode);
            continue;
          }
        }
        if (shiftStatus !== "closed") {
          const shiftUserNameForOpen = String(payload?.UserName ?? payload?.userName ?? shiftEntity?.UserName ?? shiftEntity?.userName ?? "").trim();
          if (shiftUserNameForOpen) {
            const pseudoAuthForOpen = { companyCode: auth.companyCode, username: shiftUserNameForOpen, displayName: shiftUserNameForOpen };
            const existingOpenShift = await getOpenShiftForUser(env, pseudoAuthForOpen, branch);
            if (existingOpenShift) {
              const existingStartMs = Date.parse(existingOpenShift.startedAtRaw || existingOpenShift.startedAt);
              const newStartMs = Date.parse(startedAtRaw);
              const sameShift = Number.isFinite(existingStartMs) && Number.isFinite(newStartMs) && Math.abs(existingStartMs - newStartMs) < 60000;
              if (!sameShift) {
                rejected.push({ eventId: rawId, reason: "يوجد شفت مفتوح بالفعل لهذا المستخدم - يجب إقفاله أولًا قبل بدء شفت جديد" });
                await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة فتح شفت جديد لمستخدم (${shiftUserNameForOpen}) له شفت مفتوح بالفعل`, auth.companyCode);
                continue;
              }
            }
          }
        }
        if (shiftStatus === "closed") {
          // ملاحظة (يفرّق عن handlePush عمدًا): مسار الاستعادة بيستقبل نسخ احتياطية تاريخية
          // قديمة الشكل أحيانًا (حدث إقفال شفت بلا اسم مستخدم خالص - راجع اختبار "استعادة الشفت
          // تحتفظ بحدث الفتح والإغلاق" القائم من قبل، بيانات شكلها قديم/جزئي بلا أي حقول مالية
          // حتى). رفض كل إقفال بلا اسم مستخدم هنا زي ما عملنا في handlePush كان هيكسر استعادة
          // نسخ احتياطية قديمة شرعية. فالفرق: لو الاسم موجود، لازم نقدر نتحقق منه (نلاقي شفت
          // مفتوح حقيقي له) وإلا الحدث يُرفض - وده بالظبط سيناريو التقرير (اسم مذكور، أرقام
          // مزيفة، مفيش شفت حقيقي يتحقق بيه الرقم). لو الاسم غايب تمامًا (بيانات قديمة الشكل)،
          // نسيب الحدث يتقبل زي ما هو من غير إعادة حساب - زي السلوك الأصلي قبل هذا الإصلاح.
          // إعادة تأكيد (تقرير رابع عشر، بند 9): التقرير رفع نفس النقطة تاني (قفل بلا اسم عبر
          // الاستعادة بيتخزن خام ويتوزّع) - التقرير نفسه صنّفها "أخف من الباقي" لأنها مش بتقفل
          // شفت شخص معيّن بأرقام موجّهة ضده (زي باقي الأخطاء)، قصاها بتلوّث شاشات الشفتات بأرقام
          // خام. القرار يتأكد زي ما هو: تضييقها (رفض كل إقفال بلا اسم) هيكسر استعادة نسخ احتياطية
          // قديمة شرعية فعلًا موجودة في الاختبارات - فضّلنا الإبقاء على التوافق مع توثيق الفجوة
          // بوضوح هنا بدل إخفائها.
          const shiftUserName = String(payload?.UserName ?? payload?.userName ?? shiftEntity?.UserName ?? shiftEntity?.userName ?? "").trim();
          if (shiftUserName) {
            const pseudoAuth = { companyCode: auth.companyCode, username: shiftUserName, displayName: shiftUserName };
            const openShiftForClose = await getOpenShiftForUser(env, pseudoAuth, branch);
            if (!openShiftForClose) {
              rejected.push({ eventId: rawId, reason: `لا يوجد شفت مفتوح للمستخدم (${shiftUserName}) ليُقفل - ربما تم إقفاله بالفعل` });
              await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة إقفال شفت مزدوج/بلا شفت مفتوح للمستخدم (${shiftUserName})`, auth.companyCode);
              continue;
            }
            const totals = await calculateShiftTotalsForUser(env, pseudoAuth, branch, openShiftForClose.startedAtRaw || openShiftForClose.startedAt, openShiftForClose.id);
            shiftEntity.StartedAt = openShiftForClose.startedAtRaw || openShiftForClose.startedAt;
            if (Object.prototype.hasOwnProperty.call(shiftEntity, "startedAt")) shiftEntity.startedAt = shiftEntity.StartedAt;
            shiftEntity.CashSales = totals.cashSales;
            shiftEntity.CardSales = totals.cardSales;
            shiftEntity.TraderPayments = totals.traderPayments;
            shiftEntity.ShopPurchases = totals.shopPurchases;
            shiftEntity.GeneralExpenses = totals.otherExpenses;
            shiftEntity.OtherExpenses = totals.otherExpenses;
            shiftEntity.GeneralExpensesTotal = totals.generalExpenses;
            shiftEntity.TotalExpenses = totals.totalExpenses;
            shiftEntity.NetAfterExpenses = totals.cashSales + totals.cardSales - totals.totalExpenses;
          }
        }
      }
      if (op === "Create" && (type === "Expense" || type === "ShopPurchase" || type === "TraderPayment")) {
        const expense = payload.Expense ?? payload.expense ?? payload;
        const rawAmount = expense.Amount ?? expense.amount ?? payload.Amount ?? payload.amount ?? payload.Total ?? payload.total ?? payload.Price ?? payload.price;
        const amount = Number(rawAmount ?? 0);
        if (rawAmount !== undefined && (typeof rawAmount !== "number" || !Number.isFinite(rawAmount))) {
          rejected.push({ eventId: rawId, reason: "المبلغ يجب أن يكون رقمًا صحيحًا" });
          await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة ${type} بمبلغ غير رقمي أو غير منتهٍ (${JSON.stringify(rawAmount)})`, auth.companyCode);
          continue;
        }
        if (Number.isFinite(amount) && Math.abs(amount) >= MAX_REASONABLE_MONEY_AMOUNT) {
          rejected.push({ eventId: rawId, reason: `المبلغ (${amount}) أكبر من الحد المنطقي المسموح به` });
          await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة ${type} بمبلغ غير منطقي (${amount})`, auth.companyCode);
          continue;
        }
      }

      // تقرير الفحص العميق (ثلاثة عشر، الأخطاء 7-10): مسار الاستعادة كان بيقبل StockAdjustment/
      // StockDelta/PurchaseEdit/Purchase بلا أي من الفحوص المطبَّقة أصلًا على المسارات التانية
      // (handlePush و/أو handleMobileOperations)، وبما إن هذا المسار لسه ما بيطبّقش applyLedgerMovements
      // حيًا (راجع التعليق فوق)، كل القيم دي بتتخزن زي ما هي وتتقبل كاملة أول "إعادة بناء دفتر
      // المخزون" (rebuild بيثق في أي حدث مخزَّن بالكامل من غير إعادة تحقق). فلازم الرفض يحصل هنا،
      // وقت الاستقبال، قبل التخزين - مش بعد كده.
      //
      // الخطأ 8: StockDelta (مسار احتياطي/قديم) عبر الاستعادة كان بلا نفس قيد الصلاحية المطبَّق في
      // handlePush (صاحب الشركة/مدير النظام فقط - بند 4، مراجعة تاسعة) - أي جهاز بمفتاح الفرع كان
      // يقدر "يستعيد" حقن مخزون مجاني عبر هذا المسار القديم بدل ما يُمنع زي نظيره الحي.
      if (type === "StockDelta" && !isOwnerOrAdminActor(auth)) {
        rejected.push({ eventId: rawId, reason: "تعديل المخزون المباشر غير متاح إلا لصاحب الشركة أو مدير النظام" });
        await log(env, branch, "restore-replay", type, 1, "blocked", "رفض استعادة StockDelta بدون صلاحية المالك/المدير", auth.companyCode);
        continue;
      }

      // الخطأ 7: StockAdjustment (الجرد) عبر الاستعادة كان بلا أي سقف منطقي لحجم الفرق ولا تحقق من
      // وجود الباركود/الفرق فعليًا (نفس الفحص الموجود في handleMobileOperations لذات النوع) - جرد
      // بفرق +400 (أو أي رقم فلكي) كان يُقبل ويتخزن كامل، ويتطبق حرفيًا أول إعادة بناء للدفتر.
      //
      // تقرير رابع عشر (بند 8): الفحص فوق كان بيتأكد من شكل/حجم الفرق بس - مفيش فحص صلاحية خالص.
      // جرد +400 بمفتاح فرع عادي (بدون أي هوية مستخدم) كان يُقبل طالما الشكل سليم. مسار push الحي
      // (أعلى الملف، بند 6 تقرير ثلاثة عشر) أصلًا بيرفض StockAdjustment تمامًا لمفتاح الفرع الخام -
      // المصدر الشرعي الوحيد له هو توكن موبايل/ويب لمدير أو مالك (StockAdjustment مش ضمن
      // CASHIER_WRITE_TYPES، فالكاشير ممنوع منه أصلًا حتى في الموبايل). مسار الاستعادة هنا ما بيقبلش
      // توكنات مستخدم إطلاقًا (فقط مفتاح الفرع الخام أو مفتاح gold الرئيسي - راجع أعلى الدالة)، يعني
      // مفيش طريقة لإثبات "أنا مدير" وقت الاستعادة بمفتاح فرع عادي. فبنطبّق هنا نفس القيد المطبَّق
      // فعلًا على StockAdjustment (isOwnerOrAdminActor) - يعني فقط مفتاح gold (صاحب الشركة/مدير
      // النظام الموثوق) يقدر يعيد تشغيل حدث جرد، ومفتاح الفرع الخام العادي يُرفض بالكامل لهذا النوع.
      if (type === "StockAdjustment" && op === "Create" && !isOwnerOrAdminActor(auth)) {
        rejected.push({ eventId: rawId, reason: "الجرد (تسوية المخزون) غير متاح عبر استعادة مفتاح الفرع المباشر - يتطلب صلاحية صاحب الشركة أو مدير النظام" });
        await log(env, branch, "restore-replay", type, 1, "blocked", "رفض استعادة StockAdjustment بدون صلاحية المالك/المدير", auth.companyCode);
        continue;
      }
      if (type === "StockAdjustment" && op === "Create") {
        const adjBarcode = String(payload.Barcode ?? payload.barcode ?? "").trim();
        const adjDeltaRaw = payload.delta ?? payload.Delta;
        const adjDelta = Number(adjDeltaRaw);
        if (!adjBarcode || !Number.isFinite(adjDelta) || adjDelta === 0 || Math.abs(adjDelta) > MAX_REASONABLE_QUANTITY) {
          rejected.push({ eventId: rawId, reason: "فرق الجرد غير صالح - يجب تحديد باركود وفرق كمية غير صفري ومعقول الحجم" });
          await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة StockAdjustment بفرق غير صالح/غير معقول (${adjBarcode || "?"}: ${JSON.stringify(adjDeltaRaw)})`, auth.companyCode);
          continue;
        }
      }

      // الخطأ 9: PurchaseEdit عبر الاستعادة كان يُقبل حتى لو رقم فاتورة المشتريات الأصلية المشار
      // إليه مش موجود في الأحداث خالص - نفس ثغرة "حقن مخزون مجاني عبر تعديل فاتورة وهمية" المسدودة
      // أصلًا في handlePush (مراجعة تاسعة، بند 4)، لكن غائبة هنا في مسار الاستعادة تحديدًا.
      // ضميمة الخطأ 10 (جزء PurchaseEdit): فرق (Delta) بحجم فلكي (-9999 أو أكبر بكتير) في أي سطر
      // تعديل كان يُقبل من غير أي سقف منطقي لحجمه.
      if (type === "PurchaseEdit" && op === "Create") {
        const peInvoiceEntity = payload.Purchase ?? payload.purchase ?? payload;
        const peInvoiceNo = String(peInvoiceEntity?.InvoiceNo ?? peInvoiceEntity?.invoiceNo ?? peInvoiceEntity?.InvoiceNumber ?? peInvoiceEntity?.invoiceNumber ?? "").trim();
        if (!peInvoiceNo) {
          rejected.push({ eventId: rawId, reason: "رقم فاتورة المشتريات الأصلية مطلوب لتعديلها" });
          await log(env, branch, "restore-replay", type, 1, "blocked", "رفض استعادة PurchaseEdit بلا رقم فاتورة أصلية", auth.companyCode);
          continue;
        }
        const originalPurchase = await env.DB.prepare(
          "SELECT id FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Purchase' AND operation='Create' AND held=0 AND json_valid(payload) AND UPPER(TRIM(COALESCE(json_extract(payload,'$.Purchase.InvoiceNo'),json_extract(payload,'$.purchase.invoiceNo'),json_extract(payload,'$.Purchase.InvoiceNumber'),json_extract(payload,'$.purchase.invoiceNumber'),json_extract(payload,'$.InvoiceNo'),json_extract(payload,'$.invoiceNo'))))=UPPER(TRIM(?)) LIMIT 1"
        ).bind(auth.companyCode, branch, peInvoiceNo).first();
        if (!originalPurchase) {
          rejected.push({ eventId: rawId, reason: `فاتورة المشتريات الأصلية "${peInvoiceNo}" غير موجودة - لا يمكن تعديل فاتورة غير مسجَّلة` });
          await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة PurchaseEdit لفاتورة غير موجودة (${peInvoiceNo})`, auth.companyCode);
          continue;
        }
        const peAdjustments = Array.isArray(payload.Adjustments) ? payload.Adjustments : (Array.isArray(payload.adjustments) ? payload.adjustments : []);
        const invalidAdjustment = peAdjustments.find(a => {
          const d = Number(a.Delta ?? a.delta);
          return !String(a.Barcode ?? a.barcode ?? "").trim() || !Number.isFinite(d) || d === 0 || Math.abs(d) > MAX_REASONABLE_QUANTITY;
        });
        if (peAdjustments.length > 0 && invalidAdjustment) {
          rejected.push({ eventId: rawId, reason: `فرق كمية غير صالح أو غير معقول الحجم لصنف (${invalidAdjustment.Barcode ?? invalidAdjustment.barcode ?? "?"}) في تعديل الفاتورة` });
          await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة PurchaseEdit بفرق كمية غير صالح/غير معقول للفاتورة ${peInvoiceNo}`, auth.companyCode);
          continue;
        }
      }

      // الخطأ 10 (جزء Purchase): كمية سالبة أو صفرية في صنف بفاتورة مشتريات عبر الاستعادة كانت
      // تُقبل من غير أي تحقق - فاتورة استلام بكمية -5 كانت تتطبق حرفيًا كسحب مجاني من المخزون أول
      // إعادة بناء للدفتر (نفس الثغرة المسدودة أصلًا في handlePush/handleMobileOperations لمسار
      // المزامنة الحي، لكن غائبة هنا في مسار الاستعادة).
      if (type === "Purchase" && op === "Create") {
        const purchaseItems = Array.isArray(payload.Items) ? payload.Items : (Array.isArray(payload.items) ? payload.items : []);
        const invalidPurchaseItem = purchaseItems.find(it => {
          const q = Number(it.Quantity ?? it.quantity);
          return !(it.Barcode ?? it.barcode) || !Number.isFinite(q) || q <= 0 || q > MAX_REASONABLE_QUANTITY;
        });
        if (purchaseItems.length > 0 && invalidPurchaseItem) {
          rejected.push({ eventId: rawId, reason: `كمية غير صالحة للصنف (${invalidPurchaseItem.Barcode ?? invalidPurchaseItem.barcode ?? "?"}) - يجب أن تكون الكمية أكبر من صفر ومعقولة الحجم` });
          await log(env, branch, "restore-replay", type, 1, "blocked", "رفض استعادة Purchase لوجود كمية غير موجبة/غير معقولة في أحد الأصناف", auth.companyCode);
          continue;
        }
      }

      if (type === "Sale" && op === "Create" && payload && typeof payload === "object") {
        const saleEntity = payload.Sale ?? payload.sale;
        const saleItems = Array.isArray(payload.Items) ? payload.Items : (Array.isArray(payload.items) ? payload.items : []);
        if (saleEntity && typeof saleEntity === "object") {
          const computedSubtotal = saleItems.reduce((sum, i) => {
            const qty = Number(i.Quantity ?? i.quantity) || 0;
            const unitPrice = Number(i.UnitPrice ?? i.unitPrice ?? i.Price ?? i.price);
            const lineTotal = Number.isFinite(unitPrice) ? qty * unitPrice : (Number(i.Total ?? i.total) || 0);
            return sum + lineTotal;
          }, 0);
          const discount = Number(saleEntity.Discount ?? saleEntity.discount ?? 0) || 0;
          const tax = Number(saleEntity.Tax ?? saleEntity.tax ?? 0) || 0;
          const declaredTotal = Number(saleEntity.Total ?? saleEntity.total ?? payload.Total ?? 0) || 0;
          let saleRejectReason = null;
          if (discount < 0) saleRejectReason = "الخصم لا يمكن أن يكون سالبًا";
          else if (discount > computedSubtotal + 0.5) saleRejectReason = `الخصم (${discount}) أكبر من إجمالي الأصناف (${computedSubtotal})`;
          else if (tax < 0) saleRejectReason = "الضريبة لا يمكن أن تكون سالبة";
          else if (roundMoney(declaredTotal) < 0) saleRejectReason = "إجمالي الفاتورة لا يمكن أن يكون سالبًا";
          else if (computedSubtotal > 0) {
            const expectedTotal = roundMoney(computedSubtotal - discount + tax);
            if (Math.abs(expectedTotal - roundMoney(declaredTotal)) > 0.5) {
              saleRejectReason = `إجمالي الفاتورة (${declaredTotal}) لا يطابق مجموع الأصناف بعد الخصم والضريبة (المتوقع ${expectedTotal})`;
            }
          }
          if (saleRejectReason) {
            rejected.push({ eventId: rawId, reason: saleRejectReason });
            await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة بيع بخصم/ضريبة/إجمالي غير منطقي: ${saleRejectReason}`, auth.companyCode);
            continue;
          }
        }
      }

      if (type === "Return" && op === "Create" && payload && typeof payload === "object") {
        // تقرير الفحص العميق (اثنا عشر، ملاحظة 3): نفس تطبيع حالة الأحرف المطبَّق في handlePush
        // أعلاه، مطبَّق هنا كمان عشان مسار الاستعادة يتحاسب على نفس الأساس.
        const originalInvoiceNo = String(payload.OriginalInvoiceNo ?? payload.originalInvoiceNo ?? "").trim().toUpperCase();
        const returnItems = Array.isArray(payload.Items) ? payload.Items : (Array.isArray(payload.items) ? payload.items : []);
        if (!originalInvoiceNo || returnItems.length === 0) {
          rejected.push({ eventId: rawId, reason: "رقم الفاتورة الأصلية وأصناف المرتجع مطلوبة" });
          await log(env, branch, "restore-replay", type, 1, "blocked", "رفض استعادة مرتجع بلا رقم فاتورة أصلية أو أصناف", auth.companyCode);
          continue;
        }
        let saleRow = null;
        const sold = new Map(), soldUnitPrice = new Map();
        let saleCursor = Number.MAX_SAFE_INTEGER;
        for (let page = 0; page < 500 && !saleRow; page++) {
          const sales = await env.DB.prepare("SELECT id,event_id,payload FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Sale' AND operation='Create' AND held=0 AND id<? ORDER BY id DESC LIMIT 1000").bind(auth.companyCode, branch, saleCursor).all();
          const rows = sales.results || [];
          if (!rows.length) break;
          for (const row of rows) {
            saleCursor = Number(row.id);
            const p = eventPayload(row.payload), saleEntityRow = p.Sale || p.sale || p;
            const invNo = String(saleEntityRow.InvoiceNo ?? saleEntityRow.invoiceNo ?? saleEntityRow.InvoiceNumber ?? saleEntityRow.invoiceNumber ?? p.InvoiceNo ?? p.invoiceNo ?? row.event_id ?? "").trim();
            if (invNo.toUpperCase() !== originalInvoiceNo) continue;
            saleRow = row;
            const saleItemsRow = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
            for (const item of saleItemsRow) {
              const ibc = String(item.Barcode ?? item.barcode ?? "").trim();
              const iq = Number(item.Quantity ?? item.quantity ?? 0);
              if (ibc && Number.isFinite(iq) && iq > 0) {
                sold.set(ibc, roundReturnQty((sold.get(ibc) || 0) + iq));
                {
                  // ملاحظة 2 (تقرير ثلاثة عشر): كان بيتسجّل سعر وحدة واحد بس لكل باركود (أول سطر
                  // يظهر بيه في الفاتورة)، حتى لو نفس الصنف اتباع بأكتر من سعر مختلف في أكتر من
                  // سطر بنفس الفاتورة (خصم جزئي، تغيير سعر منتصف البيع، إلخ). فلو السطر الأول
                  // المسجَّل مصادفة كان بأقل سعر، مرتجع شرعي 100% لنفس الصنف بالسعر الأعلى الحقيقي
                  // كان يُرفض خطأ باعتباره "سعر مفبرك". نحتفظ بأعلى سعر وحدة حقيقي شُوهد لنفس
                  // الباركود عبر كل أسطر الفاتورة (مش أول سطر بالصدفة) - ده السقف الصحيح الوحيد
                  // اللي يمنع التلاعب (سعر أعلى من أي سعر بيع حقيقي) من غير ما يرفض مرتجعات شرعية
                  // لسطر بيع حقيقي بسعر أعلى.
                  const iu = Number(item.UnitPrice ?? item.unitPrice ?? item.Price ?? item.price);
                  const iTotal = Number(item.Total ?? item.total);
                  const perUnit = Number.isFinite(iu) ? iu : (Number.isFinite(iTotal) ? iTotal / iq : null);
                  if (perUnit !== null && Number.isFinite(perUnit) && perUnit >= 0) {
                    soldUnitPrice.set(ibc, Math.max(soldUnitPrice.get(ibc) ?? -Infinity, perUnit));
                  }
                }
              }
            }
            break;
          }
          if (rows.length < 1000) break;
        }
        if (!saleRow || !sold.size) {
          rejected.push({ eventId: rawId, reason: `فاتورة البيع الأصلية "${originalInvoiceNo}" غير موجودة - لا يمكن تسجيل مرتجع لفاتورة غير مسجَّلة` });
          await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة مرتجع لفاتورة غير موجودة (${originalInvoiceNo})`, auth.companyCode);
          continue;
        }
        const returned = new Map();
        {
          let retCursor = Number.MAX_SAFE_INTEGER;
          for (let page = 0; page < 50; page++) {
            const retRows = await env.DB.prepare(
              "SELECT id,payload FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Return' AND held=0 AND json_valid(payload) AND UPPER(COALESCE(json_extract(payload,'$.OriginalInvoiceNo'),json_extract(payload,'$.originalInvoiceNo')))=UPPER(?) AND id<? ORDER BY id DESC LIMIT 2000"
            ).bind(auth.companyCode, branch, originalInvoiceNo, retCursor).all();
            const rrows = retRows.results || [];
            if (!rrows.length) break;
            for (const row of rrows) {
              retCursor = Number(row.id);
              const p = eventPayload(row.payload);
              const rItems = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
              for (const item of rItems) {
                const ibc = String(item.Barcode ?? item.barcode ?? "").trim();
                const iq = Math.abs(Number(item.Quantity ?? item.quantity ?? 0));
                if (ibc && Number.isFinite(iq) && iq > 0) returned.set(ibc, roundReturnQty((returned.get(ibc) || 0) + iq));
              }
            }
            if (rrows.length < 2000) break;
          }
        }
        const balRows = await env.DB.prepare("SELECT barcode,returned_quantity FROM mobile_return_balances WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND UPPER(invoice_no)=UPPER(?)").bind(auth.companyCode, branch, originalInvoiceNo).all();
        const balReturned = new Map();
        for (const br of (balRows.results || [])) {
          const bc2 = String(br.barcode || "").trim();
          const rq = Number(br.returned_quantity || 0);
          if (bc2 && Number.isFinite(rq) && rq > 0) balReturned.set(bc2, roundReturnQty(Math.max(balReturned.get(bc2) || 0, rq)));
        }
        let returnRejectReason = null;
        const requestedByBarcode = new Map();
        for (const item of returnItems) {
          const barcode = String(item.Barcode ?? item.barcode ?? "").trim();
          const qty = Math.abs(Number(item.Quantity ?? item.quantity ?? 0));
          if (!barcode || !Number.isFinite(qty) || qty <= 0) { returnRejectReason = `باركود أو كمية المرتجع غير صالحة (${barcode || "?"})`; break; }
          const lineUnitPriceRaw = item.UnitPrice ?? item.unitPrice ?? item.Price ?? item.price;
          const lineTotalRaw = item.Total ?? item.total;
          const lineUnitPrice = Number.isFinite(Number(lineUnitPriceRaw)) ? Number(lineUnitPriceRaw)
            : (Number.isFinite(Number(lineTotalRaw)) ? Math.abs(Number(lineTotalRaw)) / qty : null);
          const originalUnitPrice = soldUnitPrice.get(barcode);
          if (lineUnitPrice !== null && Number.isFinite(lineUnitPrice) && originalUnitPrice !== undefined && Number.isFinite(originalUnitPrice)) {
            const priceTolerance = Math.max(0.5, originalUnitPrice * 0.02);
            if (lineUnitPrice > originalUnitPrice + priceTolerance) {
              returnRejectReason = `سعر وحدة المرتجع (${lineUnitPrice}) للصنف (${barcode}) أعلى من سعر بيعه الفعلي في الفاتورة الأصلية (${originalUnitPrice})`;
              break;
            }
          }
          requestedByBarcode.set(barcode, roundReturnQty((requestedByBarcode.get(barcode) || 0) + qty));
        }
        if (!returnRejectReason) for (const [barcode, qty] of requestedByBarcode) {
          const soldQty = sold.get(barcode) || 0;
          const alreadyQty = roundReturnQty(Math.max(returned.get(barcode) || 0, balReturned.get(barcode) || 0));
          const remaining = roundReturnQty(Math.max(0, soldQty - alreadyQty));
          if (soldQty <= 0 || qty > remaining + 1e-6) { returnRejectReason = `كمية المرتجع (${qty}) أكبر من الكمية المتبقية (${remaining}) للصنف (${barcode})`; break; }
        }
        if (returnRejectReason) {
          rejected.push({ eventId: rawId, reason: returnRejectReason });
          await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة مرتجع غير صالح للفاتورة ${originalInvoiceNo}: ${returnRejectReason}`, auth.companyCode);
          continue;
        }
        const returnSaleEntity = payload.Sale ?? payload.sale;
        if (returnSaleEntity && typeof returnSaleEntity === "object") {
          const computedSubtotal = returnItems.reduce((sum, i) => {
            const qty = Math.abs(Number(i.Quantity ?? i.quantity)) || 0;
            const unitPrice = Number(i.UnitPrice ?? i.unitPrice ?? i.Price ?? i.price);
            const lineTotal = Number.isFinite(unitPrice) ? qty * unitPrice : Math.abs(Number(i.Total ?? i.total) || 0);
            return sum + lineTotal;
          }, 0);
          const rawDeclaredTotal = returnSaleEntity.Total ?? returnSaleEntity.total ?? payload.Total;
          const declaredTotal = Number(rawDeclaredTotal ?? 0) || 0;
          const expectedTotal = roundMoney(computedSubtotal);
          let returnTotalRejectReason = null;
          if (rawDeclaredTotal !== undefined && rawDeclaredTotal !== null) {
            if (roundMoney(declaredTotal) < 0) returnTotalRejectReason = "إجمالي المرتجع لا يمكن أن يكون سالبًا";
            else if (computedSubtotal > 0 && Math.abs(expectedTotal - roundMoney(declaredTotal)) > 0.5) returnTotalRejectReason = `إجمالي المرتجع (${declaredTotal}) لا يطابق مجموع الأصناف (المتوقع ${expectedTotal})`;
          }
          if (returnTotalRejectReason) {
            rejected.push({ eventId: rawId, reason: returnTotalRejectReason });
            await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة مرتجع بإجمالي غير منطقي للفاتورة ${originalInvoiceNo}: ${returnTotalRejectReason}`, auth.companyCode);
            continue;
          }
        }
      }

      if ((type === "Sale" || type === "Return" || type === "Expense" || type === "ShopPurchase" || type === "TraderPayment") && op === "Create" && payload && typeof payload === "object") {
        const createdAtRaw = extractEventTimestamp(type, payload, null);
        const actorName = extractEventActor({ device_id: device }, payload);
        if (createdAtRaw) {
          const createdMs = Date.parse(createdAtRaw);
          if (Number.isFinite(createdMs)) {
            let startedMs = null, startedAtRawForLog = null, baselineKind = null;
            if (actorName) {
              const pseudoAuth = { companyCode: auth.companyCode, username: actorName, displayName: actorName };
              const openShift = await getOpenShiftForUser(env, pseudoAuth, branch);
              if (openShift) {
                startedMs = Date.parse(openShift.startedAt);
                startedAtRawForLog = openShift.startedAtRaw;
                baselineKind = `شفت ${actorName}`;
              }
            }
            if (startedMs === null || !Number.isFinite(startedMs)) {
              const branchBaseline = await getEarliestOpenShiftStartForBranch(env, auth.companyCode, branch);
              if (branchBaseline) {
                startedMs = branchBaseline.startedAtMs;
                startedAtRawForLog = new Date(branchBaseline.startedAtMs).toISOString();
                baselineKind = "أقرب شفت مفتوح في الفرع (لا يوجد اسم كاشير صالح أو شفت مفتوح له)";
              }
            }
            if (startedMs === null || !Number.isFinite(startedMs)) {
              const latestBoundary = await getLatestShiftBoundaryForBranch(env, auth.companyCode, branch);
              if (latestBoundary) {
                startedMs = latestBoundary.boundaryMs;
                startedAtRawForLog = new Date(latestBoundary.boundaryMs).toISOString();
                baselineKind = "آخر حدث شفت معروف في الفرع (لا يوجد شفت مفتوح إطلاقًا حاليًا)";
              }
            }
            if (startedMs !== null && Number.isFinite(startedMs) && (startedMs - createdMs) > SHIFT_FUTURE_TOLERANCE_MS) {
              rejected.push({ eventId: rawId, reason: "لا يمكن تسجيل عملية بتاريخ سابق على بدء الشفت الحالي - تحقق من ساعة الجهاز وتوقيته" });
              await log(env, branch, "restore-replay", type, 1, "blocked", `رفض استعادة ${type} بتاريخ سابق على بدء ${baselineKind} (${createdAtRaw} قبل ${startedAtRawForLog})`, auth.companyCode);
              continue;
            }
          }
        }
      }
    }

    const prefix = auth.companyCode + ":";
    const storedEventId = rawId.toUpperCase().startsWith(prefix.toUpperCase()) ? prefix + rawId.slice(prefix.length) : prefix + rawId;
    const exact = await env.DB.prepare("SELECT id FROM events WHERE company=? AND event_id=? LIMIT 1").bind(auth.companyCode, storedEventId).first();
    if (exact) { acceptedEventIds.push(rawId); skipped.push({ eventId: rawId, reason: "موجود بالفعل" }); continue; }

    const normalizedPayload = { ...payload };
    let held = 0;
    if (type === "Branch") {
      const code = String(payload.Code ?? payload.code ?? "").trim().toUpperCase();
      const name = String(payload.Name ?? payload.name ?? "").trim();
      if (!code || !name) { rejected.push({ eventId: rawId, reason: "بيانات الفرع غير مكتملة" }); continue; }
      const registered = await env.DB.prepare("SELECT code,name,active FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?")
        .bind(code, auth.companyCode).first();
      if (!registered) { rejected.push({ eventId: rawId, reason: "يجب تسجيل الفرع أولًا من حساب gold قبل مزامنة بياناته" }); continue; }
      normalizedPayload.Code = registered.code;
      normalizedPayload.Name = registered.name;
      normalizedPayload.IsActive = !!registered.active;
      if (!isGoldAdmin(auth)) held = 2;
    }
    if (type === "Product") {
      const barcode = String(payload.Barcode ?? payload.barcode ?? "").trim();
      const name = String(payload.Name ?? payload.name ?? "").trim();
      if (!barcode || !name) { rejected.push({ eventId: rawId, reason: "المنتج يحتاج اسمًا وباركود" }); continue; }
      // تقرير عاشر (ملاحظة صغيرة 4): سعر سالب أو بـ99 مليار كان يُقبل عند تعريف المنتج - فحوص
      // البيع نفسها بتحمي من ضرر مادي مباشر، لكن كتالوج فيه تعريفات منتجات سخيفة (سعر سالب أو فلكي)
      // بيبوّظ أي تقرير/شاشة بتعرض السعر المعتمد من الكتالوج مباشرة. سعر غير منطقي = رفض الحدث كله
      // بدل تخزين تعريف منتج فاسد (صفر مسموح - منتج بدون سعر معتمد بعد).
      const definedPriceRaw = payload.SalePrice ?? payload.salePrice ?? payload.Price ?? payload.price;
      if (definedPriceRaw !== undefined && definedPriceRaw !== null && definedPriceRaw !== "") {
        const definedPrice = Number(definedPriceRaw);
        if (typeof definedPriceRaw !== "number" && typeof definedPriceRaw !== "string") {
          rejected.push({ eventId: rawId, reason: "سعر المنتج غير صالح" }); continue;
        }
        if (!Number.isFinite(definedPrice) || definedPrice < 0 || definedPrice > MAX_REASONABLE_MONEY_AMOUNT) {
          rejected.push({ eventId: rawId, reason: `سعر المنتج (${definedPriceRaw}) غير منطقي - يجب أن يكون بين 0 و${MAX_REASONABLE_MONEY_AMOUNT}` });
          await log(env, branch, "push", type, 1, "blocked", `رفض تعريف منتج بسعر غير منطقي (${barcode}: ${definedPriceRaw})`, auth.companyCode);
          continue;
        }
      }
      const existingProductEvent = await env.DB.prepare(
        auth.role === "branch"
          ? "SELECT id,payload FROM events WHERE company=? AND entity_type='Product' AND json_valid(payload) AND (json_extract(payload,'$.Barcode')=? OR json_extract(payload,'$.barcode')=?) ORDER BY id DESC LIMIT 1"
          : "SELECT id,payload FROM events WHERE company=? AND entity_type='Product' AND held=0 AND json_valid(payload) AND (json_extract(payload,'$.Barcode')=? OR json_extract(payload,'$.barcode')=?) ORDER BY id DESC LIMIT 1"
      ).bind(auth.companyCode, barcode, barcode).first();
      const currentPrice = await env.DB.prepare("SELECT price FROM product_prices_by_company WHERE company_code=? AND barcode=?").bind(auth.companyCode, barcode).first();
      if (existingProductEvent) {
        const cloudPayload = eventPayload(existingProductEvent.payload);
        const cloudPrice = Number(currentPrice?.price ?? cloudPayload?.SalePrice ?? cloudPayload?.salePrice);
        if (Number.isFinite(cloudPrice)) {
          // Keep the current catalog event's metadata, but make its displayed price
          // agree with the authoritative price row (never with the restored old backup).
          const eventPrice = Number(cloudPayload?.SalePrice ?? cloudPayload?.salePrice);
          if (eventPrice !== cloudPrice) {
            cloudPayload.SalePrice = cloudPrice;
            if (Object.prototype.hasOwnProperty.call(cloudPayload, "salePrice")) cloudPayload.salePrice = cloudPrice;
            await env.DB.prepare("UPDATE events SET payload=? WHERE company=? AND id=?")
              .bind(JSON.stringify(cloudPayload), auth.companyCode, existingProductEvent.id).run();
          }
          normalizedPayload.SalePrice = cloudPrice;
          if (Object.prototype.hasOwnProperty.call(normalizedPayload, "salePrice")) normalizedPayload.salePrice = cloudPrice;
        }
        acceptedEventIds.push(rawId); skipped.push({ eventId: rawId, reason: "المنتج موجود في الكتالوج السحابي" }); continue;
      }
      if (currentPrice && Number.isFinite(Number(currentPrice.price))) {
        normalizedPayload.SalePrice = Number(currentPrice.price);
        if (Object.prototype.hasOwnProperty.call(normalizedPayload, "salePrice")) normalizedPayload.salePrice = Number(currentPrice.price);
      } else if (auth.role === "branch") {
        held = 1;
      } else {
        const price = Number(normalizedPayload.SalePrice ?? normalizedPayload.salePrice ?? 0);
        if (!Number.isFinite(price) || price < 0) { rejected.push({ eventId: rawId, reason: "سعر المنتج غير صالح" }); continue; }
      }
    }

    let businessDuplicate = null;
    if (type === "Sale" || type === "Return") {
      const sale = normalizedPayload.Sale ?? normalizedPayload.sale ?? normalizedPayload;
      const invoice = String(sale.InvoiceNo ?? sale.invoiceNo ?? sale.InvoiceNumber ?? sale.invoiceNumber ?? "").trim();
      if (invoice) businessDuplicate = await env.DB.prepare(
        "SELECT id FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type=? AND operation='Create' AND held=0 AND json_valid(payload) AND COALESCE(json_extract(payload,'$.Sale.InvoiceNo'),json_extract(payload,'$.sale.invoiceNo'),json_extract(payload,'$.InvoiceNo'),json_extract(payload,'$.invoiceNo'))=? LIMIT 1"
      ).bind(auth.companyCode, branch, type, invoice).first();
    } else if (type === "Purchase") {
      const purchase = normalizedPayload.Purchase ?? normalizedPayload.purchase ?? normalizedPayload;
      const invoice = String(purchase.InvoiceNo ?? purchase.invoiceNo ?? "").trim();
      if (invoice) businessDuplicate = await env.DB.prepare(
        "SELECT id FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Purchase' AND operation='Create' AND held=0 AND json_valid(payload) AND COALESCE(json_extract(payload,'$.Purchase.InvoiceNo'),json_extract(payload,'$.purchase.invoiceNo'))=? LIMIT 1"
      ).bind(auth.companyCode, branch, invoice).first();
    }
    if (!businessDuplicate && type === "Expense") {
      const expense = normalizedPayload.Expense ?? normalizedPayload.expense ?? normalizedPayload;
      const id = Number(expense.Id ?? expense.id ?? 0);
      if (id > 0) businessDuplicate = await env.DB.prepare(
        "SELECT id FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Expense' AND json_valid(payload) AND COALESCE(json_extract(payload,'$.Expense.Id'),json_extract(payload,'$.expense.id'),json_extract(payload,'$.Id'))=? LIMIT 1"
      ).bind(auth.companyCode, branch, id).first();
    } else if (!businessDuplicate && type === "Shift") {
      const shift = normalizedPayload.Shift ?? normalizedPayload.shift ?? normalizedPayload;
      const id = Number(shift.Id ?? shift.id ?? 0);
      const status = String(shift.Status ?? shift.status ?? "").trim();
      if (id > 0 && status) businessDuplicate = await env.DB.prepare(
        "SELECT id FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Shift' AND json_valid(payload) AND COALESCE(json_extract(payload,'$.Shift.Id'),json_extract(payload,'$.shift.id'),json_extract(payload,'$.Id'))=? AND UPPER(COALESCE(json_extract(payload,'$.Shift.Status'),json_extract(payload,'$.shift.status'),''))=UPPER(?) LIMIT 1"
      ).bind(auth.companyCode, branch, id, status).first();
    } else if (!businessDuplicate && type === "Branch") {
      const code = String(normalizedPayload.Code ?? normalizedPayload.code ?? "").trim().toUpperCase();
      if (code) businessDuplicate = await env.DB.prepare(
        "SELECT id FROM events WHERE company=? AND entity_type='Branch' AND json_valid(payload) AND UPPER(COALESCE(json_extract(payload,'$.Code'),json_extract(payload,'$.code'),''))=UPPER(?) LIMIT 1"
      ).bind(auth.companyCode, code).first();
    } else if (!businessDuplicate && type === "Transfer") {
      const reference = String(normalizedPayload.Reference ?? normalizedPayload.reference ?? "").trim();
      if (reference) businessDuplicate = await env.DB.prepare(
        "SELECT id FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Transfer' AND json_valid(payload) AND COALESCE(json_extract(payload,'$.Reference'),json_extract(payload,'$.reference'))=? LIMIT 1"
      ).bind(auth.companyCode, branch, reference).first();
    }

    if (businessDuplicate) {
      // Repair legacy sale return limits without changing the existing cloud invoice or
      // its returned quantity. INSERT OR IGNORE is safe to repeat.
      if (type === "Sale") {
        const sale = normalizedPayload.Sale ?? normalizedPayload.sale ?? normalizedPayload;
        const invoice = String(sale.InvoiceNo ?? sale.invoiceNo ?? "").trim();
        const items = Array.isArray(normalizedPayload.Items) ? normalizedPayload.Items : [];
        if (invoice) for (const item of items) {
          const barcode = String(item.Barcode ?? item.barcode ?? "").trim();
          const qty = Number(item.Quantity ?? item.quantity ?? 0);
          if (barcode && Number.isFinite(qty) && qty > 0) {
            await env.DB.prepare("INSERT OR IGNORE INTO mobile_return_balances(company_code,branch_code,invoice_no,barcode,sold_quantity,returned_quantity) VALUES(?,?,?,?,?,0)")
              .bind(auth.companyCode, branch, invoice, barcode, qty).run();
          }
        }
      }
      acceptedEventIds.push(rawId); skipped.push({ eventId: rawId, reason: "السجل موجود بالفعل؛ تم الحفاظ على سجل الخادم" }); continue;
    }

    const payloadText = JSON.stringify(normalizedPayload);
    const insert = await env.DB.prepare(
      "INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,?)"
    ).bind(storedEventId, auth.companyCode, branch, device || null, type, op, payloadText, created || null, now(), held).run();
    if (!(Number(insert.meta?.changes || 0) > 0)) {
      acceptedEventIds.push(rawId); skipped.push({ eventId: rawId, reason: "تم استقباله في طلب متزامن" }); continue;
    }

    if (type === "Product" && held === 0 && isGoldAdmin(auth)) {
      const barcode = String(normalizedPayload.Barcode ?? normalizedPayload.barcode).trim();
      const price = Number(normalizedPayload.SalePrice ?? normalizedPayload.salePrice ?? 0);
      await env.DB.prepare("INSERT OR IGNORE INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by) VALUES(?,?,?,?,?)")
        .bind(auth.companyCode, barcode, price, now(), auth.username || "gold").run();
    }
    if (type === "Product" && held === 1) {
      const barcode = String(normalizedPayload.Barcode ?? normalizedPayload.barcode).trim();
      const price = Number(normalizedPayload.SalePrice ?? normalizedPayload.salePrice ?? 0);
      const row = await env.DB.prepare("SELECT id FROM events WHERE company=? AND event_id=?").bind(auth.companyCode, storedEventId).first();
      await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,event_row,created_at) VALUES(?,?,?,?,?,?,'pending',?,?)")
        .bind(auth.companyCode, barcode, normalizedPayload.Name ?? normalizedPayload.name ?? null, null, price, branch, row?.id ?? null, now()).run();
    }

    if (type === "Sale" && op === "Create") {
      const sale = normalizedPayload.Sale ?? normalizedPayload.sale ?? normalizedPayload;
      const invoice = String(sale.InvoiceNo ?? sale.invoiceNo ?? "").trim();
      const items = Array.isArray(normalizedPayload.Items) ? normalizedPayload.Items : [];
      if (invoice) for (const item of items) {
        const barcode = String(item.Barcode ?? item.barcode ?? "").trim(), qty = Number(item.Quantity ?? item.quantity ?? 0);
        if (barcode && Number.isFinite(qty) && qty > 0) {
          await env.DB.prepare("INSERT OR IGNORE INTO mobile_return_balances(company_code,branch_code,invoice_no,barcode,sold_quantity,returned_quantity) VALUES(?,?,?,?,?,0)")
            .bind(auth.companyCode, branch, invoice, barcode, qty).run();
        }
      }
    } else if (type === "Return" && op === "Create") {
      const invoice = String(normalizedPayload.OriginalInvoiceNo ?? normalizedPayload.originalInvoiceNo ?? "").trim();
      const items = Array.isArray(normalizedPayload.Items) ? normalizedPayload.Items : [];
      if (invoice) for (const item of items) {
        const barcode = String(item.Barcode ?? item.barcode ?? "").trim(), qty = Math.abs(Number(item.Quantity ?? item.quantity ?? 0));
        if (barcode && Number.isFinite(qty) && qty > 0) {
          await env.DB.prepare("UPDATE mobile_return_balances SET returned_quantity=MIN(sold_quantity,returned_quantity+?) WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND invoice_no=? AND barcode=?")
            .bind(qty, auth.companyCode, branch, invoice, barcode).run();
        }
      }
    }
    acceptedEventIds.push(rawId);
  }
  for (const branchCode of touchedBranches) {
    await env.DB.prepare("UPDATE branches SET last_sync_ok=?,last_seen=?,last_error=NULL WHERE UPPER(code)=UPPER(?) AND company_code=?")
      .bind(now(), now(), branchCode, auth.companyCode).run();
  }
  const logBranch = auth.role === "branch" ? auth.code : String(list[0]?.branchCode ?? list[0]?.BranchCode ?? "");
  await log(env, logBranch, "restore-replay", null, acceptedEventIds.length, rejected.length ? "partial" : "ok",
    "مقبول " + acceptedEventIds.length + " · مكرر/محفوظ " + skipped.length + " · مرفوض " + rejected.length, auth.companyCode);
  return { status: 200, body: { accepted: acceptedEventIds.length, acceptedEventIds, skipped, rejected } };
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
  const target = await env.DB.prepare("SELECT code,active FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(branch, auth.companyCode).first();
  if ((target && !target.active) || (!target && !(branch.toUpperCase() === "MAIN" && auth.companyCode === "MAIN"))) {
    return { status: 403, body: { error: "الفرع غير مسجل أو موقوف ضمن الشركة الحالية" } };
  }
  const rs = await env.DB.prepare(
    "SELECT id,event_id,company,branch_code,device_id,entity_type,operation,payload,created_at FROM events WHERE company=? AND id>? AND held=0 AND (" +
    // Product/Branch are shared, company-wide catalog data, not branch-scoped business
    // events — every branch needs every Product regardless of which branch created it.
    // Previously this only pulled them when branch_code DIFFERED from the requesting
    // branch, so a Product created by a Manager/Cashier mobile account (whose events are
    // stored under their own specific branch_code, not "CENTRAL") was silently invisible
    // to every Windows device AT THAT SAME BRANCH. Now it pulls Product/Branch regardless
    // of branch, excluding only the originating device itself.
    "(entity_type IN ('Product','Branch') AND COALESCE(device_id,'')<>?)" +
    " OR " +
    "(UPPER(branch_code)<>UPPER(?) AND entity_type='Transfer' AND UPPER(COALESCE(json_extract(payload,'$.ToBranchCode'),''))=UPPER(?))" +
    " OR " +
    // The clause above only reaches the DESTINATION branch's devices. A Transfer's own
    // originating branch (branch_code = the requesting branch) never matched it (it requires
    // branch_code<>requesting branch), so other devices/registers back at the SENDING branch
    // never learned the transfer happened at all - their own stock count stayed stale. Mirror
    // the Sale/Return/Purchase same-branch pattern so the sending branch's own siblings also
    // receive it.
    "(entity_type='Transfer' AND UPPER(branch_code)=UPPER(?) AND COALESCE(device_id,'')<>?)" +
    " OR " +
    "(entity_type='StockDelta' AND UPPER(branch_code)=UPPER(?) AND COALESCE(device_id,'')<>?)" +
    " OR " +
    // A StockAdjustment created by a mobile device at this same branch (e.g. inventory
    // count correction) must also reach this branch's Windows installation, the same way
    // a StockDelta already does. Without this, mobile-originated stock adjustments were
    // silently invisible to Windows.
    "(entity_type='StockAdjustment' AND UPPER(branch_code)=UPPER(?) AND COALESCE(device_id,'')<>?)" +
    " OR " +
    // A Purchase (receiving invoice) or a PurchaseEdit created from a different device at
    // the same branch (another Windows register, or the mobile/web admin tool) changes
    // local stock and must reach every other Windows installation at that branch, the
    // same way StockAdjustment/StockDelta already do. Without this, a purchase entered on
    // one register was silently invisible to every other register at the same branch.
    "(entity_type IN ('Purchase','PurchaseEdit') AND UPPER(branch_code)=UPPER(?) AND COALESCE(device_id,'')<>?)" +
    " OR " +
    // A Return (refund) recorded from a mobile device at this same branch restores stock
    // just like a Purchase does, and was entirely absent from this filter — a mobile
    // return never reached Windows's local stock count at all.
    "(entity_type='Return' AND UPPER(branch_code)=UPPER(?) AND COALESCE(device_id,'')<>?)" +
    " OR " +
    // A Sale recorded on another Windows register (or the mobile/web POS) at this same
    // branch deducts from the same shared warehouse, so every other device at this branch
    // must receive it too, or its local stock count drifts out of sync with reality. The
    // owner explicitly confirmed this: when several registers share one physical warehouse,
    // the available quantity must be identical on every device.
    "(entity_type='Sale' AND UPPER(branch_code)=UPPER(?) AND COALESCE(device_id,'')<>?)" +
    " OR " +
    // مراجعة خارجية رابعة (موحَّدة، بند 6/7): المصروفات العامة وشراء المحل ودفعات التجار (كلها
    // ترسل من ويندوز بـ EntityType="Expense") وكذلك فتح/إغلاق الشفت ("Shift") كانا مستبعدين
    // تمامًا من هذا المرشّح - أي جهاز/كاشير تاني بنفس الفرع ما كانش يستقبلهم خالص، فمصروفات
    // وشفتات الزملاء كانت غير مرئية تمامًا على باقي أجهزة نفس الفرع. أُضيفا الآن بنفس نمط
    // Sale/Return/Purchase أعلاه بالظبط.
    // "ShopPurchase"/"TraderPayment" مضافان هنا كمان (بند 6/7): الموبايل بيبعتهم كـEntityType
    // مستقل (على عكس ويندوز اللي بيبعتهم كـ"Expense") - كانا غير موجودين في هذا المرشّح خالص.
    "(entity_type IN ('Expense','Shift','ShopPurchase','TraderPayment') AND UPPER(branch_code)=UPPER(?) AND COALESCE(device_id,'')<>?)" +
    ") ORDER BY id LIMIT 200"
  ).bind(auth.companyCode, after, deviceId, branch, branch, branch, deviceId, branch, deviceId, branch, deviceId, branch, deviceId, branch, deviceId, branch, deviceId, branch, deviceId).all();
  // ملحوظة: الاستعلام فوق بيحتاج 19 قيمة مربوطة بالظبط بنفس ترتيب علامات الاستفهام (؟) في النص -
  // آخر اثنين (branch, deviceId) خاصين بشرط Expense/Shift المُضاف أعلاه، وهما فعلاً آخر قيمتين في
  // .bind() فوق. أي بند جديد يُضاف هنا لازم يتسجّل في .bind() في نفس اللحظة بنفس الترتيب، وإلا
  // تتحرك باقي القيم لمكان غلط (نفس الخطأ المذكور في تعليق AuthAndSyncServices.SyncOnceAsync عن
  // نسيان إضافة بند جديد في مكانين).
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
    "SELECT id,event_id,entity_type,created_at,payload FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type IN ('Purchase','PurchaseEdit','Expense','ShopPurchase','TraderPayment') AND held=0 AND substr(COALESCE(created_at,received_at),1,10)=? ORDER BY id DESC"
  ).bind(auth.companyCode, branch, today).all();
  let todayExpenses = 0, todayShopPurchases = 0, todayTraderPayments = 0, purchaseInvoices = 0, purchaseItems = 0, todayPurchasesTotal = 0;
  const latestTodayPurchases = new Map();
  for (const row of (todayOps.results || [])) {
    let p;
    try { p = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload; } catch { continue; }

    if (row.entity_type === "Purchase" || row.entity_type === "PurchaseEdit") {
      const entity = p?.Purchase || p?.purchase || p || {};
      const invoice = String(entity.InvoiceNo || entity.invoiceNo || "").trim();
      const invoiceDate = String(entity.CreatedAt || entity.createdAt || row.created_at || "").slice(0, 10);
      if (invoiceDate === today) {
        const key = invoice || String(row.event_id || row.id);
        if (!latestTodayPurchases.has(key)) latestTodayPurchases.set(key, { entity, payload: p });
      }
      continue;
    }

    const entity = row.entity_type === "Expense" ? (p?.Expense || p?.expense || p || {}) : p || {};
    const amount = Number(entity.Amount ?? entity.amount ?? entity.Total ?? entity.total ?? 0);
    if (row.entity_type === "ShopPurchase" && Number.isFinite(amount)) {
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
  for (const { entity, payload } of latestTodayPurchases.values()) {
    purchaseInvoices++;
    const total = Number(entity.Total ?? entity.total ?? 0);
    if (Number.isFinite(total)) todayPurchasesTotal += total;
    for (const item of (Array.isArray(payload?.Items) ? payload.Items : (Array.isArray(payload?.items) ? payload.items : []))) {
      const quantity = Number(item.Quantity ?? item.quantity ?? 0);
      if (Number.isFinite(quantity)) purchaseItems += quantity;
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
    const rowStatus = String(entity.Status || entity.status || "").trim().toLowerCase();
    // مراجعة خارجية سادسة: عداد "الشفتات اللي بدأت النهارده" كان بيعتمد على Operation="Start"
    // بس، فشفتات الويندوز (Operation="Upsert") ما كانتش بتتحسب في هذا الملخص إطلاقًا.
    const startedToday = String(entity.StartedAt || entity.startedAt || "").slice(0, 10) === today;
    if ((row.operation === "Start" || (row.operation === "Upsert" && rowStatus !== "closed")) && startedToday) shiftsStarted++;
    const shiftObj = {
      userName: String(p?.UserName || p?.userName || ""),
      status: String(entity.Status || entity.status || (row.operation === "Close" ? "Closed" : "Open")),
      startedAt: String(entity.StartedAt || entity.startedAt || ""),
      closedAt: String(entity.ClosedAt || entity.closedAt || ""),
      cashSales: Number(entity.CashSales ?? entity.cashSales ?? 0),
      cardSales: Number(entity.CardSales ?? entity.cardSales ?? 0),
      traderPayments: Number(entity.TraderPayments ?? entity.traderPayments ?? 0),
      shopPurchases: Number(entity.ShopPurchases ?? entity.shopPurchases ?? 0),
      generalExpenses: Number(entity.GeneralExpenses ?? entity.generalExpenses ?? 0),
      otherExpenses: Number(entity.OtherExpenses ?? entity.otherExpenses ?? entity.GeneralExpenses ?? entity.generalExpenses ?? 0),
      generalExpensesTotal: Number(entity.GeneralExpensesTotal ?? entity.generalExpensesTotal ?? (Number(entity.TraderPayments ?? entity.traderPayments ?? 0) + Number(entity.ShopPurchases ?? entity.shopPurchases ?? 0))),
      totalExpenses: Number(entity.TotalExpenses ?? entity.totalExpenses ?? (Number(entity.TraderPayments ?? entity.traderPayments ?? 0) + Number(entity.ShopPurchases ?? entity.shopPurchases ?? 0) + Number(entity.GeneralExpenses ?? entity.generalExpenses ?? 0))),
      netAfterExpenses: Number(entity.NetAfterExpenses ?? entity.netAfterExpenses ?? (Number(entity.CashSales ?? entity.cashSales ?? 0) + Number(entity.CardSales ?? entity.cardSales ?? 0) - Number(entity.TraderPayments ?? entity.traderPayments ?? 0) - Number(entity.ShopPurchases ?? entity.shopPurchases ?? 0) - Number(entity.GeneralExpenses ?? entity.generalExpenses ?? 0)))
    };
    if (!latestShift) latestShift = shiftObj;
    if (!userLatestShift && actorMatchesUser(shiftObj.userName, auth.username, auth.displayName)) {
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

const MOBILE_READ_TYPES = new Set(["Product", "Sale", "Return", "Purchase", "PurchaseEdit", "Expense", "Shift", "Transfer", "StockAdjustment", "ShopPurchase", "TraderPayment"]);
const MOBILE_WRITE_TYPES = new Set(["Product", "Sale", "Purchase", "PurchaseEdit", "Expense", "Shift", "Transfer", "StockAdjustment", "ShopPurchase", "TraderPayment"]);
function eventPayload(value) { try { return typeof value === "string" ? JSON.parse(value) : value; } catch { return {}; } }

function normalizeIsoComparable(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  // Parse as an actual instant first so an explicit UTC "Z" suffix or a numeric
  // timezone offset (eg. the Windows desktop app serializing DateTime.Now, which is
  // local time, as "...+02:00") is correctly converted to a true UTC instant before
  // comparison. Without this, a Windows-originated timestamp with a "+02:00" offset
  // was silently truncated as if its local wall-clock digits were already UTC,
  // making every desktop-reported time read as hours later than it truly was in UTC
  // terms whenever it was compared against a mobile- or server-generated UTC time
  // (eg. shift-scoping filters) — the same class of bug fixed in the test fixtures,
  // but able to occur for real across device types in production.
  // A string with no timezone info at all keeps the previous assumption that it is
  // already UTC (this Worker always runs in UTC, so Date.parse treats it that way too).
  const ms = Date.parse(s);
  if (!Number.isNaN(ms)) {
    return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
  }
  const cleaned = s.replace("T", " ").replace(/Z$/i, "");
  return cleaned.length >= 19 ? cleaned.slice(0, 19) : cleaned;
}

function extractEventTimestamp(entityType, p, fallbackCreatedAt) {
  const sale = p?.Sale || p?.sale || {};
  const expense = p?.Expense || p?.expense || {};
  const purchase = p?.Purchase || p?.purchase || {};
  const shift = p?.Shift || p?.shift || {};
  // تقرير الفحص العميق (اثنا عشر، ملاحظة 1): "ShopPurchase" و"TraderPayment" ما كانش ليهم فرع خاص
  // هنا زي "Expense" - لو جهاز بعتهم كنوع حدث مستقل فعلًا (مش ملفوفين كـ"Expense" بوصف نصي، زي
  // ما برنامج الويندوز الحقيقي بيعملها) وكان تاريخهم متحط جوه كائن ShopPurchase/TraderPayment
  // نفسه (مش على مستوى الحدث الأعلى)، الفرع العام تحت كان بيدوّر بس على p?.CreatedAt فيفشل
  // يلاقيه، وفحص التاريخ القديم كان يتخطّى بصمت. أضفنا نفس المنطق المطبَّق على Expense هنا.
  const shopPurchase = p?.ShopPurchase || p?.shopPurchase || {};
  const traderPayment = p?.TraderPayment || p?.traderPayment || {};
  const raw = entityType === "Sale" || entityType === "Return"
    ? (sale.CreatedAt || sale.createdAt || p?.CreatedAt || p?.createdAt || fallbackCreatedAt)
    : entityType === "Expense"
      ? (expense.CreatedAt || expense.createdAt || p?.CreatedAt || p?.createdAt || fallbackCreatedAt)
      : entityType === "ShopPurchase"
        ? (shopPurchase.CreatedAt || shopPurchase.createdAt || p?.CreatedAt || p?.createdAt || fallbackCreatedAt)
        : entityType === "TraderPayment"
          ? (traderPayment.CreatedAt || traderPayment.createdAt || p?.CreatedAt || p?.createdAt || fallbackCreatedAt)
          : entityType === "Purchase" || entityType === "PurchaseEdit"
            ? (purchase.CreatedAt || purchase.createdAt || p?.CreatedAt || p?.createdAt || fallbackCreatedAt)
            : entityType === "Shift"
              ? (shift.StartedAt || shift.startedAt || shift.ClosedAt || shift.closedAt || p?.CreatedAt || p?.createdAt || fallbackCreatedAt)
              : (p?.CreatedAt || p?.createdAt || fallbackCreatedAt);
  return normalizeIsoComparable(raw || fallbackCreatedAt || "");
}

function extractEventActor(row, p) {
  const sale = p?.Sale || p?.sale || {};
  const expense = p?.Expense || p?.expense || {};
  const purchase = p?.Purchase || p?.purchase || {};
  const shopPurchase = p?.ShopPurchase || p?.shopPurchase || {};
  const traderPayment = p?.TraderPayment || p?.traderPayment || {};
  const rawDevice = String(row?.device_id || "").trim();
  const deviceUser = rawDevice.startsWith("android:") ? rawDevice.slice(8).trim() : "";
  return String(
    sale.CashierName || sale.cashierName ||
    p?.CashierName || p?.cashierName ||
    p?.EmployeeName || p?.employeeName ||
    p?.UserName || p?.userName ||
    expense.UserName || expense.userName ||
    purchase.UserName || purchase.userName ||
    shopPurchase.UserName || shopPurchase.userName ||
    traderPayment.UserName || traderPayment.userName ||
    deviceUser || ""
  ).trim();
}

function actorMatchesUser(actor, ...targets) {
  const normActor = String(actor || "").trim().toLowerCase();
  if (!normActor) return false;
  return targets.some(t => {
    const clean = String(t || "").trim().toLowerCase();
    return clean.length > 0 && clean === normActor;
  });
}

// Row budget for the Shift-event scan below. This is shared across EVERY cashier/manager at the
// branch (not just the calling user) because the match is done in JS after fetch, not in SQL —
// a busy multi-cashier branch could otherwise exhaust a small budget before ever reaching the
// calling user's own Shift events. Raised well above any realistic per-branch Shift-event volume
// (one Start+Close pair per cashier per day); if it is ever still exhausted, that is logged below
// so the gap is visible instead of silently returning "no open shift".
const SHIFT_SCAN_LIMIT = 3000;

// مراجعة خارجية رابعة (موحَّدة، بند 10): رفع SHIFT_SCAN_LIMIT في مراجعة سابقة قلّل احتمال القطع
// لكن ما ألغاهوش - فرع نشط جدًا بعدد كاشيرات/أحداث Shift كبير كان ممكن يتجاوز حتى الحد المرفوع،
// فيفشل العثور على آخر شفت لمستخدم معيّن (قديم نسبيًا) بصمت رغم وجوده فعليًا في الجدول. اتصلح
// بترقيم صفحات حقيقي (pagination): بدل استعلام واحد بحد أقصى، نلف على صفحات متتالية بالترتيب
// التنازلي (الأحدث فالأقدم) لحد ما نلاقي النتيجة أو نوصل لآخر الجدول فعليًا - فمفيش بيانات حقيقية
// تُفقد أبدًا، فقط عدد أكبر من طلبات القاعدة لو الفرع كان نشطًا جدًا فعلًا. حد وقائي أقصى مطلق
// (MAX_PAGES) موجود فقط لمنع حلقة بلا نهاية في حالة بيانات غير واقعية الحجم، ويُسجَّل بوضوح لو اتوصله.
async function getOpenShiftForUser(env, auth, branch) {
  if (!branch || branch === "ALL") return null;
  const PAGE_SIZE = SHIFT_SCAN_LIMIT;
  const MAX_PAGES = 200; // حد وقائي مطلق: حتى 600,000 حدث Shift لفرع واحد قبل التوقف مع تسجيل واضح
  let cursorId = null;
  // تقرير رابع عشر (بند 7 - مرساة "إعادة الإرسال"): الكود القديم كان بيرجع عند أول صف "فتح" يلاقيه
  // (الأحدث id بترتيب DESC) فورًا - يعني لو فيه أكتر من صف "فتح" متتابع لنفس المستخدم بلا إقفال
  // بينهم (فتح حقيقي، ثم فتح تاني - سواء إعادة إرسال شرعية بعد تعطّل الجهاز، أو حدث مُلفَّق بتاريخ
  // بدء قريب من الحقيقي عمدًا عشان يمر من فحص التسامح الزمني في handlePush)، الدالة كانت بترجع
  // الصف الأحدث (الأعلى id) كـ"المرساة". المرساة دي بعدين بتُستخدم كحد فاصل (id>startRowId) في
  // calculateShiftTotalsForUser - فأي بيع حقيقي حصل *قبل* هذا الصف المُلفَّق (لكن بعد بداية الشفت
  // الحقيقية) بيتقصّى من الإجمالي بالكامل، حتى لو تاريخ بدء الصف المُلفَّق قريب (فرق أقل من 60 ثانية)
  // من تاريخ بدء الشفت الحقيقي. الإصلاح: بدل الاعتماد على تاريخ بدء الشفت (حقل نصي يقدر أي حد يملي
  // فيه أي قيمة)، المرساة الحقيقية دلوقتي هي أقدم صف "فتح" متتابع (أصغر id) في نفس السلسلة المفتوحة
  // الحالية لهذا المستخدم - أي صف "فتح" لاحق (أعلى id) بنفس السلسلة (بغض النظر عن قرب تاريخه) محتفَظ
  // بيه كحدث مسجَّل في السجل، لكنه مايعدّلش المرساة المُستخدمة فعليًا لأي حساب أو فحص. السلسلة
  // بتتوقف فقط عند أول صف "مُقفل" حقيقي لنفس المستخدم (أو نهاية الجدول).
  let earliestOpen = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const rs = cursorId == null
      ? await env.DB.prepare(
          "SELECT id,operation,device_id,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Shift' AND held=0 ORDER BY id DESC LIMIT ?"
        ).bind(auth.companyCode, branch, PAGE_SIZE).all()
      : await env.DB.prepare(
          "SELECT id,operation,device_id,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Shift' AND held=0 AND id<? ORDER BY id DESC LIMIT ?"
        ).bind(auth.companyCode, branch, cursorId, PAGE_SIZE).all();
    const rows = rs.results || [];
    if (rows.length === 0) return earliestOpen; // وصلنا لآخر الجدول فعليًا
    for (const row of rows) {
      const p = eventPayload(row.payload);
      const shift = p?.Shift || p?.shift || {};
      const shiftUser = String(p?.UserName || p?.userName || "").trim();
      const deviceActor = String(row.device_id || "").startsWith("android:") ? String(row.device_id).slice(8).trim() : "";
      const matches = actorMatchesUser(shiftUser, auth.username, auth.displayName) ||
        (!shiftUser && actorMatchesUser(deviceActor, auth.username, auth.displayName));
      if (!matches) continue;
      const status = String(shift.Status || shift.status || "").trim().toLowerCase();
      // مراجعة خارجية سادسة أكّدت (بالتجربة على سيرفر حي): برنامج الويندوز بيبعت فتح وإغلاق
      // الشفت كـ Operation="Upsert" مع Shift.Status="Open"/"Closed" (مش "Start"/"Close" زي
      // اتفاقية الموبايل). كان الكود هنا بيتجاهل أي حدث "Upsert" تمامًا (بيعتبره مش شفت مفتوح
      // فورًا، حتى لو كان فعلًا مفتوحًا)، فشفت اتفتح من الويندوز ما كانش بيتعرّف عليه الموبايل
      // كشفت مفتوح أصلًا - ممكن يرفض بيع/مصروف من الموبايل، أو يسمح بفتح شفت تاني رغم وجود واحد
      // شغال فعلًا. نفس المنطق صالح للاتفاقيتين: "Start" دايمًا يعتبر فتح، و"Upsert" يعتبر فتح
      // طالما حالته مش "Closed".
      const isOpenRow = (row.operation === "Start" || row.operation === "Upsert") && status !== "closed";
      if (isOpenRow) {
        const startedAtRaw = String(shift.StartedAt || shift.startedAt || row.created_at || "");
        // id الصف نفسه (ترقيم events التلقائي أحادي الاتجاه وبلا تعادل) بيتبعت مع النتيجة - بند 6،
        // مراجعة تاسعة، تفاصيل الاستخدام في calculateShiftTotalsForUser تحت. بنكمّل المسح للخلف
        // (مش بنرجع فورًا) عشان نلاقي أقدم صف فتح متتابع في نفس السلسلة (بند 7 أعلاه).
        earliestOpen = { id: row.id, startedAt: normalizeIsoComparable(startedAtRaw), startedAtRaw };
        continue;
      }
      return earliestOpen; // أول صف "مُقفل" حقيقي لنفس المستخدم = نهاية السلسلة المفتوحة الحالية
    }
    if (rows.length < PAGE_SIZE) return earliestOpen; // آخر صفحة فعليًا (أقل من حجم صفحة كامل)
    cursorId = rows[rows.length - 1].id;
  }
  await log(env, branch, "pull", "Shift", MAX_PAGES * PAGE_SIZE, "partial", `getOpenShiftForUser لم يعثر على نهاية السلسلة المفتوحة لـ ${auth.username} بعد فحص ${MAX_PAGES * PAGE_SIZE} حدث Shift (حد وقائي مطلق) - حجم بيانات غير معتاد لهذا الفرع، راجع الأمر يدويًا.`, auth.companyCode);
  return earliestOpen;
}

// مراجعة خارجية تاسعة (تجربة حية، بند 5): فحص التاريخ القديم للويندوز (أسفل، في handlePush) كان
// بيعتمد بالكامل على اسم كاشير اختياري داخل الفاتورة/الحدث نفسه - لو الاسم فاضي، أو كان اسم شخص
// ملوش شفت مفتوح أصلًا (مدير مثلًا)، الفحص كان بيتخطّى بالكامل (لا رفض). هنا بنوفّر خط دفاع احتياطي:
// أقرب (أبكر) وقت بدء بين كل الشفتات المفتوحة حاليًا في الفرع ككل، بغضّ النظر عن صاحبها - يُستخدم
// كخط أساس للمقارنة لما مفيش اسم مذكور أو الاسم المذكور ملوش شفت مفتوح نقدر نلاقيه. المنطق: لو
// الحدث بتاريخ أقدم من بداية أقدم شفت مفتوح حاليًا في الفرع، فهو بالتأكيد قبل بداية أي شفت نشط الآن.
async function getEarliestOpenShiftStartForBranch(env, companyCode, branch) {
  if (!branch || branch === "ALL") return null;
  const PAGE_SIZE = SHIFT_SCAN_LIMIT;
  const MAX_PAGES = 200;
  let cursorId = null;
  const seenUsers = new Set();
  let earliestMs = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const rs = cursorId == null
      ? await env.DB.prepare(
          "SELECT id,operation,device_id,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Shift' AND held=0 ORDER BY id DESC LIMIT ?"
        ).bind(companyCode, branch, PAGE_SIZE).all()
      : await env.DB.prepare(
          "SELECT id,operation,device_id,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Shift' AND held=0 AND id<? ORDER BY id DESC LIMIT ?"
        ).bind(companyCode, branch, cursorId, PAGE_SIZE).all();
    const rows = rs.results || [];
    if (rows.length === 0) break;
    for (const row of rows) {
      const p = eventPayload(row.payload);
      const shift = p?.Shift || p?.shift || {};
      const deviceActor = String(row.device_id || "").startsWith("android:") ? String(row.device_id).slice(8).trim() : "";
      const shiftUser = (String(p?.UserName || p?.userName || "").trim() || deviceActor || `#${row.id}`).toLowerCase();
      // أحدث حدث Shift لكل مستخدم (بترتيب id تنازلي) هو اللي يحدد حالته الحالية - أي حدث أقدم لنفس
      // المستخدم يُتجاهل حتى لا نخطئ شفتًا مُغلقًا فعلًا كأنه ما زال مفتوحًا.
      if (seenUsers.has(shiftUser)) continue;
      seenUsers.add(shiftUser);
      const status = String(shift.Status || shift.status || "").trim().toLowerCase();
      const isOpenRow = (row.operation === "Start" || row.operation === "Upsert") && status !== "closed";
      if (isOpenRow) {
        const startedAtRaw = String(shift.StartedAt || shift.startedAt || row.created_at || "");
        const startedMs = Date.parse(normalizeIsoComparable(startedAtRaw));
        if (Number.isFinite(startedMs) && (earliestMs === null || startedMs < earliestMs)) earliestMs = startedMs;
      }
    }
    if (rows.length < PAGE_SIZE) break;
    cursorId = rows[rows.length - 1].id;
  }
  return earliestMs === null ? null : { startedAtMs: earliestMs };
}

// تقرير عاشر (مراجعة عميقة): فحص التاريخ الرجعي (بند 7 + استكمال بندي 3/5 سابقًا) كان بيعتمد على
// (أ) الشفت المفتوح لنفس الشخص، وإلا (ب) أقرب شفت مفتوح في الفرع ككل - لكن لو الفرع مفيش فيه أي
// شفت مفتوح إطلاقًا في اللحظة دي (كل الشفتات مقفولة، أو محدش فتح شفت أصلًا)، الاتنين بيرجعوا null
// فيتجاهَل الفحص كليًا بصمت - يعني أي حد يقفل كل الشفتات، يبعت حدث بتاريخ قديم (مصروف/مشترى
// محل/دفعة تاجر)، وبعدين يفتح شفت جديد عادي = الحدث يعدي من غير أي رفض. الحل: أضِف طبقة احتياطية
// ثالثة تعتمد على آخر حدث Shift حصل في الفرع (مفتوح أو مقفول، أيهما أحدث) كخط أساس أخير - أي عملية
// لازم تتأرخ بعد آخر حدث شفت معروف في هذا الفرع، سواء فيه شفت مفتوح دلوقتي أو لأ.
async function getLatestShiftBoundaryForBranch(env, companyCode, branch) {
  if (!branch || branch === "ALL") return null;
  const row = await env.DB.prepare(
    "SELECT operation,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Shift' AND held=0 ORDER BY id DESC LIMIT 1"
  ).bind(companyCode, branch).first();
  if (!row) return null;
  const p = eventPayload(row.payload);
  const shift = p?.Shift || p?.shift || {};
  const raw = row.operation === "Close"
    ? String(shift.ClosedAt || shift.closedAt || row.created_at || "")
    : String(shift.StartedAt || shift.startedAt || row.created_at || "");
  const ms = Date.parse(normalizeIsoComparable(raw));
  return Number.isFinite(ms) ? { boundaryMs: ms } : null;
}

async function calculateShiftTotalsForUser(env, auth, branch, startedAt, startRowId) {
  const startMs = new Date(startedAt || "").getTime();
  if (!Number.isFinite(startMs)) return { cashSales: 0, cardSales: 0, traderPayments: 0, shopPurchases: 0, generalExpenses: 0, otherExpenses: 0, totalExpenses: 0 };
  // مراجعة خارجية تاسعة (تجربة حية، بند 6 - ازدواج محاسبي): المقارنة الأصلية كانت تعتمد بالكامل على
  // الطابع الزمني (مقرَّب لأقرب ثانية كاملة عمدًا - راجع التعليق تحت)، فلما شفت بيتقفل وواحد جديد
  // بيتفتح في نفس الثانية بالظبط، بيع حصل فعلًا *قبل* الإقفال (واتحسب في تقرير الشفت القديم) كان
  // بيتحسب *تاني* في تقرير الشفت الجديد لأن طابعه الزمني المقرَّب بيقع في نفس الثانية اللي بدأ فيها
  // الشفت الجديد. الحل: id الصف في events ترقيم تلقائي أحادي الاتجاه وبلا تعادل أبدًا (على عكس
  // الطابع الزمني)، فهو حد فاصل حقيقي 100% بين "قبل بداية هذا الشفت" و"بعدها" - نستخدمه كفاصل أساسي
  // (id > startRowId) لما يكون متاحًا، بدل الاعتماد على الطابع الزمني المقرَّب وحده.
  const useRowIdBoundary = Number.isFinite(startRowId);
  // Event timestamps go through normalizeIsoComparable, which truncates to whole-second
  // precision (no milliseconds). startMs above keeps full millisecond precision from the
  // shift's raw StartedAt. Comparing them directly would wrongly exclude a legitimate
  // event that truly happened after shift-open but within the same whole second (eg. shift
  // opens at 10:00:05.800, a sale posts at 10:00:05.950 — the sale's truncated stamp reads
  // 10:00:05.000, which is "before" startMs). We cannot recover sub-second ordering from a
  // truncated stamp, so we floor startMs to the start of its own second for this comparison
  // only, which means we never drop a real same-second event from the shift total.
  const startMsFloored = Math.floor(startMs / 1000) * 1000;
  // created_at is stored verbatim from whichever device produced the event: Windows emits
  // its local-offset form (e.g. "...+02:00"), web/mobile always emit UTC "...Z". A raw
  // lexicographic >=? comparison across these two shapes is unsound — a later UTC instant
  // can sort "smaller" than an earlier one once the offset digits differ — and can silently
  // DROP genuine in-shift events from the totals rather than just letting extra ones through.
  // So the SQL filter only uses the date prefix (shared by both shapes) with a safety margin
  // wide enough to absorb any realistic timezone offset, and the precise cutoff is enforced
  // below in JS against each row's own normalized/extracted timestamp, which is already
  // timezone-aware.
  const marginFloorDate = new Date(startMsFloored - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  // مراجعة خارجية رابعة (موحَّدة، بند 10): رفع SHIFT_TOTALS_SCAN_LIMIT في مراجعة سابقة قلّل
  // احتمال القطع لكن ما ألغاهوش - فرع نشط جدًا كان ممكن يتجاوز حتى الحد المرفوع، فتُحسب إجماليات
  // الشفت من جزء من الأحداث فقط بصمت (نقصان حقيقي في صندوق/مبيعات الشفت المعروضة). اتصلح بترقيم
  // صفحات حقيقي: نلف على كل الأحداث منذ بداية النافذة الزمنية صفحة فصفحة (بترتيب تصاعدي بالـid)
  // لحد ما نستنفذها فعليًا، فمفيش حدث حقيقي داخل الشفت يُستبعد من الإجمالي مهما كان عدد الأحداث.
  const PAGE_SIZE = 100000; // نفس الحجم القديم كحجم صفحة واحدة بس، مش حد أقصى كلي
  const MAX_PAGES = 100; // حد وقائي مطلق: حتى 10 ملايين حدث لفرع واحد قبل التوقف مع تسجيل واضح
  let cashSales = 0, cardSales = 0, traderPayments = 0, shopPurchases = 0, otherExpenses = 0;
  let cursorId = 0;
  let totalScanned = 0;
  let exhaustedSafetyLimit = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const rs = await env.DB.prepare(
      "SELECT id,entity_type,operation,device_id,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND held=0 AND id>? AND substr(COALESCE(created_at,received_at),1,10)>=? ORDER BY id ASC LIMIT ?"
    ).bind(auth.companyCode, branch, cursorId, marginFloorDate, PAGE_SIZE).all();
    const rows = rs.results || [];
    if (rows.length === 0) break; // وصلنا لآخر الجدول فعليًا
    totalScanned += rows.length;
    for (const row of rows) {
      const p = eventPayload(row.payload);
      if (useRowIdBoundary) {
        // الفاصل الدقيق (بند 6 أعلاه): أي حدث بـid أقل من أو يساوي id حدث بداية هذا الشفت نفسه
        // يخص بالتأكيد ما قبله (شفت سابق أو نقطة زمنية قبل البدء)، بغضّ النظر عن تطابق الطابع
        // الزمني المقرَّب. هذا يمنع احتساب نفس الحدث مرتين عبر حدي شفتين متتاليين فتحا/أُغلقا في
        // نفس الثانية.
        if (row.id <= startRowId) continue;
      } else {
        const stamp = extractEventTimestamp(row.entity_type, p, row.created_at);
        const eventMs = new Date(stamp || row.created_at || "").getTime();
        if (!Number.isFinite(eventMs) || eventMs < startMsFloored) continue;
      }
      const actor = extractEventActor(row, p);
      if (!actorMatchesUser(actor, auth.username, auth.displayName)) continue;

      if (row.entity_type === "Sale" || row.entity_type === "Return") {
        if (row.entity_type === "Sale" && row.operation !== "Create") continue;
        const sale = p?.Sale || p?.sale || p || {};
        const total = Math.abs(Number(sale.Total ?? sale.total ?? 0));
        if (!Number.isFinite(total)) continue;
        const isReturn = row.entity_type === "Return" || sale.IsReturn === true || sale.isReturn === true;
        const sign = isReturn ? -1 : 1;
        const method = String(sale.PaymentMethod || sale.paymentMethod || "Cash").trim().toLowerCase();
        if (method === "card") cardSales += sign * total;
        else cashSales += sign * total;
        continue;
      }

      if (row.entity_type === "ShopPurchase" || row.entity_type === "TraderPayment" || row.entity_type === "Expense") {
        const expense = p?.Expense || p?.expense || p || {};
        const amount = Number(expense.Amount ?? expense.amount ?? p?.Total ?? p?.total ?? p?.Price ?? p?.price ?? 0);
        if (!Number.isFinite(amount) || amount <= 0) continue;
        const category = String(p?.Category || p?.category || "").trim();
        const description = String(expense.Description || expense.description || p?.Description || p?.description || "").trim();
        if (row.entity_type === "ShopPurchase" || category === "ShopPurchase" || description.startsWith("شراء منتج للمحل:")) shopPurchases += amount;
        else if (row.entity_type === "TraderPayment" || category === "TraderPayment" || description.startsWith("دفع فاتورة لتاجر:")) traderPayments += amount;
        else otherExpenses += amount;
      }
    }
    if (rows.length < PAGE_SIZE) { cursorId = rows[rows.length - 1].id; break; } // آخر صفحة فعليًا
    cursorId = rows[rows.length - 1].id;
    if (page === MAX_PAGES - 1) exhaustedSafetyLimit = true;
  }
  if (exhaustedSafetyLimit) {
    await log(env, branch, "pull", "ShiftTotals", totalScanned, "partial", `calculateShiftTotalsForUser توقف بعد فحص ${totalScanned} حدث (حد وقائي مطلق) لإجماليات شفت ${auth.username} منذ ${startedAt} - حجم بيانات غير معتاد لهذا الفرع، راجع الأمر يدويًا.`, auth.companyCode);
  }
  return {
    cashSales: roundMoney(cashSales),
    cardSales: roundMoney(cardSales),
    traderPayments: roundMoney(traderPayments),
    shopPurchases: roundMoney(shopPurchases),
    generalExpenses: roundMoney(traderPayments + shopPurchases),
    otherExpenses: roundMoney(otherExpenses),
    totalExpenses: roundMoney(traderPayments + shopPurchases + otherExpenses)
  };
}

async function handleMobileOperations(req, url, env, auth) {
  if (!auth.viaUserToken || !ALLOWED_USER_ROLES.has(auth.userRole)) return { status: 403, body: { error: "عمليات التطبيق تتطلب تسجيل دخول مستخدم" } };
  const isCashier = auth.userRole === "cashier";
  const isStaffScoped = auth.userRole === "cashier" || auth.userRole === "manager";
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
    const fromTime = String(url.searchParams.get("fromTime") || "").trim();
    const toTime = String(url.searchParams.get("toTime") || "").trim();
    const userNameFilter = isOwnerOrAdminActor(auth) ? String(url.searchParams.get("userName") || "").trim() : "";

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

    const needStaffShiftScope = isStaffScoped && (type === "Return" || type === "ShopPurchase" || type === "TraderPayment" || type === "Expense");
    let openShift = null;
    if (needStaffShiftScope) {
      openShift = await getOpenShiftForUser(env, auth, branch);
      if (!openShift && (type === "Return" || type === "ShopPurchase" || type === "TraderPayment")) {
        return { status: 200, body: { branchCode: branch, events: [], hasMore: false, nextBeforeId: null } };
      }
    }

    const needTimePostFilter = /^\d{2}:\d{2}(:\d{2})?$/.test(fromTime) || /^\d{2}:\d{2}(:\d{2})?$/.test(toTime);
    const hasPostFilter = needStaffShiftScope || !!userNameFilter || needTimePostFilter;
    const fetchLimit = hasPostFilter ? Math.max(limit * 4, 500) : limit;
    args.push(fetchLimit + 1);
    const rs = await env.DB.prepare(
      `SELECT id,event_id,branch_code,device_id,entity_type,operation,payload,created_at FROM events WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`
    ).bind(...args).all();

    // بند 12 من المراجعة الخارجية الثانية: لما فيه فلترة بعد الاستعلام (hasPostFilter - توقيت
    // جزء من اليوم، تصفية باسم مستخدم، أو تحديد شفت) كنا بنجيب نافذة محدودة فقط (fetchLimit+1
    // صف) من قاعدة البيانات، وبعدين hasMore/nextBeforeId كانوا بيتحسبوا من عدد الصفوف اللي
    // نجت من الفلترة، مش من حجم النافذة اللي فعليًا استُعلمت. لو الفلترة رفضت معظم هذه النافذة
    // (مثلاً تصفية بتاريخ/وقت ضيق، أو مستخدم قليل النشاط وسط فرع مزدحم)، كان ممكن hasMore يطلع
    // false رغم وجود صفوف أقدم مطابقة فعليًا لم تُستعلم بعد أصلاً — فتختفي بصمت من السجل بدل ما
    // تظهر في صفحة تالية. الإصلاح: نفصل أولاً صف "الاستكشاف الزائد" (+1) عن النافذة الحقيقية
    // اللي فحصناها، ونعتبر فيه صفحة تالية لو إما (أ) عدد الناجين من الفلترة فاق الحد المطلوب، أو
    // (ب) النافذة المستعلمة نفسها استنفدت الحد الأقصى (يعني فيه صفوف أقدم لسه ما اتفحصتش). في
    // الحالة (ب) من غير (أ)، نكمّل الصفحة التالية من آخر صف فعليًا فحصناه (مش آخر صف نجا من
    // الفلترة) عشان ما نفوّتش أي صف أقدم لسه ما اتفحصش.
    const dbWindowExhausted = (rs.results || []).length > fetchLimit;
    const rawRows = dbWindowExhausted ? (rs.results || []).slice(0, fetchLimit) : (rs.results || []);
    const fromBound = /^\d{4}-\d{2}-\d{2}$/.test(fromDate) && /^\d{2}:\d{2}(:\d{2})?$/.test(fromTime)
      ? `${fromDate} ${fromTime.length === 5 ? fromTime + ":00" : fromTime}`
      : "";
    const toBound = /^\d{4}-\d{2}-\d{2}$/.test(toDate) && /^\d{2}:\d{2}(:\d{2})?$/.test(toTime)
      ? `${toDate} ${toTime.length === 5 ? toTime + ":59" : toTime}`
      : "";

    let mapped = rawRows.map(e => {
      const p = eventPayload(e.payload);
      const actor = extractEventActor(e, p);
      return {
        id: e.id,
        eventId: e.event_id,
        branchCode: e.branch_code,
        entityType: e.entity_type,
        operation: e.operation,
        payload: p,
        createdAt: e.created_at,
        userName: actor || undefined,
        _ts: extractEventTimestamp(e.entity_type, p, e.created_at)
      };
    });

    if (hasPostFilter) {
      mapped = mapped.filter(ev => {
        if (fromBound && ev._ts && ev._ts < fromBound) return false;
        if (toBound && ev._ts && ev._ts > toBound) return false;
        if (!fromDate && /^\d{2}:\d{2}(:\d{2})?$/.test(fromTime) && ev._ts && ev._ts.slice(11, 19) < (fromTime.length === 5 ? fromTime + ":00" : fromTime)) return false;
        if (!toDate && /^\d{2}:\d{2}(:\d{2})?$/.test(toTime) && ev._ts && ev._ts.slice(11, 19) > (toTime.length === 5 ? toTime + ":59" : toTime)) return false;
        if (userNameFilter && !actorMatchesUser(ev.userName, userNameFilter)) return false;
        if (isStaffScoped && type === "Return") {
          if (!actorMatchesUser(ev.userName, auth.username, auth.displayName)) return false;
          if (!openShift || (ev._ts && ev._ts < openShift.startedAt)) return false;
        } else if (isStaffScoped && (type === "ShopPurchase" || type === "TraderPayment")) {
          if (!openShift || (ev._ts && ev._ts < openShift.startedAt) || !actorMatchesUser(ev.userName, auth.username, auth.displayName)) return false;
        } else if (isStaffScoped && type === "Expense" && isShiftScopedExpenseEvent(ev.entityType, ev.payload)) {
          if (!openShift || (ev._ts && ev._ts < openShift.startedAt) || !actorMatchesUser(ev.userName, auth.username, auth.displayName)) return false;
        }
        return true;
      });
    }

    const filteredHasMoreOnThisPage = mapped.length > limit;
    const sliced = (filteredHasMoreOnThisPage ? mapped.slice(0, limit) : mapped).map(({ _ts, ...rest }) => rest);
    // hasMore الحقيقي: إما إن الفلترة نفسها خلّت أكتر من limit صف ناجي (الحالة العادية)، أو إن
    // النافذة المستعلمة من القاعدة استنفدت حدها الأقصى (فيه صفوف أقدم لسه ما اتفحصتش، حتى لو كل
    // النافذة الحالية اتفلترت ومفضلش منها حاجة كفاية). لاحظ إن استنفاد النافذة ممكن يحصل بس لو
    // كان فيه بالأساس استعلام محدود (hasPostFilter)، وإلا rawRows.length بيساوي mapped.length
    // دايمًا فمفيش فرق عملي.
    const hasMore = filteredHasMoreOnThisPage || dbWindowExhausted;
    const nextBeforeId = !hasMore
      ? null
      : filteredHasMoreOnThisPage
        ? Number(sliced[sliced.length - 1].id)
        : Number(rawRows[rawRows.length - 1].id);
    return { status: 200, body: { branchCode: branch, events: sliced, hasMore, nextBeforeId } };
  }

  if (req.method !== "POST") return { status: 405, body: { error: "طريقة الطلب غير مدعومة" } };
  const type = String(b.entityType || "").trim(), operation = String(b.operation || "").trim();
  if (!MOBILE_WRITE_TYPES.has(type)) return { status: 400, body: { error: "نوع العملية غير مسموح من التطبيق" } };
  if (isCashier && !CASHIER_WRITE_TYPES.has(type)) {
    return { status: 403, body: { error: "هذه العملية غير متاحة لصلاحية الكاشير" } };
  }
  if (!isAllowedMobileWriteOperation(type, operation))
    return { status: 400, body: { error: "نوع الحدث غير صالح" } };
  if (!b.payload || typeof b.payload !== "object" || Array.isArray(b.payload)) return { status: 400, body: { error: "بيانات العملية غير صالحة" } };
  if (isStaffScoped) {
    const suppliedActor = String(b.payload.UserName || b.payload.userName || b.payload.EmployeeName || b.payload.employeeName || b.payload.CashierName || b.payload.cashierName || auth.username).trim();
    if (!actorMatchesUser(suppliedActor, auth.username, auth.displayName)) {
      return { status: 403, body: { error: "لا يمكن تسجيل عملية باسم مستخدم آخر" } };
    }
    b.payload.UserName = auth.username;
    b.payload.DisplayName = auth.displayName || auth.username;
    for (const key of ["EmployeeName", "employeeName", "CashierName", "cashierName", "CreatedBy", "createdBy"]) {
      if (Object.prototype.hasOwnProperty.call(b.payload, key)) b.payload[key] = auth.username;
    }
    const salePayload = b.payload.Sale ?? b.payload.sale;
    if (salePayload && typeof salePayload === "object") {
      salePayload.CashierName = auth.username;
      salePayload.EmployeeName = auth.username;
    }
    const expensePayload = b.payload.Expense ?? b.payload.expense;
    if (expensePayload && typeof expensePayload === "object") expensePayload.UserName = auth.username;
    const purchasePayload = b.payload.Purchase ?? b.payload.purchase;
    if (purchasePayload && typeof purchasePayload === "object") purchasePayload.UserName = auth.username;
  }
  if (isStaffScoped && (type === "ShopPurchase" || type === "TraderPayment" || type === "Expense")) {
    const openShift = await getOpenShiftForUser(env, auth, branch);
    if (!openShift) return { status: 409, body: { error: "ابدأ شفتك أولاً قبل تسجيل المصروف أو مشتريات المحل أو مدفوعات التجار" } };
  }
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
    // مراجعة خارجية أكّدت إن التحقق هنا كان بيتأكد من الكمية بس، من غير ما يفرض وجود باركود
    // لكل صنف ولا رقم فاتورة (Sale.InvoiceNo) على مستوى الفاتورة. حدث ناقص زي ده كان ممكن
    // يتخزّن على السيرفر، وبعدين يوصل لجهاز ويندوز ويوقف معالج "Sale" هناك (بيرفض الفاتورة
    // لو رقمها فارغ أو بيانات الأصناف ناقصة) بدون أي تعليل واضح للمستخدم، ومن غير ما يتقدم
    // مؤشر المزامنة أصلًا لأن الحدث يفضل متخزن.
    if (items.length === 0 || items.some(i => !(Number(i.Quantity ?? i.quantity) > 0) || Number(i.Quantity ?? i.quantity) > MAX_REASONABLE_QUANTITY || !String(i.Barcode ?? i.barcode ?? "").trim())) {
      return { status: 400, body: { error: "أضف أصنافًا وكميات صحيحة (بباركود) إلى فاتورة البيع" } };
    }
    // مراجعة خارجية سابعة (تجربة حية) أكّدت إن سعر وحدة سالب للصنف كان يُقبل بلا رفض (رغم إن
    // الكمية السالبة أو الصفرية كانت مرفوضة أصلًا أعلاه)، فيُخزَّن سعر سالب فعليًا، وتقارير الشفت
    // بعدين بتتعامل معاه بشكل غير متسق (أحيانًا بالقيمة المطلقة، أحيانًا بالسالب كما هو) - ممكن
    // يُستغل لتصفير أو تشويه إجمالي الفاتورة والشفت. السعر لازم يكون صفر أو أكبر (صفر مسموح لأصناف
    // هدية/عينات مجانية ضمن الفاتورة).
    if (items.some(i => { const up = Number(i.UnitPrice ?? i.unitPrice ?? i.Price ?? i.price); return Number.isFinite(up) && up < 0; })) {
      return { status: 400, body: { error: "سعر الصنف لا يمكن أن يكون سالبًا" } };
    }
    // مراجعة خارجية خامسة أكّدت (بالتجربة الفعلية) إن الخادم كان بيقبل فاتورة بيع بباركود وهمي
    // غير موجود في كتالوج المنتجات أصلًا. على عكس المشتريات (اللي ممكن فعلًا تُدخل منتجًا جديدًا
    // لأول مرة، وده مسموح للكاشير فيها تحديدًا)، البيع لازم يكون لمنتج معروف بالفعل - فرع التطبيق
    // المحلي (ويندوز) أصلًا مايسمحش بإضافة صنف غير موجود لسلة البيع، فده دفاع إضافي على السيرفر
    // (defense in depth) ضد باركود مُلفّق أو تطبيق موبايل/ويب متلاعَب به. منتج معروف = له حدث
    // "Product" مسجل (معتمد أو حتى بانتظار الاعتماد) أو سعر معتمد في الكتالوج المركزي لنفس الشركة.
    for (const item of items) {
      const itemBarcode = String(item.Barcode ?? item.barcode ?? "").trim();
      const knownProduct = await env.DB.prepare(
        "SELECT 1 x FROM product_prices_by_company WHERE company_code=? AND barcode=? " +
        "UNION SELECT 1 FROM events WHERE company=? AND entity_type='Product' AND json_valid(payload) AND (json_extract(payload,'$.Barcode')=? OR json_extract(payload,'$.barcode')=?) LIMIT 1"
      ).bind(auth.companyCode, itemBarcode, auth.companyCode, itemBarcode, itemBarcode).first();
      if (!knownProduct) {
        return { status: 400, body: { error: `الصنف بالباركود "${itemBarcode}" غير موجود في كتالوج المنتجات` } };
      }
      // تقرير عاشر (ملاحظة صغيرة 3): بيع صنف معرَّف "Active=false" (مُعطَّل) كان يُقبل عادي - منتج
      // اتعطّل عمدًا (توقف عن بيعه، تم إيقافه مؤقتًا، إلخ) ميفترضش يبقى قابل للبيع إطلاقًا. آخر حدث
      // "Product" مسجَّل لنفس الباركود هو مصدر الحقيقة لحالة التفعيل (IsActive!==false = مفعّل
      // افتراضيًا لو الحقل مش موجود أصلًا - توافقًا مع سلوك العرض الحالي بالملف).
      const latestProductEvent = await env.DB.prepare(
        "SELECT payload FROM events WHERE company=? AND entity_type='Product' AND json_valid(payload) AND (json_extract(payload,'$.Barcode')=? OR json_extract(payload,'$.barcode')=?) ORDER BY id DESC LIMIT 1"
      ).bind(auth.companyCode, itemBarcode, itemBarcode).first();
      if (latestProductEvent) {
        const productPayload = eventPayload(latestProductEvent.payload);
        if (productPayload?.IsActive === false || productPayload?.isActive === false) {
          return { status: 400, body: { error: `الصنف بالباركود "${itemBarcode}" معطَّل ولا يمكن بيعه` } };
        }
      }
    }
    const saleForInvoiceCheck = b.payload.Sale ?? b.payload.sale;
    if (!String(saleForInvoiceCheck?.InvoiceNo ?? saleForInvoiceCheck?.invoiceNo ?? "").trim()) {
      return { status: 400, body: { error: "رقم فاتورة البيع مطلوب" } };
    }
    // Cashiers/managers must have an open shift before a sale is recorded — a sale with no
    // open shift was previously accepted outright, which meant it couldn't be attributed to
    // any shift's cash total at all. Owners/admins are exempt, matching the existing
    // exemption for Expense/ShopPurchase/TraderPayment (they aren't shift-scoped staff).
    if (isStaffScoped) {
      const openShift = await getOpenShiftForUser(env, auth, branch);
      if (!openShift) return { status: 409, body: { error: "ابدأ شفتك أولاً قبل تسجيل عملية بيع" } };
    }
    // Never trust the device's own invoice Total as-is: recompute it from the items (and
    // the invoice's own stated discount/tax) and reject a mismatch. A wrong total sent by a
    // buggy or tampered client used to be stored verbatim.
    const sale = b.payload.Sale ?? b.payload.sale;
    if (sale && typeof sale === "object") {
      const computedSubtotal = items.reduce((sum, i) => {
        const qty = Number(i.Quantity ?? i.quantity) || 0;
        const unitPrice = Number(i.UnitPrice ?? i.unitPrice ?? i.Price ?? i.price);
        const lineTotal = Number.isFinite(unitPrice) ? qty * unitPrice : (Number(i.Total ?? i.total) || 0);
        return sum + lineTotal;
      }, 0);
      const discount = Number(sale.Discount ?? sale.discount ?? 0) || 0;
      const tax = Number(sale.Tax ?? sale.tax ?? 0) || 0;
      const declaredTotal = Number(sale.Total ?? sale.total ?? b.payload.Total ?? 0) || 0;
      // مراجعة خارجية تاسعة (تجربة حية، أخطر بند): الفحص السابق كان بيتأكد إن الإجمالي المُدخل
      // بيطابق "الأصناف - الخصم + الضريبة" حسابيًا بس - من غير ما يتأكد إن الخصم أو الضريبة نفسهم
      // منطقيين. فاتورة بأصناف قيمتها 100 وخصم 250 بتطلع إجمالي -150، وده بيطابق المعادلة حسابيًا
      // فكان بيتقبل. النتيجة: كاشير يقدر "يبيع" بإجمالي سالب، الدرج يدفع للعميل فعليًا، وتقرير
      // الشفت (اللي بيجمع إجمالي الفواتير) بيطلع عكس اللي حصل في الدرج تمامًا - باب اختلاس. لازم:
      // (أ) الخصم ما يتعديش قيمة الأصناف (مينفعش خصم أكبر من السعر يقلب الإجمالي سالب)، (ب) الضريبة
      // ما تكونش سالبة (ضريبة سالبة = خصم مقنّع بيتفادى فحص الخصم)، (ج) الإجمالي النهائي لازم يكون
      // أكبر من صفر - بيع بإجمالي صفر أو سالب مالوش معنى تجاري حقيقي.
      if (discount < 0) {
        return { status: 400, body: { error: "الخصم لا يمكن أن يكون سالبًا" } };
      }
      if (discount > computedSubtotal + 0.5) {
        return { status: 400, body: { error: `الخصم (${discount}) أكبر من إجمالي الأصناف (${computedSubtotal})` } };
      }
      if (tax < 0) {
        return { status: 400, body: { error: "الضريبة لا يمكن أن تكون سالبة" } };
      }
      const expectedTotal = roundMoney(computedSubtotal - discount + tax);
      // Small tolerance for legitimate floating-point/rounding drift across client
      // implementations, not a loophole wide enough to hide a real discrepancy.
      if (Math.abs(expectedTotal - roundMoney(declaredTotal)) > 0.5) {
        return { status: 400, body: { error: `إجمالي الفاتورة (${declaredTotal}) لا يطابق مجموع الأصناف بعد الخصم والضريبة (المتوقع ${expectedTotal})` } };
      }
      // ملحوظة: صفر مقبول عمدًا (صنف مجاني/هدية - حالة مدعومة أصلًا ومُختبرة في هذا الملف)؛
      // الرفض هنا على السالب فقط، وهو ما لا معنى تجاريًا له إطلاقًا.
      if (roundMoney(declaredTotal) < 0) {
        return { status: 400, body: { error: "إجمالي الفاتورة لا يمكن أن يكون سالبًا" } };
      }
    }
  }
  // تقرير عاشر (ملاحظتان صغيرتان 1 و2): Number(x) بيحوّل أي حاجة لرقم من غير ما يتأكد إن القيمة
  // الأصلية كانت فعلًا رقمًا منطقيًا - "1e309" (نص) بيتحوّل لـ Infinity، و Infinity>0 صح فيعدّي
  // الفحص بالكامل متخطّيًا سقف الـ5 مليون (استثناء النوع الرقمي بيسيبه)؛ true (قيمة منطقية) بيتحوّل
  // لـ1 ويتحسب فعليًا ₤1 في الشفت. isReasonableMoneyInput بتتأكد إن القيمة الخام رقم JS حقيقي
  // (typeof number) ومحدود (isFinite) قبل أي حساب - نص أو true/false أو null يترفضوا من الأساس.
  const isReasonableMoneyInput = v => typeof v === "number" && Number.isFinite(v);
  if (type === "Expense") {
    const expense = b.payload.Expense ?? b.payload.expense ?? b.payload;
    const rawAmount = expense.Amount ?? expense.amount ?? b.payload.Amount ?? b.payload.amount;
    const amount = Number(rawAmount ?? 0);
    const description = String(expense.Description ?? expense.description ?? b.payload.Description ?? "").trim();
    if (!isReasonableMoneyInput(rawAmount) || !(amount > 0) || !description) return { status: 400, body: { error: "أدخل وصف المصروف ومبلغًا صحيحًا" } };
  }
  if (type === "ShopPurchase") {
    const rawAmount = b.payload.Total ?? b.payload.Amount ?? b.payload.Price;
    if (!isReasonableMoneyInput(rawAmount) || !(Number(rawAmount) > 0) || !String(b.payload.ProductName || b.payload.Name || "").trim()) return { status: 400, body: { error: "اسم المنتج والمبلغ مطلوبان" } };
  }
  if (type === "TraderPayment") {
    const rawAmount = b.payload.Amount;
    if (!isReasonableMoneyInput(rawAmount) || !(Number(rawAmount) > 0) || !String(b.payload.TraderName || b.payload.SupplierName || "").trim()) return { status: 400, body: { error: "اسم التاجر والمبلغ مطلوبان" } };
  }
  // نفس ملاحظة Sale أعلاه: كان التحقق هنا بيتأكد من الكمية بس من غير باركود لكل صنف، فعنصر ناقص
  // الباركود كان ممكن يتخزّن على السيرفر ويوصل لمعالج Purchase على ويندوز اللي كان (قبل هذا
  // الإصلاح) بيتجاوزه بصمت بـ"continue" من غير إعادة محاولة ولا أي أثر له نهائيًا.
  if (type === "Purchase" && (!Array.isArray(b.payload.Items) || b.payload.Items.length === 0 || b.payload.Items.some(i => !(Number(i.Quantity) > 0) || Number(i.Quantity) > MAX_REASONABLE_QUANTITY || !String(i.Barcode ?? i.barcode ?? "").trim()))) return { status: 400, body: { error: "أضف أصنافًا وكميات صحيحة (بباركود) إلى فاتورة الاستلام" } };
  // بند D (مراجعة سابعة - تجربة حية): نفس ملاحظة Sale أعلاه - سعر وحدة سالب لصنف في فاتورة
  // مشتريات كان يُقبل بلا رفض رغم رفض الكمية السالبة/الصفرية أصلًا.
  if (type === "Purchase" && Array.isArray(b.payload.Items) && b.payload.Items.some(i => { const up = Number(i.UnitPrice ?? i.unitPrice ?? i.Price ?? i.price); return Number.isFinite(up) && up < 0; })) {
    return { status: 400, body: { error: "سعر الصنف لا يمكن أن يكون سالبًا" } };
  }
  if (type === "PurchaseEdit") {
    // مراجعة خارجية لاحظت إن تعديل كمية فاتورة مشتريات من الموبايل/الويب كان بيتسجل كحدث
    // "StockAdjustment" عام لكل صنف على حدة، فالمخزون بيتصحّح لكن صف الفاتورة نفسه (الكمية/
    // الإجمالي) على باقي الأجهزة ما كانش بيتحدّث. دلوقتي بيترسل حدث "PurchaseEdit" واحد شامل
    // لكل التعديلات، بنفس شكل الحدث اللي بيبعته تطبيق الويندوز الأصلي (Purchase = لقطة الفاتورة
    // بعد التعديل، Items = كل أصناف الفاتورة بالكميات الجديدة لعرضها، Adjustments = فروق الكمية
    // فقط للأصناف اللي اتغيّرت عشان معالج الويندوز يطبّقها كحركة مخزون). لازم نتحقق من شكل
    // Adjustments هنا لنفس السبب اللي خلّانا نتحقق من Items في Sale/Purchase: عنصر بلا باركود
    // أو بفرق كمية غير منطقي كان هيتخزن ويوصل لمعالج الويندوز اللي بيتجاهله بصمت (continue) بلا
    // أي تنبيه للمستخدم ولا فرصة لإعادة المحاولة.
    const adjustments = Array.isArray(b.payload.Adjustments) ? b.payload.Adjustments : [];
    if (adjustments.length === 0 || adjustments.some(a => !String(a.Barcode ?? a.barcode ?? "").trim() || !Number.isFinite(Number(a.Delta ?? a.delta)) || Number(a.Delta ?? a.delta) === 0 || Math.abs(Number(a.Delta ?? a.delta)) > MAX_REASONABLE_QUANTITY)) {
      return { status: 400, body: { error: "أضف فروق كميات صحيحة (بباركود) لتعديل فاتورة المشتريات" } };
    }
    const purchaseForEditCheck = b.payload.Purchase ?? b.payload.purchase;
    if (!String(purchaseForEditCheck?.InvoiceNo ?? purchaseForEditCheck?.invoiceNo ?? "").trim()) {
      return { status: 400, body: { error: "رقم فاتورة المشتريات مطلوب" } };
    }
  }
  if (type === "Transfer") {
    if (!isOwnerOrAdminActor(auth)) {
      return { status: 403, body: { error: "التحويل بين الفروع متاح لصاحب الشركة أو مدير النظام فقط" } };
    }
    const destRaw = String(b.payload.ToBranchCode || b.payload.DestinationBranchCode || "").trim().toUpperCase();
    const destRow = destRaw ? await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=? AND active=1").bind(destRaw, auth.companyCode).first() : null;
    const destination = destRow ? destRow.code : (destRaw === "MAIN" && auth.companyCode === "MAIN" ? "MAIN" : null);
    if (!destination || destination === branch) return { status: 403, body: { error: "فرع التحويل غير صالح أو خارج الشركة" } };
    if (!Array.isArray(b.payload.Items) || b.payload.Items.length === 0 || b.payload.Items.some(i => !String(i.Barcode || i.barcode || "").trim() || !(Number(i.Quantity ?? i.quantity) > 0) || Number(i.Quantity ?? i.quantity) > MAX_REASONABLE_QUANTITY)) return { status: 400, body: { error: "أضف صنفًا وكمية صحيحة للتحويل" } };
    b.payload.ToBranchCode = destination;
  }
  if (type === "StockAdjustment") {
    const adjDelta = Number(b.payload.delta ?? b.payload.Delta);
    if (!Number.isFinite(adjDelta) || adjDelta === 0 || Math.abs(adjDelta) > MAX_REASONABLE_QUANTITY) return { status: 400, body: { error: "فرق المخزون غير صالح" } };
    // نفس ملاحظة Sale/Purchase أعلاه: بدون التأكد من وجود الباركود هنا، كان ممكن يتخزّن حدث
    // تسوية مخزون بلا باركود على السيرفر، ثم يوصل لجهاز ويندوز الذي يتجاهله بصمت (الحقل مطلوب
    // لتحديد المنتج محليًا) بلا أي أثر أو رسالة خطأ للمستخدم.
    if (!String(b.payload.Barcode ?? b.payload.barcode ?? "").trim()) return { status: 400, body: { error: "باركود الصنف مطلوب لتسوية المخزون" } };
  }
  if (type === "Shift") {
    const userName = String(b.payload.UserName || b.payload.userName || auth.username).trim();
    const latestShift = await env.DB.prepare("SELECT operation,payload FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Shift' AND held=0 AND COALESCE(json_extract(payload,'$.UserName'),json_extract(payload,'$.userName'),'')=? ORDER BY id DESC LIMIT 1").bind(auth.companyCode, branch, userName).first();
    // مراجعة خارجية سادسة: نفس ملاحظة getOpenShiftForUser أعلاه - آخر حدث Shift لهذا المستخدم
    // ممكن يكون جاي من الويندوز بـ Operation="Upsert" مش "Start"، فمقارنة حرفية بـ "Start" بس
    // كانت بتفشل تكتشف إن شفت الويندوز لسه مفتوح (تسمح بفتح شفت تاني بالغلط) أو إن مفيش شفت
    // تاني مفتوح لإغلاقه (ترفض إغلاق شفت الويندوز من الموبايل بالغلط).
    let latestShiftIsOpen = false;
    if (latestShift?.operation === "Start") {
      latestShiftIsOpen = true;
    } else if (latestShift?.operation === "Upsert") {
      let lp = null; try { lp = JSON.parse(latestShift.payload); } catch { lp = null; }
      const lStatus = String(lp?.Shift?.Status ?? lp?.shift?.status ?? lp?.Status ?? lp?.status ?? "").trim().toLowerCase();
      latestShiftIsOpen = lStatus !== "closed";
    }
    if (operation === "Start" && latestShiftIsOpen) return { status: 409, body: { error: "يوجد شيفت مفتوح لهذا المستخدم" } };
    if (operation === "Close" && !latestShiftIsOpen) return { status: 409, body: { error: "لا يوجد شيفت مفتوح لإغلاقه" } };
    if (operation === "Close") {
      const openShift = await getOpenShiftForUser(env, auth, branch);
      if (openShift) {
        const totals = await calculateShiftTotalsForUser(env, auth, branch, openShift.startedAtRaw || openShift.startedAt, openShift.id);
        const shift = (b.payload.Shift ?? b.payload.shift ?? {}) ;
        shift.Status = "Closed";
        shift.StartedAt = openShift.startedAtRaw || openShift.startedAt;
        shift.ClosedAt = String(shift.ClosedAt || shift.closedAt || b.payload.ClosedAt || now());
        shift.CashSales = totals.cashSales;
        shift.CardSales = totals.cardSales;
        shift.TraderPayments = totals.traderPayments;
        shift.ShopPurchases = totals.shopPurchases;
        // Keep the Shift entity's GeneralExpenses field for ordinary expenses;
        // expose the defined general-expense sum separately for mobile reporting.
        shift.GeneralExpenses = totals.otherExpenses;
        shift.OtherExpenses = totals.otherExpenses;
        shift.GeneralExpensesTotal = totals.generalExpenses;
        shift.TotalExpenses = totals.totalExpenses;
        shift.NetAfterExpenses = totals.cashSales + totals.cardSales - totals.totalExpenses;
        b.payload.Shift = shift;
        b.payload.UserName = auth.username;
        b.payload.DisplayName = auth.displayName || auth.username;
      }
    }
  }
  const clientRequestId = String(b.requestId || "").trim();
  // مراجعة خارجية سادسة أكّدت (بالتجربة الفعلية): معرّف التكرار (eventId) كان مبني على كود
  // الشركة + requestId بس - من غير اسم المستخدم. يعني لو كاشيرين مختلفين (نفس الشركة) بعتوا
  // بالصدفة أو بسبب خلل في العميل نفس الـ requestId، عملية التاني كانت بتتعامل معاها السيرفر
  // كـ"نفس الحدث اتبعت قبل كده" (duplicate:true, 200) وترفض تتسجل إطلاقًا - فقد بيانات صامت
  // بدون أي تنبيه. دلوقتي الـ eventId بيتضمن اسم المستخدم نفسه، فالتكرار الحقيقي (نفس المستخدم
  // بيعيد نفس الطلب - استخدام requestId الصحيح) لسه شغال زي ما هو، لكن مستخدمين مختلفين بنفس
  // الـ requestId بقى كل واحد فيهم له حدثه الخاص.
  const requestActor = String(auth.username || auth.displayName || "").trim() || "unknown";
  const eventId = clientRequestId ? (auth.companyCode + ":MOBILE:" + requestActor + ":" + clientRequestId) : (auth.companyCode + ":MOBILE:" + requestActor + ":" + crypto.randomUUID());
  if (await env.DB.prepare("SELECT 1 x FROM events WHERE event_id=?").bind(eventId).first()) return { status: 200, body: { accepted: true, eventId, duplicate: true } };
  const targetPushBranch = type === "Product" && isOwnerOrAdminActor(auth) ? "CENTRAL" : branch;
  const envelope = { eventId, companyCode: auth.companyCode, deviceId: "android:" + auth.username, branchCode: targetPushBranch, entityType: type, operation, payload: JSON.stringify(b.payload), createdAt: now() };
  const result = await handlePush(new Request("https://worker.local/api/sync/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([envelope]) }), env, auth, true);
  if (!result.body?.acceptedEventIds?.includes(eventId)) return { status: 409, body: { error: "تعذر حفظ العملية", rejected: result.body?.rejected || [] } };
  return { status: 201, body: { accepted: true, eventId, entityType: type, branchCode: branch } };
}

const roundReturnQty = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const roundReturnMoney = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function handleMobileReturn(req, env, auth) {
  if (!auth.viaUserToken || !ALLOWED_USER_ROLES.has(auth.userRole)) return { status: 403, body: { error: "تنفيذ المرتجع يتطلب تسجيل دخول مستخدم" } };
  const b = await req.json().catch(() => ({}));
  if (isStaffRestrictedToBranch(auth) && (!auth.assignedBranch || String(b.branchCode || "").trim().toUpperCase() !== auth.assignedBranch)) {
    return { status: 403, body: { error: "غير مصرح بتسجيل مرتجع لفرع آخر غير فرعك المعيّن" } };
  }
  const branch = await mobileBranch(env, auth, b.branchCode);
  // تقرير الفحص العميق (اثنا عشر، ملاحظة 3): تطبيع حالة الأحرف هنا كمان - أي تضارب بين حالة
  // الحروف المبعوتة من الموبايل وحالة الحروف الأصلية في فاتورة البيع (ويندوز أو موبايل) ما
  // يمنعش العثور على الفاتورة الأصلية ولا مطابقة سجلات المرتجعات السابقة.
  const originalInvoiceNo = String(b.originalInvoiceNo || "").trim().toUpperCase(), requestId = String(b.requestId || "").trim();
  if (!branch || !originalInvoiceNo || !requestId || !Array.isArray(b.items) || !b.items.length) return { status: 400, body: { error: "الفرع والفاتورة والأصناف مطلوبة" } };
  const eventId = auth.companyCode + ":MOBILE_RETURN:" + requestId;
  const duplicate = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first();
  if (duplicate) return { status: 200, body: { accepted: true, eventId, duplicate: true } };
  if (isStaffRestrictedToBranch(auth)) {
    const openShift = await getOpenShiftForUser(env, auth, branch);
    if (!openShift) return { status: 409, body: { error: "ابدأ شفتك أولاً قبل تسجيل المرتجع" } };
  }

  let saleRow = null, original = null, saleItems = [], sold = new Map(), grossByBarcode = new Map();
  let saleCursor = Number.MAX_SAFE_INTEGER;
  // The original invoice can live anywhere in Sale.InvoiceNo/sale.invoiceNo/InvoiceNumber/the
  // event_id itself, so we walk pages of raw Sale events (newest-first) and match in JS rather
  // than a single json_extract-filtered query, to avoid silently missing a real invoice stored
  // under a payload shape a narrower SQL filter didn't anticipate. The page cap below is just a
  // safety ceiling (500,000 Sale events) far beyond any real branch's history; if it is ever
  // actually hit, that is logged so the gap is visible instead of a silent, unexplained 404.
  const SALE_SEARCH_MAX_PAGES = 500;
  for (let page = 0; page < SALE_SEARCH_MAX_PAGES && !saleRow; page++) {
    const sales = await env.DB.prepare("SELECT id,event_id,payload,created_at FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Sale' AND operation='Create' AND held=0 AND id<? ORDER BY id DESC LIMIT 1000").bind(auth.companyCode, branch, saleCursor).all();
    const rows = sales.results || [];
    if (!rows.length) break;
    for (const row of rows) {
      saleCursor = Number(row.id);
      const p = eventPayload(row.payload), sale = p.Sale || p.sale || p;
      const invNo = String(sale.InvoiceNo ?? sale.invoiceNo ?? sale.InvoiceNumber ?? sale.invoiceNumber ?? p.InvoiceNo ?? p.invoiceNo ?? row.event_id ?? "").trim();
      if (invNo.toUpperCase() !== originalInvoiceNo) continue;
      saleRow = row;
      original = { ...sale, CreatedAt: sale.CreatedAt || sale.createdAt || row.created_at };
      saleItems = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
      for (const item of saleItems) {
        const barcode = String(item.Barcode ?? item.barcode ?? "").trim();
        const qty = Number(item.Quantity ?? item.quantity ?? 0);
        if (barcode && Number.isFinite(qty) && qty > 0) {
          sold.set(barcode, roundReturnQty((sold.get(barcode) || 0) + qty));
          const unitPrice = Number(item.UnitPrice ?? item.unitPrice ?? item.Price ?? item.price ?? 0);
          const gross = Number(item.Total ?? item.total ?? (unitPrice * qty));
          if (Number.isFinite(gross) && gross >= 0) grossByBarcode.set(barcode, (grossByBarcode.get(barcode) || 0) + gross);
        }
      }
      break;
    }
    if (rows.length < 1000) break;
    if (!saleRow && page === SALE_SEARCH_MAX_PAGES - 1) {
      await log(env, branch, "pull", "Sale", page * 1000, "partial", `handleMobileReturn exhausted the ${SALE_SEARCH_MAX_PAGES}-page original-sale search for invoice ${originalInvoiceNo} without finding it`, auth.companyCode);
    }
  }
  if (!saleRow || !original || !sold.size) return { status: 404, body: { error: "فاتورة البيع الأصلية غير موجودة" } };

  // Filter by the original invoice number in SQL rather than fetching the branch's most-recent
  // N Return events and filtering in JS: a branch that has accumulated more Return events than
  // the old fixed LIMIT (across ALL invoices, not just this one) could have genuine prior
  // returns for THIS invoice fall outside that window and get silently excluded from
  // alreadyRefundedTotal, letting a customer be refunded more than actually remains on the
  // invoice. Pushing the invoice match into the query removes that cap entirely for the money
  // total; per-barcode quantity was already separately protected via mobile_return_balances below.
  // تقرير الفحص العميق (حادي عشر، بند 2): نفس منطق LIMIT ثابت ممكن يسيب مرتجعات سابقة حقيقية
  // لنفس الفاتورة خارج الحساب لو تجاوز عددها الحد - استبدلناه بصفحات مُجمَّعة بالكامل بدل قطع صامت.
  const returned = new Map();
  let alreadyRefundedTotal = 0;
  {
    let retCursor = Number.MAX_SAFE_INTEGER;
    const RETURN_SEARCH_MAX_PAGES = 50;
    for (let page = 0; page < RETURN_SEARCH_MAX_PAGES; page++) {
      const returnedEvents = await env.DB.prepare(
        "SELECT id,payload FROM events WHERE company=? AND UPPER(branch_code)=UPPER(?) AND entity_type='Return' AND held=0 AND json_valid(payload) AND UPPER(COALESCE(json_extract(payload,'$.OriginalInvoiceNo'),json_extract(payload,'$.originalInvoiceNo')))=UPPER(?) AND id<? ORDER BY id DESC LIMIT 2000"
      ).bind(auth.companyCode, branch, originalInvoiceNo, retCursor).all();
      const rrows = returnedEvents.results || [];
      if (!rrows.length) break;
      for (const row of rrows) {
        retCursor = Number(row.id);
        const p = eventPayload(row.payload);
        const priorReturnSale = p.Sale || p.sale || p;
        const priorReturnAmount = Math.abs(Number(priorReturnSale.Total ?? priorReturnSale.total ?? 0));
        if (Number.isFinite(priorReturnAmount)) alreadyRefundedTotal += priorReturnAmount;
        const rItems = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
        for (const item of rItems) {
          const barcode = String(item.Barcode ?? item.barcode ?? "").trim();
          const qty = Math.abs(Number(item.Quantity ?? item.quantity ?? 0));
          if (barcode && Number.isFinite(qty) && qty > 0) returned.set(barcode, roundReturnQty((returned.get(barcode) || 0) + qty));
        }
      }
      if (rrows.length < 2000) break;
      if (page === RETURN_SEARCH_MAX_PAGES - 1) {
        await log(env, branch, "mobile", "Return", 1, "partial", `استنفد البحث عن مرتجعات سابقة لفاتورة ${originalInvoiceNo} الحد الأقصى (${RETURN_SEARCH_MAX_PAGES} صفحة) - راجع يدويًا`, auth.companyCode);
      }
    }
  }

  const balRows = await env.DB.prepare("SELECT barcode,returned_quantity FROM mobile_return_balances WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND UPPER(invoice_no)=UPPER(?)").bind(auth.companyCode, branch, originalInvoiceNo).all();
  const balReturned = new Map();
  for (const br of (balRows.results || [])) {
    const bc = String(br.barcode || "").trim();
    const rq = Number(br.returned_quantity || 0);
    if (bc && Number.isFinite(rq) && rq > 0) balReturned.set(bc, roundReturnQty(Math.max(balReturned.get(bc) || 0, rq)));
  }

  const invoiceSubtotal = Number(original.Subtotal ?? original.subtotal ?? original.Total ?? original.total ?? 0);
  const invoiceTotal = Number(original.Total ?? original.total ?? invoiceSubtotal);
  let remainingInvoiceRefund = Number.isFinite(invoiceTotal)
    ? Math.max(0, invoiceTotal - alreadyRefundedTotal)
    : 0;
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
    const sourceRows = saleItems.filter(x => String(x.Barcode ?? x.barcode ?? "").trim() === barcode);
    const source = sourceRows[0] || {};
    const grossTotal = grossByBarcode.get(barcode) ?? sourceRows.reduce((sum, x) => {
      const qty = Number(x.Quantity ?? x.quantity ?? 0);
      const price = Number(x.UnitPrice ?? x.unitPrice ?? x.Price ?? x.price ?? 0);
      const lineTotal = Number(x.Total ?? x.total ?? (qty * price));
      return sum + (Number.isFinite(lineTotal) && lineTotal >= 0 ? lineTotal : 0);
    }, 0);
    const refundRatio = Number.isFinite(invoiceSubtotal) && invoiceSubtotal > 0 && Number.isFinite(invoiceTotal)
      ? Math.max(0, Math.min(1, invoiceTotal / invoiceSubtotal))
      : 1;
    const beforeRefund = roundReturnMoney(grossTotal * alreadyQty / Math.max(soldQty, 1e-9) * refundRatio);
    const afterRefund = roundReturnMoney(grossTotal * (alreadyQty + quantity) / Math.max(soldQty, 1e-9) * refundRatio);
    const proposedLineTotal = Math.max(0, afterRefund - beforeRefund);
    const lineTotal = Math.min(proposedLineTotal, remainingInvoiceRefund);
    remainingInvoiceRefund = Math.max(0, remainingInvoiceRefund - lineTotal);
    const unitPrice = quantity > 0 ? lineTotal / quantity : 0;
    lines.push({ Barcode: barcode, Name: String(source.Name ?? source.name ?? barcode), Quantity: quantity, UnitPrice: unitPrice, Total: lineTotal });
  }

  const total = roundReturnMoney(lines.reduce((sum, x) => sum + x.Total, 0));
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

  // تقرير الفحص العميق (خامس عشر، بند 1 - الأهم/الحرج): الفحص أعلاه (rawQty > remaining) بيقرأ
  // قيمة الكمية المتبقية قبل أي كتابة، فطلبين مرتجع متزامنين لنفس الفاتورة (بـ requestId/eventId
  // مختلفين) ممكن الاتنين يعدّوا الفحص بنجاح اعتمادًا على نفس "المتبقي" القديم، ويتسجّل الاتنين
  // فعليًا (بمبالغ استرداد حقيقية وحركة مخزون حقيقية)، فيتجاوز إجمالي المرتجع الكمية المباعة فعلًا.
  // التحديثين القدام (upsert ثم UPDATE بـ CASE) ما كانوش حجزًا ذريًا حقيقيًا: كل قراءة/كتابة منفصلة
  // تمامًا عن فحص rawQty>remaining فوق. نستبدلهم بخطوة حجز ذرّية واحدة عبر reserveReturnQuantities:
  // تحديث شرطي واحد لكل صنف (UPDATE ... WHERE ROUND(returned_quantity+qty,4)<=sold_quantity+tol)
  // بيتحقق فعليًا وقت الكتابة نفسها (لا وقت القراءة فقط)، فلو طلب متزامن سبق وحجز نفس الكمية، هذا
  // التحديث يفشل (meta.changes=0) ويُرفض الحدث بدل ما يتسجّل فوق الحد.
  const reservationLines = lines.map(line => ({ barcode: line.Barcode, qty: line.Quantity, soldQty: sold.get(line.Barcode) || 0 }));
  const reservation = await reserveReturnQuantities(env, auth.companyCode, branch, branch, originalInvoiceNo, reservationLines);
  if (!reservation.ok) {
    await log(env, branch, "mobile", "Return", lines.length, "blocked", `رفض مرتجع موبايل للفاتورة ${originalInvoiceNo}: خسر سباق الحجز الذرّي على الصنف (${reservation.barcode})`, auth.companyCode);
    return { status: 409, body: { error: "كمية المرتجع تجاوزت الكمية المتبقية فعليًا - على الأرجح بسبب مرتجع متزامن آخر لنفس الفاتورة", barcode: reservation.barcode } };
  }

  try {
    await env.DB.prepare("INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)")
      .bind(eventId, auth.companyCode, branch, "android:" + auth.username, "Return", "Create", JSON.stringify(payload), timestamp, timestamp).run();
  } catch (err) {
    // سواء كان هذا فعليًا إعادة إرسال لنفس requestId (الحدث اتسجل فعلًا من محاولة سابقة) أو خطأ
    // حقيقي في الحفظ، الحجز اللي عملناه فوق في هذه المحاولة بالذات يبقى زائد/غير صحيح ولازم يُلغى:
    // لو كان إعادة إرسال، المحاولة الأصلية الناجحة عندها حجزها الخاص محفوظ بالفعل.
    await reservation.undo();
    const existing = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first();
    if (existing) return { status: 200, body: { accepted: true, eventId, duplicate: true } };
    await log(env, branch, "mobile", "Return", lines.length, "error", err?.message || "return insert failed", auth.companyCode);
    return { status: 409, body: { error: "كمية المرتجع تجاوزت المتبقي أو تعذر حفظه" } };
  }
  // تقرير عاشر (بند 2): المرتجع هنا بيتسجل كحدث صحيح في events (فوق) لكن قبل هذا الإصلاح ما كانش
  // بيوصل بالدفتر المركزي (stock_ledger) إطلاقًا - المسار ده (handleMobileReturn) منفصل تمامًا عن
  // handlePush ومكانش بيستدعي applyLedgerMovements زي مسار مرتجع الويندوز. النتيجة: المخزون الحقيقي
  // يزيد لكن دفتر الخادم يفضل ناقص بمقدار كل مرتجع موبايل، ويسبب رفض "رصيد غير كافٍ" لبيع حقيقي
  // ومتاح فعليًا، لحد ما حد يشغّل إعادة بناء الدفتر يدويًا. نطبّق هنا نفس حركة الدفتر اللي مسار
  // الويندوز بيعملها للمرتجع (إضافة للمخزون)، باستخدام مخزن الفاتورة الأصلية أو المخزن الافتراضي.
  const returnWarehouseName = String(salePayloadObj.WarehouseName || salePayloadObj.warehouseName || "").trim()
    || await resolveFallbackWarehouseName(env, auth.companyCode, branch);
  const returnMovements = lines
    .filter(line => line.Quantity > 0)
    .map(line => ({ branchCode: branch, warehouseName: returnWarehouseName, barcode: line.Barcode, delta: line.Quantity }));
  if (returnMovements.length) {
    // مرتجع = إضافة للمخزون دايمًا، فمفيش سيناريو "رصيد غير كافٍ" ممكن يحصل هنا أصلًا (ok:false من
    // applyLedgerMovements بيحصل بس لحركة دلتا سالبة). تقرير الفحص العميق (حادي عشر، بند 3) لفت
    // النظر لعدم فحص النتيجة هنا صراحةً - بنفحصها ونسجّل تحذيرًا واضحًا لو حصل (نظريًا) بدل ما يفضل
    // صامتًا، من غير ما نرفض الحدث اللي اتسجّل فعلًا كسجل تجاري صحيح فوق.
    const returnLedgerResult = await applyLedgerMovements(env, auth.companyCode, returnMovements);
    if (!returnLedgerResult.ok) {
      await log(env, branch, "mobile", "Return", lines.length, "blocked", `تحذير: فشل غير متوقَّع في تحديث دفتر المخزون لمرتجع موبايل (${eventId}) لصنف ${returnLedgerResult.insufficientBarcode} - راجع stock_ledger يدويًا`, auth.companyCode);
    }
  }
  await log(env, branch, "mobile", "Return", lines.length, "ok", "مرتجع من تطبيق Android", auth.companyCode);
  return { status: 201, body: { accepted: true, eventId, invoiceNo: invoice, total, originalInvoiceNo } };
}

async function buildCompanyBackupSnapshot(env, companyCode) {
  const company = await env.DB.prepare("SELECT code,name,active,created_at FROM companies WHERE code=?").bind(companyCode).first();
  const branchesRes = await env.DB.prepare("SELECT code,company_code,name,active,created_at,last_seen,last_sync_ok,last_error FROM branches WHERE company_code=? ORDER BY code").bind(companyCode).all();
  const usersRes = await env.DB.prepare("SELECT username,company_code,role,display_name,branch_code,active,updated_at FROM owner_users WHERE company_code=? ORDER BY username").bind(companyCode).all();
  const pricesRes = await env.DB.prepare("SELECT barcode,price,updated_at,decided_by FROM product_prices_by_company WHERE company_code=? ORDER BY barcode").bind(companyCode).all();
  const priceChangesRes = await env.DB.prepare("SELECT pc.barcode,pc.name,pc.old_price,pc.new_price,pc.branch_code,pc.status,pc.created_at,pc.decided_at,pc.decided_by,e.event_id FROM price_changes pc LEFT JOIN events e ON e.id=pc.event_row WHERE pc.company_code=? ORDER BY pc.id").bind(companyCode).all();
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
    schemaVersion: 2,
    exportedAt: now(),
    companyCode,
    company: company || { code: companyCode, name: companyCode, active: 1 },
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
  // Worker snapshots remain in D1. Full Windows database archives use MEGA locally
  // and are never routed through Cloudflare object storage.
  await env.DB.prepare("INSERT INTO cloud_backups(id,company_code,branch_code,kind,label,encrypted,size_bytes,payload,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .bind(id, companyCode, branchCode || "ALL", kind, label, encrypted ? 1 : 0, sizeBytes, payloadToStore, createdBy || "owner", now()).run();
  return { sizeBytes, encrypted: !!encrypted, storage: "d1" };
}

async function readBackupArtifact(env, row) {
  return decryptCloudPayload(env, row.payload);
}

async function pruneOldCloudBackups(env, companyCode, branchKey, keep = 2) {
  const rs = await env.DB.prepare("SELECT id,payload FROM cloud_backups WHERE company_code=? AND kind='cloud' AND COALESCE(branch_code,'ALL')=? ORDER BY created_at DESC").bind(companyCode, branchKey).all();
  const rows = rs.results || [];
  if (rows.length <= keep) return;
  for (const victim of rows.slice(keep)) {
    await env.DB.prepare("DELETE FROM cloud_backups WHERE id=? AND company_code=?").bind(victim.id, companyCode).run();
  }
}

async function handleAdmin(req, url, env, auth) {
  if (auth.role !== "owner") return { status: 403, body: { error: "هذه العملية لصاحب الشركة أو مدير النظام فقط" } };
  const path = url.pathname, m = req.method;
  const isBackupManagementPath = path === "/api/admin/backup" || path.startsWith("/api/admin/backup/");
  if (isBackupManagementPath && !isGoldAdmin(auth)) {
    return { status: 403, body: { error: "إدارة النسخ الاحتياطية والاستعادة متاحة لحساب gold فقط" } };
  }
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

  // إعادة بناء الرصيد المركزي (بند B - مراجعة سابعة): جدول stock_ledger بيتأسس تدريجيًا من أول
  // حركة موجبة لكل صنف/مخزن من لحظة نشر هذا الإصلاح فصاعدًا - المخزون التاريخي الموجود بالفعل قبل
  // النشر (نتيجة سنين من المبيعات/المشتريات/التحويلات) ما بيتعكسش فيه تلقائيًا. هذا المسار بيعيد
  // حساب الرصيد الحقيقي بالكامل من تاريخ الأحداث المحفوظة فعليًا (events) لكل صنف/مخزن/فرع في
  // الشركة، ويستبدل كل صفوف stock_ledger بيه - إجراء إداري صريح، مش تلقائي، ومايمسش جدول events
  // نفسه إطلاقًا (بيقرأ منه بس). مُتعمَّد: مفيش تحديد بفرع واحد (scopeBranch) هنا - حدث "Transfer"
  // واحد بينه (مش اتنين) بيخص فرعين مختلفين، فأي تحديد جزئي بفرع واحد يقرأ فقط أحداث مخزّنة تحت
  // كود فرع واحد، فيفوّت التحويلات الواردة لفرع من فرع تاني (مخزَّنة تحت كود الفرع المُرسِل) -
  // إعادة بناء الشركة بالكامل في كل مرة هي الطريقة الوحيدة المضمونة الصحة والاكتمال هنا.
  if (path === "/api/admin/stock-ledger/rebuild" && m === "POST") {
    const rows = (await env.DB.prepare(
      "SELECT branch_code,entity_type,payload FROM events WHERE company=? AND held=0 AND operation='Create' AND entity_type IN ('Sale','Return','Purchase','Transfer','PurchaseEdit','StockDelta','StockAdjustment') AND json_valid(payload)"
    ).bind(auth.companyCode).all()).results || [];
    const totals = new Map(); // key: branch|warehouse|barcode -> qty
    const bump = (branchCode, warehouseName, barcode, delta) => {
      const bc = ledgerKeyPart(branchCode), wh = ledgerKeyPart(warehouseName), bar = ledgerKeyPart(barcode);
      if (!bc || !wh || !bar || !Number.isFinite(delta) || delta === 0) return;
      const key = bc + "|" + wh + "|" + bar;
      totals.set(key, (totals.get(key) || 0) + delta);
    };
    // مراجعة خارجية تاسعة (بند 2/8): المسار الحي (handlePush) بقى يستنتج "مخزن افتراضي" من حالة
    // stock_ledger نفسها لحظيًا لما WarehouseName يكون غايبًا (resolveFallbackWarehouseName). عشان
    // إعادة البناء هنا تنتج نفس الرصيد بالظبط، لازم نطبّق نفس المبدأ: الصفوف اللي فيها اسم مخزن
    // صريح تُطبَّق أولًا (تمامًا كالسابق)، وبعدين نحدد لكل فرع "المخزن الافتراضي" من إجمالي الصفوف
    // الصريحة لنفس الفرع (نفس منطق resolveFallbackWarehouseName: اسم واحد → هو، صفر أسماء → الاسم
    // الثابت، أكتر من اسم → الأكبر رصيدًا)، ثم نطبّق الصفوف الناقصة الاسم في تمريرة ثانية.
    const deferredRows = [];
    // تقرير الفحص العميق (اثنا عشر، الخطأ 2): التحويل كان بياخد fromWh/toWh زي ما هما من غير أي
    // تطبيع أو fallback - لو أي طرف فيهم "" أو غايب، الحركة كانت بتتسجل على مخزن اسمه حرفيًا "" أو
    // "undefined" (صف شبح)، حتى هنا في إعادة البناء (رغم إن باقي الأنواع كانت بالفعل بتتأجل لمخزن
    // افتراضي صحيح). كل طرف من التحويل يتأجل لوحده لو اسمه غايب/فاضٍ.
    const deferredTransferHalves = [];
    for (const row of rows) {
      let p = null; try { p = JSON.parse(row.payload); } catch { continue; }
      if (!p || typeof p !== "object") continue;
      if (row.entity_type === "Transfer") {
        const fromBranch = p.FromBranchCode ?? p.fromBranchCode, toBranch = p.ToBranchCode ?? p.toBranchCode;
        const fromWh = normalizeWarehouseName(p.FromWarehouseName ?? p.fromWarehouseName);
        const toWh = normalizeWarehouseName(p.ToWarehouseName ?? p.toWarehouseName);
        const barcode = p.Barcode ?? p.barcode, qty = Number(p.Quantity ?? p.quantity);
        if (barcode && Number.isFinite(qty) && qty > 0) {
          if (fromWh) bump(fromBranch, fromWh, barcode, -qty); else deferredTransferHalves.push({ branch: fromBranch, barcode, delta: -qty });
          if (toWh) bump(toBranch, toWh, barcode, qty); else deferredTransferHalves.push({ branch: toBranch, barcode, delta: qty });
        }
        continue;
      }
      const explicitWarehouseName = normalizeWarehouseName(p.WarehouseName ?? p.warehouseName);
      if (!explicitWarehouseName) { deferredRows.push({ row, p }); continue; }
      if (row.entity_type === "PurchaseEdit") {
        const adjustments = Array.isArray(p.Adjustments) ? p.Adjustments : (Array.isArray(p.adjustments) ? p.adjustments : []);
        for (const a of adjustments) bump(row.branch_code, explicitWarehouseName, a.Barcode ?? a.barcode, Number(a.Delta ?? a.delta));
      } else if (row.entity_type === "StockDelta" || row.entity_type === "StockAdjustment") {
        const barcode = p.Barcode ?? p.barcode;
        const qty = Number(row.entity_type === "StockAdjustment" ? (p.delta ?? p.Delta) : (p.Quantity ?? p.quantity));
        bump(row.branch_code, explicitWarehouseName, barcode, qty);
      } else {
        const items = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
        const sign = row.entity_type === "Sale" ? -1 : 1;
        for (const it of items) bump(row.branch_code, explicitWarehouseName, it.Barcode ?? it.barcode, sign * Number(it.Quantity ?? it.quantity));
      }
    }
    // تحديد المخزن الافتراضي لكل فرع من إجمالي الصفوف الصريحة (نفس مبدأ resolveFallbackWarehouseName)
    const branchWarehouseTotals = new Map(); // branch -> Map(warehouse -> qty)
    for (const [key, qty] of totals) {
      const [bc, wh] = key.split("|");
      if (!branchWarehouseTotals.has(bc)) branchWarehouseTotals.set(bc, new Map());
      const m2 = branchWarehouseTotals.get(bc);
      m2.set(wh, (m2.get(wh) || 0) + qty);
    }
    const fallbackWarehouseForBranch = (bc) => {
      const m2 = branchWarehouseTotals.get(bc);
      if (!m2 || m2.size === 0) return DEFAULT_FALLBACK_WAREHOUSE_NAME;
      if (m2.size === 1) return [...m2.keys()][0];
      let best = null, bestQty = -Infinity;
      for (const [wh, qty] of m2) { if (qty > bestQty) { bestQty = qty; best = wh; } }
      return best;
    };
    for (const { row, p } of deferredRows) {
      const warehouseName = fallbackWarehouseForBranch(ledgerKeyPart(row.branch_code));
      if (row.entity_type === "PurchaseEdit") {
        const adjustments = Array.isArray(p.Adjustments) ? p.Adjustments : (Array.isArray(p.adjustments) ? p.adjustments : []);
        for (const a of adjustments) bump(row.branch_code, warehouseName, a.Barcode ?? a.barcode, Number(a.Delta ?? a.delta));
      } else if (row.entity_type === "StockDelta" || row.entity_type === "StockAdjustment") {
        const barcode = p.Barcode ?? p.barcode;
        const qty = Number(row.entity_type === "StockAdjustment" ? (p.delta ?? p.Delta) : (p.Quantity ?? p.quantity));
        bump(row.branch_code, warehouseName, barcode, qty);
      } else {
        const items = Array.isArray(p.Items) ? p.Items : (Array.isArray(p.items) ? p.items : []);
        const sign = row.entity_type === "Sale" ? -1 : 1;
        for (const it of items) bump(row.branch_code, warehouseName, it.Barcode ?? it.barcode, sign * Number(it.Quantity ?? it.quantity));
      }
    }
    for (const half of deferredTransferHalves) {
      bump(half.branch, fallbackWarehouseForBranch(ledgerKeyPart(half.branch)), half.barcode, half.delta);
    }
    const stmts = [env.DB.prepare("DELETE FROM stock_ledger WHERE company_code=?").bind(auth.companyCode)];
    for (const [key, qty] of totals) {
      const [bc, wh, bar] = key.split("|");
      stmts.push(env.DB.prepare(
        "INSERT INTO stock_ledger(company_code,branch_code,warehouse_name,barcode,quantity,updated_at) VALUES(?,?,?,?,?,?)"
      ).bind(auth.companyCode, bc, wh, bar, qty, now()));
    }
    await env.DB.batch(stmts);
    await log(env, null, "admin", "StockLedger", totals.size, "ok", `إعادة بناء الرصيد المركزي لكل فروع الشركة (${totals.size} صنف/مخزن)`, auth.companyCode);
    return { status: 200, body: { rebuilt: totals.size } };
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
    const lastAny = list.map(b => b.last_sync_ok).filter(Boolean).sort().pop() || null;
    const body = { service: "ok", time: now(), companyCode: auth.companyCode, companyName: comp?.name || auth.companyCode, branches: list, connected: list.filter(b => b.online).length, disconnected: list.filter(b => !b.online).length, lastGeneralSync: lastAny };
    // Manager accounts are restricted to one branch. Do not leak company-wide usage,
    // event totals, or limits through the status endpoint.
    if (!restricted) {
      const u = await env.DB.prepare("SELECT requests,bytes_in,bytes_out,errors FROM usage_daily_by_company WHERE company_code=? AND day=?").bind(auth.companyCode, today).first() || { requests: 0, bytes_in: 0, bytes_out: 0, errors: 0 };
      const um = await env.DB.prepare("SELECT COALESCE(SUM(requests),0) r,COALESCE(SUM(bytes_in),0) i,COALESCE(SUM(bytes_out),0) o FROM usage_daily_by_company WHERE company_code=? AND day LIKE ?").bind(auth.companyCode, month + "%").first();
      const tot = await env.DB.prepare("SELECT COUNT(*) c FROM events WHERE company=?").bind(auth.companyCode).first();
      const pend = isOwnerActor ? await env.DB.prepare("SELECT COUNT(*) c FROM price_changes WHERE company_code=? AND status='pending'").bind(auth.companyCode).first() : { c: 0 };
      body.usage = { today: { requests: u.requests, bytesIn: u.bytes_in, bytesOut: u.bytes_out, errors: u.errors }, month: { requests: um.r, bytesIn: um.i, bytesOut: um.o }, totalEvents: tot.c, pendingPriceApprovals: pend.c };
      body.limits = LIMITS;
    }
    return { status: 200, body };
  }

  if (path === "/api/admin/branches" && m === "POST") {
    // Creating and managing branches is reserved strictly for the protected "gold"
    // system admin account (either via its authenticated JWT or the central master key).
    if (!isGoldAdmin(auth)) return { status: 403, body: { error: "إنشاء الفروع متاح لحساب gold (مدير النظام) فقط" } };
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
    if (!isGoldAdmin(auth)) return { status: 403, body: { error: "التحكم في الفروع وتعديلها متاح لحساب gold (مدير النظام) فقط" } };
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
    if (rawBranch) {
      const br = await env.DB.prepare("SELECT active FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(rawBranch, companyCode).first();
      const implicitMain = rawBranch === "MAIN" && companyCode === "MAIN" && !br;
      if ((!br && !implicitMain) || (br && !br.active))
        return { status: 400, body: { error: "الفرع المحدد غير مسجل أو موقوف داخل الشركة" } };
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
    const hasBranch = Object.prototype.hasOwnProperty.call(b, "branchCode");
    const branchCode = b.branchCode ? String(b.branchCode).trim().toUpperCase() : null;
    const displayName = String(b.displayName || "").trim() || username, active = (b.active === false) ? 0 : 1;
    if (!username || username.length > 64 || !passwordHash || !storedRole) return { status: 400, body: { error: "بيانات المستخدم ناقصة أو الدور غير مسموح" } };
    if (roleRaw === "admin" && !auth.viaMasterKey) {
      return { status: 403, body: { error: "إنشاء أو ترقية حساب Admin متاح بمفتاح الإدارة المركزي فقط" } };
    }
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
    if (nextBranch) {
      const assigned = await env.DB.prepare("SELECT code,active FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(nextBranch, companyCode).first();
      const implicitMain = nextBranch === "MAIN" && companyCode === "MAIN" && !assigned;
      if ((!assigned && !implicitMain) || (assigned && !assigned.active)) {
        return { status: 400, body: { error: "الفرع المعيّن غير موجود أو موقوف داخل الشركة المحددة" } };
      }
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
        if (bcUpper) {
          const br = await env.DB.prepare("SELECT active FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(bcUpper, auth.companyCode).first();
          const implicitMain = bcUpper === "MAIN" && auth.companyCode === "MAIN" && !br;
          if ((!br && !implicitMain) || (br && !br.active))
            return { status: 400, body: { error: "الفرع المحدد غير مسجل أو موقوف داخل الشركة" } };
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
      await env.DB.prepare("UPDATE price_changes SET status='rejected',decided_at=?,decided_by=? WHERE id=? AND company_code=? AND status='pending'").bind(now(), auth.username || "owner", id, auth.companyCode).run();
      if (ch.old_price == null && ch.event_row) await env.DB.prepare("UPDATE events SET held=2 WHERE id=? AND company=?").bind(ch.event_row, auth.companyCode).run();
      await log(env, ch.branch_code, "admin", "Price", 1, "ok", `رفض سعر ${ch.barcode}`, auth.companyCode);
      return { status: 200, body: { ok: true } };
    }
    // Optimistic-concurrency check: this pending request was queued against a specific
    // base price (ch.old_price, null meaning "no price existed yet"). If the authoritative
    // price has since moved — another approval, or a direct owner/master-key push — reject
    // this stale approval instead of silently overwriting whatever changed it in between.
    const priceAtApprovalTime = await env.DB.prepare("SELECT price FROM product_prices_by_company WHERE company_code=? AND barcode=?").bind(auth.companyCode, ch.barcode).first();
    const basePriceStillCurrent = ch.old_price == null ? !priceAtApprovalTime : (priceAtApprovalTime && Number(priceAtApprovalTime.price) === Number(ch.old_price));
    if (!basePriceStillCurrent) {
      return { status: 409, body: { error: "السعر الحالي تغيّر منذ إنشاء هذا الطلب (تم اعتماد سعر آخر له في هذه الأثناء). الرجاء مراجعة السعر الحالي قبل اتخاذ قرار جديد.", currentPrice: priceAtApprovalTime?.price ?? null } };
    }
    await env.DB.prepare("INSERT INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by) VALUES(?,?,?,?,?) ON CONFLICT(company_code,barcode) DO UPDATE SET price=?,updated_at=?,decided_by=?").bind(auth.companyCode, ch.barcode, ch.new_price, now(), auth.username || "owner", ch.new_price, now(), auth.username || "owner").run();
    await env.DB.prepare("UPDATE price_changes SET status='approved',decided_at=?,decided_by=? WHERE id=? AND company_code=? AND status='pending'").bind(now(), auth.username || "owner", id, auth.companyCode).run();
    const ev = ch.event_row ? await env.DB.prepare("SELECT * FROM events WHERE id=? AND company=?").bind(ch.event_row, auth.companyCode).first() : null;
    let p = {}; try { p = JSON.parse(ev?.payload || "{}"); } catch { }
    p.Barcode = p.Barcode ?? ch.barcode; p.Name = p.Name ?? ch.name; p.SalePrice = ch.new_price; delete p.salePrice;
    if (ev && ev.held === 1) await env.DB.prepare("UPDATE events SET held=0,payload=? WHERE id=? AND company=?").bind(JSON.stringify(p), ev.id, auth.companyCode).run();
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
    // Full cloud backups are MEGA-only in the Windows desktop application.
    // Keep historical D1 rows untouched, but reject all new D1 snapshot writes.
    // مراجعة خارجية خامسة لاحظت إن هذه الرسالة كانت الوحيدة في الخادم المكتوبة بالإنجليزية مباشرة
    // بدل العربية - فمستخدم بالوضع العربي كان هيشوفها بالإنجليزية بدل ما تترجم زي باقي الرسائل.
    return { status: 410, body: { error: "النسخ السحابي عبر D1 متوقف؛ استخدم النسخة الاحتياطية الحالية عبر MEGA في تطبيق الويندوز." } };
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

    // Create and verify a mandatory safety snapshot before applying any destructive restore statement.
    const preRestore = await buildCompanyBackupSnapshot(env, auth.companyCode);
    const safetyId = `safety_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    await storeBackupArtifact(env, {
      id: safetyId, companyCode: auth.companyCode, branchCode: "ALL", kind: "safety",
      label: `Safety_Before_Restore_${now().slice(0, 19)}`,
      snapshotText: JSON.stringify(preRestore), encrypted: true, createdBy: auth.username || "owner"
    });

    let restoredBranches = 0, restoredPrices = 0, restoredEvents = 0, restoredUsers = 0;
    let usersNeedPasswordReset = 0, restoredPriceChanges = 0, restoredReturnBalances = 0;
    const restoredBranchKeys = [];
    const restoreStmts = [
      env.DB.prepare("DELETE FROM price_changes WHERE company_code=?").bind(auth.companyCode),
      env.DB.prepare("DELETE FROM mobile_return_balances WHERE company_code=?").bind(auth.companyCode),
      env.DB.prepare("DELETE FROM product_prices_by_company WHERE company_code=?").bind(auth.companyCode),
      env.DB.prepare("DELETE FROM events WHERE company=?").bind(auth.companyCode)
    ];

    const companyName = String(snapshot.company?.name || snapshot.companyName || "").trim();
    if (companyName) {
      restoreStmts.push(env.DB.prepare("UPDATE companies SET name=? WHERE code=?").bind(companyName.slice(0, 120), auth.companyCode));
    }

    const snapshotBranchCodes = new Set();
    const snapshotActiveBranchCodes = new Set();
    for (const br of snapshot.branches) {
      const code = String(br?.code || "").trim().toUpperCase();
      const name = String(br?.name || "").trim();
      if (!/^[A-Z0-9_-]{2,20}$/.test(code) || !name) continue;
      snapshotBranchCodes.add(code);
      if (br.active !== false && Number(br.active) !== 0) snapshotActiveBranchCodes.add(code);
      const existingBr = await env.DB.prepare("SELECT code FROM branches WHERE UPPER(code)=UPPER(?) AND company_code=?").bind(code, auth.companyCode).first();
      if (existingBr) {
        // Keep the current key_hash: restoring business data must not silently break paired devices.
        restoreStmts.push(
          env.DB.prepare("UPDATE branches SET name=?,active=?,last_seen=?,last_sync_ok=?,last_error=? WHERE code=? AND company_code=?")
            .bind(name, br.active === false ? 0 : 1, br.last_seen || null, br.last_sync_ok || null, br.last_error || null, existingBr.code, auth.companyCode)
        );
      } else {
        const newBranchKey = newKey();
        restoredBranchKeys.push({ code, key: newBranchKey });
        restoreStmts.push(
          env.DB.prepare("INSERT INTO branches(code,company_code,name,key_hash,active,created_at,last_seen,last_sync_ok,last_error) VALUES(?,?,?,?,?,?,?,?,?)")
            .bind(code, auth.companyCode, name, await sha256(newBranchKey), br.active === false ? 0 : 1, br.created_at || now(), br.last_seen || null, br.last_sync_ok || null, br.last_error || null)
        );
      }
      restoredBranches++;
    }

    // Branches created after the snapshot are preserved for history, but disabled so they cannot keep syncing.
    const currentBranches = (await env.DB.prepare("SELECT code FROM branches WHERE company_code=?").bind(auth.companyCode).all()).results || [];
    for (const current of currentBranches) {
      if (!snapshotBranchCodes.has(String(current.code).toUpperCase())) {
        restoreStmts.push(env.DB.prepare("UPDATE branches SET active=0 WHERE code=? AND company_code=?").bind(current.code, auth.companyCode));
      }
    }

    // Restore user metadata only. Password hashes are intentionally not exported; missing accounts
    // are recreated disabled and must receive a new password from the company owner.
    if (Array.isArray(snapshot.users)) {
      const currentUsers = (await env.DB.prepare("SELECT username,role,active FROM owner_users WHERE company_code=?").bind(auth.companyCode).all()).results || [];
      const currentByName = new Map(currentUsers.map(u => [String(u.username).toLowerCase(), u]));
      const snapshotNames = new Set();
      const validUsers = [];
      for (const u of snapshot.users) {
        const username = String(u?.username || "").trim();
        const role = String(u?.role || "").trim().toLowerCase();
        if (!username || username.length > 64 || username.toLowerCase() === "gold" || role === "admin") continue;
        if (!["owner", "manager", "cashier"].includes(role)) continue;
        const branchCode = String(u.branch_code || u.branchCode || "").trim().toUpperCase() || null;
        const branchIsValid = !branchCode ||
          snapshotActiveBranchCodes.has(branchCode) ||
          (branchCode === "MAIN" && auth.companyCode === "MAIN" && !snapshotBranchCodes.has("MAIN"));
        if (!branchIsValid || ((role === "manager" || role === "cashier") && !branchCode)) continue;
        snapshotNames.add(username.toLowerCase());
        validUsers.push({
          username, role, branchCode,
          displayName: String(u.display_name || u.displayName || username).trim().slice(0, 120) || username,
          active: u.active === false || Number(u.active) === 0 ? 0 : 1,
          existing: currentByName.get(username.toLowerCase()) || null
        });
      }
      const hasRestorableActiveOwner = validUsers.some(u => u.role === "owner" && u.active === 1 && u.existing);
      const currentActiveOwners = currentUsers.filter(u => String(u.role).toLowerCase() === "owner" && !!u.active);
      const preserveOwner = !hasRestorableActiveOwner && currentActiveOwners.length
        ? String(currentActiveOwners[0].username).toLowerCase()
        : null;

      for (const u of validUsers) {
        const existing = u.existing;
        if (existing) {
          const keepOwner = preserveOwner === u.username.toLowerCase();
          const role = keepOwner ? "Owner" : u.role[0].toUpperCase() + u.role.slice(1);
          const active = keepOwner ? 1 : u.active;
          restoreStmts.push(
            env.DB.prepare("UPDATE owner_users SET role=?,display_name=?,branch_code=?,active=?,updated_at=? WHERE username=? AND company_code=?")
              .bind(role, u.displayName, u.branchCode, active, now(), existing.username, auth.companyCode)
          );
          restoredUsers++;
        } else {
          restoreStmts.push(
            env.DB.prepare("INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,0,?)")
              .bind(u.username, auth.companyCode, "RESET_REQUIRED", u.role[0].toUpperCase() + u.role.slice(1), u.displayName, u.branchCode, now())
          );
          usersNeedPasswordReset++;
        }
      }
      for (const current of currentUsers) {
        const lower = String(current.username).toLowerCase();
        if (lower === "gold" || String(current.role).toLowerCase() === "admin" || snapshotNames.has(lower)) continue;
        if (preserveOwner === lower) continue;
        restoreStmts.push(env.DB.prepare("UPDATE owner_users SET active=0,updated_at=? WHERE username=? AND company_code=?").bind(now(), current.username, auth.companyCode));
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
    const restoredPriceChangeEvents = [];
    const saleBalanceStmts = [];
    const returnBalanceStmts = [];
    for (const ev of snapshot.events) {
      const eid = String(ev?.event_id || ev?.eventId || "").trim();
      const bc = String(ev?.branch_code || ev?.branchCode || "MAIN").trim().toUpperCase();
      const et = String(ev?.entity_type || ev?.entityType || "").trim();
      const op = String(ev?.operation || "").trim();
      if (!eid || !et || !op) continue;
      if (!snapshotBranchCodes.has(bc) && bc !== "CENTRAL" && !(bc === "MAIN" && auth.companyCode === "MAIN")) continue;
      const payloadStr = typeof ev.payload === "string" ? ev.payload : JSON.stringify(ev.payload || {});
      const held = Number(ev.held || 0);
      restoreStmts.push(
        env.DB.prepare("INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,?)")
          .bind(eid, auth.companyCode, bc, ev.device_id || ev.deviceId || null, et, op, payloadStr, ev.created_at || ev.createdAt || null, ev.received_at || now(), held)
      );
      if (held !== 0) continue;
      const payload = eventPayload(payloadStr);
      if (et === "Sale" && op === "Create") {
        const sale = payload.Sale || payload.sale || payload;
        const invoiceNo = String(sale.InvoiceNo || sale.invoiceNo || sale.InvoiceNumber || sale.invoiceNumber || sale.Number || payload.InvoiceNo || payload.invoiceNo || "").trim();
        const items = Array.isArray(sale.Items) ? sale.Items : (Array.isArray(sale.items) ? sale.items : (Array.isArray(payload.Items) ? payload.Items : (Array.isArray(payload.items) ? payload.items : [])));
        if (invoiceNo) for (const item of items) {
          const barcode = String(item.Barcode || item.barcode || item.ProductBarcode || item.productBarcode || "").trim();
          const qty = Number(item.Quantity ?? item.quantity ?? item.Qty ?? item.qty ?? 0);
          if (!barcode || !Number.isFinite(qty) || qty <= 0) continue;
          saleBalanceStmts.push(
            env.DB.prepare("INSERT INTO mobile_return_balances(company_code,branch_code,invoice_no,barcode,sold_quantity,returned_quantity) VALUES(?,?,?,?,?,0) ON CONFLICT(company_code,branch_code,invoice_no,barcode) DO UPDATE SET sold_quantity=excluded.sold_quantity,returned_quantity=0")
              .bind(auth.companyCode, bc, invoiceNo, barcode, qty)
          );
        }
      } else if (et === "Return" && op === "Create") {
        const ret = payload.Return || payload.return || payload;
        const invoiceNo = String(ret.OriginalInvoiceNo || ret.originalInvoiceNo || ret.SaleInvoiceNo || ret.saleInvoiceNo || "").trim();
        const items = Array.isArray(ret.Items) ? ret.Items : (Array.isArray(ret.items) ? ret.items : (Array.isArray(payload.Items) ? payload.Items : (Array.isArray(payload.items) ? payload.items : [])));
        if (invoiceNo) for (const item of items) {
          const barcode = String(item.Barcode || item.barcode || item.ProductBarcode || item.productBarcode || "").trim();
          const qty = Math.abs(Number(item.Quantity ?? item.quantity ?? item.Qty ?? item.qty ?? 0));
          if (!barcode || !Number.isFinite(qty) || qty <= 0) continue;
          returnBalanceStmts.push(
            env.DB.prepare("UPDATE mobile_return_balances SET returned_quantity=MIN(sold_quantity,returned_quantity+?) WHERE company_code=? AND UPPER(branch_code)=UPPER(?) AND invoice_no=? AND barcode=?")
              .bind(qty, auth.companyCode, bc, invoiceNo, barcode)
          );
        }
      }
    }
    const eventInsertEndIdx = restoreStmts.length;
    restoredReturnBalances = saleBalanceStmts.length;
    restoreStmts.push(...saleBalanceStmts, ...returnBalanceStmts);

    // Build the price_changes inserts up front and run them INSIDE the same atomic
    // batch as everything else (it already includes a DELETE FROM price_changes for
    // this company), instead of as separate sequential .run() calls afterward. Doing
    // them afterward meant a mid-loop failure (or a request retry/double-submit) could
    // leave price_changes partially restored alongside an already-committed batch, and
    // re-querying by barcode/branch/price/status/created_at to find the row just
    // inserted was ambiguous whenever two snapshot entries shared all of those fields
    // (eg. a batch of price changes recorded in the same second) — both would resolve
    // to the same "most recent" id, wrongly linking the second one's event_row to the
    // first's price_changes row. Using the batch result's own last_row_id removes the
    // ambiguity entirely.
    const priceChangeEntries = [];
    const priceChangeInsertStartIdx = restoreStmts.length;
    if (Array.isArray(snapshot.priceChanges)) {
      for (const pc of snapshot.priceChanges) {
        const barcode = String(pc?.barcode || "").trim();
        const branchCode = String(pc?.branch_code || pc?.branchCode || "").trim().toUpperCase();
        const newPrice = Number(pc?.new_price ?? pc?.newPrice);
        const status = String(pc?.status || "pending").toLowerCase();
        if (!barcode || !snapshotBranchCodes.has(branchCode) || !Number.isFinite(newPrice) || !["pending", "approved", "rejected"].includes(status)) continue;
        const createdAt = pc.created_at || pc.createdAt || now();
        restoreStmts.push(
          env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,event_row,created_at,decided_at,decided_by) VALUES(?,?,?,?,?,?,?,NULL,?,?,?)")
            .bind(auth.companyCode, barcode, pc.name || null, pc.old_price ?? pc.oldPrice ?? null, newPrice, branchCode, status, createdAt, pc.decided_at || pc.decidedAt || null, pc.decided_by || pc.decidedBy || null)
        );
        priceChangeEntries.push({ eventId: String(pc.event_id || pc.eventId || "").trim() });
      }
    }

    const batchResults = await env.DB.batch(restoreStmts);
    for (let i = eventInsertStartIdx; i < eventInsertEndIdx; i++) {
      restoredEvents += Number(batchResults[i]?.meta?.changes || 0);
    }

    for (let i = 0; i < priceChangeEntries.length; i++) {
      const insertedId = batchResults[priceChangeInsertStartIdx + i]?.meta?.last_row_id;
      if (!insertedId) continue;
      restoredPriceChanges++;
      const eventId = priceChangeEntries[i].eventId;
      if (eventId) {
        const evRow = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company=?").bind(eventId, auth.companyCode).first();
        if (evRow?.id) await env.DB.prepare("UPDATE price_changes SET event_row=? WHERE id=? AND company_code=?").bind(evRow.id, insertedId, auth.companyCode).run();
      }
    }

    const detailMsg = `${b.source === "cloud" ? "سحابي" : "محلي"} · أمان: ${safetyId} · فروع: ${restoredBranches} · مستخدمون: ${restoredUsers} · أحداث: ${restoredEvents}`;
    await recordBackupActivity(env, auth.companyCode, b.source === "cloud" ? "استعادة سحابية" : "استعادة محلية", "نجاح", auth.username || "owner", detailMsg);
    await log(env, null, "admin", "BackupRestore", restoredEvents, "ok", detailMsg, auth.companyCode);
    return {
      status: 200,
      body: {
        ok: true, safetyBackupId: safetyId, restoredBranches, restoredBranchKeys,
        restoredUsers, usersNeedPasswordReset, restoredPrices, restoredPriceChanges,
        restoredEvents, restoredReturnBalances
      }
    };
  }

  return { status: 404, body: { error: "مسار غير معروف" } };
}

export default {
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
          let r;
          if (url.pathname === "/api/mobile/summary" && req.method === "GET") r = await handleMobileSummary(url, env, auth);
          else if (url.pathname === "/api/mobile/operations") r = await handleMobileOperations(req, url, env, auth);
          else if (url.pathname === "/api/mobile/returns" && req.method === "POST") r = await handleMobileReturn(req, env, auth);
          else if (url.pathname === "/api/sync/push" && req.method === "POST") r = await handlePush(req, env, auth);
          else if (url.pathname === "/api/sync/restore-replay" && req.method === "POST") r = await handleRestoreReplay(req, env, auth);
          else if (url.pathname === "/api/sync/pull" && req.method === "GET") r = await handlePull(url, env, auth);
          else if (url.pathname === "/api/whoami" && req.method === "GET") {
            r = { status: 200, body: { role: auth.userRole || auth.role, sessionRole: auth.role, userRole: auth.userRole || (auth.role === "owner" ? "owner" : "branch"), branchCode: auth.code ?? auth.assignedBranch ?? null, companyCode: auth.companyCode, username: auth.username || null } };
          }
          else if (url.pathname.startsWith("/api/admin/backup/archive")) r = { status: 410, body: { error: "مسار النسخ القديم متوقف؛ النسخ السحابي يتم عبر MEGA فقط." } };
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
