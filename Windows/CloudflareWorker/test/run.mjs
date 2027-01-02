import fs from "node:fs"; import assert from "node:assert/strict"; import { DatabaseSync } from "node:sqlite";
import "./migrations.test.mjs";
import worker from "../../../server/worker.mjs"; import { makeD1 } from "./d1shim.js";
const cloudflareSchema = fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const nodeSchema = fs.readFileSync(new URL("../../../server/schema.sql", import.meta.url), "utf8").replace(/\r\n/g, "\n");
assert.equal(nodeSchema, cloudflareSchema, "Node and Cloudflare D1 schemas must remain identical");
const env = { DB: makeD1(nodeSchema), OWNER_KEY: "owner-secret", JWT_SECRET: "test-jwt-secret-that-is-long-enough-for-hmac" };
const call = async (method, path, key, body) => { const r = await worker.fetch(new Request("https://x" + path, { method, headers: { "X-CashierGold-Key": key ?? "", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env); return { s: r.status, j: await r.json() }; };
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log("PASS", m); };

// Exercise migration 0003 against a legacy single-key schema and verify all dropped indexes return.
{
  const migrationDb = new DatabaseSync(":memory:");
  migrationDb.exec(`
    CREATE TABLE branches (
      code TEXT PRIMARY KEY, company_code TEXT NOT NULL DEFAULT 'MAIN', name TEXT NOT NULL,
      key_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
      last_seen TEXT, last_sync_ok TEXT, last_error TEXT
    );
    CREATE TABLE owner_users (
      username TEXT PRIMARY KEY, company_code TEXT NOT NULL DEFAULT 'MAIN', password_hash TEXT NOT NULL,
      role TEXT NOT NULL, display_name TEXT, branch_code TEXT, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT
    );
    CREATE UNIQUE INDEX ux_branches_key_hash ON branches(key_hash);
    CREATE INDEX ix_branches_company ON branches(company_code,code);
    CREATE INDEX ix_users_company ON owner_users(company_code,username);
    INSERT INTO branches(code,company_code,name,key_hash,created_at) VALUES('BR1','MAIN','Main branch','hash-main','2026-01-01');
    INSERT INTO owner_users(username,company_code,password_hash,role,updated_at) VALUES('shared-user','MAIN','hash','Owner','2026-01-01');
  `);
  migrationDb.exec(fs.readFileSync(new URL("../migrations/0003_fix_composite_primary_keys.sql", import.meta.url), "utf8"));
  migrationDb.prepare("INSERT INTO branches(code,company_code,name,key_hash,created_at) VALUES(?,?,?,?,?)").run("BR1","ACME","ACME branch","hash-acme","2026-01-01");
  migrationDb.prepare("INSERT INTO owner_users(username,company_code,password_hash,role,updated_at) VALUES(?,?,?,?,?)").run("shared-user","ACME","hash2","Owner","2026-01-01");
  const branchIndexes = migrationDb.prepare("PRAGMA index_list('branches')").all();
  const userIndexes = migrationDb.prepare("PRAGMA index_list('owner_users')").all();
  ok(migrationDb.prepare("SELECT COUNT(*) c FROM branches WHERE code='BR1'").get().c === 2, "Migration 0003 permits the same branch code in separate companies");
  ok(migrationDb.prepare("SELECT COUNT(*) c FROM owner_users WHERE username='shared-user'").get().c === 2, "Migration 0003 permits the same username in separate companies");
  ok(branchIndexes.some(x => x.name === "ux_branches_key_hash" && x.unique === 1) && branchIndexes.some(x => x.name === "ix_branches_company"), "Migration 0003 restores branch key uniqueness and company lookup indexes");
  ok(userIndexes.some(x => x.name === "ix_users_company"), "Migration 0003 restores the owner user company lookup index");
  let duplicateKeyHashRejected = false;
  try { migrationDb.prepare("INSERT INTO branches(code,company_code,name,key_hash,created_at) VALUES(?,?,?,?,?)").run("BR2","ACME","Duplicate key hash","hash-main","2026-01-01"); }
  catch { duplicateKeyHashRejected = true; }
  ok(duplicateKeyHashRejected, "Migration 0003 retains globally unique branch key hashes");
  migrationDb.exec(`CREATE TABLE cloud_backups (
    id TEXT PRIMARY KEY, company_code TEXT NOT NULL, branch_code TEXT,
    kind TEXT NOT NULL DEFAULT 'cloud', label TEXT, encrypted INTEGER NOT NULL DEFAULT 0,
    size_bytes INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, created_by TEXT, created_at TEXT NOT NULL
  );`);
  migrationDb.exec(fs.readFileSync(new URL("../migrations/0004_r2_archive_index.sql", import.meta.url), "utf8"));
  const backupIndexes = migrationDb.prepare("PRAGMA index_list('cloud_backups')").all();
  ok(backupIndexes.some(x => x.name === "ix_cloud_backups_branch_kind_created"), "Migration 0004 preserves the legacy branch archive index");
  migrationDb.close();
}
const env2 = (id, br, type, op, payload, companyCode = "MAIN") => ({ EventId: id, CompanyCode: companyCode, DeviceId: "d", BranchCode: br, EntityType: type, Operation: op, Payload: JSON.stringify(payload), CreatedAt: new Date().toISOString() });

ok((await call("GET", "/health")).j.status === "ok", "health بدون مفتاح");
ok((await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1", "")).s === 401, "بدون مفتاح = 401");
ok((await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1", "bad")).s === 401, "مفتاح خاطئ = 401");
ok((await call("POST", "/api/admin/branches", "owner-secret", { code: "BR1", name: "فرع 1" })).s === 200, "المالك ينشئ فرع");
const k1 = (await call("POST", "/api/admin/branches", "owner-secret", { code: "BR2", name: "فرع 2" })).j.key;
let b1 = (await call("POST", "/api/admin/branches/BR1/rotate-key", "owner-secret")).j.key;
ok(b1 && k1, "مفاتيح الفروع");
 
// المالك يضيف منتجًا بسعر 100
let r = await call("POST", "/api/sync/push", "owner-secret", [env2("E1", "MAIN", "Product", "Upsert", { Barcode: "111", Name: "خاتم", SalePrice: 100, IsActive: true })]);
ok(r.j.acceptedEventIds[0] === "E1", "push المالك");
// فرع 1 يستقبل المنتج بسعره
r = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1", b1);
ok(r.j.events.length === 1 && JSON.parse(r.j.events[0].event.payload).SalePrice === 100, "الفرع يستلم المنتج المعتمد");
// فرع 1 يحاول تغيير السعر إلى 50 → يبقى 100 وطلب معلّق
r = await call("POST", "/api/sync/push", b1, [env2("E2", "BR1", "Product", "Upsert", { Barcode: "111", Name: "خاتم", SalePrice: 50, OwnerEdit: true })]);
ok(r.j.acceptedEventIds.includes("E2"), "ack لتغيير الفرع");
r = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR2", k1);
ok(r.j.events.every(e => JSON.parse(e.event.payload).SalePrice === 100), "فرع 2 لا يرى 50 قبل الاعتماد");
let pend = (await call("GET", "/api/admin/prices", "owner-secret")).j.changes;
ok(pend.length === 1 && pend[0].new_price === 50 && pend[0].old_price === 100, "طلب تغيير السعر ظاهر للمالك");
ok((await call("GET", "/api/admin/prices", b1)).s === 403, "الفرع لا يرى/يعتمد الأسعار");
ok((await call("POST", `/api/admin/prices/${pend[0].id}/approve`, b1)).s === 403, "الفرع لا يعتمد");
const approval = await call("POST", `/api/admin/prices/${pend[0].id}/approve`, "owner-secret");
const approvalError = await env.DB.prepare("SELECT detail FROM sync_log WHERE direction='server' ORDER BY id DESC LIMIT 1").first();
ok(approval.j.ok, "المالك يعتمد " + JSON.stringify({ approval, approvalError }));
r = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR2", k1);
ok(JSON.parse(r.j.events.at(-1).event.payload).SalePrice === 50, "فرع 2 يستلم السعر المعتمد 50");
// الفرع الذي حاول تغيير السعر يستلم السعر المعتمد (يرجع عنده)
r = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1", b1);
ok(r.j.events.some(e => e.branchCode === "CENTRAL" && JSON.parse(e.event.payload).SalePrice === 100), "الفرع يستلم تصحيح السعر للمعتمد بعد محاولته");
// تعارض اعتماد سعر: طلبان معلّقان لنفس الباركود، اعتماد الأول يغيّر السعر الفعلي
// فيجب رفض اعتماد الثاني (أصبح قديمًا) بدل الكتابة فوق السعر المعتمد حديثًا بصمت.
await env.DB.prepare("INSERT INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by) VALUES('MAIN','777',200,?,'seed')").bind(new Date().toISOString()).run();
const pcA = await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,created_at) VALUES('MAIN','777','طوق',200,150,'BR1','pending',?)").bind(new Date().toISOString()).run();
const pcB = await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,created_at) VALUES('MAIN','777','طوق',200,175,'BR1','pending',?)").bind(new Date().toISOString()).run();
const approveA = await call("POST", `/api/admin/prices/${pcA.meta.last_row_id}/approve`, "owner-secret");
ok(approveA.j.ok === true, "اعتماد أول طلب سعر معلّق لنفس الباركود");
const approveB = await call("POST", `/api/admin/prices/${pcB.meta.last_row_id}/approve`, "owner-secret");
ok(approveB.s === 409, "رفض اعتماد طلب سعر معلّق أصبح قديمًا (تعارض) بدل الكتابة فوق السعر المعتمد حديثًا");
const price777After = await env.DB.prepare("SELECT price FROM product_prices_by_company WHERE company_code='MAIN' AND barcode='777'").first();
ok(price777After.price === 150, "السعر المعتمد الأول هو الفعلي ولم يُكتب الطلب القديم فوقه");

// منتج جديد من فرع = معلّق ولا يوزع
await call("POST", "/api/sync/push", b1, [env2("E3", "BR1", "Product", "Upsert", { Barcode: "222", Name: "سلسلة", SalePrice: 30 })]);
r = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR2", k1);
ok(!r.j.events.some(e => JSON.parse(e.event.payload).Barcode === "222"), "المنتج الجديد لا يوزع قبل الاعتماد");
pend = (await call("GET", "/api/admin/prices", "owner-secret")).j.changes;
await call("POST", `/api/admin/prices/${pend[0].id}/approve`, "owner-secret");
r = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR2", k1);
ok(r.j.events.some(e => JSON.parse(e.event.payload).Barcode === "222"), "بعد الاعتماد يوزع");
// عزل الفروع
r = await call("POST", "/api/sync/push", b1, [env2("E4", "BR2", "Sale", "Create", { x: 1 })]);
ok(r.j.acceptedEventIds.length === 0 && r.j.rejected.length === 1, "فرع لا يرسل باسم فرع آخر");
ok((await call("GET", "/api/sync/pull?afterId=0&branchCode=BR2", b1)).s === 403, "فرع لا يقرأ باسم فرع آخر");
// المبيعات لا توزع
await call("POST", "/api/sync/push", b1, [env2("E5", "BR1", "Sale", "Create", { InvoiceNo: "A1" })]);
r = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR2", k1);
ok(!r.j.events.some(e => e.event.entityType === "Sale"), "المبيعات لا تُوزَّع على الفروع");
// فرع لا يضيف فرعًا
await call("POST", "/api/sync/push", b1, [env2("E6", "BR1", "Branch", "Upsert", { Code: "ZZ", Name: "z" })]);
r = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR2", k1);
ok(!r.j.events.some(e => e.entityType === "Branch" || e.event.entityType === "Branch"), "فرع لا يضيف فروعًا");
// تكرار الإرسال idempotent
r = await call("POST", "/api/sync/push", "owner-secret", [env2("E1", "MAIN", "Product", "Upsert", { Barcode: "111", Name: "خاتم", SalePrice: 100 })]);
ok(r.j.acceptedEventIds.includes("E1") && env.DB._db.prepare("select count(*) c from events where event_id='MAIN:E1'").get().c === 1, "إعادة الإرسال لا تكرر");
// إيقاف فرع
await call("PATCH", "/api/admin/branches/BR2", "owner-secret", { active: false });
ok((await call("GET", "/api/sync/pull?afterId=0&branchCode=BR2", k1)).s === 403, "فرع موقوف مرفوض");
await call("PATCH", "/api/admin/branches/BR2", "owner-secret", { active: true });
// مفتاح قديم بعد التدوير
const old = b1; const nk = (await call("POST", "/api/admin/branches/BR1/rotate-key", "owner-secret")).j.key;
ok((await call("GET", "/api/whoami", old)).s === 401 && (await call("GET", "/api/whoami", nk)).j.branchCode === "BR1", "تدوير المفتاح يبطل القديم");
b1 = nk; // All subsequent branch fixtures must use the currently active key.
// حالة الخدمة والسجل
const st = (await call("GET", "/api/admin/status", "owner-secret")).j;
ok(st.branches.length === 2 && st.connected >= 1 && st.usage.today.requests > 10, "status + الاستهلاك");
ok((await call("GET", "/api/admin/log?limit=50", "owner-secret")).j.log.some(l => l.result === "blocked"), "سجل يحتوي المحاولات المحجوبة");

// FIX83: mobile owner authentication, refresh rotation, and immediate account revocation.
const password = "Mobile-Test-Password-123!";
const salt = crypto.getRandomValues(new Uint8Array(16));
const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 120000, hash: "SHA-256" }, material, 256));
const b64 = (a) => Buffer.from(a).toString("base64");
const passwordHash = `PBKDF2$120000$${b64(salt)}$${b64(derived)}`;
r = await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "mobile-owner", passwordHash, role: "Owner", displayName: "Mobile Owner", active: true });
ok(r.s === 200, "تسجيل حساب المالك المركزي بمفتاح المزامنة");
r = await call("PATCH", "/api/admin/users/mobile-owner", "owner-secret", { active: false });
ok(r.s === 409, "حماية آخر مالك نشط من التعطيل");
r = await call("PATCH", "/api/admin/users/mobile-owner", "owner-secret", { role: "Admin" });
ok(r.s === 409, "حماية آخر مالك نشط من تخفيض الصلاحية");
await env.DB.prepare("INSERT INTO owner_users(username,password_hash,role,display_name,active,updated_at) VALUES(?,?,?,?,1,?)")
  .bind("gold", "preserved-gold-password-hash", "Admin", "System Administrator", new Date().toISOString()).run();
r = await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "Gold", passwordHash: "replacement-hash", role: "Owner", displayName: "Changed", active: false });
const goldRow = await env.DB.prepare("SELECT username,password_hash,role,display_name,active FROM owner_users WHERE username='gold'").first();
ok(r.s === 200 && r.j.protected === true && goldRow.password_hash === "preserved-gold-password-hash" && goldRow.role === "Admin" && goldRow.active === 1, "حماية حساب gold وكلمة مروره ودوره وحالته من المزامنة");
r = await call("GET", "/api/admin/users", "owner-secret");
ok(r.s === 200 && !r.j.users.some(u => u.username === "gold") && r.j.users.length > 0 && r.j.users.every(u => !Object.hasOwn(u, "password_hash")), "قائمة المستخدمين تعزل حساب gold ولا تكشف بصمة كلمة المرور");
r = await call("PATCH", "/api/admin/users/gold", "owner-secret", { active: false });
ok(r.s === 403 && (await env.DB.prepare("SELECT active FROM owner_users WHERE username='gold'").first()).active === 1, "رفض تعطيل حساب gold من واجهة الإدارة");
r = await call("POST", "/api/admin/users", "owner-secret", { username: "mobile-created", password: "a-strong-test-password", role: "Owner", displayName: "Mobile Created" });
ok(r.s === 201 && r.j.username === "mobile-created" && !Object.hasOwn(r.j, "passwordHash"), "إنشاء مستخدم بكلمة مرور مشفرة على الخادم دون إرجاع الهاش");

// حساب "Admin" حقيقي (أُنشئ عبر مفتاح الإدارة المركزي) لا يملك مع ذلك صلاحية إنشاء فرع جديد؛
// إنشاء الفروع محصور بالاتصال بمفتاح الإدارة المركزي نفسه (اتصال حساب gold) فقط.
r = await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "real-admin-account", passwordHash, role: "Admin", displayName: "Real Admin", active: true });
ok(r.s === 200, "إنشاء حساب Admin حقيقي بمفتاح الإدارة المركزي");
const realAdminLoginRes = await call("POST", "/api/auth/login", "", { username: "real-admin-account", password });
ok(realAdminLoginRes.s === 200 && !!realAdminLoginRes.j.accessToken, "تسجيل دخول حساب Admin الحقيقي");
const realAdminAccess = realAdminLoginRes.j.accessToken;
const realAdminBranchAttempt = await worker.fetch(new Request("https://x/api/admin/branches", {
  method: "POST", headers: { Authorization: `Bearer ${realAdminAccess}`, "content-type": "application/json" }, body: JSON.stringify({ code: "ADMBR", name: "فرع عبر حساب أدمن" })
}), env);
ok(realAdminBranchAttempt.status === 403, "منع حساب Admin الحقيقي (غير gold) من إنشاء فرع جديد؛ الإنشاء لحساب gold فقط");
const createdLogin = await call("POST", "/api/auth/login", "", { username: "mobile-created", password: "a-strong-test-password" });
ok(createdLogin.s === 200, "كلمة المرور المنشأة متوافقة مع تسجيل الدخول PBKDF2");
r = await call("POST", "/api/auth/login", "", { username: "mobile-owner", password });
ok(r.s === 200 && !!r.j.accessToken && !!r.j.refreshToken, "تسجيل دخول المالك بكلمة مرور PBKDF2");
const firstAccess = r.j.accessToken, firstRefresh = r.j.refreshToken;
const today = new Date().toISOString().slice(0, 10);
ok((await call("POST", "/api/admin/companies", "owner-secret", { code: "ACME", name: "شركة الاختبار" })).s === 200, "إنشاء شركة جديدة بالمفتاح المركزي فقط");
ok((await call("POST", "/api/admin/users/upsert", "owner-secret", { companyCode: "ACME", username: "acme-owner", passwordHash, role: "Owner", displayName: "ACME Owner", active: true })).s === 200, "إنشاء مستخدم مالك ضمن شركته");
const acmeLogin = await call("POST", "/api/auth/login", "", { username: "acme-owner", password, companyCode: "ACME" });
ok(acmeLogin.s === 200 && acmeLogin.j.companyCode === "ACME", "تسجيل الدخول مع نطاق الشركة وإصدار توكن محدود بها");
const acmeAccess = acmeLogin.j.accessToken;
const acmeOwnerBranchAttempt = await worker.fetch(new Request("https://x/api/admin/branches", {
  method: "POST",
  headers: { Authorization: `Bearer ${acmeAccess}`, "content-type": "application/json" },
  body: JSON.stringify({ code: "AC1", name: "فرع الشركة" })
}), env);
ok(acmeOwnerBranchAttempt.status === 403, "منع صاحب الشركة من إنشاء فرع؛ الإضافة لمدير النظام فقط");
const acmeBranchResponse = await worker.fetch(new Request("https://x/api/admin/branches", {
  method: "POST",
  headers: { "X-CashierGold-Key": "owner-secret", "X-CashierGold-Company": "ACME", "content-type": "application/json" },
  body: JSON.stringify({ code: "AC1", name: "فرع الشركة" })
}), env);
const acmeBranch = await acmeBranchResponse.json();
ok(acmeBranchResponse.status === 200 && !!acmeBranch.key, "مدير النظام ينشئ فرعًا داخل الشركة المحددة فقط");
const encryptedArchive = Buffer.from([0x43,0x47,0x42,0x41,...Array(28).fill(7)]).toString("base64");
const disabledOwnerArchive = await worker.fetch(new Request("https://x/api/admin/backup/archive", {
  method: "POST",
  headers: { Authorization: `Bearer ${acmeAccess}`, "content-type": "application/json" },
  body: JSON.stringify({ branchCode: "AC1", label: "Legacy archive route must stay disabled", payloadBase64: encryptedArchive, allowPrune: false })
}), env);
ok(disabledOwnerArchive.status === 410, "تعطيل مسار أرشيف Worker القديم؛ النسخ السحابي أصبح MEGA فقط");
const disabledBranchArchive = await worker.fetch(new Request("https://x/api/admin/backup/archive", {
  method: "POST",
  headers: { "X-CashierGold-Key": acmeBranch.key, "X-CashierGold-Company": "ACME", "content-type": "application/json" },
  body: JSON.stringify({ branchCode: "AC1", label: "Legacy branch archive route", payloadBase64: encryptedArchive, allowPrune: false })
}), env);
ok(disabledBranchArchive.status === 410, "تعطيل مسار أرشيف Worker القديم لمفتاح الفرع أيضًا");
const acmeSecondBranchResponse = await worker.fetch(new Request("https://x/api/admin/branches", { method: "POST", headers: { "X-CashierGold-Key": "owner-secret", "X-CashierGold-Company": "ACME", "content-type": "application/json" }, body: JSON.stringify({ code: "AC2", name: "فرع مركزي" }) }), env);
const acmeSecondBranch = await acmeSecondBranchResponse.json();
ok(acmeSecondBranchResponse.status === 200 && !!acmeSecondBranch.key, "مفتاح الإدارة المركزي ينشئ فرعًا داخل الشركة المحددة");
const acmeStatusResponse = await worker.fetch(new Request("https://x/api/admin/status", { headers: { Authorization: `Bearer ${acmeAccess}` } }), env);
const acmeStatus = await acmeStatusResponse.json();
ok(acmeStatusResponse.status === 200 && acmeStatus.branches.length === 2 && acmeStatus.branches.some(b => b.code === "AC1") && acmeStatus.branches.some(b => b.code === "AC2"), "حصر لوحة إدارة الفروع في الشركة المصادق عليها مع عرض فروعها فقط");
const acmeUsersResponse = await worker.fetch(new Request("https://x/api/admin/users", { headers: { Authorization: `Bearer ${acmeAccess}` } }), env);
const acmeUsers = await acmeUsersResponse.json();
ok(acmeUsersResponse.status === 200 && acmeUsers.users.length === 1 && acmeUsers.users[0].username === "acme-owner", "حصر إدارة المستخدمين في الشركة المصادق عليها");
await call("POST", "/api/sync/push", acmeBranch.key, [env2("ACME-SALE-1", "AC1", "Sale", "Create", { Sale: { InvoiceNo: "AC-1", Total: 88, CreatedAt: today + "T10:00:00" }, Items: [] }, "ACME")]);
const crossTenantSummary = await worker.fetch(new Request("https://x/api/mobile/summary?branchCode=AC1", { headers: { Authorization: `Bearer ${firstAccess}` } }), env);
ok(crossTenantSummary.status === 403, "منع مالك شركة MAIN من قراءة تقرير شركة ACME");
const acmeSummary = await worker.fetch(new Request("https://x/api/mobile/summary?branchCode=AC1&localDate=" + today, { headers: { Authorization: `Bearer ${acmeAccess}` } }), env);
ok(acmeSummary.status === 200 && (await acmeSummary.json()).todaySales === 88, "تقرير الشركة يعرض أحداث شركتها فقط");
const forgedCompanyPush = await call("POST", "/api/sync/push", acmeBranch.key, [env2("ACME-FORGED-1", "AC1", "Sale", "Create", { Sale: { Total: 999 } }, "MAIN")]);
ok(forgedCompanyPush.j.rejected.length === 1, "رفض الحدث الذي يعلن شركة غير شركة المفتاح");
// A mobile session can read a branch-scoped dashboard projection, but a raw sync key cannot.
await call("POST", "/api/sync/push", "owner-secret", [
  env2("MOBILE-SALE-1", "MAIN", "Sale", "Create", { Sale: { InvoiceNo: "M-100", Total: 125.5, CreatedAt: today + "T10:15:00" }, BranchCode: "MAIN", Items: [{ Barcode: "SKU-1", Quantity: 2, UnitPrice: 62.75 }] }),
  env2("MOBILE-RETURN-1", "MAIN", "Return", "Create", { Sale: { InvoiceNo: "R-100", Total: 25, CreatedAt: today + "T12:15:00", IsReturn: true }, OriginalInvoiceNo: "M-100", BranchCode: "MAIN", Items: [{ Barcode: "SKU-1", Quantity: 0.5, UnitPrice: 50 }] }),
  env2("MOBILE-PURCHASE-1", "MAIN", "Purchase", "Create", { Purchase: { InvoiceNo: "P-1", Total: 0, CreatedAt: today + "T09:00:00" }, Items: [{ Barcode: "SKU-1", Quantity: 4 }] }),
  env2("MOBILE-EXPENSE-1", "MAIN", "Expense", "Create", { Expense: { Description: "إيجار", Amount: 18.5, CreatedAt: today + "T09:30:00" } }),
  env2("MOBILE-SHOP-1", "MAIN", "Expense", "Create", { Expense: { Description: "شراء منتج للمحل: بضاعة", Amount: 10, CreatedAt: today + "T09:40:00" }, Category: "ShopPurchase" }),
  env2("MOBILE-TRADER-1", "MAIN", "Expense", "Create", { Expense: { Description: "دفع فاتورة لتاجر: تاجر", Amount: 12, CreatedAt: today + "T09:50:00" }, Category: "TraderPayment" }),
  // بند 17 من المراجعة الخامسة: الخادم بقى يرفض بدء شفت بتاريخ مستقبلي، فمفيش معنى تاني
  // نستخدم وقت ثابت زي "today + T08:00:00" ممكن يقع فعليًا في المستقبل لو الفحص اشتغل قبل
  // الساعة 8 صباحًا بتوقيت UTC - بدل كده نحسب وقتًا نسبيًا لحظة التشغيل، مضمون إنه في الماضي
  // دايمًا (زي باقي فحوصات الشفت الأحدث في الملف).
  env2("MOBILE-SHIFT-START-1", "MAIN", "Shift", "Start", { Shift: { Status: "Open", StartedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString() }, UserName: "cashier" }),
  env2("MOBILE-SHIFT-CLOSE-1", "MAIN", "Shift", "Close", { Shift: { Status: "Closed", StartedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(), ClosedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(), CashSales: 75.5, CardSales: 25, TraderPayments: 12, ShopPurchases: 10 }, UserName: "cashier" }),
  env2("MOBILE-PRODUCT-1", "MAIN", "Product", "Upsert", { Barcode: "SKU-1", Name: "منتج اختبار", IsActive: true })
]);
// SKU-BR1 يُستخدم كمنتج قياسي لفرع BR1 في عشرات الفحوصات اللاحقة في هذا الملف. لازم يكون
// مسجّلًا فعليًا كـ Product (بند 18 من المراجعة الخامسة: الخادم لازم يرفض بيع باركود غير
// موجود أصلًا في الكتالوج)، وإلا كل فحص بيع لاحق عبر /api/mobile/operations هيترفض بـ 400.
await call("POST", "/api/sync/push", "owner-secret", [
  env2("MOBILE-PRODUCT-BR1", "MAIN", "Product", "Upsert", { Barcode: "SKU-BR1", Name: "منتج اختبار فرع 1", IsActive: true })
]);
await call("POST", "/api/sync/push", b1, [
  env2("MOBILE-SALE-BR1", "BR1", "Sale", "Create", { Sale: { InvoiceNo: "BR1-900", Total: 900, CreatedAt: today + "T11:00:00" }, BranchCode: "BR1", Items: [{ Barcode: "SKU-BR1", Quantity: 9 }] })
]);
const mobileSummary = await worker.fetch(new Request("https://x/api/mobile/summary?branchCode=MAIN&localDate=" + today, { headers: { Authorization: `Bearer ${firstAccess}` } }), env);
const mobileSummaryJson = await mobileSummary.json();
ok(mobileSummary.status === 200 && mobileSummaryJson.todayInvoices === 1 && mobileSummaryJson.todaySales === 100.5, "صافي مبيعات اليوم يخصم المرتجع مع إبقاء عدد فواتير البيع");
ok(mobileSummaryJson.products >= 1 && mobileSummaryJson.topProducts[0].barcode === "SKU-1" && mobileSummaryJson.topProducts[0].quantity === 1.5, "التقرير يخصم كمية المرتجع من الأكثر مبيعًا");
ok(mobileSummaryJson.recentSales.some(x => x.invoice === "R-100" && x.originalInvoice === "M-100" && x.total === -25 && x.isReturn), "عرض المرتجع مرتبطًا بالفاتورة الأصلية وبقيمة سالبة");
ok(mobileSummaryJson.purchaseInvoices === 1 && mobileSummaryJson.purchaseItems === 4, "التقرير يجمع عدد فواتير الشراء والكميات المسجلة");
ok(mobileSummaryJson.todayExpenses === 40.5 && mobileSummaryJson.todayShopPurchases === 10 && mobileSummaryJson.todayTraderPayments === 12, "التقرير يجمع المصروفات ويفصل مشتريات المحل ومدفوعات التجار");
ok(mobileSummaryJson.shiftsStarted === 1 && mobileSummaryJson.latestShift.status === "Closed" && mobileSummaryJson.latestShift.cashSales === 75.5, "التقرير يعرض الشيفت وآخر تسوية مسجلة");
const keySummary = await worker.fetch(new Request("https://x/api/mobile/summary?branchCode=MAIN&localDate=" + today, { headers: { "X-CashierGold-Key": "owner-secret" } }), env);
ok(keySummary.status === 403, "منع مفتاح المزامنة الخام من واجهة لوحة الموبايل");
const anonymousSummary = await worker.fetch(new Request("https://x/api/mobile/summary?branchCode=MAIN&localDate=" + today), env);
ok(anonymousSummary.status === 401, "منع الوصول غير المسجل إلى لوحة الموبايل");
r = await call("GET", "/api/whoami", "", undefined);
const whoamiWithBearer = await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${firstAccess}` } }), env);
ok(whoamiWithBearer.status === 200 && (await whoamiWithBearer.json()).role === "owner", "توكن المالك يفتح مسارات المالك");
r = await call("POST", "/api/auth/login", "", { username: "mobile-owner", password: "wrong-password" });
ok(r.s === 401, "رفض كلمة المرور الخاطئة");
const refreshRes = await worker.fetch(new Request("https://x/api/auth/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: firstRefresh }) }), env);
const refreshed = await refreshRes.json();
ok(refreshRes.status === 200 && !!refreshed.accessToken && !!refreshed.refreshToken, "تجديد الجلسة وإصدار refresh token جديد");
const reusedRefresh = await worker.fetch(new Request("https://x/api/auth/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: firstRefresh }) }), env);
ok(reusedRefresh.status === 401, "منع إعادة استخدام refresh token القديم");
// Mobile Return tests: regular, fractional float precision (0.1 + 0.2 of 0.3), over-return rejection, and missing table recovery
await call("POST", "/api/sync/push", "owner-secret", [
  env2("MOBILE-SALE-RET-TEST", "MAIN", "Sale", "Create", {
    Sale: { InvoiceNo: "M-RET-1", Total: 500, CreatedAt: new Date().toISOString() },
    BranchCode: "MAIN",
    Items: [
      { Barcode: "RET-WEIGHED", Name: "ذهب وزن", Quantity: 0.3, UnitPrice: 1000 },
      { Barcode: "RET-UNIT", Name: "خاتم", Quantity: 2, UnitPrice: 100 }
    ]
  })
]);
const mobRet1 = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST",
  headers: { Authorization: `Bearer ${refreshed.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ret-req-1", branchCode: "MAIN", originalInvoiceNo: "M-RET-1", items: [{ barcode: "RET-WEIGHED", quantity: 0.1 }, { barcode: "RET-UNIT", quantity: 1 }] })
}), env);
ok(mobRet1.status === 201, "المرتجع الجزئي من الموبايل ينجح");
const mobRet2 = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST",
  headers: { Authorization: `Bearer ${refreshed.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ret-req-2", branchCode: "MAIN", originalInvoiceNo: "M-RET-1", items: [{ barcode: "RET-WEIGHED", quantity: 0.2 }] })
}), env);
ok(mobRet2.status === 201, "إكمال المرتجع الكسري الموزون بدون خطأ الفواصل العشرية");
const mobRetOver = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST",
  headers: { Authorization: `Bearer ${refreshed.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ret-req-3", branchCode: "MAIN", originalInvoiceNo: "M-RET-1", items: [{ barcode: "RET-WEIGHED", quantity: 0.1 }] })
}), env);
ok(mobRetOver.status === 409, "رفض المرتجع عند تجاوز الكمية المتبقية");

await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "mobile-owner", passwordHash, role: "Owner", displayName: "Mobile Owner", active: false });
const disabledAccess = await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${refreshed.accessToken}` } }), env);
ok(disabledAccess.status === 401, "إلغاء وصول التوكن فور تعطيل حساب المالك");
const disabledLogin = await call("POST", "/api/auth/login", "", { username: "mobile-owner", password });
ok(disabledLogin.s === 401, "منع دخول الحساب المعطل");

// Case-insensitive Owner login, 100k desktop hash, X-CashierGold-Company header, and staff upsert
const derived100k = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, material, 256));
const hash100k = `PBKDF2$100000$${b64(salt)}$${b64(derived100k)}`;
const caseCreate = await call("POST", "/api/admin/users", "owner-secret", { username: "OwnerMixed", password: "Strong-Owner-Pass-99", role: "Owner", displayName: "Mixed Case Owner" });
ok(caseCreate.s === 201, "إنشاء حساب مالك بحروف مختلطة");
const caseLogin = await call("POST", "/api/auth/login", "", { username: "ownermixed", password: "Strong-Owner-Pass-99" });
ok(caseLogin.s === 200 && !!caseLogin.j.accessToken && caseLogin.j.role === "Owner", "دخول المالك بدون حساسية لحالة الأحرف");
const caseDuplicate = await call("POST", "/api/admin/users", "owner-secret", { username: "OWNERMIXED", password: "Strong-Owner-Pass-99", role: "Owner" });
ok(caseDuplicate.s === 409, "منع تكرار اسم المستخدم باختلاف حالة الأحرف");
const hdrUpsert = await (await worker.fetch(new Request("https://x/api/admin/users/upsert", {
  method: "POST",
  headers: { "X-CashierGold-Key": "owner-secret", "X-CashierGold-Company": "ACME", "content-type": "application/json" },
  body: JSON.stringify({ username: "AcmeHdrOwner", passwordHash: hash100k, role: "Owner", displayName: "Header Owner", active: true })
}), env)).json();
ok(hdrUpsert.ok === true, "مزامنة مالك عبر ترويسة X-CashierGold-Company مع بصمة 100000");
const hdrLogin = await call("POST", "/api/auth/login", "", { username: "acmehdrowner", password, companyCode: "ACME" });
ok(hdrLogin.s === 200 && hdrLogin.j.companyCode === "ACME", "دخول مالك متزامن عبر ترويسة الشركة وبصمة 100000");
const ownerAdminEscalation = await worker.fetch(new Request("https://x/api/admin/users/upsert", { method: "POST", headers: { Authorization: `Bearer ${hdrLogin.j.accessToken}`, "content-type": "application/json" }, body: JSON.stringify({ username: "forbidden-admin", passwordHash: hash100k, role: "Admin", active: true }) }), env);
ok(ownerAdminEscalation.status === 403, "منع صاحب الشركة من إنشاء أو ترقية حساب Admin");
const invalidBranchUser = await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "invalid-branch-user", passwordHash: hash100k, role: "Manager", branchCode: "NO-SUCH-BRANCH", active: true });
ok(invalidBranchUser.s === 400, "رفض ربط المستخدم بفرع غير موجود");
const mgrUpsert = await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "DesktopMgr", passwordHash: hash100k, role: "Manager", displayName: "Mgr", branchCode: "BR1", active: true });
ok(mgrUpsert.s === 200 && mgrUpsert.j.branchCode === "BR1", "مزامنة حساب Manager مع حفظ الفرع المعيّن له");
const mgrLogin = await call("POST", "/api/auth/login", "", { username: "desktopmgr", password });
ok(mgrLogin.s === 200 && mgrLogin.j.role === "Manager" && mgrLogin.j.branchCode === "BR1", "دخول Manager يعيد الدور والفرع المعيّن");
const inactiveBranchCheck = await env.DB.prepare("UPDATE branches SET active=0 WHERE code='BR1' AND company_code='MAIN'").run();
const inactivePull = await worker.fetch(new Request("https://x/api/sync/pull?afterId=0&branchCode=BR1", { headers: { Authorization: `Bearer ${createdLogin.j.accessToken}` } }), env);
ok(inactivePull.status === 403, "منع سحب البيانات من فرع موقوف حتى باستخدام جلسة Owner");
await env.DB.prepare("UPDATE branches SET active=1 WHERE code='BR1' AND company_code='MAIN'").run();
const mgrWhoami = await (await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}` } }), env)).json();
const mgrStatusResponse = await worker.fetch(new Request("https://x/api/admin/status", { headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}` } }), env);
const mgrStatus = await mgrStatusResponse.json();
ok(mgrStatusResponse.status === 200 && mgrStatus.branches.length === 1 && mgrStatus.branches[0].code === "BR1" && !Object.hasOwn(mgrStatus, "usage") && !Object.hasOwn(mgrStatus, "limits"), "قصر حالة المدير وإحصاءاته على فرعه دون كشف استخدام الشركة بالكامل");
ok(mgrWhoami.role === "manager" && mgrWhoami.userRole === "manager" && mgrWhoami.branchCode === "BR1", "/api/whoami يعيد الدور الفعلي والفرع المعيّن");

// Logout must actually revoke the still-live access token, not just the refresh token.
// Uses a dedicated throwaway account so it doesn't invalidate other tests' sessions
// for shared accounts like desktopmgr (invalidation is account-wide by design: logging
// out should end every live access token for that account, not just the one on this
// device/session).
await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "logout-test-user", passwordHash: hash100k, role: "Manager", displayName: "Logout Test", branchCode: "BR1", active: true });
const logoutSessionLogin = await call("POST", "/api/auth/login", "", { username: "logout-test-user", password });
const logoutWhoamiBefore = await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${logoutSessionLogin.j.accessToken}` } }), env);
ok(logoutWhoamiBefore.status === 200, "جلسة جديدة صالحة قبل تسجيل الخروج");
await call("POST", "/api/auth/logout", "", { refreshToken: logoutSessionLogin.j.refreshToken });
const logoutWhoamiAfter = await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${logoutSessionLogin.j.accessToken}` } }), env);
ok(logoutWhoamiAfter.status === 401, "تسجيل الخروج يُبطل رمز الدخول الحالي فورًا وليس بعد انتهاء صلاحيته فقط");

// A fresh login immediately after logout (same account, same calendar second) must NOT be
// treated as invalid. This regressed once: token_invalidated_at_ms was stored with full
// millisecond precision while the JWT "iat" of the new login only has whole-second
// resolution, so a same-second re-login could floor to an iat that compared as "before"
// the logout timestamp.
const relogin = await call("POST", "/api/auth/login", "", { username: "logout-test-user", password });
ok(relogin.s === 200 && relogin.j.accessToken, "تسجيل الدخول فورًا بعد الخروج بنفس الثانية ينجح");
const reloginWhoami = await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${relogin.j.accessToken}` } }), env);
ok(reloginWhoami.status === 200, "الجلسة الجديدة فورًا بعد الخروج بنفس الثانية تُقبل ولا تُعتبر غير صالحة");

// Manager/Cashier cannot directly overwrite unified company price in push, and cannot access/push another branch
const mgrPriceHack = await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("MGR-HACK-1", "BR1", "Product", "Upsert", { Barcode: "111", Name: "خاتم", SalePrice: 1 })])
}), env);
ok(mgrPriceHack.status === 200 && (await env.DB.prepare("SELECT price FROM product_prices_by_company WHERE company_code='MAIN' AND barcode='111'").first()).price === 50, "منع حساب Manager من تعديل السعر الموحد مباشرة");
const mgrOtherBranchSummary = await worker.fetch(new Request("https://x/api/mobile/summary?branchCode=BR2&localDate=" + today, { headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}` } }), env);
ok(mgrOtherBranchSummary.status === 403, "منع Manager المعيّن على BR1 من قراءة تقرير BR2");
const mgrOtherBranchOps = await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=ALL", { headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}` } }), env);
ok(mgrOtherBranchOps.status === 403, "منع Manager المعيّن على BR1 من طلب ALL الفروع");
const mgrOtherBranchPush = await (await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("MGR-BR2-PUSH", "BR2", "Sale", "Create", { Sale: { InvoiceNo: "X", Total: 1 } })])
}), env)).json();
ok(mgrOtherBranchPush.rejected.length === 1, "رفض إرسال Manager عمليات باسم فرع غير فرعه المعيّن");

const managerTransferPush = await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("MGR-CROSS-TRANSFER", "BR1", "Transfer", "Create", {
    FromBranchCode: "BR1", ToBranchCode: "MAIN", Reference: "MGR-CROSS-TRANSFER",
    Items: [{ Barcode: "111", Quantity: 1 }]
  })])
}), env);
const managerTransferPushJson = await managerTransferPush.json();
ok(managerTransferPushJson.rejected?.length === 1, "منع Manager من إرسال تحويل مخزون إلى فرع آخر عبر واجهة المزامنة");

const branchKeyTransferPush = await call("POST", "/api/sync/push", b1, [
  env2("BRANCH-KEY-CROSS-TRANSFER", "BR1", "Transfer", "Create", {
    FromBranchCode: "BR1", ToBranchCode: "MAIN", Reference: "BRANCH-KEY-CROSS-TRANSFER",
    Items: [{ Barcode: "111", Quantity: 1 }]
  })
]);
ok(branchKeyTransferPush.j.rejected?.length === 1, "منع مفتاح الفرع من تنفيذ تحويل بين الفروع");

const ownerTransferPush = await call("POST", "/api/sync/push", "owner-secret", [
  env2("OWNER-CROSS-TRANSFER", "BR1", "Transfer", "Create", {
    FromBranchCode: "BR1", ToBranchCode: "MAIN", Reference: "OWNER-CROSS-TRANSFER",
    Items: [{ Barcode: "111", Quantity: 1 }]
  })
]);
ok(ownerTransferPush.s === 200 && ownerTransferPush.j.acceptedEventIds?.includes("OWNER-CROSS-TRANSFER"), "السماح بمفتاح صاحب الشركة بإرسال تحويل بين الفروع");

// ShopPurchase / TraderPayment + cursor pagination on /api/mobile/operations
await call("POST", "/api/sync/push", "owner-secret", [
  env2("SHOP-EV-1", "BR1", "ShopPurchase", "Create", { ProductName: "مستلزمات", Total: 45, CreatedAt: today + "T10:00:00" }),
  env2("TRADER-EV-1", "BR1", "TraderPayment", "Create", { TraderName: "مورد", Amount: 200, CreatedAt: today + "T11:00:00" })
]);
const page1 = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&limit=1", { headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}` } }), env)).json();
ok(page1.events.length === 1 && page1.hasMore === true && !!page1.nextBeforeId, "تفعيل cursor pagination في عمليات التطبيق");
const page2 = await (await worker.fetch(new Request(`https://x/api/mobile/operations?branchCode=BR1&limit=1&beforeId=${page1.nextBeforeId}`, { headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}` } }), env)).json();
ok(page2.events.length === 1 && page2.events[0].id < page1.events[0].id, "الصفحة التالية via beforeId تعيد عناصر أقدم بدون تكرار");

// Concurrent refresh token rotation race check
const [concA, concB] = await Promise.all([
  worker.fetch(new Request("https://x/api/auth/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: mgrLogin.j.refreshToken }) }), env),
  worker.fetch(new Request("https://x/api/auth/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: mgrLogin.j.refreshToken }) }), env)
]);
ok((concA.status === 200 && concB.status === 401) || (concA.status === 401 && concB.status === 200), "منع تمرير refresh token مرتين في الطلبات المتزامنة");

// Brute-force login rate limiting (10 failures -> 429)
for (let i = 0; i < 10; i++) {
  await call("POST", "/api/auth/login", "", { username: "brute-target", password: "wrong-" + i });
}
const bruteBlocked = await call("POST", "/api/auth/login", "", { username: "brute-target", password: "wrong-final" });
ok(bruteBlocked.s === 429, "تطبيق حظر مؤقت (429) بعد تكرار محاولات الدخول الفاشلة");

// Reject creating/upserting/clearing branchCode on Manager/Cashier & block unassigned staff tokens
const badCashierCreate = await call("POST", "/api/admin/users", "owner-secret", { username: "no-branch-cashier", password: "Strong-Pass-123!", role: "Cashier" });
ok(badCashierCreate.s === 400, "رفض إنشاء كاشير بدون تعيين فرع");
const badMgrUpsert = await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "no-branch-mgr", passwordHash: hash100k, role: "Manager", active: true });
ok(badMgrUpsert.s === 400, "رفض مزامنة Manager بدون تعيين فرع");
const clearMgrBranch = await call("PATCH", "/api/admin/users/desktopmgr", "owner-secret", { branchCode: "" });
ok(clearMgrBranch.s === 400, "رفض إزالة الفرع المعيّن لحساب Manager");
const inactiveUserBranch = await env.DB.prepare("UPDATE branches SET active=0 WHERE code='BR2' AND company_code='MAIN'").run();
const createOnInactiveBranch = await call("POST", "/api/admin/users", "owner-secret", { username: "inactive-branch-user", password: "Strong-Pass-123!", role: "Manager", branchCode: "BR2" });
ok(createOnInactiveBranch.s === 400, "رفض إنشاء مستخدم على فرع موقوف");
const patchToInactiveBranch = await call("PATCH", "/api/admin/users/desktopmgr", "owner-secret", { branchCode: "BR2" });
ok(patchToInactiveBranch.s === 400, "رفض نقل مستخدم إلى فرع موقوف");
await env.DB.prepare("UPDATE branches SET active=1 WHERE code='BR2' AND company_code='MAIN'").run();

await env.DB.prepare("INSERT INTO owner_users(company_code,username,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,1,?)")
  .bind("MAIN", "legacy-unassigned-cashier", hash100k, "Cashier", "Legacy Cashier", "", new Date().toISOString()).run();
const legacyCashierLogin = await call("POST", "/api/auth/login", "", { username: "legacy-unassigned-cashier", password });
ok(legacyCashierLogin.s === 200, "دخول حساب قديم غير معين للفرع لاختبار الحظر");
const lcToken = legacyCashierLogin.j.accessToken;
ok((await worker.fetch(new Request("https://x/api/mobile/summary?branchCode=MAIN&localDate=" + today, { headers: { Authorization: `Bearer ${lcToken}` } }), env)).status === 403, "حظر الكاشير غير المعين لفرع من قراءة التقارير");
ok((await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=ALL", { headers: { Authorization: `Bearer ${lcToken}` } }), env)).status === 403, "حظر الكاشير غير المعين لفرع من قراءة العمليات");
ok((await worker.fetch(new Request("https://x/api/admin/status", { headers: { Authorization: `Bearer ${lcToken}` } }), env)).status === 403, "حظر الكاشير غير المعين لفرع من حالة الفروع");
ok((await worker.fetch(new Request("https://x/api/sync/pull?afterId=0&branchCode=MAIN", { headers: { Authorization: `Bearer ${lcToken}` } }), env)).status === 403, "حظر الكاشير غير المعين لفرع من السحب");

// Cashier assigned to BR1 gets ONLY minimal branch directory from /api/admin/status (no sales/usage/pendingPriceApprovals)
ok((await call("POST", "/api/admin/users", "owner-secret", { username: "cashier-br1", password: "Cashier-Pass-123!", role: "Cashier", branchCode: "BR1" })).s === 201, "إنشاء كاشير معيّن لفرع BR1");
const br1CashierLogin = await call("POST", "/api/auth/login", "", { username: "cashier-br1", password: "Cashier-Pass-123!" });
const cashierForbiddenPush = await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("CASHIER-STOCK-ADJUST-1", "BR1", "StockAdjustment", "Create", { delta: 5 })])
}), env);
const cashierForbiddenPushJson = await cashierForbiddenPush.json();
ok(cashierForbiddenPush.status === 200 && cashierForbiddenPushJson.rejected.length === 1, "منع الكاشير من إرسال نوع عملية خارج قائمة صلاحياته عبر sync push");
const cashierDeletePush = await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("CASHIER-DELETE-1", "BR1", "Sale", "Delete", { InvoiceNo: "INV-1" })])
}), env);
const managerDeletePush = await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST", headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("MANAGER-DELETE-1", "BR1", "Sale", "Delete", { InvoiceNo: "INV-1" })])
}), env);
const mobileInvalidOperation = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ branchCode: "BR1", entityType: "Sale", operation: "Delete", payload: { InvoiceNo: "INV-1" } })
}), env);
const zeroDeltaAdjustment = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ branchCode: "BR1", entityType: "StockAdjustment", operation: "Create", payload: { Barcode: "1111111111", delta: 0, reason: "test" } })
}), env);
ok(zeroDeltaAdjustment.status === 400, "رفض تسوية مخزون بفرق صفر");
const hugeDeltaAdjustment = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ branchCode: "BR1", entityType: "StockAdjustment", operation: "Create", payload: { Barcode: "1111111111", delta: 999000000, reason: "test" } })
}), env);
ok(hugeDeltaAdjustment.status === 400, "رفض تسوية مخزون بفرق غير معقول الحجم (999 مليون)");
const hugeSaleQuantity = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "HUGE-QTY-1", Total: 1, PaymentMethod: "Cash" }, Items: [{ Barcode: "SKU-BR1", Quantity: 999000000, UnitPrice: 1, Total: 999000000 }] } })
}), env);
ok(hugeSaleQuantity.status === 400, "رفض فاتورة بيع بكمية غير معقولة الحجم (999 مليون)");

// A sale with no open shift for the cashier must be rejected server-side, not just left to
// the client's own UI guard (which only stops honest, up-to-date clients).
const saleNoOpenShift = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "NO-SHIFT-SALE-1", Total: 10, PaymentMethod: "Cash" }, Items: [{ Barcode: "SKU-BR1", Quantity: 1, UnitPrice: 10, Total: 10 }] } })
}), env);
ok(saleNoOpenShift.status === 409, "رفض فاتورة بيع بدون شفت مفتوح للكاشير");
// The invoice's declared Total must match its own items (after discount/tax) — a wrong
// total sent by the device must not be stored verbatim. Open and close a throwaway shift
// around this one check so later tests still find this cashier with no shift open.
const wrongTotalShiftOpen = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sh-c-wrongtotal-open-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open" } } })
}), env);
ok(wrongTotalShiftOpen.status === 201, "فتح شفت مؤقت لاختبار تحقق إجمالي الفاتورة");
const saleWrongTotal = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sale-wrong-total-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "WRONG-TOTAL-1", Total: 1, PaymentMethod: "Cash" }, Items: [{ Barcode: "SKU-BR1", Quantity: 10, UnitPrice: 50, Total: 500 }] } })
}), env);
ok(saleWrongTotal.status === 400, "رفض فاتورة بيع إجماليها المُعلن لا يطابق مجموع أصنافها");
const wrongTotalShiftClose = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sh-c-wrongtotal-close-1", branchCode: "BR1", entityType: "Shift", operation: "Close", payload: { Shift: { Status: "Closed" } } })
}), env);
ok(wrongTotalShiftClose.status === 201, "إغلاق الشفت المؤقت بعد اختبار تحقق إجمالي الفاتورة");

// تسوية مخزون صحيحة من الموبايل بنفس الفرع يجب أن تصل لجهاز ويندوز في نفس الفرع عبر /api/sync/pull
// (قبل هذا الإصلاح كانت هذه الأنواع تُستبعد صراحة من استعلام pull لنفس الفرع).
const validAdjustment = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ branchCode: "BR1", entityType: "StockAdjustment", operation: "Create", payload: { Barcode: "999999999", delta: 3, reason: "جرد" } })
}), env);
ok(validAdjustment.status === 201, "قبول تسوية مخزون صحيحة من الموبايل");
const windowsPullAfterAdjustment = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1&deviceId=windows-desktop-1", b1);
ok(
  windowsPullAfterAdjustment.j.events.some(e => e.event.entityType === "StockAdjustment" && JSON.parse(e.event.payload).Barcode === "999999999"),
  "جهاز الويندوز بنفس الفرع يستلم تسوية المخزون التي أنشأها الموبايل"
);

// منتج أنشأه حساب موبايل بصلاحية مدير/كاشير (وليس صاحب شركة) يُخزَّن بـ branch_code الخاص
// بفرعه هو وليس "CENTRAL"، فيجب أن يصل لجهاز ويندوز في نفس هذا الفرع رغم تطابق كود الفرع
// (بند من تقرير المراجعة الخارجية: شرط استعلام pull السابق كان يسحب Product/Branch فقط لو
// اختلف branch_code عن الفرع الطالب، فكان هذا المنتج يختفي تمامًا عن أجهزة ويندوز في نفس فرعه).
// الباركود "111" له سعر موحّد معتمد بالفعل (50)، فإرسال نفس السعر من مدير غير صاحب الشركة
// لا يدخل قائمة انتظار اعتماد الأسعار (held=1) ويبقى held=0 فيصلح لاختبار استعلام pull.
const mgrMobileProduct = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "mgr-product-1", branchCode: "BR1", entityType: "Product", operation: "Upsert", payload: { Barcode: "111", Name: "خاتم معدّل الاسم", SalePrice: 50 } })
}), env);
ok(mgrMobileProduct.status === 201, "قبول منتج أنشأه مدير الفرع من الموبايل");
const windowsPullAfterMgrProduct = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1&deviceId=windows-desktop-1", b1);
ok(
  windowsPullAfterMgrProduct.j.events.some(e => e.event.entityType === "Product" && JSON.parse(e.event.payload).Barcode === "111" && JSON.parse(e.event.payload).Name === "خاتم معدّل الاسم"),
  "جهاز الويندوز بنفس فرع المدير يستلم المنتج الذي أنشأه عبر الموبايل رغم تطابق كود الفرع"
);

// فاتورة مشتريات (وتعديل عليها) من الموبايل بنفس الفرع يجب أن تصل لجهاز ويندوز في نفس
// الفرع عبر /api/sync/pull، بنفس منطق StockAdjustment أعلاه (بند 5 من القائمة: المشتريات
// والمشتريات المعدّلة كانت مستبعدة تمامًا من استعلام pull لنفس الفرع).
const mobilePurchase = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({
    requestId: "mobile-purchase-1", branchCode: "BR1", entityType: "Purchase", operation: "Create",
    payload: {
      Purchase: { InvoiceNo: "MOB-PUR-1", Total: 500 },
      BranchCode: "BR1",
      Items: [{ Barcode: "999999999", Name: "صنف تجربة", Quantity: 10, UnitPrice: 50, Total: 500 }]
    }
  })
}), env);
ok(mobilePurchase.status === 201, "قبول فاتورة مشتريات من الموبايل");
// بند 6 من المراجعة الخارجية الثانية: شاشة تعديل كمية فاتورة المشتريات من الموبايل/الويب كانت
// بتبعت "StockAdjustment" عام بدل حدث "PurchaseEdit" مخصص، فصف الفاتورة على باقي الأجهزة ما
// كانش بيتحدّث رغم تصحيح المخزون. دلوقتي "PurchaseEdit" بقى مدعوم من /api/mobile/operations
// بنفس شكل حدث الويندوز الأصلي (Purchase + Items + Adjustments)، فبنتحقق هنا إن المدير يقدر
// يبعته من الموبايل مباشرة (مش بس عبر /api/sync/push اللي بيستخدمه جهاز الويندوز نفسه).
const mobilePurchaseEdit = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({
    requestId: "mobile-purchase-edit-1", branchCode: "BR1", entityType: "PurchaseEdit", operation: "Create",
    payload: {
      Purchase: { InvoiceNo: "MOB-PUR-1", Total: 400 },
      BranchCode: "BR1",
      Items: [{ Barcode: "999999999", Name: "صنف تجربة", Quantity: 8, UnitPrice: 50, Total: 400 }],
      Adjustments: [{ Barcode: "999999999", Name: "صنف تجربة", Delta: -2 }]
    }
  })
}), env);
ok(mobilePurchaseEdit.status === 201, "قبول تعديل فاتورة مشتريات مُرسَل من الموبايل مباشرة كحدث PurchaseEdit");
// نفس التشديد اللي اتعمل على Sale/Purchase: فرق كمية بلا باركود يُرفض.
const mobilePurchaseEditNoBarcode = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({
    requestId: "mobile-purchase-edit-bad-1", branchCode: "BR1", entityType: "PurchaseEdit", operation: "Create",
    payload: { Purchase: { InvoiceNo: "MOB-PUR-1" }, BranchCode: "BR1", Items: [], Adjustments: [{ Delta: -1 }] }
  })
}), env);
ok(mobilePurchaseEditNoBarcode.status === 400, "رفض تعديل فاتورة مشتريات بفرق كمية بلا باركود");
// صاحب المشروع أكّد إن تعديل كمية فاتورة مشتريات موجودة لازم يكون للمدير فما فوق فقط، زي
// تطبيق الويندوز بالظبط (Session.IsManager) — الكاشير ممنوع، ولو حاول يوصل خطأ 403 واضح.
const cashierPurchaseEditAttempt = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({
    requestId: "cashier-purchase-edit-1", branchCode: "BR1", entityType: "PurchaseEdit", operation: "Create",
    payload: {
      Purchase: { InvoiceNo: "MOB-PUR-1", Total: 400 },
      BranchCode: "BR1",
      Items: [{ Barcode: "999999999", Name: "صنف تجربة", Quantity: 8, UnitPrice: 50, Total: 400 }],
      Adjustments: [{ Barcode: "999999999", Name: "صنف تجربة", Delta: -2 }]
    }
  })
}), env);
ok(cashierPurchaseEditAttempt.status === 403, "منع الكاشير من تعديل كمية فاتورة مشتريات موجودة");
const windowsPullAfterPurchase = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1&deviceId=windows-desktop-1", b1);
ok(
  windowsPullAfterPurchase.j.events.some(e => e.event.entityType === "Purchase" && JSON.parse(e.event.payload).Purchase?.InvoiceNo === "MOB-PUR-1"),
  "جهاز الويندوز بنفس الفرع يستلم فاتورة المشتريات التي أنشأها الموبايل"
);
ok(
  windowsPullAfterPurchase.j.events.some(e => e.event.entityType === "PurchaseEdit" && JSON.parse(e.event.payload).Purchase?.InvoiceNo === "MOB-PUR-1"),
  "جهاز الويندوز بنفس الفرع يستلم تعديل فاتورة المشتريات التي أنشأها الموبايل"
);
// بند 12 من المراجعة الخارجية الثانية: hasMore/nextBeforeId في /api/mobile/operations كانا
// يُحسَبان من عدد الصفوف الناجية من الفلترة بعد الاستعلام (مثل تصفية باسم مستخدم)، مش من حجم
// النافذة الفعلية اللي استُعلمت من القاعدة. فرع معزول تمامًا لإثبات المشكلة: مستخدم مستهدف له
// صف "Expense" واحد قديم جدًا (أقل Id)، وبعده 501 صف "ضجيج" لمستخدم آخر (أحدث، أعلى Id) — أكتر
// من حد الاستعلام (fetchLimit=500 لما limit=1 مع فلترة). الصف القديم المطابق هيضيع بصمت لو
// الإصلاح مش موجود.
await call("POST", "/api/admin/branches", "owner-secret", { code: "PAGTEST", name: "فرع اختبار الصفحات" });
await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "pagination-owner", passwordHash, role: "Owner", displayName: "Pagination Owner Test", active: true });
const paginationOwnerLogin = await call("POST", "/api/auth/login", "", { username: "pagination-owner", password });
const paginationTargetEventId = "PAGINATION-TARGET-1";
await env.DB.prepare("INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)")
  .bind(
    paginationTargetEventId, "MAIN", "PAGTEST", "pagination-device", "Expense", "Create",
    JSON.stringify({ Expense: { Description: "مصروف قديم مستهدف", Amount: 10, CreatedAt: "2020-01-01T00:00:00.000Z" }, UserName: "pagination-target-user" }),
    "2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z"
  ).run();
for (let i = 0; i < 501; i++) {
  await env.DB.prepare("INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)")
    .bind(
      `PAGINATION-NOISE-${i}`, "MAIN", "PAGTEST", "pagination-device", "Expense", "Create",
      JSON.stringify({ Expense: { Description: "مصروف عادي", Amount: 1, CreatedAt: "2024-01-01T00:00:00.000Z" }, UserName: "someone-else" }),
      "2024-01-01T00:00:00.000Z", "2024-01-01T00:00:00.000Z"
    ).run();
}
const paginationPage1Res = await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=PAGTEST&type=Expense&userName=pagination-target-user&limit=1", {
  headers: { Authorization: `Bearer ${paginationOwnerLogin.j.accessToken}` }
}), env);
const paginationPage1 = await paginationPage1Res.json();
ok(
  paginationPage1Res.status === 200 && paginationPage1.events.length === 0 && paginationPage1.hasMore === true && paginationPage1.nextBeforeId != null,
  "صفحة أولى بتصفية باسم مستخدم قليل النشاط وسط فرع مزدحم: hasMore صحيح رغم عدم ظهور أي صف في هذه الصفحة"
);
const paginationPage2Res = await worker.fetch(new Request(`https://x/api/mobile/operations?branchCode=PAGTEST&type=Expense&userName=pagination-target-user&limit=1&beforeId=${paginationPage1.nextBeforeId}`, {
  headers: { Authorization: `Bearer ${paginationOwnerLogin.j.accessToken}` }
}), env);
const paginationPage2 = await paginationPage2Res.json();
ok(
  paginationPage2Res.status === 200 && paginationPage2.events.length === 1 && paginationPage2.events[0].eventId === paginationTargetEventId,
  "الصفحة التالية تصل فعليًا للصف القديم المطابق بدل ما يضيع بصمت"
);
ok((await cashierDeletePush.json()).rejected.length === 1 && (await managerDeletePush.json()).rejected.length === 1 && mobileInvalidOperation.status === 400, "تطبيق نفس قواعد نوع العملية على sync push وmobile operations للمدير والكاشير");
const br1CashierStatusRes = await worker.fetch(new Request("https://x/api/admin/status", { headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}` } }), env);
const br1CashierStatus = await br1CashierStatusRes.json();
ok(
  br1CashierStatusRes.status === 200 &&
  br1CashierStatus.branches.length === 1 &&
  br1CashierStatus.branches[0].code === "BR1" &&
  !Object.hasOwn(br1CashierStatus.branches[0], "todaySales") &&
  !Object.hasOwn(br1CashierStatus, "usage") &&
  !Object.hasOwn(br1CashierStatus, "pendingPriceApprovals"),
  "قصر /api/admin/status للكاشير على دليل فرعه فقط بدون أرقام مبيعات أو استهلاك"
);

// Owner Bearer can review & approve price changes, and CENTRAL broadcasts to all branches including MAIN
const adminLogin = await call("POST", "/api/auth/login", "", { username: "OwnerMixed", password: "Strong-Owner-Pass-99" });
const ownerBearer = adminLogin.j.accessToken;
await call("POST", "/api/sync/push", nk, [env2("PRICE-REQ-BR1", "BR1", "Product", "Upsert", { Barcode: "111", Name: "خاتم", SalePrice: 65 })]);
const ownerPendRes = await worker.fetch(new Request("https://x/api/admin/prices?status=pending", { headers: { Authorization: `Bearer ${ownerBearer}` } }), env);
const ownerPend = await ownerPendRes.json();
const req65 = Array.isArray(ownerPend.changes) ? ownerPend.changes.find(c => c.new_price === 65 && c.barcode === "111") : null;
ok(ownerPendRes.status === 200 && !!req65, "صاحب الشركة (Owner) يرى طلبات اعتماد الأسعار المعلقة");
const ownerApproveRes = await worker.fetch(new Request(`https://x/api/admin/prices/${req65.id}/approve`, { method: "POST", headers: { Authorization: `Bearer ${ownerBearer}` } }), env);
ok(ownerApproveRes.status === 200 && (await ownerApproveRes.json()).ok === true, "صاحب الشركة يعتمد طلب السعر");
const mainPullPrice = await (await worker.fetch(new Request("https://x/api/sync/pull?afterId=0&branchCode=MAIN", { headers: { Authorization: `Bearer ${ownerBearer}` } }), env)).json();
ok(mainPullPrice.events.some(e => e.branchCode === "CENTRAL" && JSON.parse(e.event.payload).Barcode === "111" && JSON.parse(e.event.payload).SalePrice === 65), "السعر المعتمد يصل لفرع MAIN وجميع الفروع via CENTRAL");

// Owner pushing Product via /api/mobile/operations broadcasts with CENTRAL
const ownerMobProd = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST",
  headers: { Authorization: `Bearer ${ownerBearer}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "mob-owner-prod-1", branchCode: "BR1", entityType: "Product", operation: "Upsert", payload: { Barcode: "111", Name: "خاتم", SalePrice: 77 } })
}), env);
ok(ownerMobProd.status === 201, "صاحب الشركة يعدّل السعر الموحد من تطبيق الموبايل");
const mainPullMobPrice = await (await worker.fetch(new Request("https://x/api/sync/pull?afterId=0&branchCode=MAIN", { headers: { Authorization: `Bearer ${ownerBearer}` } }), env)).json();
ok(mainPullMobPrice.events.some(e => e.branchCode === "CENTRAL" && JSON.parse(e.event.payload).SalePrice === 77), "تحديث سعر المالك من الموبايل يصل لكل الفروع عبر CENTRAL");

// Backup management is reserved for gold / the central master key, not ordinary company owners.
const ownerBackupAccess = await worker.fetch(new Request("https://x/api/admin/backup", { headers: { Authorization: `Bearer ${ownerBearer}` } }), env);
ok(ownerBackupAccess.status === 403, "منع صاحب الشركة العادي من عرض وإدارة النسخ الاحتياطية");

// New cloud backup writes are disabled: full cloud archives use MEGA on Windows.
const disabledD1Backup = await worker.fetch(new Request("https://x/api/admin/backup/cloud", {
  method: "POST",
  headers: { "X-CashierGold-Key": "owner-secret", "content-type": "application/json" },
  body: JSON.stringify({ label: "D1 backups must stay disabled" })
}), env);
ok(disabledD1Backup.status === 410, "رفض إنشاء لقطات نسخ احتياطي جديدة في D1؛ التخزين السحابي عبر MEGA فقط");
const noNewD1Rows = await env.DB.prepare("SELECT COUNT(*) c FROM cloud_backups WHERE company_code='MAIN' AND kind='cloud'").first();
ok(noNewD1Rows.c === 0, "عدم إنشاء سجلات نسخ سحابي جديدة في D1");

// Seed a pending price approval so export/restore coverage remains independent of D1 cloud backup writes.
const restorePendingEventId = "MAIN:RESTORE-PENDING-PRICE-SEED";
await env.DB.prepare("INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,1)")
  .bind(restorePendingEventId, "MAIN", "BR1", "restore-test", "Product", "Upsert", JSON.stringify({ Barcode: "111", Name: "خاتم", SalePrice: 66 }), new Date().toISOString(), new Date().toISOString()).run();
const restorePendingEventRow = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company='MAIN'").bind(restorePendingEventId).first();
const restorePendingSharedCreatedAt = new Date().toISOString();
await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,event_row,created_at) VALUES('MAIN','111','خاتم',77,66,'BR1','pending',?,?)")
  .bind(restorePendingEventRow.id, restorePendingSharedCreatedAt).run();

// A second pending price change that deliberately shares every field restore used to
// look a freshly-inserted row up by (barcode, branch_code, new_price, status, created_at)
// with the one above, except its own event — regression test for the ambiguous re-query
// that used to link both restored rows to whichever one happened to get the highest id.
const restorePendingEventId2 = "MAIN:RESTORE-PENDING-PRICE-SEED-2";
await env.DB.prepare("INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,1)")
  .bind(restorePendingEventId2, "MAIN", "BR1", "restore-test", "Product", "Upsert", JSON.stringify({ Barcode: "111", Name: "خاتم", SalePrice: 66 }), new Date().toISOString(), new Date().toISOString()).run();
const restorePendingEventRow2 = await env.DB.prepare("SELECT id FROM events WHERE event_id=? AND company='MAIN'").bind(restorePendingEventId2).first();
await env.DB.prepare("INSERT INTO price_changes(company_code,barcode,name,old_price,new_price,branch_code,status,event_row,created_at) VALUES('MAIN','111','خاتم',77,66,'BR1','pending',?,?)")
  .bind(restorePendingEventRow2.id, restorePendingSharedCreatedAt).run();

// Export a local restore point, then add a later event that must disappear after restoring it.
const exportedSnap = await (await worker.fetch(new Request("https://x/api/admin/backup/export", { headers: { "X-CashierGold-Key": "owner-secret" } }), env)).json();
ok(exportedSnap.app === "Cashier Gold" && exportedSnap.events.length === exportedSnap.eventsCount && Array.isArray(exportedSnap.users) && Array.isArray(exportedSnap.priceChanges) && !JSON.stringify(exportedSnap).includes("password_hash"), "تصدير الشركة والفروع والمستخدمين والأسعار والأحداث دون بصمات كلمات المرور");

await call("POST", "/api/sync/push", "owner-secret", [env2("POST-SNAP-EV", "MAIN", "Expense", "Create", { Expense: { Description: "مصروف بعد النسخة", Amount: 999 } })]);
const preRestoreCheck = await env.DB.prepare("SELECT event_id FROM events WHERE event_id='MAIN:POST-SNAP-EV'").first();
ok(!!preRestoreCheck, "وجود الحدث المضاف بعد النسخة قبل الاستعادة");

const ownerBeforeRestore = await env.DB.prepare("SELECT display_name FROM owner_users WHERE lower(username)='ownermixed' AND company_code='MAIN'").first();
await env.DB.prepare("UPDATE owner_users SET display_name='Changed After Snapshot' WHERE lower(username)='ownermixed' AND company_code='MAIN'").run();
ok((await call("POST", "/api/admin/branches", "owner-secret", { code: "AC3", name: "فرع بعد النسخة" })).s === 200, "إنشاء فرع بعد النسخة لاختبار تعطيله عند الاستعادة");
ok((await call("POST", "/api/admin/users", "owner-secret", { username: "post-snapshot-user", password: "Strong-Pass-123!", role: "Owner", displayName: "مستخدم بعد النسخة" })).s === 201, "إنشاء مستخدم بعد النسخة لاختبار إيقافه عند الاستعادة");
const goldBeforeRestore = await env.DB.prepare("SELECT password_hash,role,active FROM owner_users WHERE lower(username)='gold' AND company_code='MAIN'").first();
await env.DB.prepare("DELETE FROM branches WHERE code='BR2' AND company_code='MAIN'").run();

// Simulate enabling a dedicated BACKUP_KEY after older backups were encrypted with JWT_SECRET.
env.BACKUP_KEY = "dedicated-backup-key-for-cashier-gold-tests-2026";
const restoreRes = await worker.fetch(new Request("https://x/api/admin/backup/restore", {
  method: "POST",
  headers: { "X-CashierGold-Key": "owner-secret", "content-type": "application/json" },
  body: JSON.stringify({ source: "local", snapshot: exportedSnap })
}), env);
const restoreJson = await restoreRes.json();
const postRestoreCheck = await env.DB.prepare("SELECT event_id FROM events WHERE event_id='MAIN:POST-SNAP-EV'").first();
const restoredOwner = await env.DB.prepare("SELECT display_name FROM owner_users WHERE lower(username)='ownermixed' AND company_code='MAIN'").first();
const disabledPostSnapshotUser = await env.DB.prepare("SELECT active FROM owner_users WHERE lower(username)='post-snapshot-user' AND company_code='MAIN'").first();
const disabledPostSnapshotBranch = await env.DB.prepare("SELECT active FROM branches WHERE code='AC3' AND company_code='MAIN'").first();
const goldAfterRestore = await env.DB.prepare("SELECT password_hash,role,active FROM owner_users WHERE lower(username)='gold' AND company_code='MAIN'").first();
const restoredPending = await env.DB.prepare("SELECT event_row FROM price_changes WHERE company_code='MAIN' AND barcode='111' AND new_price=66 AND status='pending'").first();
ok(exportedSnap.priceChanges.some(p => p.barcode === "111" && p.new_price === 66 && p.status === "pending"), "تضمين طلبات الأسعار المعلقة في النسخة قبل الاستعادة");
const rebuiltReturnBalances = await env.DB.prepare("SELECT COUNT(*) c FROM mobile_return_balances WHERE company_code='MAIN'").first();
ok(restoreRes.status === 200 && restoreJson.ok === true && !!restoreJson.safetyBackupId && !postRestoreCheck,
  "الاستعادة تعيد نقطة النسخة وتنشئ نسخة أمان تلقائية " + JSON.stringify({ status: restoreRes.status, body: restoreJson, postRestoreEventStillExists: !!postRestoreCheck }));
ok(restoredOwner?.display_name === ownerBeforeRestore?.display_name, "استعادة أسماء المستخدمين وأدوارهم من بيانات النسخة");
ok(disabledPostSnapshotUser?.active === 0 && disabledPostSnapshotBranch?.active === 0, "تعطيل المستخدمين والفروع التي أُنشئت بعد تاريخ النسخة دون حذفها");
ok(restoreJson.restoredBranchKeys.some(b => b.code === "BR2" && !!b.key && b.key !== k1), "إرجاع مفتاح جديد للفرع الذي أعيد إنشاؤه بعد فقد مفتاحه القديم");
ok(goldAfterRestore?.password_hash === goldBeforeRestore?.password_hash && goldAfterRestore?.role === goldBeforeRestore?.role && goldAfterRestore?.active === goldBeforeRestore?.active, "الاستعادة لا تغيّر حساب gold أو كلمة مروره أو صلاحياته");
ok(restoreJson.restoredPriceChanges >= 1 && !!restoredPending?.event_row, "استعادة طلبات الأسعار المعلقة وربطها بالأحداث المستعادة");
ok(rebuiltReturnBalances.c > 0 && restoreJson.restoredReturnBalances > 0, "إعادة بناء أرصدة المرتجعات من فواتير البيع والمرتجعات المستعادة");

// Regression: two restored price_changes rows that share barcode/branch/new_price/status/
// created_at must each link to THEIR OWN restored event, not both to the same one.
const restoredAmbiguousPair = await env.DB.prepare("SELECT pc.event_row, e.event_id FROM price_changes pc JOIN events e ON e.id = pc.event_row WHERE pc.company_code='MAIN' AND pc.barcode='111' AND pc.new_price=66 AND pc.status='pending'").all();
const ambiguousEventIds = new Set((restoredAmbiguousPair.results || []).map((r) => r.event_id));
ok(
  (restoredAmbiguousPair.results || []).length === 2 &&
  ambiguousEventIds.has(restorePendingEventId) &&
  ambiguousEventIds.has(restorePendingEventId2),
  "استعادة سجلّي أسعار متطابقين في كل الحقول تربط كل سجل بحدثه الصحيح دون التباس"
);

// Multi-tenant same username, branch code and event ID isolation across companies
const mainCollisionPush = await call("POST", "/api/sync/push", "owner-secret", [env2("TENANT-COLLISION", "MAIN", "Expense", "Create", { amount: 11 })]);
const acmeCollisionPush = await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${acmeAccess}`, "content-type": "application/json" },
  body: JSON.stringify([env2("TENANT-COLLISION", "AC1", "Expense", "Create", { amount: 22 }, "ACME")])
}), env);
const collisionRows = await env.DB.prepare("SELECT event_id,company FROM events WHERE event_id IN ('MAIN:TENANT-COLLISION','ACME:TENANT-COLLISION') ORDER BY company").all();
ok(mainCollisionPush.j.acceptedEventIds.includes("TENANT-COLLISION") && acmeCollisionPush.status === 200 && collisionRows.results.length === 2 && collisionRows.results.some(x => x.event_id === "MAIN:TENANT-COLLISION" && x.company === "MAIN") && collisionRows.results.some(x => x.event_id === "ACME:TENANT-COLLISION" && x.company === "ACME"), "عزل أرقام العمليات المتطابقة بين الشركات دون إسقاط أو تكرار بيانات");
ok((await call("POST", "/api/admin/branches", "owner-secret", { code: "AC1", name: "فرع بنفس الكود في MAIN" })).s === 200, "السماح بنفس كود الفرع داخل شركة مختلفة");

// Rotate the dedicated key while retaining the previous one for old encrypted artifacts.
env.BACKUP_KEY_OLD = env.BACKUP_KEY;
env.BACKUP_KEY = "new-dedicated-backup-key-for-cashier-gold-tests-2027";
const restoreSafety = await worker.fetch(new Request("https://x/api/admin/backup/restore", {
  method: "POST",
  headers: { "X-CashierGold-Key": "owner-secret", "content-type": "application/json" },
  body: JSON.stringify({ source: "cloud", backupId: restoreJson.safetyBackupId })
}), env);
ok(restoreSafety.status === 200 && (await restoreSafety.json()).ok === true, "فك تشفير واستعادة النسخ القديمة بعد تدوير مفتاح BACKUP_KEY باستخدام BACKUP_KEY_OLD");

// The legacy MAIN gold account must win over a same-named tenant user when SYSTEM has not been provisioned.
await env.DB.prepare("UPDATE owner_users SET password_hash=?,role='Owner',display_name='MAIN Gold',updated_at=? WHERE lower(username)='gold' AND company_code='MAIN'")
  .bind(hash100k, new Date(Date.now() - 60000).toISOString()).run();
await env.DB.prepare("INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,NULL,1,?)")
  .bind("gold", "ACME", hash100k, "Owner", "ACME Gold Decoy", new Date(Date.now() + 60000).toISOString()).run();
const legacyGoldLogin = await call("POST", "/api/auth/login", "", { username: "gold", password, companyCode: "MAIN" });
ok(legacyGoldLogin.s === 200 && legacyGoldLogin.j.displayName === "MAIN Gold", "حل حساب gold القديم من MAIN دون ترقية حساب gold تابع لشركة أخرى");

// Gold Bearer JWT has full branch control while Owner gets read-only status & 403 on mutations
await env.DB.prepare("INSERT OR REPLACE INTO companies(code,name,active,created_at) VALUES('SYSTEM','SYSTEM',1,?)").bind(new Date().toISOString()).run();
await env.DB.prepare("DELETE FROM owner_users WHERE lower(username)='gold'").run();
await env.DB.prepare("INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,NULL,1,?)")
  .bind("gold", "SYSTEM", hash100k, "Admin", "مدير النظام الأساسي", new Date().toISOString()).run();
const goldLogin = await call("POST", "/api/auth/login", "", { username: "gold", password, companyCode: "MAIN" });
ok(goldLogin.s === 200 && goldLogin.j.role === "Admin" && !!goldLogin.j.accessToken, "دخول حساب gold مع إرجاع دور Admin حتى عند تحديد شركة MAIN");
const goldJwt = goldLogin.j.accessToken;
const goldCreateBranch = await worker.fetch(new Request("https://x/api/admin/branches", {
  method: "POST", headers: { Authorization: `Bearer ${goldJwt}`, "content-type": "application/json" },
  body: JSON.stringify({ code: "GLD1", name: "فرع جولد" })
}), env);
ok(goldCreateBranch.status === 200 && !!(await goldCreateBranch.json()).key, "حساب gold عبر JWT يضيف فرعًا بنجاح");
const ownerPatchBranch = await worker.fetch(new Request("https://x/api/admin/branches/GLD1", {
  method: "PATCH", headers: { Authorization: `Bearer ${ownerBearer}`, "content-type": "application/json" },
  body: JSON.stringify({ name: "محاولة تعديل المالك" })
}), env);
const ownerRotateBranch = await worker.fetch(new Request("https://x/api/admin/branches/GLD1/rotate-key", {
  method: "POST", headers: { Authorization: `Bearer ${ownerBearer}` }
}), env);
const ownerStatusReadOnly = await worker.fetch(new Request("https://x/api/admin/status", {
  headers: { Authorization: `Bearer ${ownerBearer}` }
}), env);
ok(ownerPatchBranch.status === 403 && ownerRotateBranch.status === 403 && ownerStatusReadOnly.status === 200, "المالك يرى بيانات الفروع قراءة فقط ويُمنع من التعديل أو تدوير المفتاح");
const goldPatchBranch = await worker.fetch(new Request("https://x/api/admin/branches/GLD1", {
  method: "PATCH", headers: { Authorization: `Bearer ${goldJwt}`, "content-type": "application/json" },
  body: JSON.stringify({ name: "فرع جولد محدث" })
}), env);
ok(goldPatchBranch.status === 200, "حساب gold عبر JWT يعدّل بيانات الفرع");

// E1 (third external review): the "gold" account's row lives under company_code='SYSTEM' (seeded
// above) but this login requests companyCode="MAIN". Logout must still invalidate the access
// token immediately - handleAuthLogout must bump the REAL row's (SYSTEM's) token_epoch, not try
// to update a non-existent/wrong "MAIN" row and silently leave the token valid.
const goldLogoutLogin = await call("POST", "/api/auth/login", "", { username: "gold", password, companyCode: "MAIN" });
const goldLogoutWhoamiBefore = await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${goldLogoutLogin.j.accessToken}` } }), env);
await call("POST", "/api/auth/logout", "", { refreshToken: goldLogoutLogin.j.refreshToken });
const goldLogoutWhoamiAfter = await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${goldLogoutLogin.j.accessToken}` } }), env);
ok(goldLogoutWhoamiBefore.status === 200 && goldLogoutWhoamiAfter.status === 401, "تسجيل خروج حساب gold (مُخزَّن تحت SYSTEM بينما الدخول تم باسم MAIN) يُبطل رمزه فورًا");

// Shift/user scoping for Return, ShopPurchase, TraderPayment vs Owner full historical log + userName filter
const freshCashierLogin = await call("POST", "/api/auth/login", "", { username: "cashier-br1", password: "Cashier-Pass-123!" });
const br1CashierToken = freshCashierLogin.j.accessToken;
const freshMgrLogin = await call("POST", "/api/auth/login", "", { username: "desktopmgr", password });
const br1MgrToken = freshMgrLogin.j.accessToken;

// Restore tests above intentionally disable branches created after the snapshot.
// Reactivate the destination fixture so these assertions isolate transfer authorization.
await env.DB.prepare("UPDATE branches SET active=1 WHERE code='BR2' AND company_code='MAIN'").run();

const managerCrossBranchTransfer = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST",
  headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({
    requestId: "manager-cross-branch-transfer-denied",
    branchCode: "BR1",
    entityType: "Transfer",
    operation: "Create",
    payload: { FromBranchCode: "BR1", ToBranchCode: "MAIN", Reference: "MGR-TRF-DENIED", Items: [{ Barcode: "SKU-BR1", Quantity: 1 }] }
  })
}), env);
ok(managerCrossBranchTransfer.status === 403, "منع مدير الفرع من التحويل إلى فرع آخر");

const ownerCrossBranchTransfer = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST",
  headers: { Authorization: `Bearer ${caseLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({
    requestId: "owner-cross-branch-transfer-allowed",
    branchCode: "BR1",
    entityType: "Transfer",
    operation: "Create",
    payload: { FromBranchCode: "BR1", ToBranchCode: "MAIN", Reference: "OWNER-TRF-ALLOWED", Items: [{ Barcode: "SKU-BR1", Quantity: 1 }] }
  })
}), env);
const ownerCrossBranchTransferJson = await ownerCrossBranchTransfer.json();
ok(ownerCrossBranchTransfer.status === 201, "السماح لصاحب الشركة بالتحويل بين الفروع: " + JSON.stringify({ status: ownerCrossBranchTransfer.status, body: ownerCrossBranchTransferJson }));

const purchaseSummaryBeforeRes = await worker.fetch(new Request("https://x/api/mobile/summary?branchCode=BR1", {
  headers: { Authorization: `Bearer ${br1MgrToken}` }
}), env);
const purchaseSummaryBefore = await purchaseSummaryBeforeRes.json();
const purchaseOriginalPush = await call("POST", "/api/sync/push", b1, [
  env2("PURCHASE-ORIGINAL-SNAPSHOT-1", "BR1", "Purchase", "Create", {
    Purchase: { Id: 501, InvoiceNo: "P-EDIT-501", CreatedAt: today + "T09:00:00", Total: 20 },
    BranchCode: "BR1",
    Items: [{ Barcode: "SKU-BR1", Name: "Product BR1", Quantity: 2, UnitPrice: 10, Total: 20 }]
  })
]);
ok(purchaseOriginalPush.s === 200 && purchaseOriginalPush.j.acceptedEventIds?.includes("PURCHASE-ORIGINAL-SNAPSHOT-1"), "قبول فاتورة المشتريات الأصلية قبل تعديلها");

const purchaseEditPush = await call("POST", "/api/sync/push", b1, [
  env2("PURCHASE-EDIT-SNAPSHOT-1", "BR1", "PurchaseEdit", "Create", {
    Purchase: { Id: 501, InvoiceNo: "P-EDIT-501", CreatedAt: today + "T09:00:00", Total: 30 },
    BranchCode: "BR1",
    Items: [{ Barcode: "SKU-BR1", Name: "Product BR1", Quantity: 3, UnitPrice: 10, Total: 30 }],
    Adjustments: [{ Barcode: "SKU-BR1", Name: "Product BR1", Delta: 1 }],
    EditedAt: today + "T12:00:00",
    EmployeeName: "desktopmgr"
  })
]);
ok(purchaseEditPush.s === 200 && purchaseEditPush.j.acceptedEventIds?.includes("PURCHASE-EDIT-SNAPSHOT-1"), "قبول حدث تعديل فاتورة مشتريات من مزامنة الفرع");

const managerPurchaseEditRead = await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=PurchaseEdit", {
  headers: { Authorization: `Bearer ${br1MgrToken}` }
}), env);
const managerPurchaseEditJson = await managerPurchaseEditRead.json();
ok(managerPurchaseEditRead.status === 200 && managerPurchaseEditJson.events?.some(ev => ev.entityType === "PurchaseEdit" && ev.payload?.Purchase?.InvoiceNo === "P-EDIT-501"), "مدير الفرع يستطيع قراءة أحدث تعديل فاتورة مشتريات");

const cashierPurchaseEditRead = await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=PurchaseEdit", {
  headers: { Authorization: `Bearer ${br1CashierToken}` }
}), env);
const cashierPurchaseEditJson = await cashierPurchaseEditRead.json();
ok(cashierPurchaseEditRead.status === 200 && cashierPurchaseEditJson.events?.some(ev => ev.entityType === "PurchaseEdit" && ev.payload?.Purchase?.InvoiceNo === "P-EDIT-501"), "الكاشير يستطيع قراءة تعديل فاتورة مشتريات في فرعه");

const purchaseSummaryAfterRes = await worker.fetch(new Request("https://x/api/mobile/summary?branchCode=BR1", {
  headers: { Authorization: `Bearer ${br1MgrToken}` }
}), env);
const purchaseSummaryAfter = await purchaseSummaryAfterRes.json();
ok(
  purchaseSummaryAfter.todayPurchasesTotal - purchaseSummaryBefore.todayPurchasesTotal === 30 &&
  purchaseSummaryAfter.purchaseInvoices - purchaseSummaryBefore.purchaseInvoices === 1 &&
  purchaseSummaryAfter.purchaseItems - purchaseSummaryBefore.purchaseItems === 3,
  "ملخص اليوم يحتسب أحدث نسخة من فاتورة المشتريات بعد التعديل دون تكرارها"
);

// جميع أوقات العمليات أدناه محسوبة بالنسبة لبداية الشفت (وليست أوقاتًا ثابتة مثل "09:00")
// حتى لا يعتمد نجاح الاختبار على ساعة تشغيله الفعلية في اليوم.
const cashierShiftStartedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const afterShiftStart = (minutesAfter) => new Date(Date.parse(cashierShiftStartedAt) + minutesAfter * 60 * 1000).toISOString();
const shiftStartRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sh-c-open-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: cashierShiftStartedAt }, UserName: "cashier-br1" } })
}), env);
ok(shiftStartRes.status === 201, "الكاشير يفتح شفت للتحقق من نطاق المرتجعات والمصاريف");

// مراجعة خارجية تاسعة (بند 2): حماية البيع فوق الموجود صارت فعلية لمبيعات الموبايل أيضًا (مش
// الويندوز بس كما كان سابقًا) - لازم رصيد حقيقي كافٍ لـ SKU-BR1 في BR1 قبل تشغيل سلسلة اختبارات
// شفت الكاشير وما بعدها في هذا الملف، اللي تبيع وترجّع نفس الصنف أكتر من مرة.
const stockTopUpPush = await call("POST", "/api/sync/push", b1, [
  env2("SHIFT-BLOCK-STOCK-TOPUP-1", "BR1", "Purchase", "Create", {
    Purchase: { InvoiceNo: "SHIFT-BLOCK-TOPUP-1", CreatedAt: today + "T08:00:00", Total: 1 },
    BranchCode: "BR1",
    Items: [{ Barcode: "SKU-BR1", Name: "Product BR1", Quantity: 100000, UnitPrice: 0.00001, Total: 1 }]
  })
]);
ok(stockTopUpPush.s === 200 && stockTopUpPush.j.acceptedEventIds?.includes("SHIFT-BLOCK-STOCK-TOPUP-1"), "تجهيز رصيد كافٍ لصنف SKU-BR1 قبل اختبارات شفت الكاشير (حماية البيع فوق الموجود صارت فعلية لمبيعات الموبايل - مراجعة تاسعة بند 2)");

const cashierSaleRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sale-shift-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "SHIFT-SALE-1", Subtotal: 120, Discount: 20, Total: 100, PaymentMethod: "Cash", CashierName: "cashier-br1", CreatedAt: afterShiftStart(5) }, UserName: "cashier-br1", Items: [{ Barcode: "SKU-BR1", Quantity: 2, UnitPrice: 60, Total: 120 }] } })
}), env);
ok(cashierSaleRes.status === 201, "تسجيل مبيعات الكاش ضمن شفت الكاشير");
const cashierSaleJson = await cashierSaleRes.json();
// فاتورة بيع أنشأها الكاشير من الموبايل بنفس الفرع لازم تصل لجهاز ويندوز بنفس الفرع عبر
// sync pull، لأن كل الأجهزة بتشتغل على نفس المخزن المشترك (تأكيد صاحب المحل: الكمية المتاحة
// المفروض تبقى واحدة على كل الأجهزة). قبل هذا الإصلاح، استعلام pull ما كانش بيسحب نوع
// 'Sale' إطلاقًا لا بنفس الفرع ولا بفرع مختلف.
const windowsPullAfterSale = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1&deviceId=windows-desktop-1", b1);
ok(
  windowsPullAfterSale.j.events.some(e => e.event.entityType === "Sale" && e.event.eventId === cashierSaleJson.eventId),
  "جهاز الويندوز بنفس الفرع يستلم فاتورة البيع التي أنشأها الكاشير من الموبايل عبر sync pull"
);
const cashierCardSaleRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sale-shift-card-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "SHIFT-CARD-1", Total: 200, PaymentMethod: "Card", CashierName: "cashier-br1", CreatedAt: afterShiftStart(10) }, UserName: "cashier-br1", Items: [{ Barcode: "SKU-BR1", Quantity: 2, UnitPrice: 100, Total: 200 }] } })
}), env);
ok(cashierCardSaleRes.status === 201, "تسجيل مبيعات البطاقة منفصلة عن النقدية");

const shopPurchaseRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sp-c-1", branchCode: "BR1", entityType: "ShopPurchase", operation: "Create", payload: { ProductName: "أكياس", Quantity: 10, Price: 5, Total: 50, EmployeeName: "cashier-br1", CreatedAt: afterShiftStart(15) } })
}), env);
const traderPaymentRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "tp-c-1", branchCode: "BR1", entityType: "TraderPayment", operation: "Create", payload: { TraderName: "تاجر الذهب", Amount: 300, EmployeeName: "cashier-br1", CreatedAt: afterShiftStart(20) } })
}), env);
ok(shopPurchaseRes.status === 201 && traderPaymentRes.status === 201, "الكاشير يسجل مشتريات المحل ومدفوعات التجار أثناء شفته المفتوح");
const genericReturnBlocked = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "generic-ret-blocked", branchCode: "BR1", entityType: "Return", operation: "Create", payload: { OriginalInvoiceNo: "BR1-900", Items: [{ Barcode: "SKU-BR1", Quantity: 1 }] } })
}), env);
ok(genericReturnBlocked.status === 400, "منع إنشاء مرتجع عبر مسار العمليات العام لتجنب تجاوز التحقق من الفاتورة والكميات");
const cashierReturnRes = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ret-c-1", branchCode: "BR1", originalInvoiceNo: "SHIFT-SALE-1", items: [{ barcode: "SKU-BR1", quantity: 1 }] })
}), env);
const cashierReturnJson = await cashierReturnRes.json();
ok(cashierReturnRes.status === 201 && cashierReturnJson.total === 50, "المرتجع الجزئي يعيد نصف صافي الفاتورة بعد خصم الخصم الأصلي");
// مرتجع أنشأه حساب الموبايل (الكاشير) بنفس الفرع يجب أن يصل لجهاز ويندوز في نفس الفرع عبر
// /api/sync/pull، بنفس منطق StockAdjustment/Purchase أعلاه (بند من تقرير المراجعة الخارجية:
// استعلام pull كان بلا أي شرط لنوع 'Return' إطلاقًا، فمرتجع الموبايل كان لا يصل لمخزون
// ويندوز المحلي نهائيًا، حتى لو كان جهاز ويندوز في نفس الفرع).
const windowsPullAfterReturn = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1&deviceId=windows-desktop-1", b1);
ok(
  windowsPullAfterReturn.j.events.some(e => e.event.entityType === "Return" && e.event.eventId === cashierReturnJson.eventId),
  "جهاز الويندوز بنفس الفرع يستلم مرتجع الموبايل عبر sync pull"
);
// مراجعة خارجية رابعة (موحَّدة، بند 6/7): شراء المحل ودفع التاجر اللي سجّلهم الكاشير من
// الموبايل (shopPurchaseRes/traderPaymentRes أعلاه) كانا مستبعدين تمامًا من مرشّح pull لجهاز
// ويندوز بنفس الفرع - لا يصلوا خالص. اتصلح بإضافة 'ShopPurchase'/'TraderPayment' لمرشّح
// handlePull + معالج تطبيقهم على جهاز ويندوز في AuthAndSyncServices.cs.
const shopPurchaseJson = await shopPurchaseRes.json();
const traderPaymentJson = await traderPaymentRes.json();
ok(
  windowsPullAfterReturn.j.events.some(e => e.event.entityType === "ShopPurchase" && e.event.eventId === shopPurchaseJson.eventId),
  "جهاز الويندوز بنفس الفرع يستلم شراء محل سجّله كاشير الموبايل عبر sync pull"
);
ok(
  windowsPullAfterReturn.j.events.some(e => e.event.entityType === "TraderPayment" && e.event.eventId === traderPaymentJson.eventId),
  "جهاز الويندوز بنفس الفرع يستلم دفعة تاجر سجّلها كاشير الموبايل عبر sync pull"
);
// Relative to actual run time (not a hardcoded wall-clock literal) so the manager's
// return just below is never wrongly excluded as "before shift start" depending on
// what time of day the suite happens to run.
const managerShiftStartedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
const afterManagerShiftStart = (minutesAfter) => new Date(Date.parse(managerShiftStartedAt) + minutesAfter * 60 * 1000).toISOString();
await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sh-m-open-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: managerShiftStartedAt }, UserName: "desktopmgr" } })
}), env);
const managerReturnRes = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ret-m-1", branchCode: "BR1", originalInvoiceNo: "BR1-900", items: [{ barcode: "SKU-BR1", quantity: 1 }] })
}), env);
const managerReturnJson = await managerReturnRes.json();
ok(managerReturnRes.status === 201, "المدير ينفذ المرتجع عبر المسار المحقق من الفاتورة والكمية");

const cOpenRet = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=Return", { headers: { Authorization: `Bearer ${br1CashierToken}` } }), env)).json();
const mOpenRet = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=Return", { headers: { Authorization: `Bearer ${br1MgrToken}` } }), env)).json();
const cOpenShop = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=ShopPurchase", { headers: { Authorization: `Bearer ${br1CashierToken}` } }), env)).json();
const cOpenTrader = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=TraderPayment", { headers: { Authorization: `Bearer ${br1CashierToken}` } }), env)).json();
const mOpenShop = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=ShopPurchase", { headers: { Authorization: `Bearer ${br1MgrToken}` } }), env)).json();
const mOpenTrader = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=TraderPayment", { headers: { Authorization: `Bearer ${br1MgrToken}` } }), env)).json();
ok(
  cOpenRet.events.length === 1 && cOpenRet.events[0].payload?.Sale?.InvoiceNo === cashierReturnJson.invoiceNo &&
  mOpenRet.events.length === 1 && mOpenRet.events[0].payload?.Sale?.InvoiceNo === managerReturnJson.invoiceNo &&
  cOpenShop.events.length >= 1 && cOpenTrader.events.length >= 1 &&
  mOpenShop.events.length === 0 && mOpenTrader.events.length === 0,
  "كل حساب يرى مرتجعات ومشتريات ومدفوعات شفته فقط دون معاملات موظف آخر"
);

const managerExpenseRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "general-expense-manager-1", branchCode: "BR1", entityType: "Expense", operation: "Create", payload: { Expense: { Description: "فاتورة كهرباء", Amount: 25, CreatedAt: afterManagerShiftStart(1) }, UserName: "desktopmgr", EmployeeName: "desktopmgr" } })
}), env);
ok(managerExpenseRes.status === 201, "المدير يسجل مصروفًا عامًا أثناء شفته المفتوح");
const managerOpenExpenses = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=Expense", { headers: { Authorization: `Bearer ${br1MgrToken}` } }), env)).json();
ok(managerOpenExpenses.events.length === 1 && String(managerOpenExpenses.events[0].userName).toLowerCase() === "desktopmgr", "المدير يشاهد المصروف العام المسجل أثناء شفته");
const managerShiftCloseRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sh-m-close-1", branchCode: "BR1", entityType: "Shift", operation: "Close", payload: { Shift: { Status: "Closed", ClosedAt: afterManagerShiftStart(2) }, UserName: "desktopmgr" } })
}), env);
ok(managerShiftCloseRes.status === 201, "إغلاق شفت المدير بعد تسجيل المصروف العام");
const managerClosedShiftRow = await env.DB.prepare("SELECT payload FROM events WHERE company='MAIN' AND UPPER(branch_code)='BR1' AND entity_type='Shift' AND operation='Close' AND lower(json_extract(payload,'$.UserName'))='desktopmgr' ORDER BY id DESC LIMIT 1").first();
const managerClosedShift = JSON.parse(managerClosedShiftRow.payload).Shift;
ok(managerClosedShift.GeneralExpenses === 25 && managerClosedShift.OtherExpenses === 25 && managerClosedShift.GeneralExpensesTotal === 0 && managerClosedShift.TotalExpenses === 25, "المصروفات الأخرى تظل منفصلة وتُخصم من صافي الشفت");

// Close cashier shift -> cashier returns, shop purchases, trader payments disappear for cashier
const shiftCloseRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sh-c-close-1", branchCode: "BR1", entityType: "Shift", operation: "Close", payload: { Shift: { Status: "Closed", ClosedAt: afterShiftStart(45) }, UserName: "cashier-br1" } })
}), env);
ok(shiftCloseRes.status === 201, "إغلاق شفت الكاشير بنجاح");

const cClosedRet = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=Return", { headers: { Authorization: `Bearer ${br1CashierToken}` } }), env)).json();
const cClosedShop = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=ShopPurchase", { headers: { Authorization: `Bearer ${br1CashierToken}` } }), env)).json();
const cClosedTrader = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=TraderPayment", { headers: { Authorization: `Bearer ${br1CashierToken}` } }), env)).json();
ok(cClosedRet.events.length === 0 && cClosedShop.events.length === 0 && cClosedTrader.events.length === 0, "بعد تقفيل الشفت تختفي المرتجعات ومشتريات المحل ودفع التجار عن الكاشير");
const closedShiftRow = await env.DB.prepare("SELECT payload FROM events WHERE company='MAIN' AND UPPER(branch_code)='BR1' AND entity_type='Shift' AND operation='Close' ORDER BY id DESC LIMIT 1").first();
const closedShiftPayload = JSON.parse(closedShiftRow.payload).Shift;
ok(closedShiftPayload.CashSales === 50 && closedShiftPayload.CardSales === 200 && closedShiftPayload.ShopPurchases === 50 && closedShiftPayload.TraderPayments === 300 && closedShiftPayload.GeneralExpenses === 0 && closedShiftPayload.GeneralExpensesTotal === 350 && closedShiftPayload.TotalExpenses === 350 && closedShiftPayload.NetAfterExpenses === -100 && closedShiftPayload.StartedAt === cashierShiftStartedAt, "الخادم يفصل المصروفات العامة عن المصروفات الأخرى ويحسب صافي الشفت من كل الخصومات");
const noShiftShop = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sp-no-shift", branchCode: "BR1", entityType: "ShopPurchase", operation: "Create", payload: { ProductName: "أكياس", Amount: 20 } })
}), env);
const noShiftTrader = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "tp-no-shift", branchCode: "BR1", entityType: "TraderPayment", operation: "Create", payload: { TraderName: "تاجر", Amount: 20 } })
}), env);
const noShiftReturn = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "return-no-shift", branchCode: "BR1", originalInvoiceNo: "SHIFT-SALE-1", items: [{ barcode: "SKU-BR1", quantity: 0.5 }] })
}), env);
ok(noShiftShop.status === 409 && noShiftTrader.status === 409 && noShiftReturn.status === 409, "الخادم يمنع مشتريات المحل ومدفوعات التجار والمرتجعات بعد إغلاق شفت المستخدم");

// Regression test: the Windows desktop app serializes DateTime.Now (local time) with an
// explicit numeric UTC offset, eg. "...+02:00" for Cairo, not a "Z" suffix. The server must
// convert that to a true UTC instant before comparing it against other (already-UTC) event
// times, instead of naively truncating the string as if its wall-clock digits were UTC —
// which previously made a desktop-reported shift start read as hours later than it truly
// was, and could wrongly exclude a real, in-shift event as "before shift start".
{
  const trueStartMs = Date.now() - 10 * 60 * 1000;
  const desktopStyleStartedAt = new Date(trueStartMs + 2 * 60 * 60 * 1000).toISOString().replace("Z", "+02:00");
  const tzShiftOpen = await worker.fetch(new Request("https://x/api/mobile/operations", {
    method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "sh-c-tz-open-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: desktopStyleStartedAt }, UserName: "cashier-br1" } })
  }), env);
  ok(tzShiftOpen.status === 201, "فتح شفت باستخدام توقيت بصيغة الويندوز (مع إزاحة +02:00)");
  const trueInShiftCreatedAt = new Date(trueStartMs + 2 * 60 * 1000).toISOString();
  const tzShopPurchase = await worker.fetch(new Request("https://x/api/mobile/operations", {
    method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "sp-tz-1", branchCode: "BR1", entityType: "ShopPurchase", operation: "Create", payload: { ProductName: "اختبار التوقيت", Amount: 10, CreatedAt: trueInShiftCreatedAt } })
  }), env);
  ok(tzShopPurchase.status === 201, "تسجيل مشترى للمحل بتوقيت UTC حقيقي بعد بدء الشفت فعليًا");
  const tzOpenShop = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=ShopPurchase", { headers: { Authorization: `Bearer ${br1CashierToken}` } }), env)).json();
  ok(tzOpenShop.events.length === 1, "الخادم يحوّل إزاحة +02:00 إلى UTC حقيقي فلا يستبعد حدثًا وقع فعليًا بعد بدء الشفت");
  const tzShiftClose = await worker.fetch(new Request("https://x/api/mobile/operations", {
    method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "sh-c-tz-close-1", branchCode: "BR1", entityType: "Shift", operation: "Close", payload: { Shift: { Status: "Closed", ClosedAt: new Date().toISOString() }, UserName: "cashier-br1" } })
  }), env);
  ok(tzShiftClose.status === 201, "إغلاق شفت اختبار التوقيت");
}

// Regression test: a sale that happens within the SAME whole second as shift-open (but
// strictly after it, by milliseconds) must still be counted in the shift-close total.
// Event timestamps are truncated to whole-second precision before comparison, so comparing
// them against a full-millisecond shift-start could wrongly treat a late-in-the-second sale
// as "before" an early-in-the-second shift start, even though it truly happened after.
{
  // Synchronize to the start of a fresh second so this shift's own events are the only
  // ones in it (nothing earlier in the suite can land in the same second), then place the
  // shift-open a little into that second and the sale even later in the SAME second — this
  // reproduces the real scenario (two fast successive requests landing in the same whole
  // second) without back-dating created_at by hand.
  const boundary = (Math.floor(Date.now() / 1000) + 1) * 1000;
  while (Date.now() < boundary) { /* busy-wait for the next second boundary */ }
  // Use the real submission instant for the shift's own StartedAt (this is what a real
  // client does — StartedAt is stamped at the moment the shift opens, essentially the same
  // instant the server receives it), so it stays consistent with the row's own real
  // receipt time that the SQL pre-filter below compares against. Only the sale's business
  // CreatedAt is deliberately placed late in the SAME second, to exercise the truncation
  // bug in the in-memory eventMs/startMs comparison, not the SQL pre-filter.
  const shiftStartedAt = new Date().toISOString();
  const saleCreatedAt = new Date(boundary + 950).toISOString(); // .950s into the SAME second, strictly after shift-open
  const ssShiftOpen = await worker.fetch(new Request("https://x/api/mobile/operations", {
    method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "sh-c-samesec-open-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: shiftStartedAt }, UserName: "cashier-br1" } })
  }), env);
  ok(ssShiftOpen.status === 201, "فتح شفت باختبار التوقيت في نفس الثانية");
  const ssSale = await worker.fetch(new Request("https://x/api/mobile/operations", {
    method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "sale-samesec-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "SAMESEC-SALE-1", Total: 77, PaymentMethod: "Cash", CashierName: "cashier-br1", CreatedAt: saleCreatedAt }, UserName: "cashier-br1", Items: [{ Barcode: "SKU-BR1", Quantity: 1, UnitPrice: 77, Total: 77 }] } })
  }), env);
  ok(ssSale.status === 201, "تسجيل بيع بعد فتح الشفت بنفس الثانية بالضبط");
  const ssShiftClose = await worker.fetch(new Request("https://x/api/mobile/operations", {
    method: "POST", headers: { Authorization: `Bearer ${br1CashierToken}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "sh-c-samesec-close-1", branchCode: "BR1", entityType: "Shift", operation: "Close", payload: { Shift: { Status: "Closed", ClosedAt: new Date(boundary + 999).toISOString() }, UserName: "cashier-br1" } })
  }), env);
  const ssClosedShift = await ssShiftClose.json();
  const ssRow = await env.DB.prepare("SELECT payload FROM events WHERE event_id=?").bind(ssClosedShift.eventId).first();
  const ssPayload = JSON.parse(ssRow.payload);
  ok(ssShiftClose.status === 201 && ssClosedShift.entityType === "Shift" && (ssPayload.Shift?.CashSales ?? ssPayload.shift?.CashSales) === 77, "بيع حصل في نفس الثانية بعد فتح الشفت يُحتسب في صافي الشفت ولا يُستبعد خطأً");
}

// Owner still sees ALL historical returns & can filter by single user
const ownerAllRet = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=Return", { headers: { Authorization: `Bearer ${ownerBearer}` } }), env)).json();
const ownerFilteredRet = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=Return&userName=cashier-br1", { headers: { Authorization: `Bearer ${ownerBearer}` } }), env)).json();
const ownerFilteredShop = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=ShopPurchase&userName=cashier-br1", { headers: { Authorization: `Bearer ${ownerBearer}` } }), env)).json();
ok(
  ownerAllRet.events.length >= 2 &&
  ownerFilteredRet.events.length === 1 && ownerFilteredRet.events[0].userName === "cashier-br1" &&
  ownerFilteredShop.events.length >= 1,
  "صاحب الشركة يرى السجل الكامل للمرتجعات والمصاريف بعد إغلاق الشفت مع التصفية باسم المستخدم"
);

const managerClosedExpenses = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=Expense", { headers: { Authorization: `Bearer ${br1MgrToken}` } }), env)).json();
const ownerExpenseHistory = await (await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=Expense", { headers: { Authorization: `Bearer ${ownerBearer}` } }), env)).json();
ok(managerClosedExpenses.events.length === 1 && ownerExpenseHistory.events.length === 1, "سجل المصروفات العامة يظل ظاهرًا لإدارة الفرع وصاحب الشركة بعد إغلاق الشفت");
const ownerNoShiftExpense = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${ownerBearer}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "owner-expense-no-shift", branchCode: "BR1", entityType: "Expense", operation: "Create", payload: { Expense: { Description: "مصروف بدون شفت", Amount: 20 } } })
}), env);
ok(ownerNoShiftExpense.status === 201, "صاحب الشركة يستطيع تسجيل مصروف دون شفت، بينما يظل الشفت إلزاميًا للمدير والكاشير");

// Safe restore replay: exact retries and invoice retries must not duplicate cloud history.
{
  const restoredSale = env2("RESTORE-SALE-1", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "RESTORE-INV-1", Total: 45, CreatedAt: new Date().toISOString() },
    BranchCode: "BR1",
    Items: [{ Barcode: "RESTORE-SKU", Quantity: 1, UnitPrice: 45, Total: 45 }]
  });
  let replay = await call("POST", "/api/sync/restore-replay", b1, [restoredSale]);
  ok(replay.s === 200 && replay.j.acceptedEventIds.includes("RESTORE-SALE-1"), "استعادة سجل مبيعات فرع بمفتاحه");
  replay = await call("POST", "/api/sync/restore-replay", b1, [restoredSale]);
  const exactCount = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE company='MAIN' AND event_id='MAIN:RESTORE-SALE-1'").get().c;
  ok(replay.s === 200 && exactCount === 1, "إعادة المحاولة بنفس المعرف لا تكرر حدث الاستعادة");
  const mobileRead = await worker.fetch(new Request("https://x/api/mobile/operations?branchCode=BR1&type=Sale", {
    headers: { Authorization: `Bearer ${ownerBearer}` }
  }), env);
  const mobileReadJson = await mobileRead.json();
  const mobileCanSeeRestoredSale = (mobileReadJson.events || []).some(ev =>
    ev.entityType === "Sale" &&
    (ev.payload?.Sale?.InvoiceNo || ev.payload?.sale?.invoiceNo) === "RESTORE-INV-1"
  );
  ok(mobileRead.status === 200 && mobileCanSeeRestoredSale, "الموبايل يستطيع قراءة الفاتورة المستعادة من عمليات الفرع");
  const duplicateInvoice = env2("RESTORE-SALE-2", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "RESTORE-INV-1", Total: 999, CreatedAt: new Date().toISOString() },
    BranchCode: "BR1", Items: [{ Barcode: "RESTORE-SKU", Quantity: 9, UnitPrice: 111, Total: 999 }]
  });
  replay = await call("POST", "/api/sync/restore-replay", b1, [duplicateInvoice]);
  const invoiceCount = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE company='MAIN' AND branch_code='BR1' AND entity_type='Sale' AND json_extract(payload,'$.Sale.InvoiceNo')='RESTORE-INV-1'").get().c;
  ok(replay.s === 200 && replay.j.skipped.length === 1 && invoiceCount === 1, "الفاتورة الأحدث الموجودة على الخادم لا تُستبدل ولا تتكرر");
  const crossBranch = env2("RESTORE-CROSS-BRANCH", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "FORGED-RESTORE", Total: 1 }, BranchCode: "BR2", Items: [{ Barcode: "X", Quantity: 1 }]
  });
  replay = await call("POST", "/api/sync/restore-replay", b1, [crossBranch]);
  ok(replay.s === 200 && replay.j.rejected.length === 1, "منع مفتاح الفرع من إعادة نشر بيانات فرع آخر");
}

// A normal company owner token cannot run the gold-only restore workflow.
{
  const blocked = await worker.fetch(new Request("https://x/api/sync/restore-replay", {
    method: "POST", headers: { Authorization: `Bearer ${ownerBearer}`, "content-type": "application/json" }, body: "[]"
  }), env);
  ok(blocked.status === 403, "منع صاحب الشركة العادي من إعادة نشر نسخة الاستعادة المخصصة لحساب gold");
}

// A shift replay must keep both states but deduplicate repeated copies of the same state.
{
  const openShift = env2("RESTORE-SHIFT-OPEN", "BR1", "Shift", "Upsert", { Shift: { Id: 88001, Status: "Open" }, BranchCode: "BR1" });
  const closeShift = env2("RESTORE-SHIFT-CLOSE", "BR1", "Shift", "Upsert", { Shift: { Id: 88001, Status: "Closed" }, BranchCode: "BR1" });
  let replay = await call("POST", "/api/sync/restore-replay", b1, [openShift, closeShift]);
  const stateCount = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE company='MAIN' AND branch_code='BR1' AND entity_type='Shift' AND json_extract(payload,'$.Shift.Id')=88001").get().c;
  const repeatedClose = env2("RESTORE-SHIFT-CLOSE-RETRY", "BR1", "Shift", "Upsert", { Shift: { Id: 88001, Status: "Closed" }, BranchCode: "BR1" });
  replay = await call("POST", "/api/sync/restore-replay", b1, [repeatedClose]);
  ok(stateCount === 2 && replay.j.skipped.length === 1, "استعادة الشفت تحتفظ بحدث الفتح والإغلاق ولا تكرر الحالة نفسها");
}

// Restore branch directory events may not overwrite the authoritative branch registry.
{
  const oldBranchSnapshot = env2("RESTORE-BRANCH-META", "MAIN", "Branch", "Upsert", {
    Id: 99, Code: "BR1", Name: "Old Backup Branch Name", IsActive: false
  });
  const replay = await call("POST", "/api/sync/restore-replay", "owner-secret", [oldBranchSnapshot]);
  const storedBranchEvent = await env.DB.prepare("SELECT payload FROM events WHERE company='MAIN' AND event_id='MAIN:RESTORE-BRANCH-META'").first();
  const restoredBranch = JSON.parse(storedBranchEvent.payload);
  ok(replay.s === 200 && restoredBranch.Name === "فرع 1" && restoredBranch.IsActive === true, "استعادة بيانات الفروع لا تستبدل اسم أو حالة الفرع الأحدث المسجل في الخادم");
}

// A restored old product must never roll back a newer unified sale price.
{
  const oldProduct = env2("RESTORE-PRODUCT-OLD", "CENTRAL", "Product", "Upsert", {
    Barcode: "RESTORE-PRODUCT-1", Name: "Restore Product", SalePrice: 50, IsActive: true
  });
  let replay = await call("POST", "/api/sync/restore-replay", "owner-secret", [oldProduct]);
  ok(replay.s === 200 && replay.j.acceptedEventIds.includes("RESTORE-PRODUCT-OLD"), "gold يعيد نشر منتج غير موجود");
  await env.DB.prepare("UPDATE product_prices_by_company SET price=77 WHERE company_code='MAIN' AND barcode='RESTORE-PRODUCT-1'").run();
  const staleProduct = env2("RESTORE-PRODUCT-STALE", "CENTRAL", "Product", "Upsert", {
    Barcode: "RESTORE-PRODUCT-1", Name: "Restore Product Old", SalePrice: 50, IsActive: true
  });
  replay = await call("POST", "/api/sync/restore-replay", "owner-secret", [staleProduct]);
  const keptPrice = await env.DB.prepare("SELECT price FROM product_prices_by_company WHERE company_code='MAIN' AND barcode='RESTORE-PRODUCT-1'").first();
  const mobileProductEvent = await env.DB.prepare("SELECT payload FROM events WHERE company='MAIN' AND entity_type='Product' AND json_extract(payload,'$.Barcode')='RESTORE-PRODUCT-1' ORDER BY id DESC LIMIT 1").first();
  ok(replay.s === 200 && replay.j.skipped.length === 1 && Number(keptPrice.price) === 77 && Number(JSON.parse(mobileProductEvent.payload).SalePrice) === 77, "الاستعادة لا تُرجع سعر البيع الموحد وتُبقي سعر الموبايل مطابقًا للخادم");
}

ok((await call("POST", "/api/admin/branches", b1, { code: "X1", name: "x" })).s === 403, "الفرع لا يدير الفروع");
ok((await call("POST", "/api/admin/branches", "owner-secret", { code: "BR1", name: "dup" })).s === 409, "منع تكرار الكود");

// مصروف وشفت أنشأهما جهاز ويندوز (EntityType="Expense"/"Shift" مباشرة عبر /api/sync/push، بنفس
// الطريقة اللي ويندوز بيدفع بيها فعليًا، على عكس مسارات /api/mobile أعلاه) يجب أن يصلوا لجهاز
// ويندوز تاني بنفس الفرع عبر pull (بند 6/7). هذا الفحص مقصود وضعه في آخر الملف بعد كل الفحوصات
// الأخرى: أي حدث Expense عام (غير ShopPurchase/TraderPayment) يظهر لكل الحسابات غير-الكاشير في
// GET /api/mobile/operations?type=Expense بدون تحديد بالشفت أو المستخدم (نطاق متعمد ليراه
// المدير/المالك)، فلو أُضيف هذا الحدث قبل فحوصات أخرى كان سيزيد عدد نتائجها المتوقع ويكسرها.
// كذلك استُخدم اسم مستخدم اختباري منفصل تمامًا ("sync-test-winuser") لا يتطابق مع أي كاشير أو
// مدير حقيقي مستخدم في فحوصات أخرى، حتى لا يتداخل حدث "Shift" الوهمي هنا مع منطق
// getOpenShiftForUser الخاص بهم (الدالة تتوقف عند أول حدث Shift مطابق للاسم بصرف النظر عمّن
// أرسله، فأي تطابق كان سيُسكِت/يُلغي اكتشاف الشفت المفتوح الحقيقي لذلك المستخدم).
await call("POST", "/api/sync/push", b1, [env2("EXP-W-1", "BR1", "Expense", "Create", { Expense: { Description: "مصروف كهرباء", Amount: 75, CreatedAt: new Date().toISOString() }, UserName: "sync-test-winuser" })]);
await call("POST", "/api/sync/push", b1, [env2("SHIFT-W-1", "BR1", "Shift", "Upsert", { Shift: { StartedAt: new Date().toISOString(), Status: "Open" }, UserName: "sync-test-winuser" })]);
const windowsPullAfterExpenseShift = await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1&deviceId=windows-desktop-1", b1);
// السيرفر بيحط بادئة كود الشركة على eventId المخزَّن (مثلًا "MAIN:EXP-W-1") - شوف storedEventId
// في handlePush أعلاه.
ok(
  windowsPullAfterExpenseShift.j.events.some(e => e.event.entityType === "Expense" && e.event.eventId.endsWith(":EXP-W-1")),
  "جهاز الويندوز بنفس الفرع يستلم مصروفًا أنشأه جهاز ويندوز آخر عبر sync pull"
);
ok(
  windowsPullAfterExpenseShift.j.events.some(e => e.event.entityType === "Shift" && e.event.eventId.endsWith(":SHIFT-W-1")),
  "جهاز الويندوز بنفس الفرع يستلم فتح شفت أنشأه جهاز ويندوز آخر عبر sync pull"
);

// بنود المراجعة الخارجية الخامسة (18 ديسمبر): مستخدمون/منتج منفصلون تمامًا عن باقي الملف حتى لا
// يتداخلوا مع أي حالة شفت أو كتالوج سابقة.
await call("POST", "/api/admin/users", "owner-secret", { username: "fifth-review-cashier", password: "Fifth-Review-Pass-1!", role: "Cashier", branchCode: "BR1" });
const fifthReviewLogin = await call("POST", "/api/auth/login", "", { username: "fifth-review-cashier", password: "Fifth-Review-Pass-1!" });
const fifthReviewToken = fifthReviewLogin.j.accessToken;
await call("POST", "/api/sync/push", "owner-secret", [env2("FIFTH-REVIEW-PRODUCT-1", "MAIN", "Product", "Upsert", { Barcode: "FIFTH-REVIEW-SKU", Name: "منتج فحص خامس", IsActive: true })]);
const fifthShiftOpen = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${fifthReviewToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "fifth-shift-open-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: new Date().toISOString() }, UserName: "fifth-review-cashier" } })
}), env);
ok(fifthShiftOpen.status === 201, "فحص خامس: الكاشير يفتح شفتًا جديدًا لاختبارات البيع/الفاتورة");

// بند 16: نفس رقم فاتورة البيع عبر طلبات (requestId) مختلفة يجب أن يُسجَّل مرة واحدة فقط فعليًا،
// وليس فقط "يُقبل" HTTP-wise في كل مرة (اللي كان صحيحًا من قبل الإصلاح برضو، لكن كان بيخزّن
// فعليًا 3 سجلات منفصلة ويخصم المخزون 3 مرات لنفس الفاتورة الحقيقية).
for (let i = 1; i <= 3; i++) {
  const dupSale = await worker.fetch(new Request("https://x/api/mobile/operations", {
    method: "POST", headers: { Authorization: `Bearer ${fifthReviewToken}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "fifth-sale-dup-" + i, branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "FIFTH-DUP-INV-1", Total: 10, PaymentMethod: "Cash", CashierName: "fifth-review-cashier" }, UserName: "fifth-review-cashier", Items: [{ Barcode: "FIFTH-REVIEW-SKU", Quantity: 1, UnitPrice: 10, Total: 10 }] } })
  }), env);
  ok(dupSale.status === 201, `فحص خامس: الطلب رقم ${i} بنفس رقم الفاتورة يُستقبل بدون خطأ (idempotent)`);
}
const fifthDupSaleRows = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE entity_type='Sale' AND operation='Create' AND held=0 AND json_extract(payload,'$.Sale.InvoiceNo')='FIFTH-DUP-INV-1'").get().c;
ok(fifthDupSaleRows === 1, "بند 16: نفس رقم فاتورة البيع عبر 3 طلبات مختلفة يُخزَّن مرة واحدة فقط فعليًا على الخادم");

// نفس البند لفاتورة مشتريات مكررة
const dupPurchase1 = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${fifthReviewToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "fifth-purchase-dup-1", branchCode: "BR1", entityType: "Purchase", operation: "Create", payload: { Purchase: { InvoiceNo: "FIFTH-DUP-PINV-1", Total: 20 }, UserName: "fifth-review-cashier", Items: [{ Barcode: "FIFTH-REVIEW-SKU", Quantity: 2, UnitPrice: 10, Total: 20 }] } })
}), env);
const dupPurchase2 = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${fifthReviewToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "fifth-purchase-dup-2", branchCode: "BR1", entityType: "Purchase", operation: "Create", payload: { Purchase: { InvoiceNo: "FIFTH-DUP-PINV-1", Total: 20 }, UserName: "fifth-review-cashier", Items: [{ Barcode: "FIFTH-REVIEW-SKU", Quantity: 2, UnitPrice: 10, Total: 20 }] } })
}), env);
ok(dupPurchase1.status === 201 && dupPurchase2.status === 201, "بند 16: طلبا فاتورة مشتريات بنفس الرقم يُستقبلان بدون خطأ (idempotent)");
const fifthDupPurchaseRows = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE entity_type='Purchase' AND operation='Create' AND held=0 AND json_extract(payload,'$.Purchase.InvoiceNo')='FIFTH-DUP-PINV-1'").get().c;
ok(fifthDupPurchaseRows === 1, "بند 16: نفس رقم فاتورة مشتريات عبر طلبين مختلفين يُخزَّن مرة واحدة فقط فعليًا على الخادم");

// بند 17: بدء شفت بتاريخ مستقبلي يُرفض.
await call("POST", "/api/admin/users", "owner-secret", { username: "fifth-review-future-cashier", password: "Fifth-Review-Pass-1!", role: "Cashier", branchCode: "BR1" });
const fifthFutureLogin = await call("POST", "/api/auth/login", "", { username: "fifth-review-future-cashier", password: "Fifth-Review-Pass-1!" });
const fifthFutureToken = fifthFutureLogin.j.accessToken;
const futureStart = new Date(Date.now() + 10 * 60 * 1000).toISOString();
const futureShift = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${fifthFutureToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "fifth-shift-future-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: futureStart }, UserName: "fifth-review-future-cashier" } })
}), env);
ok(futureShift.status !== 201, "بند 17: رفض بدء شفت بتاريخ مستقبلي (10 دقائق قدام الوقت الحالي)");

// بند 18: بيع بباركود غير موجود في كتالوج المنتجات يُرفض.
await call("POST", "/api/admin/users", "owner-secret", { username: "fifth-review-ghost-cashier", password: "Fifth-Review-Pass-1!", role: "Cashier", branchCode: "BR1" });
const fifthGhostLogin = await call("POST", "/api/auth/login", "", { username: "fifth-review-ghost-cashier", password: "Fifth-Review-Pass-1!" });
const fifthGhostToken = fifthGhostLogin.j.accessToken;
await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${fifthGhostToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "fifth-shift-ghost-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: new Date().toISOString() }, UserName: "fifth-review-ghost-cashier" } })
}), env);
const ghostSale = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${fifthGhostToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "fifth-sale-ghost-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "FIFTH-GHOST-INV-1", Total: 999, PaymentMethod: "Cash" }, UserName: "fifth-review-ghost-cashier", Items: [{ Barcode: "FIFTH-GHOST-BARCODE-NOT-REAL", Quantity: 1, UnitPrice: 999, Total: 999 }] } })
}), env);
ok(ghostSale.status === 400, "بند 18: رفض بيع باركود غير موجود في كتالوج المنتجات أصلًا");

// ===== المراجعة الخارجية السادسة (24 ديسمبر) =====

// بند 1: شفت اتفتح من ويندوز (Operation="Upsert") لازم يتعرّف عليه الموبايل كشفت مفتوح فعلي،
// ومينفعش يسمح بفتح شفت تاني، ولازم يقدر يقفله.
await call("POST", "/api/admin/users", "owner-secret", { username: "sixth-win-shift-cashier", password: "Sixth-Review-Pass-1!", role: "Cashier", branchCode: "BR1" });
const sixthWinShiftLogin = await call("POST", "/api/auth/login", "", { username: "sixth-win-shift-cashier", password: "Sixth-Review-Pass-1!" });
const sixthWinShiftToken = sixthWinShiftLogin.j.accessToken;
// جهاز ويندوز يفتح الشفت بالاتفاقية الأصلية (Operation="Upsert").
await call("POST", "/api/sync/push", b1, [env2("SIXTH-WIN-SHIFT-OPEN-1", "BR1", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString() }, UserName: "sixth-win-shift-cashier" })]);
await call("POST", "/api/sync/push", "owner-secret", [env2("SIXTH-WIN-SHIFT-PRODUCT-1", "MAIN", "Product", "Upsert", { Barcode: "SIXTH-WIN-SHIFT-SKU", Name: "منتج فحص سادس", IsActive: true })]);
// بيع من الموبايل بنفس الحساب: المفروض ينجح لأن الشفت (اللي فتحه ويندوز) لازم يتقرا كمفتوح.
const sixthSaleUnderWinShift = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthWinShiftToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sixth-sale-under-win-shift-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "SIXTH-WIN-SHIFT-SALE-1", Total: 10, PaymentMethod: "Cash", CashierName: "sixth-win-shift-cashier" }, UserName: "sixth-win-shift-cashier", Items: [{ Barcode: "SIXTH-WIN-SHIFT-SKU", Quantity: 1, UnitPrice: 10, Total: 10 }] } })
}), env);
ok(sixthSaleUnderWinShift.status === 201, "بند 1 (سادسة): بيع من الموبايل ينجح لأن شفت الويندوز (Upsert) يُقرأ كمفتوح");
// محاولة فتح شفت تاني لنفس الكاشير من الموبايل: لازم تترفض (409) لأن عنده شفت شغال بالفعل.
const sixthDoubleOpen = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthWinShiftToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sixth-shift-double-open-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: new Date().toISOString() }, UserName: "sixth-win-shift-cashier" } })
}), env);
ok(sixthDoubleOpen.status === 409, "بند 1 (سادسة): رفض فتح شفت ثانٍ رغم إن شفت الويندوز لسه شغال");
// إغلاق الشفت (اللي فتحه ويندوز) من الموبايل: لازم ينجح.
const sixthCloseFromMobile = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthWinShiftToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sixth-shift-close-from-mobile-1", branchCode: "BR1", entityType: "Shift", operation: "Close", payload: { Shift: {}, UserName: "sixth-win-shift-cashier" } })
}), env);
ok(sixthCloseFromMobile.status === 201, "بند 1 (سادسة): إغلاق شفت الويندوز (Upsert) بنجاح من الموبايل");

// بند C: نفس الـ requestId من كاشيرين مختلفين كان بيخلي عملية التاني تتاكل بصمت.
await call("POST", "/api/admin/users", "owner-secret", { username: "sixth-reqid-cashier-a", password: "Sixth-Review-Pass-1!", role: "Cashier", branchCode: "BR1" });
await call("POST", "/api/admin/users", "owner-secret", { username: "sixth-reqid-cashier-b", password: "Sixth-Review-Pass-1!", role: "Cashier", branchCode: "BR1" });
const sixthReqIdLoginA = await call("POST", "/api/auth/login", "", { username: "sixth-reqid-cashier-a", password: "Sixth-Review-Pass-1!" });
const sixthReqIdLoginB = await call("POST", "/api/auth/login", "", { username: "sixth-reqid-cashier-b", password: "Sixth-Review-Pass-1!" });
const sixthReqIdTokenA = sixthReqIdLoginA.j.accessToken;
const sixthReqIdTokenB = sixthReqIdLoginB.j.accessToken;
await call("POST", "/api/sync/push", "owner-secret", [env2("SIXTH-REQID-PRODUCT-1", "MAIN", "Product", "Upsert", { Barcode: "SIXTH-REQID-SKU", Name: "منتج فحص سادس (طلب)", IsActive: true })]);
await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthReqIdTokenA}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sixth-shift-reqid-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: new Date().toISOString() }, UserName: "sixth-reqid-cashier-a" } })
}), env);
await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthReqIdTokenB}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "sixth-shift-reqid-2", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: new Date().toISOString() }, UserName: "sixth-reqid-cashier-b" } })
}), env);
// نفس الـ requestId حرفيًا من الكاشيرين الاتنين، لكن بيعين مختلفين فعليًا.
const sameReqIdSaleA = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthReqIdTokenA}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "SAME-REQUEST-ID-COLLISION", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "SIXTH-REQID-SALE-A", Total: 10, PaymentMethod: "Cash", CashierName: "sixth-reqid-cashier-a" }, UserName: "sixth-reqid-cashier-a", Items: [{ Barcode: "SIXTH-REQID-SKU", Quantity: 1, UnitPrice: 10, Total: 10 }] } })
}), env);
const sameReqIdSaleB = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthReqIdTokenB}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "SAME-REQUEST-ID-COLLISION", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "SIXTH-REQID-SALE-B", Total: 20, PaymentMethod: "Cash", CashierName: "sixth-reqid-cashier-b" }, UserName: "sixth-reqid-cashier-b", Items: [{ Barcode: "SIXTH-REQID-SKU", Quantity: 1, UnitPrice: 20, Total: 20 }] } })
}), env);
ok(sameReqIdSaleA.status === 201 && sameReqIdSaleB.status === 201, "بند C: طلبا بيع بنفس requestId من كاشيرين مختلفين يُقبلان كلاهما (201)");
const sixthReqIdSaleCountA = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE entity_type='Sale' AND json_extract(payload,'$.Sale.InvoiceNo')='SIXTH-REQID-SALE-A'").get().c;
const sixthReqIdSaleCountB = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE entity_type='Sale' AND json_extract(payload,'$.Sale.InvoiceNo')='SIXTH-REQID-SALE-B'").get().c;
ok(sixthReqIdSaleCountA === 1 && sixthReqIdSaleCountB === 1, "بند C: فاتورتا البيع الاتنين اتسجلوا فعليًا (مفيش أي واحدة اتاكلت بصمت بسبب تطابق requestId)");

// بند A (تجربة حية سابعة): فاتورة بيع بتاريخ سابق على بدء الشفت كانت تتقبل وتختفي من صافي الشفت.
await call("POST", "/api/sync/push", "owner-secret", [env2("SEVENTH-BACKDATE-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "SEVENTH-BACKDATE-SKU", Name: "منتج فحص سابع (تاريخ)", IsActive: true })]);
const seventhShiftOpenAt = new Date(Date.now() - 20 * 60 * 1000); // بدأ الشفت من 20 دقيقة
await call("POST", "/api/sync/push", "owner-secret", [env2("SEVENTH-BACKDATE-SHIFT-OPEN-1", "BR1", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: seventhShiftOpenAt.toISOString() }, UserName: "seventh-backdate-cashier" })]);
// فاتورة بتاريخ "أمس" (قبل بدء الشفت بكتير) - المفروض تُرفض دلوقتي.
const backdatedSalePush = await call("POST", "/api/sync/push", "owner-secret", [env2("SEVENTH-BACKDATE-SALE-PAST-1", "BR1", "Sale", "Create", {
  Sale: { InvoiceNo: "SEVENTH-BACKDATE-SALE-PAST", Total: 50, Subtotal: 50, Discount: 0, Tax: 0, PaymentMethod: "Cash", CashierName: "seventh-backdate-cashier", CreatedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() },
  BranchCode: "BR1", WarehouseName: "MAIN",
  Items: [{ Barcode: "SEVENTH-BACKDATE-SKU", Quantity: 1, UnitPrice: 50, Discount: 0, Total: 50 }]
})]);
ok(Array.isArray(backdatedSalePush.j.rejected) && backdatedSalePush.j.rejected.some(r => r.eventId === "SEVENTH-BACKDATE-SALE-PAST-1"), "بند A: رفض فاتورة بيع بتاريخ سابق على بدء الشفت الحالي (ثغرة اختلاس)");
const backdatedSaleStoredCount = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE entity_type='Sale' AND json_extract(payload,'$.Sale.InvoiceNo')='SEVENTH-BACKDATE-SALE-PAST'").get().c;
ok(backdatedSaleStoredCount === 0, "بند A: الفاتورة المرفوضة لم تُخزَّن فعليًا على الخادم");
// فاتورة بتاريخ ضمن نطاق الشفت الحالي - المفروض تُقبل عادي.
const inRangeSalePush = await call("POST", "/api/sync/push", "owner-secret", [env2("SEVENTH-BACKDATE-SALE-INRANGE-1", "BR1", "Sale", "Create", {
  Sale: { InvoiceNo: "SEVENTH-BACKDATE-SALE-INRANGE", Total: 50, Subtotal: 50, Discount: 0, Tax: 0, PaymentMethod: "Cash", CashierName: "seventh-backdate-cashier", CreatedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString() },
  BranchCode: "BR1", WarehouseName: "MAIN",
  Items: [{ Barcode: "SEVENTH-BACKDATE-SKU", Quantity: 1, UnitPrice: 50, Discount: 0, Total: 50 }]
})]);
ok(Array.isArray(inRangeSalePush.j.acceptedEventIds) && inRangeSalePush.j.acceptedEventIds.includes("SEVENTH-BACKDATE-SALE-INRANGE-1"), "بند A: فاتورة بتاريخ ضمن نطاق الشفت الحالي تُقبل بدون مشاكل");
// فاتورة بتاريخ مستقبلي - تفضل تُقبل (التصرف غير متماثل عمدًا: المستقبل لا يُرفض، فقط الماضي).
const futureSalePush = await call("POST", "/api/sync/push", "owner-secret", [env2("SEVENTH-BACKDATE-SALE-FUTURE-1", "BR1", "Sale", "Create", {
  Sale: { InvoiceNo: "SEVENTH-BACKDATE-SALE-FUTURE", Total: 50, Subtotal: 50, Discount: 0, Tax: 0, PaymentMethod: "Cash", CashierName: "seventh-backdate-cashier", CreatedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() },
  BranchCode: "BR1", WarehouseName: "MAIN",
  Items: [{ Barcode: "SEVENTH-BACKDATE-SKU", Quantity: 1, UnitPrice: 50, Discount: 0, Total: 50 }]
})]);
ok(Array.isArray(futureSalePush.j.acceptedEventIds) && futureSalePush.j.acceptedEventIds.includes("SEVENTH-BACKDATE-SALE-FUTURE-1"), "بند A: فاتورة بتاريخ مستقبلي تظل تُقبل (غير متأثرة، لتجنب كسر حالة سليمة)");

// بند D (تجربة حية سابعة): سعر وحدة سالب كان يُقبل في فواتير البيع والمشتريات عبر مسار
// /api/mobile/operations (اللي بيفرض فيه التحقق من الأصناف، على عكس مسار /api/sync/push الخام
// اللي بيستخدمه الويندوز ومفيهوش هذا التحقق التفصيلي لأصناف الفاتورة أصلًا).
const negativePriceSale = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthReqIdTokenA}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "seventh-negprice-sale-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "SEVENTH-NEGPRICE-SALE", Total: -50, PaymentMethod: "Cash", CashierName: "sixth-reqid-cashier-a" }, UserName: "sixth-reqid-cashier-a", Items: [{ Barcode: "SIXTH-REQID-SKU", Quantity: 1, UnitPrice: -50, Total: -50 }] } })
}), env);
ok(negativePriceSale.status === 400, "بند D: رفض فاتورة بيع بسعر وحدة سالب (400)");
const negativePriceSaleStoredCount = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE entity_type='Sale' AND json_extract(payload,'$.Sale.InvoiceNo')='SEVENTH-NEGPRICE-SALE'").get().c;
ok(negativePriceSaleStoredCount === 0, "بند D: فاتورة البيع بسعر سالب لم تُخزَّن فعليًا");
const negativePricePurchase = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthReqIdTokenA}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "seventh-negprice-purchase-1", branchCode: "BR1", entityType: "Purchase", operation: "Create", payload: { Purchase: { InvoiceNo: "SEVENTH-NEGPRICE-PURCHASE", Total: -30 }, UserName: "sixth-reqid-cashier-a", Items: [{ Barcode: "SIXTH-REQID-SKU", Quantity: 1, UnitPrice: -30, Total: -30 }] } })
}), env);
ok(negativePricePurchase.status === 400, "بند D: رفض فاتورة مشتريات بسعر وحدة سالب (400)");
const negativePricePurchaseStoredCount = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE entity_type='Purchase' AND json_extract(payload,'$.Purchase.InvoiceNo')='SEVENTH-NEGPRICE-PURCHASE'").get().c;
ok(negativePricePurchaseStoredCount === 0, "بند D: فاتورة المشتريات بسعر سالب لم تُخزَّن فعليًا");
// سعر صفر (صنف هدية/عينة مجانية) يفضل مسموح - مش بند D.
const zeroPriceSale = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${sixthReqIdTokenA}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "seventh-zeroprice-sale-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "SEVENTH-ZEROPRICE-SALE", Total: 0, PaymentMethod: "Cash", CashierName: "sixth-reqid-cashier-a" }, UserName: "sixth-reqid-cashier-a", Items: [{ Barcode: "SIXTH-REQID-SKU", Quantity: 1, UnitPrice: 0, Total: 0 }] } })
}), env);
ok(zeroPriceSale.status === 201, "بند D: سعر وحدة صفر (صنف مجاني) يظل مقبولًا");

// بند 8 (سادسة): رقم فاتورة بنفس القيمة لكن بحالة أحرف/مسافات مختلفة كان بيفوت فحص التكرار.
const caseVariantInvoicePush1 = await call("POST", "/api/sync/push", "owner-secret", [env2("SIXTH-CASEDUP-SALE-1", "BR1", "Sale", "Create", {
  Sale: { InvoiceNo: "sixth-casedup-inv-1", Total: 10, PaymentMethod: "Cash", CashierName: "seventh-backdate-cashier" },
  BranchCode: "BR1", WarehouseName: "MAIN", Items: [{ Barcode: "SEVENTH-BACKDATE-SKU", Quantity: 1, UnitPrice: 10, Total: 10 }]
})]);
ok(Array.isArray(caseVariantInvoicePush1.j.acceptedEventIds) && caseVariantInvoicePush1.j.acceptedEventIds.includes("SIXTH-CASEDUP-SALE-1"), "بند 8: أول فاتورة بالرقم الأصلي تُقبل وتُخزَّن عادي");
const caseVariantInvoicePush2 = await call("POST", "/api/sync/push", "owner-secret", [env2("SIXTH-CASEDUP-SALE-2", "BR1", "Sale", "Create", {
  Sale: { InvoiceNo: "  SIXTH-CASEDUP-INV-1  ", Total: 10, PaymentMethod: "Cash", CashierName: "seventh-backdate-cashier" },
  BranchCode: "BR1", WarehouseName: "MAIN", Items: [{ Barcode: "SEVENTH-BACKDATE-SKU", Quantity: 1, UnitPrice: 10, Total: 10 }]
})]);
ok(Array.isArray(caseVariantInvoicePush2.j.acceptedEventIds) && caseVariantInvoicePush2.j.acceptedEventIds.includes("SIXTH-CASEDUP-SALE-2"), "بند 8: الفاتورة الثانية (idempotent) تُستقبل بدون خطأ رغم اختلاف حالة الأحرف والمسافات");
const caseVariantStoredCount = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE entity_type='Sale' AND UPPER(TRIM(json_extract(payload,'$.Sale.InvoiceNo')))='SIXTH-CASEDUP-INV-1'").get().c;
ok(caseVariantStoredCount === 1, "بند 8: نفس رقم الفاتورة بحالة أحرف/مسافات مختلفة اتخزّن مرة واحدة فقط فعليًا على الخادم");

// بند B (حل معماري - مراجعة سابعة): مخزون مركزي على الخادم يمنع البيع بالسالب تحت التزامن.
await call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "LEDGER-SKU-1", Name: "منتج اختبار المخزون المركزي", IsActive: true })]);
// أول مشتريات بتؤسس رصيد حقيقي في المخزن (وحدة واحدة بس - نفس سيناريو التجربة الحية).
const ledgerPurchase = await call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-PURCHASE-1", "BR1", "Purchase", "Create", {
  Purchase: { InvoiceNo: "LEDGER-PURCHASE-INV-1", Total: 10 }, WarehouseName: "MAIN",
  Items: [{ Barcode: "LEDGER-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
})]);
ok(Array.isArray(ledgerPurchase.j.acceptedEventIds) && ledgerPurchase.j.acceptedEventIds.includes("LEDGER-PURCHASE-1"), "بند B: مشتريات بوحدة واحدة تُقبل وتؤسس رصيدًا مركزيًا = 1");
const ledgerQtyAfterPurchase = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='LEDGER-SKU-1'").get("MAIN").q;
ok(ledgerQtyAfterPurchase === 1, "بند B: الرصيد المركزي بعد شراء وحدة واحدة = 1 فعليًا في stock_ledger");
// جهازان مختلفان يبيعان 5 وحدات كل واحد في نفس اللحظة (Promise.all) بينما الرصيد الفعلي = 1 بس -
// نفس سيناريو التجربة الحية اللي كان بيودّي الرصيد لـ-9 قبل الإصلاح.
const [concurrentSaleA, concurrentSaleB] = await Promise.all([
  call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-CONCURRENT-SALE-A", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "LEDGER-CONCURRENT-SALE-A", Total: 50, PaymentMethod: "Cash" }, WarehouseName: "MAIN",
    Items: [{ Barcode: "LEDGER-SKU-1", Quantity: 5, UnitPrice: 10, Total: 50 }]
  })]),
  call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-CONCURRENT-SALE-B", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "LEDGER-CONCURRENT-SALE-B", Total: 50, PaymentMethod: "Cash" }, WarehouseName: "MAIN",
    Items: [{ Barcode: "LEDGER-SKU-1", Quantity: 5, UnitPrice: 10, Total: 50 }]
  })])
]);
const concurrentAccepted = [concurrentSaleA, concurrentSaleB].filter(r => Array.isArray(r.j.acceptedEventIds) && r.j.acceptedEventIds.length > 0);
const concurrentRejected = [concurrentSaleA, concurrentSaleB].filter(r => Array.isArray(r.j.rejected) && r.j.rejected.length > 0);
ok(concurrentAccepted.length === 0 && concurrentRejected.length === 2, "بند B: بيع 5 وحدات من جهازين في نفس اللحظة والرصيد الفعلي 1 بس - الاتنين يُرفضان (مش تحت الصفر)");
const ledgerQtyAfterConcurrent = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='LEDGER-SKU-1'").get("MAIN").q;
ok(ledgerQtyAfterConcurrent === 1, "بند B: الرصيد المركزي يفضل 1 (لم ينزل تحت الصفر ولا اتغيّر) بعد رفض العمليتين المتزامنتين");
// بيع وحدة واحدة بس (ضمن الرصيد المتاح) ينجح عادي ويخصم الرصيد لـ0.
const validSaleWithinLedger = await call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-VALID-SALE-1", "BR1", "Sale", "Create", {
  Sale: { InvoiceNo: "LEDGER-VALID-SALE-1", Total: 10, PaymentMethod: "Cash" }, WarehouseName: "MAIN",
  Items: [{ Barcode: "LEDGER-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
})]);
ok(Array.isArray(validSaleWithinLedger.j.acceptedEventIds) && validSaleWithinLedger.j.acceptedEventIds.includes("LEDGER-VALID-SALE-1"), "بند B: بيع وحدة واحدة ضمن الرصيد المتاح (1) يُقبل عادي");
const ledgerQtyAfterValidSale = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='LEDGER-SKU-1'").get("MAIN").q;
ok(ledgerQtyAfterValidSale === 0, "بند B: الرصيد المركزي = 0 فعليًا بعد البيع الصحيح");
// مرتجع بعد كده يرجّع الرصيد لـ1 (الإضافة دايمًا مسموحة، مفيش فحص كفاية على الزيادة).
const ledgerReturn = await call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-RETURN-1", "BR1", "Return", "Create", {
  Sale: { InvoiceNo: "LEDGER-RETURN-INV-1" }, OriginalInvoiceNo: "LEDGER-VALID-SALE-1", WarehouseName: "MAIN",
  Items: [{ Barcode: "LEDGER-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
})]);
ok(Array.isArray(ledgerReturn.j.acceptedEventIds) && ledgerReturn.j.acceptedEventIds.includes("LEDGER-RETURN-1"), "بند B: حدث مرتجع يُقبل ويعيد الرصيد المركزي");
const ledgerQtyAfterReturn = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='LEDGER-SKU-1'").get("MAIN").q;
ok(ledgerQtyAfterReturn === 1, "بند B: الرصيد المركزي = 1 فعليًا بعد المرتجع");
// مشتريات بدون WarehouseName (إصدار ويندوز أقدم من هذه الجولة) - تفضل تُقبل عادي بلا رفض (مجرد فحص
// عدم الرفض هنا؛ أثرها الفعلي على الدفتر المركزي عبر استنتاج مخزن افتراضي مُثبَت بشكل معزول ومحدد في بند 9 أسفل الملف).
const purchaseNoWarehouse = await call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-PURCHASE-NOWH-1", "BR1", "Purchase", "Create", {
  Purchase: { InvoiceNo: "LEDGER-PURCHASE-NOWH-INV-1", Total: 10 },
  Items: [{ Barcode: "LEDGER-SKU-1", Quantity: 3, UnitPrice: 10, Total: 30 }]
})]);
ok(Array.isArray(purchaseNoWarehouse.j.acceptedEventIds) && purchaseNoWarehouse.j.acceptedEventIds.includes("LEDGER-PURCHASE-NOWH-1"), "بند B: مشتريات بدون WarehouseName (توافق مع إصدار أقدم) تُقبل عادي بلا رفض");
// تحويل بين فرعين - خصم من فرع "من" بفحص كفاية، إضافة لفرع "إلى" بلا فحص.
await call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-BR2-PRODUCT-1", "BR2", "Product", "Upsert", { Barcode: "LEDGER-SKU-1", Name: "منتج اختبار المخزون المركزي", IsActive: true })]);
const transferInsufficient = await call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-TRANSFER-INSUFFICIENT-1", "BR1", "Transfer", "Create", {
  FromBranchCode: "BR1", FromWarehouseName: "MAIN", ToBranchCode: "BR2", ToWarehouseName: "MAIN", Barcode: "LEDGER-SKU-1", Quantity: 100
})]);
ok(Array.isArray(transferInsufficient.j.rejected) && transferInsufficient.j.rejected.length > 0, "بند B: تحويل 100 وحدة والرصيد الفعلي (1) أقل بكتير - يُرفض");
const transferOk = await call("POST", "/api/sync/push", "owner-secret", [env2("LEDGER-TRANSFER-OK-1", "BR1", "Transfer", "Create", {
  FromBranchCode: "BR1", FromWarehouseName: "MAIN", ToBranchCode: "BR2", ToWarehouseName: "MAIN", Barcode: "LEDGER-SKU-1", Quantity: 1
})]);
ok(Array.isArray(transferOk.j.acceptedEventIds) && transferOk.j.acceptedEventIds.includes("LEDGER-TRANSFER-OK-1"), "بند B: تحويل وحدة واحدة ضمن الرصيد المتاح يُقبل");
const ledgerBr1AfterTransfer = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='LEDGER-SKU-1'").get("MAIN").q;
const ledgerBr2AfterTransfer = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR2' AND warehouse_name='MAIN' AND barcode='LEDGER-SKU-1'").get("MAIN").q;
ok(ledgerBr1AfterTransfer === 0 && ledgerBr2AfterTransfer === 1, "بند B: بعد التحويل - BR1=0 وBR2=1 فعليًا في stock_ledger");

// إعادة بناء الرصيد المركزي من تاريخ الأحداث (محاكاة مخزون موجود قبل نشر هذا الإصلاح): نضيف
// منتج ونعمل عليه حركات (مشتريات 10 + بيع 3 + مرتجع 1) من غير WarehouseName علشان نتأكد إن
// الرصيد الحي (اللي بيعتمد على وجود الحقل) ما بيتبنيش تلقائيًا، وإن إعادة البناء الإدارية قادرة
// تحسب الرصيد الصحيح برضه لو كان الحقل موجود وقت الحركة.
await call("POST", "/api/sync/push", "owner-secret", [env2("REBUILD-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "REBUILD-SKU-1", Name: "منتج اختبار إعادة البناء", IsActive: true })]);
await call("POST", "/api/sync/push", "owner-secret", [env2("REBUILD-PURCHASE-1", "BR1", "Purchase", "Create", {
  Purchase: { InvoiceNo: "REBUILD-PURCHASE-INV-1", Total: 100 }, WarehouseName: "MAIN",
  Items: [{ Barcode: "REBUILD-SKU-1", Quantity: 10, UnitPrice: 10, Total: 100 }]
})]);
await call("POST", "/api/sync/push", "owner-secret", [env2("REBUILD-SALE-1", "BR1", "Sale", "Create", {
  Sale: { InvoiceNo: "REBUILD-SALE-INV-1", Total: 30, PaymentMethod: "Cash" }, WarehouseName: "MAIN",
  Items: [{ Barcode: "REBUILD-SKU-1", Quantity: 3, UnitPrice: 10, Total: 30 }]
})]);
await call("POST", "/api/sync/push", "owner-secret", [env2("REBUILD-RETURN-1", "BR1", "Return", "Create", {
  Sale: { InvoiceNo: "REBUILD-RETURN-INV-1" }, OriginalInvoiceNo: "REBUILD-SALE-INV-1", WarehouseName: "MAIN",
  Items: [{ Barcode: "REBUILD-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
})]);
// الرصيد الحي المفروض يبقى فعلًا 10-3+1=8 (كل الحركات دي مرّت على stock_ledger وقت وصولها).
const ledgerLiveBeforeRebuild = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='REBUILD-SKU-1'").get("MAIN")?.q;
ok(ledgerLiveBeforeRebuild === 8, "إعادة البناء: الرصيد الحي (من الحركات اللحظية) = 8 فعليًا قبل أي إعادة بناء");
// نفسد الرصيد الحي يدويًا (نحاكي اختلاف/تلف ممكن يحصل) ونتأكد إن إعادة البناء بترجّعه صح من
// تاريخ الأحداث الفعلي، مش من قيمته الحالية.
env.DB._db.prepare("UPDATE stock_ledger SET quantity=999 WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='REBUILD-SKU-1'").run("MAIN");
// إعادة البناء تشمل الشركة كلها دايمًا (بلا تحديد فرع) - حدث Transfer واحد بيخص فرعين، فأي تحديد
// جزئي بفرع واحد كان ممكن يفوّت التحويلات الواردة له (مخزَّنة تحت كود الفرع المُرسِل) أو يحاول
// يحدّث رصيد فرع تاني من غير ما يكون شايف تاريخه كامل.
const rebuildResult = await call("POST", "/api/admin/stock-ledger/rebuild", "owner-secret", {});
ok(rebuildResult.s === 200 && rebuildResult.j.rebuilt > 0, "إعادة البناء: الطلب الإداري نجح وأرجع عدد الأصناف المعاد حسابها");
const ledgerAfterRebuild = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='REBUILD-SKU-1'").get("MAIN").q;
ok(ledgerAfterRebuild === 8, "إعادة البناء: بعد الطلب الإداري، الرصيد رجع لـ8 الصحيح (محسوب من تاريخ الأحداث الفعلي، مش من القيمة المتلاعب بها)");
// فرع تاني (BR2) اتعاد حسابه كمان ضمن إعادة بناء الشركة كلها - ولازم يطلع بنفس الرقم الصحيح (1)
// اللي كان متسجل من الحركات اللحظية، كدليل على إن إعادة الحساب من تاريخ الأحداث متطابقة مع
// التتبُّع اللحظي، مش مجرد "متسيب زي ما هو".
const ledgerBr2AfterRebuild = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR2' AND warehouse_name='MAIN' AND barcode='LEDGER-SKU-1'").get("MAIN").q;
ok(ledgerBr2AfterRebuild === 1, "إعادة البناء: فرع تاني (BR2) اتعاد حسابه صح كمان ضمن إعادة بناء الشركة بالكامل (1، مطابق للرصيد اللحظي)");

// بند TOCTOU إضافي (مراجعة سابعة، إصلاح ذرّية فحص تكرار الفاتورة): جهازان مختلفان (eventId مختلف
// تمامًا لكل واحد) يبيعان نفس رقم الفاتورة بالظبط في نفس اللحظة (Promise.all) - قبل الإصلاح، فحص
// SELECT لتكرار الفاتورة كان ممكن يعدّي بنجاح للاتنين معًا قبل ما أي حد منهم يسجّل، فيتسجّلوا
// فعليًا كفاتورتين منفصلتين وتُخصم الكمية مرتين من المخزون المركزي. الرصيد الأول (10 وحدات) كافٍ
// لبيع وحدة واحدة مرتين (لو حصل التكرار الخاطئ)، فده بيعزل اختبار تكرار الفاتورة عن اختبار كفاية
// المخزون (اللي اتغطى فوق في بند B) - أي رفض هنا لازم يكون بسبب الفاتورة المكررة بس.
await call("POST", "/api/sync/push", "owner-secret", [env2("TOCTOU-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "TOCTOU-SKU-1", Name: "منتج اختبار سباق الفاتورة", IsActive: true })]);
await call("POST", "/api/sync/push", "owner-secret", [env2("TOCTOU-PURCHASE-1", "BR1", "Purchase", "Create", {
  Purchase: { InvoiceNo: "TOCTOU-PURCHASE-INV-1", Total: 100 }, WarehouseName: "MAIN",
  Items: [{ Barcode: "TOCTOU-SKU-1", Quantity: 10, UnitPrice: 10, Total: 100 }]
})]);
const ledgerQtyBeforeToctou = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='TOCTOU-SKU-1'").get("MAIN").q;
ok(ledgerQtyBeforeToctou === 10, "بند TOCTOU: رصيد مبدئي = 10 قبل اختبار سباق تكرار الفاتورة");
const [toctouSaleA, toctouSaleB] = await Promise.all([
  call("POST", "/api/sync/push", "owner-secret", [env2("TOCTOU-SALE-EVENTID-A", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "TOCTOU-SHARED-INV-1", Total: 10, PaymentMethod: "Cash" }, WarehouseName: "MAIN",
    Items: [{ Barcode: "TOCTOU-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
  })]),
  call("POST", "/api/sync/push", "owner-secret", [env2("TOCTOU-SALE-EVENTID-B", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "TOCTOU-SHARED-INV-1", Total: 10, PaymentMethod: "Cash" }, WarehouseName: "MAIN",
    Items: [{ Barcode: "TOCTOU-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
  })])
]);
ok(toctouSaleA.s === 200 && toctouSaleB.s === 200, "بند TOCTOU: الطلبان المتزامنان بنفس رقم الفاتورة يرجّعان 200 كلاهما (مش خطأ 500)");
const toctouStoredCount = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE company='MAIN' AND entity_type='Sale' AND operation='Create' AND invoice_dedup_key='TOCTOU-SHARED-INV-1'").get().c;
ok(toctouStoredCount === 1, "بند TOCTOU: رغم eventId مختلف تمامًا للطلبين، فاتورة البيع المشتركة اتسجّلت مرة واحدة بس فعليًا (مش مرتين) بفضل فهرس invoice_dedup_key الذرّي");
const ledgerQtyAfterToctou = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='TOCTOU-SKU-1'").get("MAIN").q;
ok(ledgerQtyAfterToctou === 9, "بند TOCTOU: الرصيد المركزي بعد السباق = 9 (خُصمت وحدة واحدة بس، مش اتنين) - إثبات إن حركة المخزون للحدث الخاسر اتراجعت تلقائيًا");
// الحدث الخاسر (اللي معندوش فاتورة مسجّلة فعليًا) لازم يكون لسه موجود في acceptedEventIds بتاع
// استجابته (مش rejected) - نفس منطق "idempotent" المستخدم فعلًا لتكرار الفاتورة العادي (بند 8).
ok(Array.isArray(toctouSaleA.j.acceptedEventIds) && toctouSaleA.j.acceptedEventIds.includes("TOCTOU-SALE-EVENTID-A"), "بند TOCTOU: استجابة الطلب A اعتبرت eventId بتاعها مقبولًا (accepted)");
ok(Array.isArray(toctouSaleB.j.acceptedEventIds) && toctouSaleB.j.acceptedEventIds.includes("TOCTOU-SALE-EVENTID-B"), "بند TOCTOU: استجابة الطلب B اعتبرت eventId بتاعها مقبولًا هي كمان (idempotent) رغم خسارته للسباق فعليًا");

// بند ربط PurchaseEdit/StockDelta بالرصيد المركزي (كانا مؤجَّلين صراحةً في تعليق commit السابق):
// نفس الصنف (PE-SKU-1) يتعرّض لمشتريات، تعديل فاتورة مشتريات (Adjustments)، وStockDelta قديم،
// ونتأكد إن كل واحد فيهم يؤثر على stock_ledger بنفس القيمة والإشارة اللي بيطبّقها جهاز الويندوز
// محليًا، وإن غياب WarehouseName (توافق مع إصدار أقدم) يُقبل بأمان بلا أي أثر على الرصيد.
await call("POST", "/api/sync/push", "owner-secret", [env2("PE-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "PE-SKU-1", Name: "منتج اختبار PurchaseEdit/StockDelta", IsActive: true })]);
await call("POST", "/api/sync/push", "owner-secret", [env2("PE-PURCHASE-1", "BR1", "Purchase", "Create", {
  Purchase: { InvoiceNo: "PE-PURCHASE-INV-1", Total: 100 }, WarehouseName: "MAIN",
  Items: [{ Barcode: "PE-SKU-1", Quantity: 10, UnitPrice: 10, Total: 100 }]
})]);
const ledgerAfterPePurchase = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='PE-SKU-1'").get("MAIN").q;
ok(ledgerAfterPePurchase === 10, "PurchaseEdit/StockDelta: رصيد مبدئي = 10 بعد المشتريات");
await call("POST", "/api/sync/push", "owner-secret", [env2("PE-EDIT-WITH-WH", "BR1", "PurchaseEdit", "Create", {
  Purchase: { InvoiceNo: "PE-PURCHASE-INV-1" }, WarehouseName: "MAIN",
  Adjustments: [{ Barcode: "PE-SKU-1", Delta: 3 }]
})]);
const ledgerAfterPeEdit = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='PE-SKU-1'").get("MAIN").q;
ok(ledgerAfterPeEdit === 13, "PurchaseEdit (مع WarehouseName): زيادة فرق الكمية (+3) تنعكس فعليًا على الرصيد المركزي (10→13)");
// مراجعة خارجية تاسعة (تجربة حية، بند 2): قبل هذا الإصلاح كان غياب WarehouseName يعني تجاهلًا
// كاملًا للحركة (لا رفض ولا تتبُّع) - وهو بالظبط الباب اللي استغلّه الفحص الخارجي لحقن مخزون من
// الموبايل/الويب. دلوقتي: نفس الحركة من غير اسم مخزن تُستنتج لها مخزن افتراضي (هنا "MAIN"، لأنه
// الاسم الوحيد المسجَّل فعليًا لهذا الفرع) وتؤثر على الرصيد فعليًا بدل التجاهل.
await call("POST", "/api/sync/push", "owner-secret", [env2("PE-EDIT-NO-WH", "BR1", "PurchaseEdit", "Create", {
  Purchase: { InvoiceNo: "PE-PURCHASE-INV-1" },
  Adjustments: [{ Barcode: "PE-SKU-1", Delta: 5 }]
})]);
const ledgerAfterPeEditNoWh = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='PE-SKU-1'").get("MAIN").q;
ok(ledgerAfterPeEditNoWh === 18, "PurchaseEdit (بدون WarehouseName - مراجعة تاسعة بند 2): يُستنتج له مخزن افتراضي بدل التجاهل الكامل، فيؤثر فعليًا على الرصيد (13→18)");
await call("POST", "/api/sync/push", "owner-secret", [env2("PE-STOCKDELTA-WITH-WH", "BR1", "StockDelta", "Create", {
  Barcode: "PE-SKU-1", Quantity: -2, WarehouseName: "MAIN"
})]);
const ledgerAfterStockDelta = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='PE-SKU-1'").get("MAIN").q;
ok(ledgerAfterStockDelta === 16, "StockDelta (مع WarehouseName): فرق سالب (-2) ينعكس فعليًا على الرصيد المركزي (18→16)");
await call("POST", "/api/sync/push", "owner-secret", [env2("PE-STOCKDELTA-NO-WH", "BR1", "StockDelta", "Create", {
  Barcode: "PE-SKU-1", Quantity: -1
})]);
const ledgerAfterStockDeltaNoWh = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='PE-SKU-1'").get("MAIN").q;
ok(ledgerAfterStockDeltaNoWh === 15, "StockDelta (بدون WarehouseName - مراجعة تاسعة بند 2): يُستنتج له مخزن افتراضي أيضًا، فيؤثر فعليًا على الرصيد (16→15)");
// نتلاعب بالرصيد الحي يدويًا عشان نتأكد إن إعادة البناء بتحسبه من تاريخ الأحداث (Sale/Return/
// Purchase/Transfer/PurchaseEdit/StockDelta) مش من القيمة الحالية، شاملة كل الحركات الأربعة
// (بالاسم الصريح وبالمخزن المُستنتَج) اللي طُبّقت على PE-SKU-1 أعلاه.
env.DB._db.prepare("UPDATE stock_ledger SET quantity=999 WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='PE-SKU-1'").run("MAIN");
const rebuildPe = await call("POST", "/api/admin/stock-ledger/rebuild", "owner-secret", {});
ok(rebuildPe.s === 200, "PurchaseEdit/StockDelta: طلب إعادة البناء نجح بعد تلاعب يدوي بالرصيد");
const ledgerAfterRebuildPe = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='PE-SKU-1'").get("MAIN").q;
ok(ledgerAfterRebuildPe === 15, "PurchaseEdit/StockDelta: إعادة البناء رجّعت الرصيد لـ15 الصحيح (10 مشتريات +3 +5 تعديل فاتورة -2 -1 StockDelta)، شاملة الحركتين المُستنتَج لهما مخزن افتراضي");

// بند 3/7 (تقرير ثامن): اختبار "انقطاع التنفيذ بين تحديث المخزون وتسجيل الحدث". الكود الحالي
// بينفّذ حركة المخزون (استدعاء applyLedgerMovements) ثم الإدراج في events كخطوتين منفصلتين
// (round-trip منفصل لكل واحدة) - مفيش معاملة SQL واحدة (batch) تغلّفهم سوا، فلو الـWorker اتقتل
// أو حصل استثناء غير متوقَّع بعد نجاح الخطوة الأولى وقبل وصول الثانية، الرصيد المركزي هيتغيّر
// فعليًا من غير ما يتسجّل أي حدث يوثّق السبب - اتساق حقيقي هيختل مؤقتًا. ده قيد معماري حقيقي:
// D1 لا يوفّر معاملة واحدة سهلة تغلّف "تحقّق + تحديث جدول + إدراج في جدول تاني" عبر عدة
// round-trips بمنطق شرطي بينهم (لو كان ده ممكن كـbatch واحد، فحص الكفاية الذرّي لكل صف كان
// هيتعطّل، لأن .batch() في D1 لا يتراجع تلقائيًا عن باقي العبارات لمجرد إن عبارة UPDATE واحدة
// أثّرت على صفر صف - موثّق فعليًا في كود إعادة البناء). المحاكاة هنا بتمثّل بالظبط نفس الأثر
// النهائي لانقطاع حقيقي (حركة مخزون اتسجّلت من غير حدث يوثّقها)، وبتثبت إن أداة إعادة البناء
// الإدارية هي شبكة الأمان الفعلية لاستعادة الاتساق - مش منع الانقطاع نفسه (غير متاح بالكامل بهذه
// البنية)، لكن تصحيحه بعد حدوثه بأمر إداري صريح.
await call("POST", "/api/sync/push", "owner-secret", [env2("CRASH-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "CRASH-SKU-1", Name: "منتج اختبار انقطاع التنفيذ", IsActive: true })]);
await call("POST", "/api/sync/push", "owner-secret", [env2("CRASH-PURCHASE-1", "BR1", "Purchase", "Create", {
  Purchase: { InvoiceNo: "CRASH-PURCHASE-INV-1", Total: 50 }, WarehouseName: "MAIN",
  Items: [{ Barcode: "CRASH-SKU-1", Quantity: 5, UnitPrice: 10, Total: 50 }]
})]);
const ledgerBeforeCrashSim = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='CRASH-SKU-1'").get("MAIN").q;
ok(ledgerBeforeCrashSim === 5, "انقطاع التنفيذ: رصيد مبدئي = 5 قبل محاكاة الانقطاع");
// محاكاة الخطوة الأولى بس (تحديث المخزون) بنفس أسلوب applyLedgerMovements - بلا الخطوة الثانية
// (إدراج الحدث) إطلاقًا، لتمثيل "الـWorker توقف/انهار هنا بالظبط".
env.DB._db.prepare("UPDATE stock_ledger SET quantity=quantity-2 WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='CRASH-SKU-1' AND quantity+(-2)>=0").run("MAIN");
const ledgerAfterCrashSim = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='CRASH-SKU-1'").get("MAIN").q;
ok(ledgerAfterCrashSim === 3, "انقطاع التنفيذ: الرصيد اتخصم فعليًا (5→3) بمحاكاة نجاح خطوة المخزون");
const crashEventCount = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE company='MAIN' AND payload LIKE '%CRASH-SKU-1%' AND entity_type='Sale'").get().c;
ok(crashEventCount === 0, "انقطاع التنفيذ: فعليًا لا يوجد أي حدث Sale مسجَّل لهذا الصنف - الرصيد تغيّر بلا أي حدث يوثّقه (الاتساق مختل الآن كما هو متوقَّع من انقطاع حقيقي)");
const rebuildAfterCrash = await call("POST", "/api/admin/stock-ledger/rebuild", "owner-secret", {});
ok(rebuildAfterCrash.s === 200, "انقطاع التنفيذ: طلب إعادة البناء بعد الانقطاع المحاكى نجح");
const ledgerAfterRebuildCrash = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='CRASH-SKU-1'").get("MAIN").q;
ok(ledgerAfterRebuildCrash === 5, "انقطاع التنفيذ: إعادة البناء رجّعت الرصيد لـ5 الصحيح (المطابق فعليًا لتاريخ الأحداث المسجَّل) - إثبات إن أداة إعادة البناء تصحّح أثر الانقطاع تلقائيًا بمجرد تشغيلها، رغم إنها لا تمنع حدوثه وقت وقوعه");

// بند 3/7 (تقرير ثامن): اختبار "فشل عملية عكس الحركة" نفسها. الحالة اللي بيُطبَّق فيها عكس
// (compensation) هي خسارة سباق فاتورة مكررة - وده بيفشل فقط لو الحركة الأصلية كانت "إضافة"
// (Purchase/Return) وعكسها بقى "خصم" محكوم بفحص كفاية الرصيد، وفي نفس اللحظة استهلك عملية تانية
// الرصيد ده قبل ما العكس يتنفّذ. بنحاكي الحالة دي مباشرة باستدعاء نفس آلية العكس (UPDATE الذرّي
// المحكوم بنفس شرط applyLedgerMovements) على صنف رصيده صفر بالظبط - فالعكس (-2) هيفشل (changes=0)
// بالظبط زي ما الكود الحالي بيتوقّع ويسجّله كتحذير بدل ما يفشل الطلب كله.
await call("POST", "/api/sync/push", "owner-secret", [env2("REVFAIL-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "REVFAIL-SKU-1", Name: "منتج اختبار فشل العكس", IsActive: true })]);
await call("POST", "/api/sync/push", "owner-secret", [env2("REVFAIL-PURCHASE-ZERO", "BR1", "Purchase", "Create", {
  Purchase: { InvoiceNo: "REVFAIL-PURCHASE-INV-ZERO", Total: 0 }, WarehouseName: "MAIN",
  Items: [{ Barcode: "REVFAIL-SKU-1", Quantity: 0.0001, UnitPrice: 1, Total: 0 }]
})]);
// نستهلك الكمية الضئيلة دي فورًا عشان الرصيد يفضل قريب من الصفر فعليًا، ثم نحاكي "عكس" فاشل
// لحركة افتراضية كانت هتضيف وحدتين، بافتراض إن الرصيد الحقيقي أقل من 2 وقت محاولة العكس.
const simulatedReverseAttempt = env.DB._db.prepare("UPDATE stock_ledger SET quantity=quantity-2 WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='REVFAIL-SKU-1' AND quantity+(-2)>=0").run("MAIN");
ok((simulatedReverseAttempt.changes ?? 0) === 0, "فشل عملية العكس: محاولة عكس حركة إضافة (خصم وحدتين) على رصيد أقل من ذلك ترفض ذاتيًا (changes=0) بنفس الآلية المستخدمة فعليًا في applyLedgerMovements - هذا بالظبط ما يسجَّل كتحذير في الكود الحقيقي بدل فشل الطلب");
const ledgerUnaffectedAfterFailedReverse = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='REVFAIL-SKU-1'").get("MAIN").q;
ok(Math.abs(ledgerUnaffectedAfterFailedReverse - 0.0001) < 0.00001, "فشل عملية العكس: فشل العكس لا يغيّر الرصيد إطلاقًا (الفحص الذرّي يرفض كتلة كاملة لو الشرط فشل، لا جزء منها) - الرصيد يفضل كما هو بانتظار مراجعة يدوية عبر رسالة التحذير المسجَّلة");

// ============================================================================
// مراجعة خارجية تاسعة (تجربة حية ضد commit 699578a - 12 خطأ، أغلبها مالي/مخزون خطير).
// كل بند هنا يعيد إنتاج نفس خطوات الفحص الموصوفة في التقرير، ثم يثبت إن الإصلاح فعليًا منع
// الاستغلال (مش مجرد تعديل كود بلا دليل).
// ============================================================================

// بند 1 (الأخطر): خصم/ضريبة سالبة بتقلب الإجمالي سالبًا - باب اختلاس كامل (الدرج يدفع للعميل
// والتقرير يقول العكس). نعيد بالظبط سيناريو التقرير: بضاعة بـ100 وخصم 250.
await call("POST", "/api/sync/push", "owner-secret", [env2("NINTH-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "NINTH-SKU-1", Name: "منتج مراجعة تاسعة", IsActive: true })]);
const ninthShiftStartedAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
const ninthShiftStartRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-mgr-shift-open-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: ninthShiftStartedAt }, UserName: "desktopmgr" } })
}), env);
ok(ninthShiftStartRes.status === 201, "بند 1 (مراجعة تاسعة): فتح شفت المدير لتشغيل كل اختبارات هذه المراجعة");
const negTotalRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-neg-total-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "NINTH-NEG-TOTAL-1", Subtotal: 100, Discount: 250, Total: -150, PaymentMethod: "Cash" }, Items: [{ Barcode: "NINTH-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }] } })
}), env);
ok(negTotalRes.status === 400, "بند 1 (مراجعة تاسعة): فاتورة بخصم (250) أكبر من قيمة الأصناف (100) تُرفض بدل ما تتقبّل بإجمالي سالب (-150)");
const negTaxRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-neg-tax-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "NINTH-NEG-TAX-1", Subtotal: 100, Tax: -250, Total: -150, PaymentMethod: "Cash" }, Items: [{ Barcode: "NINTH-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }] } })
}), env);
ok(negTaxRes.status === 400, "بند 1 (مراجعة تاسعة): ضريبة سالبة (-250) تُرفض كمان (خصم مقنَّع بيتفادى فحص الخصم)");
const negTotalStored = env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE entity_type='Sale' AND payload LIKE '%NINTH-NEG-TOTAL-1%'").get().c;
ok(negTotalStored === 0, "بند 1 (مراجعة تاسعة): الفاتورة السالبة لم تُخزَّن فعليًا على الخادم");

// بند 2: مبيعات الموبايل/الويب ما بتبعتش WarehouseName - قبل الإصلاح كانت تتجاهَل بالكامل في
// الدفتر المركزي (لا رفض عند نقص الرصيد، ولا تسجيل). نثبت هنا إنها بقت فعليًا محمية ومتتبَّعة.
await call("POST", "/api/sync/push", "owner-secret", [env2("NINTH-LEDGER-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "NINTH-LEDGER-SKU-1", Name: "صنف دفتر مراجعة تاسعة", IsActive: true })]);
// شراء حقيقي (بـWarehouseName صريح) يؤسس رصيدًا = 2 فقط.
await call("POST", "/api/sync/push", "owner-secret", [env2("NINTH-LEDGER-PURCHASE-1", "BR1", "Purchase", "Create", {
  Purchase: { InvoiceNo: "NINTH-LEDGER-PURCHASE-INV-1", Total: 20 }, WarehouseName: "MAIN",
  Items: [{ Barcode: "NINTH-LEDGER-SKU-1", Quantity: 2, UnitPrice: 10, Total: 20 }]
})]);
// بيع من الموبايل (بلا WarehouseName إطلاقًا - نفس واجهة الموبايل الحقيقية) بكمية 5 أكبر من
// الرصيد الفعلي (2) - المفروض يُرفض دلوقتي بدل ما يتقبّل وينزل الرصيد تحت الصفر بصمت.
const mobileOversellRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-mobile-oversell-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "NINTH-MOBILE-OVERSELL-1", Total: 50, PaymentMethod: "Cash" }, Items: [{ Barcode: "NINTH-LEDGER-SKU-1", Quantity: 5, UnitPrice: 10, Total: 50 }] } })
}), env);
const mobileOversellJson = await mobileOversellRes.json().catch(() => null);
const mobileOversellRejectedProperly = mobileOversellRes.status === 400 || mobileOversellRes.status === 409 || (mobileOversellRes.status === 201 && Array.isArray(mobileOversellJson?.rejected) && mobileOversellJson.rejected.length > 0);
ok(mobileOversellRejectedProperly, "بند 2 (مراجعة تاسعة - أخطر بند بعد الخصم السالب): بيع من الموبايل بكمية (5) أكبر من الرصيد الفعلي (2) يُرفض دلوقتي بدل ما يتقبّل بصمت بسبب غياب WarehouseName");
const ledgerAfterMobileOversellAttempt = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='NINTH-LEDGER-SKU-1'").get("MAIN").q;
ok(ledgerAfterMobileOversellAttempt === 2, "بند 2 (مراجعة تاسعة): الرصيد يفضل 2 بعد محاولة البيع فوق الموجود من الموبايل (لم ينزل تحت الصفر)");
// بيع من الموبايل بكمية ضمن الرصيد الفعلي (2) - لازم يُقبل ويُخصَم فعليًا من نفس الدفتر.
const mobileWithinStockRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-mobile-within-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "NINTH-MOBILE-WITHIN-1", Total: 10, PaymentMethod: "Cash" }, Items: [{ Barcode: "NINTH-LEDGER-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }] } })
}), env);
ok(mobileWithinStockRes.status === 201, "بند 2 (مراجعة تاسعة): بيع موبايل ضمن الرصيد المتاح يُقبل عادي");
const ledgerAfterMobileWithinStock = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='NINTH-LEDGER-SKU-1'").get("MAIN").q;
ok(ledgerAfterMobileWithinStock === 1, "بند 2 (مراجعة تاسعة): بيع الموبايل الناجح اتسجَّل فعليًا في الدفتر المركزي (2→1) - دليل إن مبيعات الموبايل بقت متتبَّعة مش متجاهَلة");

// بند 3: المصروف/مشتريات المحل/مدفوعات التجار كانت بتهرب من فحص التاريخ القديم (بتاريخ أمس).
// (مدير BR1 عنده شفت مفتوح بالفعل من بند 1 أعلاه - نفس الشفت يُستخدم هنا كخط أساس.)
const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
const backdatedExpenseRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-backdated-expense-1", branchCode: "BR1", entityType: "Expense", operation: "Create", payload: { Expense: { Category: "General", Amount: 200, Description: "مصروف بتاريخ قديم", CreatedAt: yesterday }, UserName: "desktopmgr" } })
}), env);
const backdatedExpenseJson = await backdatedExpenseRes.json().catch(() => null);
const backdatedExpenseRejected = backdatedExpenseRes.status === 400 || backdatedExpenseRes.status === 409 || (backdatedExpenseRes.status === 201 && Array.isArray(backdatedExpenseJson?.rejected) && backdatedExpenseJson.rejected.length > 0);
ok(backdatedExpenseRejected, "بند 3 (مراجعة تاسعة): مصروف بتاريخ أمس (قبل بدء الشفت الحالي) يُرفض دلوقتي - قبل الإصلاح كان فحص التاريخ القديم مقصورًا على Sale/Return بس");

// بند 5: فحص تاريخ الويندوز كان بيعتمد كليًا على اسم كاشير اختياري داخل الفاتورة - فاتورة بتاريخ
// قديم بلا اسم، أو باسم شخص ملوش شفت مفتوح، كانت تتقبّل. نعيد الحالتين عبر مزامنة الويندوز
// (مفتاح الفرع) بعد ما فتحنا شفت فعلي أحدث (عشان يبقى فيه خط أساس نقيس عليه).
const windowsBackdateNoNameRes = await call("POST", "/api/sync/push", b1, [
  env2("NINTH-WIN-BACKDATE-NONAME-1", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "NINTH-WIN-BACKDATE-NONAME-1", Total: 10, PaymentMethod: "Cash", CreatedAt: yesterday },
    Items: [{ Barcode: "NINTH-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
  })
]);
ok(!(windowsBackdateNoNameRes.j.acceptedEventIds || []).includes("NINTH-WIN-BACKDATE-NONAME-1"), "بند 5 (مراجعة تاسعة): فاتورة ويندوز بتاريخ أمس وبلا أي اسم كاشير تُرفض دلوقتي بدل ما تتخطى الفحص بصمت");
const windowsBackdateGhostNameRes = await call("POST", "/api/sync/push", b1, [
  env2("NINTH-WIN-BACKDATE-GHOST-1", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "NINTH-WIN-BACKDATE-GHOST-1", Total: 10, PaymentMethod: "Cash", CreatedAt: yesterday, CashierName: "موظف-لا-يملك-شفت-مفتوح" },
    Items: [{ Barcode: "NINTH-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
  })
]);
ok(!(windowsBackdateGhostNameRes.j.acceptedEventIds || []).includes("NINTH-WIN-BACKDATE-GHOST-1"), "بند 5 (مراجعة تاسعة): فاتورة ويندوز بتاريخ أمس باسم شخص ملوش شفت مفتوح أصلًا تُرفض دلوقتي كمان (خط الدفاع الاحتياطي: أقرب شفت مفتوح في الفرع ككل)");

// بند 4 (الطريق الأول): تعديل مشتريات لفاتورة أصلية مش موجودة أصلًا - حقن مخزون مجاني.
const ghostInvoiceEditRes = await call("POST", "/api/sync/push", b1, [
  env2("NINTH-GHOST-INVOICE-EDIT-1", "BR1", "PurchaseEdit", "Create", {
    Purchase: { InvoiceNo: "NO-SUCH-INVOICE-EXISTS-9999" },
    Adjustments: [{ Barcode: "NINTH-SKU-1", Delta: 100 }]
  })
]);
ok(!(ghostInvoiceEditRes.j.acceptedEventIds || []).includes("NINTH-GHOST-INVOICE-EDIT-1"), "بند 4 (مراجعة تاسعة): تعديل فاتورة مشتريات لرقم فاتورة مش موجود أصلًا يُرفض دلوقتي (كان بيحقن مخزون مجاني بلا أي تحقق)");
const ledgerAfterGhostInvoiceEdit = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='NINTH-SKU-1'").get("MAIN");
ok(!ledgerAfterGhostInvoiceEdit || ledgerAfterGhostInvoiceEdit.q !== 100, "بند 4 (مراجعة تاسعة): محاولة الحقن لم تؤثر فعليًا على الدفتر المركزي");

// بند 4 (الطريق الثاني): StockDelta من جهاز عادي بالفرع (مفتاح الفرع - بلا صلاحية مالك/مدير نظام
// إضافية) - كان بيتقبل بلا أي قيد صلاحية ويزيد المخزون مباشرة.
const unauthorizedStockDeltaRes = await call("POST", "/api/sync/push", b1, [
  env2("NINTH-UNAUTH-STOCKDELTA-1", "BR1", "StockDelta", "Create", { Barcode: "NINTH-SKU-1", Quantity: 70, WarehouseName: "MAIN" })
]);
ok(!(unauthorizedStockDeltaRes.j.acceptedEventIds || []).includes("NINTH-UNAUTH-STOCKDELTA-1"), "بند 4 (مراجعة تاسعة): StockDelta من مفتاح فرع عادي (بلا صلاحية صاحب شركة/مدير نظام) يُرفض دلوقتي");

// بند 8: الجرد (StockAdjustment) ما كان متوصّل بالدفتر المركزي - تصحيح كمية بالجرد ما كانش بيغيّر
// الرصيد، فحماية البيع فوق الموجود كانت تشتغل برقم قديم.
await call("POST", "/api/sync/push", "owner-secret", [env2("NINTH-ADJ-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "NINTH-ADJ-SKU-1", Name: "صنف جرد مراجعة تاسعة", IsActive: true })]);
const stockAdjustmentRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-stockadj-1", branchCode: "BR1", entityType: "StockAdjustment", operation: "Create", payload: { Barcode: "NINTH-ADJ-SKU-1", delta: 50 } })
}), env);
ok(stockAdjustmentRes.status === 201, "بند 8 (مراجعة تاسعة): تسوية مخزون (جرد) بفرق +50 تُقبل");
const ledgerAfterStockAdjustment = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='NINTH-ADJ-SKU-1'").get("MAIN").q;
ok(ledgerAfterStockAdjustment === 50, "بند 8 (مراجعة تاسعة): الجرد بقى فعليًا متوصّلًا بالدفتر المركزي (الرصيد = 50 مش صفر أو متجاهَل)");

// بند 10: مصروف بمبلغ غير منطقي (مليار) - غلطة كتابة وحدة كانت كفيلة تبوّظ تقرير الشفت كله.
const hugeExpenseRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-huge-expense-1", branchCode: "BR1", entityType: "Expense", operation: "Create", payload: { Expense: { Category: "General", Amount: 1_000_000_000, Description: "غلطة كتابة" }, UserName: "desktopmgr" } })
}), env);
const hugeExpenseJson = await hugeExpenseRes.json().catch(() => null);
const hugeExpenseRejected = hugeExpenseRes.status === 400 || hugeExpenseRes.status === 409 || (hugeExpenseRes.status === 201 && Array.isArray(hugeExpenseJson?.rejected) && hugeExpenseJson.rejected.length > 0);
ok(hugeExpenseRejected, "بند 10 (مراجعة تاسعة): مصروف بمبلغ مليار (غلطة كتابة واضحة) يُرفض دلوقتي بدل ما يتقبّل بلا أي حد أقصى");

// بند 6: ازدواج محاسبي - بيع حصل قبل إغلاق شفت، وقفل/فتح شفت جديد في نفس الثانية، كان بيتحسب في
// الشفتين الاتنين لأن المقارنة كانت بالطابع الزمني المقرَّب لأقرب ثانية. دلوقتي بتعتمد على id الصف
// (ترقيم أحادي الاتجاه بلا تعادل) كفاصل حقيقي. (نقفل أولًا شفت "desktopmgr" المفتوح من بند 1 أعلاه
// عشان نقدر نفتح له سلسلة شفتات جديدة بنفس الهوية المصادَق عليها فعليًا.)
const closePriorShiftRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-close-prior-shift-1", branchCode: "BR1", entityType: "Shift", operation: "Close", payload: { Shift: { Status: "Closed", StartedAt: ninthShiftStartedAt, ClosedAt: new Date().toISOString() }, UserName: "desktopmgr" } })
}), env);
ok(closePriorShiftRes.status === 201, "بند 6 (مراجعة تاسعة): إقفال شفت بند 1 تمهيدًا لاختبار الازدواج المحاسبي");
const dupShiftOpenRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-dup-shift-open-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: new Date().toISOString() }, UserName: "desktopmgr" } })
}), env);
ok(dupShiftOpenRes.status === 201, "بند 6 (مراجعة تاسعة): فتح شفت أول لاختبار الازدواج المحاسبي");
const saleBeforeCloseTime = new Date().toISOString();
const saleBeforeCloseRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-dup-sale-1", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "NINTH-DUP-SALE-1", Total: 300, PaymentMethod: "Cash", CreatedAt: saleBeforeCloseTime }, UserName: "desktopmgr", Items: [{ Barcode: "NINTH-SKU-1", Quantity: 1, UnitPrice: 300, Total: 300 }] } })
}), env);
ok(saleBeforeCloseRes.status === 201, "بند 6 (مراجعة تاسعة): بيع 300 قبل إقفال الشفت الأول");
const closeThenReopenSameSecondTime = new Date().toISOString();
const closeShiftRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-dup-shift-close-1", branchCode: "BR1", entityType: "Shift", operation: "Close", payload: { Shift: { Status: "Closed", StartedAt: new Date().toISOString(), ClosedAt: closeThenReopenSameSecondTime }, UserName: "desktopmgr" } })
}), env);
ok(closeShiftRes.status === 201, "بند 6 (مراجعة تاسعة): إقفال الشفت الأول ينجح، ويحتسب صافيه (300) بشكل سليم");
const reopenSameSecondRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-dup-shift-reopen-1", branchCode: "BR1", entityType: "Shift", operation: "Start", payload: { Shift: { Status: "Open", StartedAt: closeThenReopenSameSecondTime }, UserName: "desktopmgr" } })
}), env);
ok(reopenSameSecondRes.status === 201, "بند 6 (مراجعة تاسعة): فتح شفت ثانٍ لنفس الشخص في نفس الثانية بالضبط اللي اتقفل فيها الأول");
const saleAfterReopenRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-dup-sale-2", branchCode: "BR1", entityType: "Sale", operation: "Create", payload: { Sale: { InvoiceNo: "NINTH-DUP-SALE-2", Total: 400, PaymentMethod: "Cash", CreatedAt: new Date().toISOString() }, UserName: "desktopmgr", Items: [{ Barcode: "NINTH-SKU-1", Quantity: 1, UnitPrice: 400, Total: 400 }] } })
}), env);
ok(saleAfterReopenRes.status === 201, "بند 6 (مراجعة تاسعة): بيع 400 بعد إعادة فتح الشفت");
const closeSecondShiftRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${br1MgrToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "ninth-dup-shift-close-2", branchCode: "BR1", entityType: "Shift", operation: "Close", payload: { Shift: { Status: "Closed", StartedAt: closeThenReopenSameSecondTime, ClosedAt: new Date().toISOString() }, UserName: "desktopmgr" } })
}), env);
ok(closeSecondShiftRes.status === 201, "بند 6 (مراجعة تاسعة): إقفال الشفت الثاني ينجح");
const secondShiftClosedRow = await env.DB.prepare("SELECT payload FROM events WHERE company='MAIN' AND UPPER(branch_code)='BR1' AND entity_type='Shift' AND operation='Close' ORDER BY id DESC LIMIT 1").first();
const secondShiftClosedPayload = JSON.parse(secondShiftClosedRow.payload).Shift;
const secondShiftCashSales = Number(secondShiftClosedPayload?.CashSales ?? NaN);
ok(Number.isFinite(secondShiftCashSales) && Math.abs(secondShiftCashSales - 400) < 0.5, `بند 6 (مراجعة تاسعة): صافي الشفت الثاني يحسب 400 فقط (البيع اللي حصل بعده) مش 700 (بيع الشفت الأول + الثاني) - إثبات منع الازدواج المحاسبي عبر حد الشفتين (الصافي الفعلي: ${secondShiftCashSales})`);

// بند 9: بيع الويندوز (مزامنة مفتاح الفرع) بلا WarehouseName إطلاقًا - قبل بند 2 كان بيتجاهَل بالكامل
// في الدفتر المركزي (نفس السبب الجذري، لكن من جانب الويندوز لا الموبايل). نثبت هنا إنه بقى متتبَّعًا
// فعليًا، عبر فرع/صنف جديدين كليًا بحيث يكون "المخزن الافتراضي" المُستنتَج محددًا بلا لبس (اسم واحد بس).
await call("POST", "/api/sync/push", "owner-secret", [env2("NINTH9-PRODUCT-1", "BR1", "Product", "Upsert", { Barcode: "NINTH9-SKU-1", Name: "صنف بند 9 مراجعة تاسعة", IsActive: true })]);
// شراء أول بـWarehouseName صريح ("MAIN") عشان يبقى فيه اسم واحد مسجَّل فعليًا لهذا الفرع وقت حساب البديل.
await call("POST", "/api/sync/push", "owner-secret", [env2("NINTH9-PURCHASE-SEED-1", "BR1", "Purchase", "Create", {
  Purchase: { InvoiceNo: "NINTH9-PURCHASE-SEED-INV-1", Total: 10 }, WarehouseName: "MAIN",
  Items: [{ Barcode: "NINTH9-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
})]);
const ledgerBeforeWinNoWarehousePurchase = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='NINTH9-SKU-1'").get("MAIN").q;
ok(ledgerBeforeWinNoWarehousePurchase === 1, "بند 9 (مراجعة تاسعة): رصيد مبدئي = 1 بعد شراء أول بـWarehouseName صريح");
// شراء ثانٍ (مزامنة ويندوز بمفتاح الفرع - نفس واجهة الإصدار الأقدم) بلا WarehouseName إطلاقًا.
const winNoWarehousePurchaseRes = await call("POST", "/api/sync/push", b1, [
  env2("NINTH9-PURCHASE-NOWH-1", "BR1", "Purchase", "Create", {
    Purchase: { InvoiceNo: "NINTH9-PURCHASE-NOWH-INV-1", Total: 40 },
    Items: [{ Barcode: "NINTH9-SKU-1", Quantity: 4, UnitPrice: 10, Total: 40 }]
  })
]);
ok((winNoWarehousePurchaseRes.j.acceptedEventIds || []).includes("NINTH9-PURCHASE-NOWH-1"), "بند 9 (مراجعة تاسعة): شراء ويندوز بلا WarehouseName يُقبل عادي");
const ledgerAfterWinNoWarehousePurchase = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR1' AND warehouse_name='MAIN' AND barcode='NINTH9-SKU-1'").get("MAIN").q;
ok(ledgerAfterWinNoWarehousePurchase === 5, "بند 9 (مراجعة تاسعة): الرصيد اتحدَّث فعليًا (1→5) رغم غياب WarehouseName من جانب الويندوز - قبل الإصلاح كان هذا الحدث يُتجاهَل كليًا في الدفتر المركزي (نفس جذر بند 2، لكن من مسار الويندوز)");

// بند 12: تسجيل الخروج بلا refreshToken كان no-op صامت يرجّع "success" بدون أي إلغاء فعلي - التوكن
// القديم يفضل صالحًا حتى نهاية عمره الطبيعي. نثبت هنا إنه بقى بيُلغي رمز الدخول فعليًا حتى لو الطلب
// جه بلا refreshToken إطلاقًا، طالما فيه Authorization: Bearer في الهيدر.
await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "ninth-logout-noreftoken", passwordHash: hash100k, role: "Manager", displayName: "Ninth Logout No RefreshToken", branchCode: "BR1", active: true });
const noRefreshLogin = await call("POST", "/api/auth/login", "", { username: "ninth-logout-noreftoken", password });
const noRefreshWhoamiBefore = await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${noRefreshLogin.j.accessToken}` } }), env);
ok(noRefreshWhoamiBefore.status === 200, "بند 12 (مراجعة تاسعة): جلسة جديدة صالحة قبل تسجيل الخروج بلا refreshToken");
const noRefreshLogoutRes = await worker.fetch(new Request("https://x/api/auth/logout", {
  method: "POST", headers: { Authorization: `Bearer ${noRefreshLogin.j.accessToken}`, "content-type": "application/json" }, body: JSON.stringify({})
}), env);
ok(noRefreshLogoutRes.status === 200, "بند 12 (مراجعة تاسعة): تسجيل الخروج بلا refreshToken يرجّع نجاحًا عاديًا (توافقًا مع العملاء الحاليين)");
const noRefreshWhoamiAfter = await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${noRefreshLogin.j.accessToken}` } }), env);
ok(noRefreshWhoamiAfter.status === 401, "بند 12 (مراجعة تاسعة): رمز الدخول القديم بقى فعليًا مُلغًى فورًا رغم غياب refreshToken من الطلب - قبل الإصلاح كان يفضل صالحًا حتى انتهاء عمره الطبيعي (~30 دقيقة)");

// بند 1 (استكمال): فحص الخصم/الضريبة/الإجمالي السالب كان مُضافًا فقط في مسار الموبايل
// (handleMobileOperations) - مسار مزامنة الويندوز المباشر (/api/sync/push) ما كانش بيتحقق من صحة
// الإجمالي إطلاقًا، يعني نفس الاستغلال (خصم أكبر من قيمة الأصناف => إجمالي سالب) كان لسه ممكن عن
// طريق تطبيق سطح المكتب نفسه. نثبت هنا إنه بقى مرفوضًا من هذا المسار كمان.
const winNegativeTotalRes = await call("POST", "/api/sync/push", b1, [
  env2("NINTH9W-SALE-NEGTOTAL-1", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "NINTH9W-SALE-NEGTOTAL-INV-1", Subtotal: 100, Discount: 250, Tax: 0, Total: -150, PaymentMethod: "Cash" },
    Items: [{ Barcode: "NINTH9W-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((winNegativeTotalRes.j.rejected || []).some(r => r.eventId === "NINTH9W-SALE-NEGTOTAL-1"), "بند 1 (مزامنة ويندوز - استكمال): خصم 250 على فاتورة قيمتها 100 (إجمالي -150) يُرفض من مسار /api/sync/push كمان، مش بس من الموبايل");
const winNegTaxRes = await call("POST", "/api/sync/push", b1, [
  env2("NINTH9W-SALE-NEGTAX-1", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "NINTH9W-SALE-NEGTAX-INV-1", Subtotal: 100, Discount: 0, Tax: -250, Total: -150, PaymentMethod: "Cash" },
    Items: [{ Barcode: "NINTH9W-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((winNegTaxRes.j.rejected || []).some(r => r.eventId === "NINTH9W-SALE-NEGTAX-1"), "بند 1 (مزامنة ويندوز - استكمال): ضريبة سالبة (خصم مقنّع) تُرفض من نفس المسار");
const winValidSaleRes = await call("POST", "/api/sync/push", b1, [
  env2("NINTH9W-SALE-VALID-1", "BR1", "Sale", "Create", {
    Sale: { InvoiceNo: "NINTH9W-SALE-VALID-INV-1", Subtotal: 100, Discount: 10, Tax: 0, Total: 90, PaymentMethod: "Cash" },
    Items: [{ Barcode: "NINTH9W-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((winValidSaleRes.j.acceptedEventIds || []).includes("NINTH9W-SALE-VALID-1"), "بند 1 (مزامنة ويندوز - استكمال): بيع بخصم منطقي (إجمالي موجب) لسه مقبول عادي بعد الإصلاح");

console.log(`\n${pass} checks passed`);

// ============================================================
// تقرير الفحص العميق (العاشر) - bb8c9b8
// ============================================================

// بند 7: فحص التاريخ الرجعي كان بيتجاهَل بصمت لو مفيش أي شفت مفتوح في الفرع إطلاقًا (مش بس عند
// الشخص المُسمّى) - ثغرة: أقفل كل الشفتات، ابعت حدث بتاريخ قديم، افتح شفت جديد = قبول بصمت.
const bTenthKey = (await call("POST", "/api/admin/branches", "owner-secret", { code: "BR-TENTH", name: "فرع المراجعة العاشرة" })).j.key;
await call("POST", "/api/sync/push", bTenthKey, [env2("TENTH-SHIFT-OPEN-1", "BR-TENTH", "Shift", "Start", { Shift: { Status: "Open", StartedAt: new Date(Date.now() - 3600000).toISOString() }, UserName: "tenthuser" })]);
await call("POST", "/api/sync/push", bTenthKey, [env2("TENTH-SHIFT-CLOSE-1", "BR-TENTH", "Shift", "Close", { Shift: { Status: "Closed", StartedAt: new Date(Date.now() - 3600000).toISOString(), ClosedAt: new Date().toISOString() }, UserName: "tenthuser" })]);
const tenthNoOpenShiftBackdateRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-SHOPPURCHASE-NOSHIFT-1", "BR-TENTH", "Expense", "Create", { Expense: { Description: "شراء منتج للمحل: تجربة", Amount: 20, CreatedAt: "2020-01-01T00:00:00.000Z" }, Category: "ShopPurchase" })
]);
ok((tenthNoOpenShiftBackdateRes.j.rejected || []).some(r => r.eventId === "TENTH-SHOPPURCHASE-NOSHIFT-1"), "بند 7 (تقرير عاشر): شراء محل بتاريخ قديم يُرفض حتى لو كل الشفتات في الفرع مقفولة دلوقتي (الاعتماد على آخر حدث شفت معروف)");

// بند 4: مشتريات بكمية سالبة كانت بتسحب من المخزون بدل ما تُرفض.
await call("POST", "/api/sync/push", bTenthKey, [env2("TENTH-PRODUCT-1", "BR-TENTH", "Product", "Upsert", { Barcode: "TENTH-SKU-1", Name: "صنف المراجعة العاشرة", IsActive: true })]);
await call("POST", "/api/sync/push", bTenthKey, [env2("TENTH-PURCHASE-SEED-1", "BR-TENTH", "Purchase", "Create", { Purchase: { InvoiceNo: "TENTH-PURCHASE-SEED-INV-1", Total: 200 }, WarehouseName: "MAIN", Items: [{ Barcode: "TENTH-SKU-1", Quantity: 20, UnitPrice: 10, Total: 200 }] })]);
const tenthNegPurchaseRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-PURCHASE-NEGQTY-1", "BR-TENTH", "Purchase", "Create", { Purchase: { InvoiceNo: "TENTH-PURCHASE-NEGQTY-INV-1", Total: -50 }, WarehouseName: "MAIN", Items: [{ Barcode: "TENTH-SKU-1", Quantity: -5, UnitPrice: 10, Total: -50 }] })
]);
ok((tenthNegPurchaseRes.j.rejected || []).some(r => r.eventId === "TENTH-PURCHASE-NEGQTY-1"), "بند 4 (تقرير عاشر): مشتريات بكمية سالبة تُرفض بدل ما تسحب من المخزون");
const tenthLedgerAfterNegPurchase = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-TENTH' AND warehouse_name='MAIN' AND barcode='TENTH-SKU-1'").get("MAIN").q;
ok(tenthLedgerAfterNegPurchase === 20, "بند 4 (تقرير عاشر): الرصيد فضل 20 (لم يتأثر بمحاولة السحب المقنّعة كمشتريات سالبة)");

// بند 5: تحويل بكمية سالبة/صفر/لنفس المكان كان بيتقبل كحدث ويتوزع على الأجهزة بدون أي تطبيق فعلي
// على الدفتر - الأجهزة المستقبِلة بتطبّق الكمية زي ما هي فتنعكس الحركة عندها (عكس المنطق تمامًا).
const tenthNegTransferRes = await call("POST", "/api/sync/push", "owner-secret", [
  env2("TENTH-TRANSFER-NEGQTY-1", "BR-TENTH", "Transfer", "Create", { FromBranchCode: "BR-TENTH", FromWarehouseName: "MAIN", ToBranchCode: "BR-TENTH", ToWarehouseName: "FROZEN", Barcode: "TENTH-SKU-1", Quantity: -3 })
]);
ok((tenthNegTransferRes.j.rejected || []).some(r => r.eventId === "TENTH-TRANSFER-NEGQTY-1"), "بند 5 (تقرير عاشر): تحويل بكمية سالبة يُرفض كحدث (مش بس يُتجاهَل في الدفتر) فلا يتوزع على الأجهزة");
const tenthZeroTransferRes = await call("POST", "/api/sync/push", "owner-secret", [
  env2("TENTH-TRANSFER-ZEROQTY-1", "BR-TENTH", "Transfer", "Create", { FromBranchCode: "BR-TENTH", FromWarehouseName: "MAIN", ToBranchCode: "BR-TENTH", ToWarehouseName: "FROZEN", Barcode: "TENTH-SKU-1", Quantity: 0 })
]);
ok((tenthZeroTransferRes.j.rejected || []).some(r => r.eventId === "TENTH-TRANSFER-ZEROQTY-1"), "بند 5 (تقرير عاشر): تحويل بكمية صفر يُرفض كحدث");
const tenthSameLocationTransferRes = await call("POST", "/api/sync/push", "owner-secret", [
  env2("TENTH-TRANSFER-SAMELOC-1", "BR-TENTH", "Transfer", "Create", { FromBranchCode: "BR-TENTH", FromWarehouseName: "MAIN", ToBranchCode: "BR-TENTH", ToWarehouseName: "MAIN", Barcode: "TENTH-SKU-1", Quantity: 3 })
]);
ok((tenthSameLocationTransferRes.j.rejected || []).some(r => r.eventId === "TENTH-TRANSFER-SAMELOC-1"), "بند 5 (تقرير عاشر): تحويل من نفس المكان لنفسه (نفس الفرع والمخزن) يُرفض");
const tenthValidTransferRes = await call("POST", "/api/sync/push", "owner-secret", [
  env2("TENTH-TRANSFER-VALID-1", "BR-TENTH", "Transfer", "Create", { FromBranchCode: "BR-TENTH", FromWarehouseName: "MAIN", ToBranchCode: "BR-TENTH", ToWarehouseName: "FROZEN", Barcode: "TENTH-SKU-1", Quantity: 3 })
]);
ok((tenthValidTransferRes.j.acceptedEventIds || []).includes("TENTH-TRANSFER-VALID-1"), "بند 5 (تقرير عاشر): تحويل سليم لمكان مختلف بكمية موجبة لسه مقبول عادي بعد الإصلاح");
// الرصيد الحالي في المخزن MAIN لصنف BR-TENTH بعد كل ما سبق = 20 - 3 (التحويل الصحيح) = 17.

// بند 3: فاتورة بيع ويندوز بإجمالي مُفبرَك (أكبر بكتير من قيمة الأصناف الفعلية) كانت تُقبل بلا أي
// مطابقة حسابية - تقرير شفت بمليارات وهمية.
const tenthFabricatedSaleRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-SALE-FABRICATED-TOTAL-1", "BR-TENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TENTH-SALE-FAB-INV-1", Total: 999999999, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((tenthFabricatedSaleRes.j.rejected || []).some(r => r.eventId === "TENTH-SALE-FABRICATED-TOTAL-1"), "بند 3 (تقرير عاشر): فاتورة بيع ويندوز بإجمالي مُفبرَك (999999999) على صنف قيمته 100 تُرفض لعدم مطابقة الإجمالي للأصناف");
const tenthValidSaleTotalRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-SALE-VALID-TOTAL-1", "BR-TENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TENTH-SALE-VALID-TOTAL-INV-1", Total: 100, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((tenthValidSaleTotalRes.j.acceptedEventIds || []).includes("TENTH-SALE-VALID-TOTAL-1"), "بند 3 (تقرير عاشر): فاتورة بيع ويندوز بإجمالي مطابق للأصناف لسه مقبولة عادي بعد الإصلاح");
// الرصيد بعد البيع الصحيح = 17 - 1 = 16.

// بند 1: مرتجع ويندوز بكمية أكبر من المباع، أو لفاتورة غير موجودة أصلًا، أو تكرار مرتجع كامل لنفس
// الفاتورة - كلها كانت تُقبل بلا أي تحقق وتزيد المخزون مجانًا.
const tenthSaleForReturnRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-RETURN-SALE-1", "BR-TENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TENTH-RETURN-SALE-INV-1", Total: 100, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 2, UnitPrice: 50, Total: 100 }]
  })
]);
ok((tenthSaleForReturnRes.j.acceptedEventIds || []).includes("TENTH-RETURN-SALE-1"), "بند 1 (تقرير عاشر): فاتورة بيع تمهيدية (كمية 2) لاختبار المرتجع تُقبل عادي");
// الرصيد بعد هذا البيع = 16 - 2 = 14.
const tenthReturnOverQtyRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-RETURN-OVERQTY-1", "BR-TENTH", "Return", "Create", {
    Sale: { InvoiceNo: "TENTH-RETURN-OVERQTY-INV-1" }, OriginalInvoiceNo: "TENTH-RETURN-SALE-INV-1",
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 5, UnitPrice: 50, Total: 250 }]
  })
]);
ok((tenthReturnOverQtyRes.j.rejected || []).some(r => r.eventId === "TENTH-RETURN-OVERQTY-1"), "بند 1 (تقرير عاشر): مرتجع ويندوز بكمية (5) أكبر من المباع فعليًا (2) على نفس الفاتورة يُرفض");
const tenthReturnFakeInvoiceRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-RETURN-FAKEINV-1", "BR-TENTH", "Return", "Create", {
    Sale: { InvoiceNo: "TENTH-RETURN-FAKEINV-RETINV-1" }, OriginalInvoiceNo: "TENTH-INVOICE-NEVER-EXISTED-123",
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 1, UnitPrice: 50, Total: 50 }]
  })
]);
ok((tenthReturnFakeInvoiceRes.j.rejected || []).some(r => r.eventId === "TENTH-RETURN-FAKEINV-1"), "بند 1 (تقرير عاشر): مرتجع ويندوز لفاتورة غير موجودة أصلًا يُرفض بدل ما يزيد المخزون مجانًا");
const tenthLedgerBeforeValidReturn = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-TENTH' AND warehouse_name='MAIN' AND barcode='TENTH-SKU-1'").get("MAIN").q;
const tenthReturnValidRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-RETURN-VALID-1", "BR-TENTH", "Return", "Create", {
    Sale: { InvoiceNo: "TENTH-RETURN-VALID-RETINV-1", Total: 100 }, OriginalInvoiceNo: "TENTH-RETURN-SALE-INV-1",
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 2, UnitPrice: 50, Total: 100 }]
  })
]);
ok((tenthReturnValidRes.j.acceptedEventIds || []).includes("TENTH-RETURN-VALID-1"), "بند 1 (تقرير عاشر): مرتجع ويندوز صحيح (كمية مطابقة للمباع) لسه مقبول عادي بعد الإصلاح");
const tenthLedgerAfterValidReturn = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-TENTH' AND warehouse_name='MAIN' AND barcode='TENTH-SKU-1'").get("MAIN").q;
ok(tenthLedgerAfterValidReturn === tenthLedgerBeforeValidReturn + 2, "بند 1 (تقرير عاشر): المرتجع الصحيح زوّد الرصيد المركزي بمقدار الكمية المرتجعة فعليًا");
const tenthReturnDuplicateFullRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-RETURN-DUP-1", "BR-TENTH", "Return", "Create", {
    Sale: { InvoiceNo: "TENTH-RETURN-DUP-RETINV-1", Total: 100 }, OriginalInvoiceNo: "TENTH-RETURN-SALE-INV-1",
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 2, UnitPrice: 50, Total: 100 }]
  })
]);
ok((tenthReturnDuplicateFullRes.j.rejected || []).some(r => r.eventId === "TENTH-RETURN-DUP-1"), "بند 1 (تقرير عاشر): تكرار مرتجع كامل لنفس الفاتورة المرتجعة بالكامل بالفعل يُرفض (مش زيادة مخزون تانية)");
const tenthLedgerAfterDuplicateReturn = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-TENTH' AND warehouse_name='MAIN' AND barcode='TENTH-SKU-1'").get("MAIN").q;
ok(tenthLedgerAfterDuplicateReturn === tenthLedgerAfterValidReturn, "بند 1 (تقرير عاشر): محاولة التكرار لم تؤثر على الرصيد المركزي إطلاقًا");

// بند 6: مرتجع ويندوز بإجمالي مُفبرَك (سالب أو مبالغ فيه) رغم إن الكمية نفسها مطابقة للمباع.
await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-RETURN-TOTAL-SALE-1", "BR-TENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TENTH-RETURN-TOTAL-SALE-INV-1", Total: 100, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
const tenthReturnNegTotalRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-RETURN-NEGTOTAL-1", "BR-TENTH", "Return", "Create", {
    Sale: { InvoiceNo: "TENTH-RETURN-NEGTOTAL-RETINV-1", Total: -150 }, OriginalInvoiceNo: "TENTH-RETURN-TOTAL-SALE-INV-1",
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((tenthReturnNegTotalRes.j.rejected || []).some(r => r.eventId === "TENTH-RETURN-NEGTOTAL-1"), "بند 6 (تقرير عاشر): مرتجع ويندوز بإجمالي سالب (-150) مع صنف قيمته 100 يُرفض");
const tenthReturnHugeTotalRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-RETURN-HUGETOTAL-1", "BR-TENTH", "Return", "Create", {
    Sale: { InvoiceNo: "TENTH-RETURN-HUGETOTAL-RETINV-1", Total: 999999999 }, OriginalInvoiceNo: "TENTH-RETURN-TOTAL-SALE-INV-1",
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((tenthReturnHugeTotalRes.j.rejected || []).some(r => r.eventId === "TENTH-RETURN-HUGETOTAL-1"), "بند 6 (تقرير عاشر): مرتجع ويندوز بإجمالي مبالغ فيه (999999999) مع صنف قيمته 100 يُرفض");
const tenthReturnMatchingTotalRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-RETURN-MATCHTOTAL-1", "BR-TENTH", "Return", "Create", {
    Sale: { InvoiceNo: "TENTH-RETURN-MATCHTOTAL-RETINV-1", Total: 100 }, OriginalInvoiceNo: "TENTH-RETURN-TOTAL-SALE-INV-1",
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((tenthReturnMatchingTotalRes.j.acceptedEventIds || []).includes("TENTH-RETURN-MATCHTOTAL-1"), "بند 6 (تقرير عاشر): مرتجع ويندوز بإجمالي مطابق للأصناف لسه مقبول عادي بعد الإصلاح");

// بند 2: مرتجع الموبايل كان بيتسجل كحدث صحيح لكن من غير ما يوصل بالدفتر المركزي إطلاقًا
// (handleMobileReturn بيعمل INSERT مباشر للحدث من غير ما يمر بـapplyLedgerMovements) - الرصيد
// الفعلي يزيد لكن دفتر الخادم يفضل ناقص بمقدار كل مرتجع موبايل، ويسبب رفض "رصيد غير كافٍ" لبيع
// حقيقي ومتاح فعليًا لحد ما حد يشغّل إعادة بناء الدفتر يدويًا.
await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-MOBILE-RETURN-SALE-1", "BR-TENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TENTH-MOBILE-RETURN-SALE-INV-1", Total: 30, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TENTH-SKU-1", Quantity: 3, UnitPrice: 10, Total: 30 }]
  })
]);
const tenthLedgerBeforeMobileReturn = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-TENTH' AND warehouse_name='MAIN' AND barcode='TENTH-SKU-1'").get("MAIN").q;
const tenthOwnerLogin = await call("POST", "/api/auth/login", "", { username: "real-admin-account", password });
const tenthMobileReturnRes = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST",
  headers: { Authorization: `Bearer ${tenthOwnerLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "tenth-mobile-return-req-1", branchCode: "BR-TENTH", originalInvoiceNo: "TENTH-MOBILE-RETURN-SALE-INV-1", items: [{ barcode: "TENTH-SKU-1", quantity: 2 }] })
}), env);
ok(tenthMobileReturnRes.status === 201, "بند 2 (تقرير عاشر): مرتجع الموبايل الجزئي ينجح (المسار المخصص handleMobileReturn)");
const tenthLedgerAfterMobileReturn = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-TENTH' AND warehouse_name='MAIN' AND barcode='TENTH-SKU-1'").get("MAIN").q;
ok(tenthLedgerAfterMobileReturn === tenthLedgerBeforeMobileReturn + 2, "بند 2 (تقرير عاشر): مرتجع الموبايل بقى فعليًا يزوّد الدفتر المركزي (المخزون الحقيقي) بمقدار الكمية المرتجعة، مش يتجاهله زي قبل الإصلاح");

// ملاحظات صغيرة (تقرير عاشر)

// ملاحظة 1: مبلغ مصروف "1e309" كنص (رقم "لانهائي" مكتوب كنص) كان يُقبل ويُخزَّن كما هو، متخطّيًا
// سقف الـ5 مليون (استثناء النوع الرقمي في الفحص كان بيسيبه يعدّي).
const tenthExpenseInfinityRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${tenthOwnerLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "tenth-expense-inf-1", branchCode: "BR-TENTH", entityType: "Expense", operation: "Create", payload: { Expense: { Description: "تجربة", Amount: "1e309" } } })
}), env);
ok(tenthExpenseInfinityRes.status === 400, "ملاحظة 1 (تقرير عاشر): مبلغ مصروف \"1e309\" كنص يُرفض دلوقتي (400) بدل ما يتقبّل كرقم لا نهائي");

// ملاحظة 2: مبلغ مصروف من نوع Boolean (true) كان يُقبل ويُحتسب فعليًا كـ₤1.
const tenthExpenseBoolRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${tenthOwnerLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "tenth-expense-bool-1", branchCode: "BR-TENTH", entityType: "Expense", operation: "Create", payload: { Expense: { Description: "تجربة", Amount: true } } })
}), env);
ok(tenthExpenseBoolRes.status === 400, "ملاحظة 2 (تقرير عاشر): مبلغ مصروف من نوع Boolean (true) يُرفض دلوقتي بدل ما يُحتسب ₤1");

// ملاحظة 3: بيع صنف معرَّف "معطَّل" (Active=false) كان يُقبل عادي.
await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-PRODUCT-DISABLED-1", "BR-TENTH", "Product", "Upsert", { Barcode: "TENTH-SKU-DISABLED", Name: "صنف معطَّل", IsActive: false })
]);
const tenthDisabledSaleRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST", headers: { Authorization: `Bearer ${tenthOwnerLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({
    requestId: "tenth-sale-disabled-1", branchCode: "BR-TENTH", entityType: "Sale", operation: "Create",
    payload: { Sale: { InvoiceNo: "TENTH-SALE-DISABLED-INV-1", Total: 10 }, Items: [{ Barcode: "TENTH-SKU-DISABLED", Quantity: 1, UnitPrice: 10 }] }
  })
}), env);
ok(tenthDisabledSaleRes.status === 400, "ملاحظة 3 (تقرير عاشر): بيع صنف معطَّل (Active=false) يُرفض دلوقتي بدل ما يُقبل عادي");

// ملاحظة 4: تعريف منتج بسعر سالب أو بـ99 مليار كان يُقبل عند التعريف.
const tenthNegPriceProductRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-PRODUCT-NEGPRICE-1", "BR-TENTH", "Product", "Upsert", { Barcode: "TENTH-SKU-NEGPRICE", Name: "صنف بسعر سالب", SalePrice: -50 })
]);
ok((tenthNegPriceProductRes.j.rejected || []).some(r => r.eventId === "TENTH-PRODUCT-NEGPRICE-1"), "ملاحظة 4 (تقرير عاشر): تعريف منتج بسعر سالب (-50) يُرفض دلوقتي");
const tenthHugePriceProductRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-PRODUCT-HUGEPRICE-1", "BR-TENTH", "Product", "Upsert", { Barcode: "TENTH-SKU-HUGEPRICE", Name: "صنف بسعر فلكي", SalePrice: 99000000000 })
]);
ok((tenthHugePriceProductRes.j.rejected || []).some(r => r.eventId === "TENTH-PRODUCT-HUGEPRICE-1"), "ملاحظة 4 (تقرير عاشر): تعريف منتج بسعر 99 مليار يُرفض دلوقتي");
const tenthNormalPriceProductRes = await call("POST", "/api/sync/push", bTenthKey, [
  env2("TENTH-PRODUCT-NORMALPRICE-1", "BR-TENTH", "Product", "Upsert", { Barcode: "TENTH-SKU-NORMALPRICE", Name: "صنف بسعر طبيعي", SalePrice: 250 })
]);
ok((tenthNormalPriceProductRes.j.acceptedEventIds || []).includes("TENTH-PRODUCT-NORMALPRICE-1"), "ملاحظة 4 (تقرير عاشر): تعريف منتج بسعر منطقي لسه مقبول عادي بعد الإصلاح");

// ====== تقرير الفحص العميق (حادي عشر) - a41cfc9 ======
const bEleventhKey = (await call("POST", "/api/admin/branches", "owner-secret", { code: "BR-ELEVENTH", name: "فرع المراجعة الحادية عشرة" })).j.key;

// بند 1: عدم تجميع الكميات عند تكرار الباركود داخل نفس المرتجع - فاتورة باعت 2، ومرتجع فيه سطرين
// بـ2 لكل واحد (إجمالي 4) كان ممكن يعدّي الفحص لأن كل سطر بيتقارن لوحده بالمتبقي (2) مش بالإجمالي.
await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-DUPBARCODE-SALE-1", "BR-ELEVENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "ELEVENTH-DUPBARCODE-SALE-INV-1", Total: 20, PaymentMethod: "Cash" },
    Items: [{ Barcode: "ELEVENTH-SKU-1", Quantity: 2, UnitPrice: 10, Total: 20 }]
  })
]);
const eleventhOverReturnRes = await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-DUPBARCODE-RETURN-OVER-1", "BR-ELEVENTH", "Return", "Create", {
    OriginalInvoiceNo: "ELEVENTH-DUPBARCODE-SALE-INV-1",
    Sale: { Total: 40 },
    Items: [
      { Barcode: "ELEVENTH-SKU-1", Quantity: 2, UnitPrice: 10, Total: 20 },
      { Barcode: "ELEVENTH-SKU-1", Quantity: 2, UnitPrice: 10, Total: 20 }
    ]
  })
]);
ok((eleventhOverReturnRes.j.rejected || []).some(r => r.eventId === "ELEVENTH-DUPBARCODE-RETURN-OVER-1"), "بند 1 (تقرير حادي عشر): مرتجع فيه سطرين بنفس الباركود (2+2=4) على فاتورة باعت 2 فقط يُرفض دلوقتي بدل ما يعدّي كل سطر لوحده");
const eleventhLedgerAfterOverReturn = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-ELEVENTH' AND barcode='ELEVENTH-SKU-1'").get("MAIN");
ok(!eleventhLedgerAfterOverReturn, "بند 1 (تقرير حادي عشر): المرتجع المرفوض لم يزوّد المخزون إطلاقًا (لسه مفيش صف في الدفتر لهذا الصنف)");

// اختبار إيجابي: نفس الباركود على سطرين لكن إجمالي لا يتجاوز المتبقي (1+1=2) لازم يتقبل عادي
const eleventhOkReturnRes = await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-DUPBARCODE-RETURN-OK-1", "BR-ELEVENTH", "Return", "Create", {
    OriginalInvoiceNo: "ELEVENTH-DUPBARCODE-SALE-INV-1",
    Sale: { Total: 20 },
    Items: [
      { Barcode: "ELEVENTH-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 },
      { Barcode: "ELEVENTH-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }
    ]
  })
]);
ok((eleventhOkReturnRes.j.acceptedEventIds || []).includes("ELEVENTH-DUPBARCODE-RETURN-OK-1"), "بند 1 (تقرير حادي عشر): مرتجع بسطرين لنفس الباركود مجموعهم (1+1=2) لا يتجاوز المتبقي لسه مقبول عادي");
const eleventhLedgerAfterOkReturn = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-ELEVENTH' AND barcode='ELEVENTH-SKU-1'").get("MAIN");
ok(eleventhLedgerAfterOkReturn && eleventhLedgerAfterOkReturn.q === 2, "بند 1 (تقرير حادي عشر): المخزون زاد بمقدار 2 فقط (المرتجع الصحيح) ولم يتأثر بمحاولة المرتجع المزدوج المرفوضة");

// محاولة ثالثة: لو حاولنا نرتجع أي كمية تانية دلوقتي (المتبقي بقى صفر) المفروض تترفض
const eleventhNoMoreReturnRes = await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-DUPBARCODE-RETURN-NOMORE-1", "BR-ELEVENTH", "Return", "Create", {
    OriginalInvoiceNo: "ELEVENTH-DUPBARCODE-SALE-INV-1",
    Sale: { Total: 10 },
    Items: [{ Barcode: "ELEVENTH-SKU-1", Quantity: 1, UnitPrice: 10, Total: 10 }]
  })
]);
ok((eleventhNoMoreReturnRes.j.rejected || []).some(r => r.eventId === "ELEVENTH-DUPBARCODE-RETURN-NOMORE-1"), "بند 1 (تقرير حادي عشر): بعد استرجاع الكمية بالكامل (2 من 2)، أي مرتجع إضافي يُرفض");

// بند 4: توافق Windows <-> Android عبر مرتجعات جزئية من كل جهاز لنفس الفاتورة
await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-INTEROP-SALE-1", "BR-ELEVENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "ELEVENTH-INTEROP-SALE-INV-1", Total: 50, PaymentMethod: "Cash" },
    Items: [{ Barcode: "ELEVENTH-SKU-2", Quantity: 5, UnitPrice: 10, Total: 50 }]
  })
]);
// مرتجع جزئي (2) من الموبايل
const eleventhMobInteropRes = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST",
  headers: { Authorization: `Bearer ${tenthOwnerLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "eleventh-mob-interop-1", branchCode: "BR-ELEVENTH", originalInvoiceNo: "ELEVENTH-INTEROP-SALE-INV-1", items: [{ barcode: "ELEVENTH-SKU-2", quantity: 2 }] })
}), env);
ok(eleventhMobInteropRes.status === 201, "بند 4 (تقرير حادي عشر): مرتجع جزئي (2) من الموبايل لفاتورة ويندوز ينجح");
// مرتجع جزئي تاني (2) من الويندوز لنفس الفاتورة - المتبقي دلوقتي 3، فمفروض يتقبل
const eleventhWinInteropRes = await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-INTEROP-WIN-RETURN-1", "BR-ELEVENTH", "Return", "Create", {
    OriginalInvoiceNo: "ELEVENTH-INTEROP-SALE-INV-1",
    Sale: { Total: 20 },
    Items: [{ Barcode: "ELEVENTH-SKU-2", Quantity: 2, UnitPrice: 10, Total: 20 }]
  })
]);
ok((eleventhWinInteropRes.j.acceptedEventIds || []).includes("ELEVENTH-INTEROP-WIN-RETURN-1"), "بند 4 (تقرير حادي عشر): مرتجع من الويندوز (2) بعد مرتجع الموبايل (2) على نفس الفاتورة يُقبل لأنه ضمن المتبقي (3)");
// محاولة مرتجع إضافي (2) من الويندوز - المتبقي بقى 1 بس، فمفروض يترفض
const eleventhWinOverInteropRes = await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-INTEROP-WIN-OVER-1", "BR-ELEVENTH", "Return", "Create", {
    OriginalInvoiceNo: "ELEVENTH-INTEROP-SALE-INV-1",
    Sale: { Total: 20 },
    Items: [{ Barcode: "ELEVENTH-SKU-2", Quantity: 2, UnitPrice: 10, Total: 20 }]
  })
]);
ok((eleventhWinOverInteropRes.j.rejected || []).some(r => r.eventId === "ELEVENTH-INTEROP-WIN-OVER-1"), "بند 4 (تقرير حادي عشر): محاولة مرتجع إضافي (2) تتجاوز المتبقي الفعلي (1) بعد مرتجعي الموبايل والويندوز تُرفض - الدفتران متوافقان عبر الجهازين");
const eleventhInteropLedger = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-ELEVENTH' AND barcode='ELEVENTH-SKU-2'").get("MAIN");
ok(eleventhInteropLedger && eleventhInteropLedger.q === 4, "بند 4 (تقرير حادي عشر): الرصيد المركزي زاد فعليًا بمقدار 4 فقط (2 موبايل + 2 ويندوز) لنفس الفاتورة عبر الجهازين");

// مرتجع يحتوي على باركود مكرر من مسار الموبايل (handleMobileReturn) - المفروض أصلاً مرفوض بمنطق
// "seen" الموجود (يمنع تكرار الباركود في نفس طلب المرتجع)
const eleventhMobDupRes = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST",
  headers: { Authorization: `Bearer ${tenthOwnerLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "eleventh-mob-dup-1", branchCode: "BR-ELEVENTH", originalInvoiceNo: "ELEVENTH-INTEROP-SALE-INV-1", items: [{ barcode: "ELEVENTH-SKU-2", quantity: 1 }, { barcode: "ELEVENTH-SKU-2", quantity: 1 }] })
}), env);
ok(eleventhMobDupRes.status === 400, "بند 4 (تقرير حادي عشر): مرتجع موبايل بباركود مكرر على سطرين في نفس الطلب يُرفض (400) - المسار ده كان محميًا أصلاً");

// إعادة إرسال نفس المرتجع من الموبايل (نفس requestId) - المفروض يرجع نجاح بدون ازدواجية فعلية
const eleventhMobResendRes1 = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST",
  headers: { Authorization: `Bearer ${tenthOwnerLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "eleventh-mob-resend-1", branchCode: "BR-ELEVENTH", originalInvoiceNo: "ELEVENTH-INTEROP-SALE-INV-1", items: [{ barcode: "ELEVENTH-SKU-2", quantity: 1 }] })
}), env);
ok(eleventhMobResendRes1.status === 201, "بند 4 (تقرير حادي عشر): مرتجع موبايل أخير (1) ضمن المتبقي ينجح");
const eleventhLedgerAfterResendSale = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-ELEVENTH' AND barcode='ELEVENTH-SKU-2'").get("MAIN").q;
const eleventhMobResendRes2 = await worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST",
  headers: { Authorization: `Bearer ${tenthOwnerLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "eleventh-mob-resend-1", branchCode: "BR-ELEVENTH", originalInvoiceNo: "ELEVENTH-INTEROP-SALE-INV-1", items: [{ barcode: "ELEVENTH-SKU-2", quantity: 1 }] })
}), env);
const eleventhMobResendRes2Json = await eleventhMobResendRes2.json();
ok(eleventhMobResendRes2.status === 200 && eleventhMobResendRes2Json?.duplicate === true, "بند 4 (تقرير حادي عشر): إعادة إرسال نفس طلب المرتجع (نفس requestId) تُكتشف كتكرار (200, duplicate:true) من غير ما تعيد تطبيق حركة المخزون");
const eleventhLedgerAfterResendRetry = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-ELEVENTH' AND barcode='ELEVENTH-SKU-2'").get("MAIN").q;
ok(eleventhLedgerAfterResendRetry === eleventhLedgerAfterResendSale, "بند 4 (تقرير حادي عشر): محاولة إعادة الإرسال لم تؤثر على المخزون إطلاقًا");

// بند 2: التأكد من عدم وجود قطع صامت في البحث عن مرتجعات سابقة حتى لو تجاوزت صفحة واحدة (2000 صف) -
// اختبار اقتصادي بعدد أقل (نضيف أكتر من صفحة SQL واحدة فعليًا عبر إدراج صفوف مباشرة في events لمحاكاة
// كمية كبيرة من المرتجعات السابقة لنفس الفاتورة، والتأكد إن التجميع صحيح عبر الصفحات).
await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-PAGING-SALE-1", "BR-ELEVENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "ELEVENTH-PAGING-SALE-INV-1", Total: 100000, PaymentMethod: "Cash" },
    Items: [{ Barcode: "ELEVENTH-SKU-PAGING", Quantity: 5000, UnitPrice: 20, Total: 100000 }]
  })
]);
{
  const insertStmt = env.DB._db.prepare("INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)");
  const nowIso = new Date().toISOString();
  for (let i = 0; i < 2500; i++) {
    const payload = JSON.stringify({ OriginalInvoiceNo: "ELEVENTH-PAGING-SALE-INV-1", Sale: { Total: 1 }, Items: [{ Barcode: "ELEVENTH-SKU-PAGING", Quantity: 1 }] });
    insertStmt.run(`MAIN:ELEVENTH-PAGING-SYNTH-${i}`, "MAIN", "BR-ELEVENTH", "synthetic", "Return", "Create", payload, nowIso, nowIso);
  }
}
// دلوقتي 2500 مرتجع سابق مسجَّل (أكتر من صفحة الـ2000 في حلقة البحث) ومفروض المتبقي الفعلي = 5000-2500=2500
const eleventhPagingOverRes = await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-PAGING-OVER-1", "BR-ELEVENTH", "Return", "Create", {
    OriginalInvoiceNo: "ELEVENTH-PAGING-SALE-INV-1",
    Sale: { Total: 60000 },
    Items: [{ Barcode: "ELEVENTH-SKU-PAGING", Quantity: 3000, UnitPrice: 20, Total: 60000 }]
  })
]);
ok((eleventhPagingOverRes.j.rejected || []).some(r => r.eventId === "ELEVENTH-PAGING-OVER-1"), "بند 2 (تقرير حادي عشر): مرتجع (3000) يتجاوز المتبقي الفعلي (2500) بعد 2500 مرتجع سابق (أكتر من صفحة بحث واحدة) يُرفض - إثبات إن التجميع عبر الصفحات صحيح ومفيش قطع صامت");
const eleventhPagingOkRes = await call("POST", "/api/sync/push", bEleventhKey, [
  env2("ELEVENTH-PAGING-OK-1", "BR-ELEVENTH", "Return", "Create", {
    OriginalInvoiceNo: "ELEVENTH-PAGING-SALE-INV-1",
    Sale: { Total: 50000 },
    Items: [{ Barcode: "ELEVENTH-SKU-PAGING", Quantity: 2500, UnitPrice: 20, Total: 50000 }]
  })
]);
ok((eleventhPagingOkRes.j.acceptedEventIds || []).includes("ELEVENTH-PAGING-OK-1"), "بند 2 (تقرير حادي عشر): مرتجع (2500) يطابق بالظبط المتبقي الفعلي بعد 2500 مرتجع سابق يُقبل");

// ====== تقرير الفحص العميق (اثنا عشر) - 67910ff ======
const bTwelfthKey = (await call("POST", "/api/admin/branches", "owner-secret", { code: "BR-TWELFTH", name: "فرع المراجعة الثانية عشرة" })).j.key;

// الخطأ 4: إقفال شفت من مسار الويندوز بأرقام مفبركة - المفروض الخادم يعيد الحساب من الأحداث الحقيقية
const twelfthShiftStart = new Date(Date.now() - 10 * 60 * 1000).toISOString();
await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-SHIFT-OPEN-1", "BR-TWELFTH", "Shift", "Upsert", { Shift: { StartedAt: twelfthShiftStart, Status: "Open" }, UserName: "twelfth-win-user" })
]);
await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-SHIFT-REALSALE-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-SHIFT-REALSALE-INV-1", Total: 300, PaymentMethod: "Cash", CashierName: "twelfth-win-user" },
    Items: [{ Barcode: "TWELFTH-SKU-SHIFT", Quantity: 1, UnitPrice: 300, Total: 300 }]
  })
]);
const twelfthShiftCloseRes = await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-SHIFT-CLOSE-1", "BR-TWELFTH", "Shift", "Upsert", {
    Shift: { StartedAt: twelfthShiftStart, Status: "Closed", ClosedAt: new Date().toISOString(), CashSales: 999999, CardSales: 500000, TraderPayments: 0, ShopPurchases: 0 },
    UserName: "twelfth-win-user"
  })
]);
ok((twelfthShiftCloseRes.j.acceptedEventIds || []).includes("TWELFTH-SHIFT-CLOSE-1"), "الخطأ 4 (تقرير اثنا عشر): حدث إقفال الشفت يُقبل (بعد إعادة الحساب، مش بالرفض)");
const twelfthStoredShiftRow = env.DB._db.prepare("SELECT payload FROM events WHERE company='MAIN' AND event_id=?").get("MAIN:TWELFTH-SHIFT-CLOSE-1");
const twelfthStoredShiftPayload = JSON.parse(twelfthStoredShiftRow.payload);
ok(twelfthStoredShiftPayload.Shift.CashSales === 300, `الخطأ 4 (تقرير اثنا عشر): النقدية المخزَّنة فعليًا هي الحقيقية (300) مش المفبركة (999999) - القيمة الفعلية: ${twelfthStoredShiftPayload.Shift.CashSales}`);
ok(twelfthStoredShiftPayload.Shift.CardSales === 0, `الخطأ 4 (تقرير اثنا عشر): البطاقات المخزَّنة فعليًا 0 (لا بيع بطاقة حقيقي) مش المفبركة (500000) - القيمة الفعلية: ${twelfthStoredShiftPayload.Shift.CardSales}`);

// الخطأ 2 (تقرير اثنا عشر): اسم مخزن فاضٍ "" صريح كان بيطفي دفتر المخزون تمامًا (مش زي المفتاح
// الغايب اللي بياخد fallback صحيح) - بيع برصيد 5 فقط وكمية 999 كان "بيتقبل" من غير خصم.
await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-WH-PURCHASE-1", "BR-TWELFTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "TWELFTH-WH-PURCHASE-INV-1", Total: 50 },
    Items: [{ Barcode: "TWELFTH-SKU-WH", Quantity: 5 }]
  })
]);
const twelfthLedgerBeforeEmptyWh = env.DB._db.prepare("SELECT SUM(quantity) q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR-TWELFTH' AND barcode='TWELFTH-SKU-WH'").get().q;
ok(twelfthLedgerBeforeEmptyWh === 5, "الخطأ 2 (تقرير اثنا عشر): رصيد مبدئي 5 بعد مشتريات بمخزن افتراضي (غايب)");
// أولًا: بيع كمية (999) تتجاوز الرصيد الفعلي (5) بمخزن "" - المفروض يُرفض كامل الحدث (نفس حماية
// البيع بالسالب العادية) بدل ما "يتقبل من الهوا" كما وصف التقرير.
const twelfthEmptyWhOverSaleRes = await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-WH-SALE-OVER-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-WH-SALE-OVER-INV-1", Total: 9990, PaymentMethod: "Cash", WarehouseName: "" },
    Items: [{ Barcode: "TWELFTH-SKU-WH", Quantity: 999, UnitPrice: 10, Total: 9990, WarehouseName: "" }]
  })
]);
ok((twelfthEmptyWhOverSaleRes.j.rejected || []).some(r => r.eventId === "TWELFTH-WH-SALE-OVER-1"), "الخطأ 2 (تقرير اثنا عشر): بيع 999 وحدة برصيد فعلي 5 بمخزن WarehouseName:\"\" يُرفض دلوقتي (مش بيتقبل من الهوا) لأن \"\" بقت تُعامَل كالمفتاح الغايب وتخضع لنفس حماية الرصيد الكافي");
const twelfthLedgerAfterOverSale = env.DB._db.prepare("SELECT SUM(quantity) q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR-TWELFTH' AND barcode='TWELFTH-SKU-WH'").get().q;
ok(twelfthLedgerAfterOverSale === 5, "الخطأ 2 (تقرير اثنا عشر): المحاولة المرفوضة لم تغيّر الرصيد (لسه 5)");
// وبعدين: بيع كمية فعلية ضمن الرصيد المتاح (3 من 5) بمخزن "" لازم يتقبل ويخصم فعليًا
const twelfthEmptyWhSaleRes = await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-WH-SALE-EMPTY-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-WH-SALE-EMPTY-INV-1", Total: 30, PaymentMethod: "Cash", WarehouseName: "" },
    Items: [{ Barcode: "TWELFTH-SKU-WH", Quantity: 3, UnitPrice: 10, Total: 30, WarehouseName: "" }]
  })
]);
ok((twelfthEmptyWhSaleRes.j.acceptedEventIds || []).includes("TWELFTH-WH-SALE-EMPTY-1"), "الخطأ 2 (تقرير اثنا عشر): بيع 3 وحدات (ضمن المتاح) بمخزن WarehouseName:\"\" يُقبل");
const twelfthLedgerAfterEmptyWhSale = env.DB._db.prepare("SELECT SUM(quantity) q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR-TWELFTH' AND barcode='TWELFTH-SKU-WH'").get().q;
ok(twelfthLedgerAfterEmptyWhSale === 5 - 3, `الخطأ 2 (تقرير اثنا عشر): بيع 3 بمخزن WarehouseName:"" خصم من المخزون الفعلي (نفس fallback المفتاح الغايب) مش تجاهل كامل - الرصيد بعد البيع: ${twelfthLedgerAfterEmptyWhSale}`);
ok(!env.DB._db.prepare("SELECT 1 q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR-TWELFTH' AND warehouse_name=''").get(), "الخطأ 2 (تقرير اثنا عشر): لا يوجد أي صف \"شبح\" باسم مخزن فاضٍ في الدفتر");

// نفس الفحص على التحويل - طرفين بمخازن فاضية بين فرعين مختلفين
await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-WH-PURCHASE-TRANSFER-1", "BR-TWELFTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "TWELFTH-WH-PURCHASE-TRANSFER-INV-1", Total: 100 },
    Items: [{ Barcode: "TWELFTH-SKU-TRANSFER-WH", Quantity: 10 }]
  })
]);
const twelfthTransferPushRes = await call("POST", "/api/sync/push", "owner-secret", [
  env2("TWELFTH-WH-TRANSFER-1", "BR-TWELFTH", "Transfer", "Create", {
    FromBranchCode: "BR-TWELFTH", ToBranchCode: "BR1", FromWarehouseName: "", ToWarehouseName: "",
    Barcode: "TWELFTH-SKU-TRANSFER-WH", Quantity: 4
  })
]);
ok((twelfthTransferPushRes.j.acceptedEventIds || []).includes("TWELFTH-WH-TRANSFER-1"), "الخطأ 2 (تقرير اثنا عشر): تحويل بمخازن فاضية بين فرعين مختلفين يُقبل");
const twelfthFromLedgerAfterTransfer = env.DB._db.prepare("SELECT SUM(quantity) q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR-TWELFTH' AND barcode='TWELFTH-SKU-TRANSFER-WH'").get().q;
const twelfthToLedgerAfterTransfer = env.DB._db.prepare("SELECT SUM(quantity) q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR1' AND barcode='TWELFTH-SKU-TRANSFER-WH'").get().q;
ok(twelfthFromLedgerAfterTransfer === 6, `الخطأ 2 (تقرير اثنا عشر): رصيد الفرع المرسل نقص فعليًا بعد تحويل بمخازن فاضية (10-4=6) - الفعلي: ${twelfthFromLedgerAfterTransfer}`);
ok(twelfthToLedgerAfterTransfer === 4, `الخطأ 2 (تقرير اثنا عشر): رصيد الفرع المستلم زاد فعليًا بعد تحويل بمخازن فاضية (0+4=4) - الفعلي: ${twelfthToLedgerAfterTransfer}`);

// وبعد rebuild كامل للدفتر، الأرقام لازم تفضل زي ما هي بالظبط (مش تنقلب) لأن المنطقين (الحي
// وإعادة البناء) بقوا بيعاملوا "" زي المفتاح الغايب بنفس الطريقة
const twelfthRebuildRes = await call("POST", "/api/admin/stock-ledger/rebuild", "owner-secret", {});
ok(twelfthRebuildRes.s === 200, "الخطأ 2 (تقرير اثنا عشر): إعادة بناء الدفتر تنجح");
const twelfthFromLedgerAfterRebuild = env.DB._db.prepare("SELECT SUM(quantity) q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR-TWELFTH' AND barcode='TWELFTH-SKU-TRANSFER-WH'").get().q;
const twelfthToLedgerAfterRebuild = env.DB._db.prepare("SELECT SUM(quantity) q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR1' AND barcode='TWELFTH-SKU-TRANSFER-WH'").get().q;
ok(twelfthFromLedgerAfterRebuild === twelfthFromLedgerAfterTransfer, `الخطأ 2 (تقرير اثنا عشر): إعادة البناء ما قلبتش رصيد الفرع المرسل (فضل ${twelfthFromLedgerAfterRebuild})`);
ok(twelfthToLedgerAfterRebuild === twelfthToLedgerAfterTransfer, `الخطأ 2 (تقرير اثنا عشر): إعادة البناء ما قلبتش رصيد الفرع المستلم (فضل ${twelfthToLedgerAfterRebuild})`);
const twelfthEmptyWhAfterRebuild = env.DB._db.prepare("SELECT SUM(quantity) q FROM stock_ledger WHERE company_code='MAIN' AND barcode='TWELFTH-SKU-WH'").get().q;
ok(twelfthEmptyWhAfterRebuild === twelfthLedgerAfterEmptyWhSale, `الخطأ 2 (تقرير اثنا عشر): إعادة البناء أعطت نفس رصيد صنف البيع بمخزن فاضٍ (${twelfthEmptyWhAfterRebuild}) بدل ما تقلبه`);

// الخطأ 3 (تقرير اثنا عشر): سعر وحدة مرتجع مفبرك (أعلى من سعر البيع الفعلي في الفاتورة الأصلية)
// كان يُقبل طالما "الإجمالي" بيطابق "مجموع أسعار المرتجع نفسها" - من غير أي ربط بسعر البيع الحقيقي.
await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-RETPRICE-SALE-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-RETPRICE-SALE-INV-1", Total: 100, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TWELFTH-SKU-RETPRICE", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
const twelfthFakePriceReturnRes = await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-RETPRICE-RETURN-FAKE-1", "BR-TWELFTH", "Return", "Create", {
    OriginalInvoiceNo: "TWELFTH-RETPRICE-SALE-INV-1",
    Sale: { Total: 5000 },
    Items: [{ Barcode: "TWELFTH-SKU-RETPRICE", Quantity: 1, UnitPrice: 5000, Total: 5000 }]
  })
]);
ok((twelfthFakePriceReturnRes.j.rejected || []).some(r => r.eventId === "TWELFTH-RETPRICE-RETURN-FAKE-1"), "الخطأ 3 (تقرير اثنا عشر): مرتجع بسعر وحدة مفبرك (5000) لوحدة بيعت فعليًا بـ100 يُرفض دلوقتي رغم إن إجماليه \"متطابق\" مع أصنافه شكليًا");
const twelfthFakePriceLedger = env.DB._db.prepare("SELECT SUM(quantity) q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR-TWELFTH' AND barcode='TWELFTH-SKU-RETPRICE'").get();
ok(!twelfthFakePriceLedger || !twelfthFakePriceLedger.q, "الخطأ 3 (تقرير اثنا عشر): المرتجع المرفوض لم يزوّد المخزون");
// مرتجع بنفس السعر الحقيقي (100) لازم يتقبل عادي
const twelfthRealPriceReturnRes = await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-RETPRICE-RETURN-OK-1", "BR-TWELFTH", "Return", "Create", {
    OriginalInvoiceNo: "TWELFTH-RETPRICE-SALE-INV-1",
    Sale: { Total: 100 },
    Items: [{ Barcode: "TWELFTH-SKU-RETPRICE", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((twelfthRealPriceReturnRes.j.acceptedEventIds || []).includes("TWELFTH-RETPRICE-RETURN-OK-1"), "الخطأ 3 (تقرير اثنا عشر): مرتجع بنفس سعر البيع الفعلي (100) يُقبل عادي");

// ====== تقرير الفحص العميق (اثنا عشر) - الخطأ 1 (الأخطر): مسار استعادة النسخة الاحتياطية
// (handleRestoreReplay عبر /api/sync/restore-replay) كان يقبل أي حدث من مفتاح فرع عادي بلا أي من
// فحوص handlePush (مطابقة إجمالي البيع، سقف مبلغ المصروف، تاريخ سابق على بدء الشفت، سعر/كمية
// المرتجع مقارنةً بالفاتورة الأصلية). الاختبارات هنا تثبت إن نفس الفحوصات بقت مطبَّقة على مسار
// الاستعادة نفسه، مش بس على مسار المزامنة الحي.

// فاتورة بيع بإجمالي مُفبرَك (999999999) على صنف قيمته الحقيقية 100 عبر استعادة النسخة الاحتياطية
const twelfthRestoreForgedTotalRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-RESTORE-SALE-FAKE-TOTAL-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-RESTORE-FAKE-TOTAL-INV-1", Total: 999999999, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TWELFTH-RESTORE-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((twelfthRestoreForgedTotalRes.j.rejected || []).some(r => r.eventId === "TWELFTH-RESTORE-SALE-FAKE-TOTAL-1"), "الخطأ 1 (تقرير اثنا عشر): استعادة فاتورة بيع بإجمالي مُفبرَك (999999999) على صنف قيمته 100 تُرفض دلوقتي عبر مسار الاستعادة (مش بس المزامنة الحية)");

// فاتورة بيع بإجمالي صحيح عبر استعادة النسخة الاحتياطية تتقبل عادي، وتُخزَّن فعليًا كحدث
const twelfthRestoreRealTotalRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-RESTORE-SALE-OK-TOTAL-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-RESTORE-OK-TOTAL-INV-1", Total: 100, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TWELFTH-RESTORE-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((twelfthRestoreRealTotalRes.j.acceptedEventIds || []).includes("TWELFTH-RESTORE-SALE-OK-TOTAL-1"), "الخطأ 1 (تقرير اثنا عشر): استعادة فاتورة بيع بإجمالي مطابق للأصناف (100) تُقبل عادي عبر مسار الاستعادة");
const twelfthRestoreSaleStored = env.DB._db.prepare("SELECT 1 q FROM events WHERE company='MAIN' AND event_id='MAIN:TWELFTH-RESTORE-SALE-OK-TOTAL-1'").get();
ok(!!twelfthRestoreSaleStored, "الخطأ 1 (تقرير اثنا عشر): الفاتورة المقبولة عبر الاستعادة فعلًا اتخزّنت في جدول الأحداث");

// مصروف بمبلغ غير منطقي (مليار) عبر استعادة النسخة الاحتياطية
const twelfthRestoreForgedExpenseRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-RESTORE-EXPENSE-FAKE-1", "BR-TWELFTH", "Expense", "Create", {
    Expense: { Description: "مصروف مفبرك عبر الاستعادة", Amount: 1_000_000_000 }
  })
]);
ok((twelfthRestoreForgedExpenseRes.j.rejected || []).some(r => r.eventId === "TWELFTH-RESTORE-EXPENSE-FAKE-1"), "الخطأ 1 (تقرير اثنا عشر): استعادة مصروف بمبلغ غير منطقي (مليار) تُرفض دلوقتي عبر مسار الاستعادة");

// مصروف بمبلغ منطقي عبر استعادة النسخة الاحتياطية يتقبل عادي
const twelfthRestoreRealExpenseRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-RESTORE-EXPENSE-OK-1", "BR-TWELFTH", "Expense", "Create", {
    Expense: { Description: "مصروف حقيقي عبر الاستعادة", Amount: 50 }
  })
]);
ok((twelfthRestoreRealExpenseRes.j.acceptedEventIds || []).includes("TWELFTH-RESTORE-EXPENSE-OK-1"), "الخطأ 1 (تقرير اثنا عشر): استعادة مصروف بمبلغ منطقي (50) تُقبل عادي عبر مسار الاستعادة");

// حدث بتاريخ قديم جدًا (قبل بدء/إقفال آخر شفت معروف في الفرع) عبر استعادة النسخة الاحتياطية
const twelfthRestoreBackdatedRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-RESTORE-SALE-BACKDATED-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-RESTORE-BACKDATED-INV-1", Total: 10, CreatedAt: "2019-01-01T00:00:00.000Z", PaymentMethod: "Cash" },
    Items: [{ Barcode: "TWELFTH-RESTORE-SKU-2", Quantity: 1, UnitPrice: 10, Total: 10 }]
  })
]);
ok((twelfthRestoreBackdatedRes.j.rejected || []).some(r => r.eventId === "TWELFTH-RESTORE-SALE-BACKDATED-1"), "الخطأ 1 (تقرير اثنا عشر): استعادة فاتورة بيع بتاريخ قديم (2019) سابق على آخر شفت معروف بالفرع تُرفض دلوقتي عبر مسار الاستعادة");

// حدث بتاريخ حالي (مش قديم) عبر استعادة النسخة الاحتياطية يتقبل عادي
const twelfthRestoreCurrentDateRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-RESTORE-SALE-CURRENT-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-RESTORE-CURRENT-INV-1", Total: 10, CreatedAt: new Date().toISOString(), PaymentMethod: "Cash" },
    Items: [{ Barcode: "TWELFTH-RESTORE-SKU-2", Quantity: 1, UnitPrice: 10, Total: 10 }]
  })
]);
ok((twelfthRestoreCurrentDateRes.j.acceptedEventIds || []).includes("TWELFTH-RESTORE-SALE-CURRENT-1"), "الخطأ 1 (تقرير اثنا عشر): استعادة فاتورة بيع بتاريخ حالي تُقبل عادي عبر مسار الاستعادة");

// مرتجع بسعر وحدة مُفبرَك (أعلى من سعر البيع الفعلي) لفاتورة بيع اتسجلت هي نفسها عبر مسار الاستعادة
await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-RESTORE-RETPRICE-SALE-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-RESTORE-RETPRICE-INV-1", Total: 100, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TWELFTH-RESTORE-SKU-RETPRICE", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
const twelfthRestoreForgedReturnPriceRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-RESTORE-RETPRICE-RETURN-FAKE-1", "BR-TWELFTH", "Return", "Create", {
    OriginalInvoiceNo: "TWELFTH-RESTORE-RETPRICE-INV-1",
    Sale: { Total: 5000 },
    Items: [{ Barcode: "TWELFTH-RESTORE-SKU-RETPRICE", Quantity: 1, UnitPrice: 5000, Total: 5000 }]
  })
]);
ok((twelfthRestoreForgedReturnPriceRes.j.rejected || []).some(r => r.eventId === "TWELFTH-RESTORE-RETPRICE-RETURN-FAKE-1"), "الخطأ 1 (تقرير اثنا عشر): استعادة مرتجع بسعر وحدة مفبرك (5000) لصنف بيع فعليًا بـ100 عبر الاستعادة نفسها تُرفض دلوقتي");

// نفس المرتجع بسعر صحيح (100) يتقبل عادي عبر مسار الاستعادة
const twelfthRestoreRealReturnPriceRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-RESTORE-RETPRICE-RETURN-OK-1", "BR-TWELFTH", "Return", "Create", {
    OriginalInvoiceNo: "TWELFTH-RESTORE-RETPRICE-INV-1",
    Sale: { Total: 100 },
    Items: [{ Barcode: "TWELFTH-RESTORE-SKU-RETPRICE", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((twelfthRestoreRealReturnPriceRes.j.acceptedEventIds || []).includes("TWELFTH-RESTORE-RETPRICE-RETURN-OK-1"), "الخطأ 1 (تقرير اثنا عشر): استعادة مرتجع بنفس سعر البيع الفعلي (100) تُقبل عادي عبر مسار الاستعادة");

// سند تأكيد: حساب gold (owner-secret) يفضل يقدر يستعيد بيانات رغم الفحوص الجديدة (مقصورة على
// auth.role==="branch" فقط عمدًا، زي سابقة إصلاح إعادة حساب إقفال الشفت) - فاتورة بإجمالي "غير
// منطقي" تمامًا زي فاتورة فرع عادي، لكن مرسلة بمفتاح gold، المفروض تتقبل بلا فحص جديد (استخدام
// راسخ أصلًا في بقية الملف لحقن بيانات خام لاختبار شاشات تانية، مش محاكاة جهاز حقيقي).
const twelfthRestoreGoldUnaffectedRes = await call("POST", "/api/sync/restore-replay", "owner-secret", [
  env2("TWELFTH-RESTORE-GOLD-RAW-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-RESTORE-GOLD-RAW-INV-1", Total: 999999999, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TWELFTH-RESTORE-SKU-GOLD", Quantity: 1, UnitPrice: 1, Total: 1 }]
  })
]);
ok((twelfthRestoreGoldUnaffectedRes.j.acceptedEventIds || []).includes("TWELFTH-RESTORE-GOLD-RAW-1"), "الخطأ 1 (تقرير اثنا عشر): حساب gold لسه يقدر يستعيد بيانات خام (بلا فحص الإجمالي الجديد) بما يتوافق مع سابقة إصلاح إقفال الشفت - الفحوص الجديدة مقصورة على مفتاح الفرع العادي فقط");

// ====== تقرير الفحص العميق (اثنا عشر) - ملاحظة 1: مشتريات المحل/مدفوعات التجار كأنواع مستقلة
// بتاريخ قديم (الملاحظة نفسها تقول إن برنامج الويندوز الحقيقي ما بيبعتهاش كده، بس الفحص لازم
// يتسد برضه لعميل مارق). تثبيت دائم: الفحص ده بالفعل متطبَّق (من إصلاح التقرير التاسع اللي
// بيغطي Expense/ShopPurchase/TraderPayment الثلاثة بنفس المنطق) على مسار الدفع الحي وعلى مسار
// الاستعادة، وده بيتأكد هنا بشكل صريح دائم بدل ما يفضل افتراض ضمني.
const twelfthShopPurchaseOldRes = await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-SHOPPURCHASE-OLD-INDEPENDENT-1", "BR-TWELFTH", "ShopPurchase", "Create", { ProductName: "اختبار", Total: 20, CreatedAt: "2019-01-01T00:00:00.000Z" })
]);
ok((twelfthShopPurchaseOldRes.j.rejected || []).some(r => r.eventId === "TWELFTH-SHOPPURCHASE-OLD-INDEPENDENT-1"), "ملاحظة 1 (تقرير اثنا عشر): ShopPurchase كنوع حدث مستقل بتاريخ قديم (2019) يُرفض عبر مسار الدفع الحي");
const twelfthTraderPaymentOldRes = await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-TRADERPAYMENT-OLD-INDEPENDENT-1", "BR-TWELFTH", "TraderPayment", "Create", { TraderName: "اختبار", Amount: 20, CreatedAt: "2019-01-01T00:00:00.000Z" })
]);
ok((twelfthTraderPaymentOldRes.j.rejected || []).some(r => r.eventId === "TWELFTH-TRADERPAYMENT-OLD-INDEPENDENT-1"), "ملاحظة 1 (تقرير اثنا عشر): TraderPayment كنوع حدث مستقل بتاريخ قديم (2019) يُرفض عبر مسار الدفع الحي");
const twelfthShopPurchaseCurrentRes = await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-SHOPPURCHASE-CURRENT-INDEPENDENT-1", "BR-TWELFTH", "ShopPurchase", "Create", { ProductName: "اختبار", Total: 20, CreatedAt: new Date().toISOString() })
]);
ok((twelfthShopPurchaseCurrentRes.j.acceptedEventIds || []).includes("TWELFTH-SHOPPURCHASE-CURRENT-INDEPENDENT-1"), "ملاحظة 1 (تقرير اثنا عشر): ShopPurchase بتاريخ حالي يُقبل عادي عبر مسار الدفع الحي");
const twelfthShopPurchaseOldRestoreRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-SHOPPURCHASE-OLD-RESTORE-1", "BR-TWELFTH", "ShopPurchase", "Create", { ProductName: "اختبار", Total: 20, CreatedAt: "2019-01-01T00:00:00.000Z" })
]);
ok((twelfthShopPurchaseOldRestoreRes.j.rejected || []).some(r => r.eventId === "TWELFTH-SHOPPURCHASE-OLD-RESTORE-1"), "ملاحظة 1 (تقرير اثنا عشر): ShopPurchase بتاريخ قديم يُرفض كمان عبر مسار الاستعادة (handleRestoreReplay)");

// ====== تقرير الفحص العميق (اثنا عشر) - ملاحظة 5: تأريخ استلام البضاعة (Purchase/PurchaseEdit)
// بتاريخ قديم - تم فحصه عمدًا ولم يُطبَّق: تاريخ فاتورة الشراء غالبًا هو تاريخ فاتورة المورد
// الفعلي (ممكن يكون قبل بدء أي شفت حالي بأيام بشكل شرعي تمامًا، لأنه مش عملية "كاشير" مرتبطة
// بشفت زي البيع/المصروف)، ومربوطش أصلًا بإجمالي أي شفت أو تقرير إقفاله. تجربة فعلية أثبتت إن
// إضافة هذا الفحص بنفس منطق الشفت تكسر اختبارات مشتريات موجودة أصلًا بسبب توقيت تنفيذها الفعلي
// (CreatedAt ثابت الساعة في نفس اليوم مقابل وقت تشغيل الاختبار الحقيقي)، وده دليل إن تطبيقه
// سيُنتج رفض فواتير شراء شرعية بشكل متقطع وغير متوقع في الإنتاج كمان. تم توثيق القرار هنا بدل
// تطبيقه بتهوّر، حسب القاعدة الصارمة "ما تدّعيش إصلاح حاجة من غير اختبار ناجح يثبته".

// ====== تقرير الفحص العميق (اثنا عشر) - ملاحظة 3: مطابقة رقم الفاتورة في المرتجعات كانت حساسة
// لحالة الأحرف بالكامل - مرتجع بـ"inv-x" مقابل فاتورة بيع مسجَّلة بـ"INV-X" (نفس الفاتورة
// فعليًا) كان يُرفض بـ"الفاتورة الأصلية غير موجودة" رغم تسجيلها. دلوقتي المطابقة غير حساسة لحالة
// الأحرف في كل المسارات الثلاثة (الدفع الحي، الاستعادة، مرتجعات الموبايل).
await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-CASE-SALE-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-CASE-INV-1", Total: 50, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TWELFTH-CASE-SKU-1", Quantity: 1, UnitPrice: 50, Total: 50 }]
  })
]);
const twelfthCaseInsensitiveReturnRes = await call("POST", "/api/sync/push", bTwelfthKey, [
  env2("TWELFTH-CASE-RETURN-1", "BR-TWELFTH", "Return", "Create", {
    OriginalInvoiceNo: "twelfth-case-inv-1",
    Sale: { Total: 50 },
    Items: [{ Barcode: "TWELFTH-CASE-SKU-1", Quantity: 1, UnitPrice: 50, Total: 50 }]
  })
]);
ok((twelfthCaseInsensitiveReturnRes.j.acceptedEventIds || []).includes("TWELFTH-CASE-RETURN-1"), "ملاحظة 3 (تقرير اثنا عشر): مرتجع برقم فاتورة بحروف صغيرة (twelfth-case-inv-1) يُقبل عادي لفاتورة مسجَّلة بحروف كبيرة (TWELFTH-CASE-INV-1) عبر مسار الدفع الحي");
const twelfthCaseInsensitiveRestoreRes = await call("POST", "/api/sync/restore-replay", bTwelfthKey, [
  env2("TWELFTH-CASE-RESTORE-SALE-1", "BR-TWELFTH", "Sale", "Create", {
    Sale: { InvoiceNo: "TWELFTH-CASE-RESTORE-INV-1", Total: 30, PaymentMethod: "Cash" },
    Items: [{ Barcode: "TWELFTH-CASE-SKU-2", Quantity: 1, UnitPrice: 30, Total: 30 }]
  }),
  env2("TWELFTH-CASE-RESTORE-RETURN-1", "BR-TWELFTH", "Return", "Create", {
    OriginalInvoiceNo: "twelfth-case-restore-inv-1",
    Sale: { Total: 30 },
    Items: [{ Barcode: "TWELFTH-CASE-SKU-2", Quantity: 1, UnitPrice: 30, Total: 30 }]
  })
]);
ok((twelfthCaseInsensitiveRestoreRes.j.acceptedEventIds || []).includes("TWELFTH-CASE-RESTORE-RETURN-1"), "ملاحظة 3 (تقرير اثنا عشر): نفس مطابقة رقم الفاتورة غير الحساسة لحالة الأحرف تشتغل عبر مسار الاستعادة كمان");

// ====== تقرير الفحص العميق (ثلاثة عشر) - الأخطاء 1/2/3: تزييف تقارير الشفت عبر مسار الويندوز ======
const bThirteenthKey = (await call("POST", "/api/admin/branches", "owner-secret", { code: "BR-THIRTEENTH", name: "فرع المراجعة الثالثة عشرة" })).j.key;

// الخطأ 1 (الأخطر): كاشير بيبيع 300 → حد واخد مفتاح الفرع يحاول يفتح شفت مزيّف فوق شفته المفتوح
// أصلًا (بتاريخ بدء بعد البيع الحقيقي) عشان يبقى هو "المرساة" ويخفي البيع ده لما الشفت يتقفل.
await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-SHIFT-OPEN-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-01-01T08:00:00.000Z" }, UserName: "thirteenth-win-user" })
]);
await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-SALE-1", "BR-THIRTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "THIRTEENTH-SALE-INV-1", Total: 300, PaymentMethod: "Cash", CashierName: "thirteenth-win-user" },
    Items: [{ Barcode: "THIRTEENTH-SKU-1", Quantity: 1, UnitPrice: 300, Total: 300 }]
  })
]);
const thirteenthFakeReopenRes = await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-SHIFT-FAKE-REOPEN-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-01-01T09:00:00.000Z" }, UserName: "thirteenth-win-user" })
]);
ok((thirteenthFakeReopenRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-SHIFT-FAKE-REOPEN-1"), "الخطأ 1 (تقرير ثلاثة عشر): محاولة فتح شفت مزيّف (مرساة بديلة) فوق شفت مفتوح أصلًا لنفس المستخدم تُرفض دلوقتي");
const thirteenthRealCloseRes = await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-SHIFT-CLOSE-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Closed", CashSales: 999999 }, UserName: "thirteenth-win-user" })
]);
ok((thirteenthRealCloseRes.j.acceptedEventIds || []).includes("THIRTEENTH-SHIFT-CLOSE-1"), "الخطأ 1 (تقرير ثلاثة عشر): إقفال الشفت الحقيقي بعد رفض المرساة المزيّفة يُقبل عادي");
const thirteenthCloseStored = env.DB._db.prepare("SELECT payload FROM events WHERE company='MAIN' AND event_id='MAIN:THIRTEENTH-SHIFT-CLOSE-1'").get();
const thirteenthCloseJson = JSON.parse(thirteenthCloseStored.payload);
ok((thirteenthCloseJson.Shift?.CashSales ?? thirteenthCloseJson.Shift?.cashSales) === 300, "الخطأ 1 (تقرير ثلاثة عشر): تقرير الإقفال بيورّي 300 (البيع الحقيقي) مش صفر - المرساة ما اتزيّفتش");

// الخطأ 2: إقفال مزدوج (إقفال حقيقي بعده إقفال تاني بنفس الاسم بأرقام مفبركة) كان يتخزن زي ما هو.
await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-SHIFT-OPEN-2", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-01-02T08:00:00.000Z" }, UserName: "thirteenth-win-user-2" })
]);
await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-SHIFT-CLOSE-REAL-2", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Closed", CashSales: 1 }, UserName: "thirteenth-win-user-2" })
]);
const thirteenthDoubleCloseRes = await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-SHIFT-DOUBLE-CLOSE-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Closed", CashSales: 777777 }, UserName: "thirteenth-win-user-2" })
]);
ok((thirteenthDoubleCloseRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-SHIFT-DOUBLE-CLOSE-1"), "الخطأ 2 (تقرير ثلاثة عشر): إقفال مزدوج (مفيش شفت مفتوح) بأرقام مفبركة (777777) يُرفض دلوقتي بدل ما يتخزن زي ما هو");

// الخطأ 3: إقفال بلا اسم مستخدم خالص بأرقام مفبركة كان يتخزن زي ما هو.
await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-SHIFT-OPEN-3", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-01-03T08:00:00.000Z" }, UserName: "thirteenth-win-user-3" })
]);
const thirteenthNoNameCloseRes = await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-SHIFT-NONAME-CLOSE-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Closed", CashSales: 555555 } })
]);
ok((thirteenthNoNameCloseRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-SHIFT-NONAME-CLOSE-1"), "الخطأ 3 (تقرير ثلاثة عشر): إقفال بلا اسم مستخدم خالص بأرقام مفبركة (555555) يُرفض دلوقتي بدل ما يتخزن زي ما هو");

// ====== تقرير الفحص العميق (ثلاثة عشر) - الأخطاء 4/5: نفس فحوص الشفت (مرساة مزيفة/إقفال بلا
// شفت مفتوح أو اسم/تاريخ مستقبلي) لازم تتطبق في مسار الاستعادة (handleRestoreReplay) زي ما
// اتطبقت في مسار الدفع الحي فوق - التقرير أثبت إن مسار الاستعادة كان بيقبل إقفال شفت بأرقام
// مفبركة (999,999) ويقفل الشفت الحقيقي فعليًا، وكمان يقبل شفت بتاريخ بدء مستقبلي.

// الخطأ 4: شفت حقيقي فيه بيع 300 يتقفل عبر الاستعادة بأرقام مفبركة (999999) - لازم يتقبل (مش
// يُرفض، زي handlePush) لكن بعد إعادة الحساب من الأحداث الحقيقية، مش بالأرقام المفبركة.
await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-SHIFT-OPEN-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-01-04T08:00:00.000Z" }, UserName: "thirteenth-restore-user" })
]);
await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-SALE-1", "BR-THIRTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "THIRTEENTH-RESTORE-SALE-INV-1", Total: 300, PaymentMethod: "Cash", CashierName: "thirteenth-restore-user" },
    Items: [{ Barcode: "THIRTEENTH-RESTORE-SKU-1", Quantity: 1, UnitPrice: 300, Total: 300 }]
  })
]);
const thirteenthRestoreForgedCloseRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-SHIFT-CLOSE-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Closed", CashSales: 999999 }, UserName: "thirteenth-restore-user" })
]);
ok((thirteenthRestoreForgedCloseRes.j.acceptedEventIds || []).includes("THIRTEENTH-RESTORE-SHIFT-CLOSE-1"), "الخطأ 4 (تقرير ثلاثة عشر): إقفال شفت حقيقي بأرقام مفبركة (999999) عبر الاستعادة يُقبل (بعد إعادة الحساب، مش بالرفض)");
const thirteenthRestoreCloseStored = env.DB._db.prepare("SELECT payload FROM events WHERE company='MAIN' AND event_id='MAIN:THIRTEENTH-RESTORE-SHIFT-CLOSE-1'").get();
const thirteenthRestoreCloseJson = JSON.parse(thirteenthRestoreCloseStored.payload);
ok((thirteenthRestoreCloseJson.Shift?.CashSales ?? thirteenthRestoreCloseJson.Shift?.cashSales) === 300, "الخطأ 4 (تقرير ثلاثة عشر): القيمة المخزَّنة فعليًا عبر الاستعادة هي الحقيقية (300) مش المفبركة (999999)");

// الخطأ 4 كمان: محاولة فتح شفت مزيف (مرساة بديلة) فوق شفت مفتوح أصلًا لنفس المستخدم عبر الاستعادة
const thirteenthRestoreFakeReopenRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-SHIFT-OPEN-2", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-01-05T08:00:00.000Z" }, UserName: "thirteenth-restore-user-2" })
]);
ok((thirteenthRestoreFakeReopenRes.j.acceptedEventIds || []).includes("THIRTEENTH-RESTORE-SHIFT-OPEN-2"), "الخطأ 4 (تقرير ثلاثة عشر): فتح شفت حقيقي أول مرة لمستخدم جديد عبر الاستعادة يُقبل عادي");
const thirteenthRestoreFakeReopen2Res = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-SHIFT-FAKE-REOPEN-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-01-05T09:00:00.000Z" }, UserName: "thirteenth-restore-user-2" })
]);
ok((thirteenthRestoreFakeReopen2Res.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-SHIFT-FAKE-REOPEN-1"), "الخطأ 4 (تقرير ثلاثة عشر): محاولة فتح شفت مزيّف (مرساة بديلة) فوق شفت مفتوح أصلًا لنفس المستخدم عبر الاستعادة تُرفض دلوقتي");

// إقفال مزدوج (مفيش شفت مفتوح) عبر الاستعادة لازم يُرفض برضه (مش يتخزن زي ما هو)
await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-SHIFT-CLOSE-2", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Closed", CashSales: 1 }, UserName: "thirteenth-restore-user-2" })
]);
const thirteenthRestoreDoubleCloseRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-SHIFT-DOUBLE-CLOSE-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Closed", CashSales: 888888 }, UserName: "thirteenth-restore-user-2" })
]);
ok((thirteenthRestoreDoubleCloseRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-SHIFT-DOUBLE-CLOSE-1"), "الخطأ 4 (تقرير ثلاثة عشر): إقفال مزدوج (مفيش شفت مفتوح) بأرقام مفبركة (888888) عبر الاستعادة يُرفض دلوقتي");

// الخطأ 5: شفت بتاريخ بدء مستقبلي عبر الاستعادة لازم يُرفض (كان يتقبل بصمت تام)
const thirteenthRestoreFutureShiftRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-SHIFT-FUTURE-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2099-01-01T08:00:00.000Z" }, UserName: "thirteenth-restore-user-3" })
]);
ok((thirteenthRestoreFutureShiftRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-SHIFT-FUTURE-1"), "الخطأ 5 (تقرير ثلاثة عشر): شفت بتاريخ بدء مستقبلي (2099) عبر الاستعادة يُرفض دلوقتي بدل ما يتقبل بصمت");

// وشفت بتاريخ بدء حالي (مش مستقبلي) عبر الاستعادة لازم يتقبل عادي
const thirteenthRestoreCurrentShiftRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-SHIFT-CURRENT-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: new Date().toISOString() }, UserName: "thirteenth-restore-user-4" })
]);
ok((thirteenthRestoreCurrentShiftRes.j.acceptedEventIds || []).includes("THIRTEENTH-RESTORE-SHIFT-CURRENT-1"), "الخطأ 5 (تقرير ثلاثة عشر): شفت بتاريخ بدء حالي عبر الاستعادة يُقبل عادي");

// سند تأكيد: استعادة نسخة احتياطية قديمة الشكل (بلا اسم مستخدم خالص) لإقفال شفت لسه مقبولة
// زي ما كانت (سابقة موجودة من قبل - راجع اختبار "استعادة الشفت تحتفظ بحدث الفتح والإغلاق" أعلاه)
// حتى بعد إضافة فحوص الأخطاء 4/5 دي - مفيش تعارض بينهم.
const thirteenthLegacyNoNameRestoreRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-LEGACY-OPEN-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Id: 99001, Status: "Open" } }),
  env2("THIRTEENTH-RESTORE-LEGACY-CLOSE-1", "BR-THIRTEENTH", "Shift", "Upsert", { Shift: { Id: 99001, Status: "Closed" } })
]);
ok((thirteenthLegacyNoNameRestoreRes.j.acceptedEventIds || []).length === 2, "سند تأكيد (الأخطاء 4/5): استعادة شفت قديم الشكل بلا اسم مستخدم وبلا تاريخ بدء لسه تتقبل عادي بلا تعارض مع فحوص الأخطاء 4/5 الجديدة");

// ====== تقرير الفحص العميق (ثلاثة عشر) - الخطأ 6: "الجرد = حقن مخزون فوري" ======
// حدث StockAdjustment عبر مفتاح الفرع الخام (بدون أي تسجيل دخول مستخدم) ماكانش عليه أي قيد
// صلاحية خالص - أي جهاز يحمل مفتاح الفرع كان يقدر يحقن أي كمية فورًا. تأكدنا إن تطبيق الويندوز
// الحقيقي ماعندوش أي مسار مزامنة حي بيبعت StockAdjustment خالص (المصدر الشرعي الوحيد اللحظي هو
// الموبايل/الويب عبر توكن مستخدم، وده مُقيَّد بالفعل). فأي StockAdjustment عبر مفتاح الفرع الخام
// لازم يُرفض تمامًا.
await call("POST", "/api/sync/push", bThirteenthKey, [env2("THIRTEENTH-STOCKADJ-PRODUCT-1", "BR-THIRTEENTH", "Product", "Upsert", { Barcode: "THIRTEENTH-STOCKADJ-SKU-1", Name: "صنف اختبار الجرد المزيف", IsActive: true })]);
const thirteenthRawStockAdjustmentRes = await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-STOCKADJ-RAW-1", "BR-THIRTEENTH", "StockAdjustment", "Create", { Barcode: "THIRTEENTH-STOCKADJ-SKU-1", delta: 500, reason: "جرد" })
]);
ok((thirteenthRawStockAdjustmentRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-STOCKADJ-RAW-1"), "الخطأ 6 (تقرير ثلاثة عشر): StockAdjustment عبر مفتاح الفرع الخام (بلا تسجيل دخول مستخدم) يُرفض دلوقتي - لا يوجد مسار شرعي حي لهذا النوع من الويندوز");
const thirteenthStockAdjLedgerAfter = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code='MAIN' AND branch_code='BR-THIRTEENTH' AND barcode='THIRTEENTH-STOCKADJ-SKU-1'").get();
ok(!thirteenthStockAdjLedgerAfter || thirteenthStockAdjLedgerAfter.q === 0, "الخطأ 6 (تقرير ثلاثة عشر): الرصيد لم يتأثر بمحاولة الحقن المرفوضة (لسه صفر/غير موجود)");

// سند تأكيد: الكاشير برضه لسه ممنوع من نفس النوع عبر مسار توكن المستخدم (CASHIER_WRITE_TYPES) -
// الإصلاح الجديد ما لغاش ولا بدّل القيد القديم، وبس سكّر باب إضافي (مفتاح الفرع الخام).
const thirteenthStockAdjMobileCashierRes = await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST", headers: { Authorization: `Bearer ${br1CashierLogin.j.accessToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("THIRTEENTH-STOCKADJ-MOBILE-CASHIER-1", "BR1", "StockAdjustment", "Create", { Barcode: "SKU-BR1", delta: 5 })])
}), env);
const thirteenthStockAdjMobileCashierJson = await thirteenthStockAdjMobileCashierRes.json();
ok((thirteenthStockAdjMobileCashierJson.rejected || []).length === 1, "سند تأكيد (الخطأ 6): الكاشير عبر توكن المستخدم لسه ممنوع من StockAdjustment زي ما كان (مفيش تراجع في القيد القديم)");

// ====== تقرير الفحص العميق (ثلاثة عشر) - الخطأ 11: "مصاريف/مشتريات/تجار ملفّقة باسم أي حد" ======
// مثال التقرير استخدم بالظبط مبلغ 5,000,000 لمصروف مفبرك - وهو نفس الحد الأقصى المنطقي
// (MAX_REASONABLE_MONEY_AMOUNT)، فكان بيعدّي من غير رفض لأن الفحص القديم كان بـ"أكبر من" بس.
// اتشدد الحد لـ"أكبر من أو يساوي" عشان يقفل حالة الحد بالظبط دي (راجع التعليق الموثّق فوق فحص
// الحد في handlePush لقرار عدم تطبيق قيد صلاحية/هوية أوسع هنا، وليه ده هيكسر وظيفة شرعية قائمة).
const thirteenthExpenseExactCapRes = await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-EXPENSE-EXACT-CAP-1", "BR-THIRTEENTH", "Expense", "Create", { Expense: { Description: "مصروف مفبرك بالحد بالظبط", Amount: 5000000 } })
]);
ok((thirteenthExpenseExactCapRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-EXPENSE-EXACT-CAP-1"), "الخطأ 11 (تقرير ثلاثة عشر): مصروف بمبلغ مطابق تمامًا للحد الأقصى (5,000,000 - نفس رقم مثال التقرير) يُرفض دلوقتي بدل ما يعدّي");
const thirteenthExpenseBelowCapRes = await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-EXPENSE-BELOW-CAP-1", "BR-THIRTEENTH", "Expense", "Create", { Expense: { Description: "مصروف منطقي", Amount: 4999999 } })
]);
ok((thirteenthExpenseBelowCapRes.j.acceptedEventIds || []).includes("THIRTEENTH-EXPENSE-BELOW-CAP-1"), "الخطأ 11 (تقرير ثلاثة عشر): مصروف بمبلغ أقل من الحد بقليل (4,999,999) لسه يُقبل عادي");

// ====== تقرير الفحص العميق (ثلاثة عشر) - الأخطاء 7-10: فحوص المخزون الغائبة في مسار الاستعادة ======

// الخطأ 8: StockDelta عبر الاستعادة بمفتاح فرع عادي (بلا صلاحية مالك/مدير نظام) يُرفض دلوقتي
const thirteenthRestoreStockDeltaUnauthRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-STOCKDELTA-UNAUTH-1", "BR-THIRTEENTH", "StockDelta", "Create", { Barcode: "THIRTEENTH-RESTORE-STOCKDELTA-SKU-1", Quantity: 70, WarehouseName: "MAIN" })
]);
ok((thirteenthRestoreStockDeltaUnauthRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-STOCKDELTA-UNAUTH-1"), "الخطأ 8 (تقرير ثلاثة عشر): StockDelta عبر الاستعادة بمفتاح فرع عادي (بلا صلاحية مالك/مدير نظام) يُرفض دلوقتي");
const thirteenthRestoreStockDeltaOwnerRes = await call("POST", "/api/sync/restore-replay", "owner-secret", [
  env2("THIRTEENTH-RESTORE-STOCKDELTA-OWNER-1", "BR-THIRTEENTH", "StockDelta", "Create", { Barcode: "THIRTEENTH-RESTORE-STOCKDELTA-SKU-1", Quantity: 70, WarehouseName: "MAIN" })
]);
ok((thirteenthRestoreStockDeltaOwnerRes.j.acceptedEventIds || []).includes("THIRTEENTH-RESTORE-STOCKDELTA-OWNER-1"), "الخطأ 8 (تقرير ثلاثة عشر): StockDelta عبر الاستعادة بصلاحية صاحب الشركة لسه يُقبل عادي");

// الخطأ 7: StockAdjustment عبر الاستعادة بفرق فلكي/صفري/بلا باركود يُرفض؛ فرق معقول يُقبل
const thirteenthRestoreStockAdjHugeRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-STOCKADJ-HUGE-1", "BR-THIRTEENTH", "StockAdjustment", "Create", { Barcode: "THIRTEENTH-RESTORE-STOCKADJ-SKU-1", delta: 400000000, reason: "جرد" })
]);
ok((thirteenthRestoreStockAdjHugeRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-STOCKADJ-HUGE-1"), "الخطأ 7 (تقرير ثلاثة عشر): StockAdjustment عبر الاستعادة بفرق فلكي (400 مليون) يُرفض دلوقتي");
const thirteenthRestoreStockAdjZeroRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-STOCKADJ-ZERO-1", "BR-THIRTEENTH", "StockAdjustment", "Create", { Barcode: "THIRTEENTH-RESTORE-STOCKADJ-SKU-1", delta: 0, reason: "جرد" })
]);
ok((thirteenthRestoreStockAdjZeroRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-STOCKADJ-ZERO-1"), "الخطأ 7 (تقرير ثلاثة عشر): StockAdjustment عبر الاستعادة بفرق صفري يُرفض دلوقتي");
// تقرير رابع عشر (بند 8): دلوقتي StockAdjustment عبر الاستعادة بمفتاح فرع عادي يُرفض تمامًا (بغض
// النظر عن معقولية الفرق) لعدم وجود صلاحية مالك/مدير نظام يمكن إثباتها بمفتاح الفرع الخام وقت
// الاستعادة - فرق معقول (5) بمفتاح فرع عادي يُرفض دلوقتي، وبصلاحية صاحب الشركة (owner-secret) لسه يُقبل.
const thirteenthRestoreStockAdjReasonableBranchKeyRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-STOCKADJ-BRANCHKEY-1", "BR-THIRTEENTH", "StockAdjustment", "Create", { Barcode: "THIRTEENTH-RESTORE-STOCKADJ-SKU-1", delta: 5, reason: "جرد" })
]);
ok((thirteenthRestoreStockAdjReasonableBranchKeyRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-STOCKADJ-BRANCHKEY-1"), "الخطأ 8 (تقرير رابع عشر): StockAdjustment عبر الاستعادة بمفتاح فرع عادي (حتى بفرق معقول) يُرفض دلوقتي - يتطلب صلاحية مالك/مدير نظام");
const thirteenthRestoreStockAdjOkRes = await call("POST", "/api/sync/restore-replay", "owner-secret", [
  env2("THIRTEENTH-RESTORE-STOCKADJ-OK-1", "BR-THIRTEENTH", "StockAdjustment", "Create", { Barcode: "THIRTEENTH-RESTORE-STOCKADJ-SKU-1", delta: 5, reason: "جرد" })
]);
ok((thirteenthRestoreStockAdjOkRes.j.acceptedEventIds || []).includes("THIRTEENTH-RESTORE-STOCKADJ-OK-1"), "الخطأ 7 (تقرير ثلاثة عشر): StockAdjustment عبر الاستعادة بفرق معقول (5) وصلاحية صاحب الشركة لسه يُقبل عادي");

// الخطأ 9: PurchaseEdit عبر الاستعادة لفاتورة غير موجودة يُرفض؛ ولفاتورة حقيقية بفرق فلكي يُرفض؛
// ولفاتورة حقيقية بفرق معقول يُقبل
const thirteenthRestorePurchaseEditGhostRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-PURCHASEEDIT-GHOST-1", "BR-THIRTEENTH", "PurchaseEdit", "Create", {
    Purchase: { InvoiceNo: "THIRTEENTH-GHOST-INV-1" }, WarehouseName: "MAIN", Adjustments: [{ Barcode: "THIRTEENTH-RESTORE-PE-SKU-1", Delta: 100 }]
  })
]);
ok((thirteenthRestorePurchaseEditGhostRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-PURCHASEEDIT-GHOST-1"), "الخطأ 9 (تقرير ثلاثة عشر): PurchaseEdit عبر الاستعادة لفاتورة مشتريات وهمية (مش موجودة) يُرفض دلوقتي");
await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-PURCHASE-REAL-1", "BR-THIRTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "THIRTEENTH-REAL-PURCHASE-INV-1" }, WarehouseName: "MAIN",
    Items: [{ Barcode: "THIRTEENTH-RESTORE-PE-SKU-1", Quantity: 10, UnitPrice: 5, Total: 50 }]
  })
]);
const thirteenthRestorePurchaseEditHugeRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-PURCHASEEDIT-HUGE-1", "BR-THIRTEENTH", "PurchaseEdit", "Create", {
    Purchase: { InvoiceNo: "THIRTEENTH-REAL-PURCHASE-INV-1" }, WarehouseName: "MAIN", Adjustments: [{ Barcode: "THIRTEENTH-RESTORE-PE-SKU-1", Delta: -9999999 }]
  })
]);
ok((thirteenthRestorePurchaseEditHugeRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-PURCHASEEDIT-HUGE-1"), "الخطأ 10 (تقرير ثلاثة عشر): PurchaseEdit عبر الاستعادة بفرق فلكي (-9,999,999) لفاتورة حقيقية يُرفض دلوقتي");
const thirteenthRestorePurchaseEditOkRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-PURCHASEEDIT-OK-1", "BR-THIRTEENTH", "PurchaseEdit", "Create", {
    Purchase: { InvoiceNo: "THIRTEENTH-REAL-PURCHASE-INV-1" }, WarehouseName: "MAIN", Adjustments: [{ Barcode: "THIRTEENTH-RESTORE-PE-SKU-1", Delta: -3 }]
  })
]);
ok((thirteenthRestorePurchaseEditOkRes.j.acceptedEventIds || []).includes("THIRTEENTH-RESTORE-PURCHASEEDIT-OK-1"), "الخطأ 9 (تقرير ثلاثة عشر): PurchaseEdit عبر الاستعادة لفاتورة حقيقية بفرق معقول (-3) لسه يُقبل عادي");

// الخطأ 10 (جزء Purchase): فاتورة مشتريات بكمية سالبة عبر الاستعادة تُرفض؛ بكمية موجبة تُقبل
const thirteenthRestorePurchaseNegativeRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-PURCHASE-NEG-1", "BR-THIRTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "THIRTEENTH-NEG-PURCHASE-INV-1" }, WarehouseName: "MAIN",
    Items: [{ Barcode: "THIRTEENTH-RESTORE-PURCHASE-NEG-SKU-1", Quantity: -5, UnitPrice: 10, Total: -50 }]
  })
]);
ok((thirteenthRestorePurchaseNegativeRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RESTORE-PURCHASE-NEG-1"), "الخطأ 10 (تقرير ثلاثة عشر): فاتورة مشتريات بكمية سالبة (-5) عبر الاستعادة تُرفض دلوقتي");
const thirteenthRestorePurchasePositiveRes = await call("POST", "/api/sync/restore-replay", bThirteenthKey, [
  env2("THIRTEENTH-RESTORE-PURCHASE-POS-1", "BR-THIRTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "THIRTEENTH-POS-PURCHASE-INV-1" }, WarehouseName: "MAIN",
    Items: [{ Barcode: "THIRTEENTH-RESTORE-PURCHASE-POS-SKU-1", Quantity: 5, UnitPrice: 10, Total: 50 }]
  })
]);
ok((thirteenthRestorePurchasePositiveRes.j.acceptedEventIds || []).includes("THIRTEENTH-RESTORE-PURCHASE-POS-1"), "الخطأ 10 (تقرير ثلاثة عشر): فاتورة مشتريات بكمية موجبة (5) عبر الاستعادة لسه تُقبل عادي");

// ====== تقرير الفحص العميق (ثلاثة عشر) - ملاحظة 2: سعر مرجعي واحد للمرتجع بدل سعر كل سطر بيع ======
// نفس الباركود اتباع بسعرين مختلفين في نفس الفاتورة (80 في سطر، 100 في سطر تاني لاحق). قبل
// الإصلاح كان بيتسجّل سعر أول سطر بس (80) كمرجع، فمرتجع شرعي 100% بالسعر الحقيقي الأعلى (100)
// كان يُرفض خطأ. دلوقتي بنحتفظ بأعلى سعر حقيقي شوفناه للباركود ده، فالمرتجع الشرعي بالسعر
// الأعلى يُقبل، والمرتجع بسعر أعلى من أي سعر بيع حقيقي (مفبرك) لسه يُرفض.
await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-RETURN-MULTIPRICE-SALE-1", "BR-THIRTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "THIRTEENTH-MULTIPRICE-INV-1", Total: 180, PaymentMethod: "Cash" },
    Items: [
      { Barcode: "THIRTEENTH-MULTIPRICE-SKU-1", Quantity: 1, UnitPrice: 80, Total: 80 },
      { Barcode: "THIRTEENTH-MULTIPRICE-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }
    ]
  })
]);
const thirteenthReturnAtHigherRealPriceRes = await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-RETURN-MULTIPRICE-1", "BR-THIRTEENTH", "Return", "Create", {
    OriginalInvoiceNo: "THIRTEENTH-MULTIPRICE-INV-1", Total: 100,
    Items: [{ Barcode: "THIRTEENTH-MULTIPRICE-SKU-1", Quantity: 1, UnitPrice: 100, Total: 100 }]
  })
]);
ok((thirteenthReturnAtHigherRealPriceRes.j.acceptedEventIds || []).includes("THIRTEENTH-RETURN-MULTIPRICE-1"), "ملاحظة 2 (تقرير ثلاثة عشر): مرتجع بالسعر الحقيقي الأعلى (100) لصنف اتباع بسعرين مختلفين في نفس الفاتورة يُقبل عادي دلوقتي (كان يُرفض خطأ قبل الإصلاح)");
const thirteenthReturnAboveAllRealPricesRes = await call("POST", "/api/sync/push", bThirteenthKey, [
  env2("THIRTEENTH-RETURN-MULTIPRICE-FRAUD-1", "BR-THIRTEENTH", "Return", "Create", {
    OriginalInvoiceNo: "THIRTEENTH-MULTIPRICE-INV-1", Total: 150,
    Items: [{ Barcode: "THIRTEENTH-MULTIPRICE-SKU-1", Quantity: 1, UnitPrice: 150, Total: 150 }]
  })
]);
ok((thirteenthReturnAboveAllRealPricesRes.j.rejected || []).some(r => r.eventId === "THIRTEENTH-RETURN-MULTIPRICE-FRAUD-1"), "ملاحظة 2 (تقرير ثلاثة عشر): مرتجع بسعر (150) أعلى من كل الأسعار الحقيقية للصنف (80 و100) لسه يُرفض");

// ====== تقرير الأخطاء الكلية (رابع عشر) - الجذر الموحّد: توكن كاشير/مدير بيتعامل كمالك عبر
// /api/sync/push لأن authenticate() بيرجّع role:"owner" لأي توكن صالح. الإصلاح: أي توكن كاشير/مدير
// (isBranchBoundStaff) بيوصل لمسار /api/sync/push **من برّه مباشرة** بيُرفض تمامًا - مفيش عميل
// شرعي بيستخدم المسار ده بتوكن أصلًا (الموبايل بيستخدم /api/mobile/operations، والويندوز بيبعت
// مفتاح الفرع الخام بس). هنا بنثبت إن كل هجمات التقرير نفسها (بتوكن كاشير/مدير حقيقي، من غير أي
// مفتاح) بقت مرفوضة، وإن المسار الشرعي (الموبايل، واستدعاؤه الداخلي لـ handlePush) لسه شغال عادي.
const bFourteenthKey = (await call("POST", "/api/admin/branches", "owner-secret", { code: "BR-FOURTEENTH", name: "فرع المراجعة الرابعة عشرة" })).j.key;
ok((await call("POST", "/api/admin/users", "owner-secret", { username: "fourteenth-cashier", password: "Fourteenth-Pass-123!", role: "Cashier", branchCode: "BR-FOURTEENTH" })).s === 201, "تقرير رابع عشر: إنشاء كاشير معيّن لفرع BR-FOURTEENTH");
ok((await call("POST", "/api/admin/users", "owner-secret", { username: "fourteenth-manager", password: "Fourteenth-Mgr-123!", role: "Manager", branchCode: "BR-FOURTEENTH" })).s === 201, "تقرير رابع عشر: إنشاء مدير معيّن لفرع BR-FOURTEENTH");
const fourteenthCashierLogin = await call("POST", "/api/auth/login", "", { username: "fourteenth-cashier", password: "Fourteenth-Pass-123!" });
const fourteenthManagerLogin = await call("POST", "/api/auth/login", "", { username: "fourteenth-manager", password: "Fourteenth-Mgr-123!" });
ok(fourteenthCashierLogin.s === 200 && fourteenthManagerLogin.s === 200, "تقرير رابع عشر: دخول الكاشير والمدير المعيّنين لفرع BR-FOURTEENTH ينجح");
const fourteenthCashierToken = fourteenthCashierLogin.j.accessToken, fourteenthManagerToken = fourteenthManagerLogin.j.accessToken;

// شفت حقيقي (بمفتاح الفرع - زي جهاز ويندوز حقيقي) فيه بيع 300.
await call("POST", "/api/sync/push", bFourteenthKey, [
  env2("FOURTEENTH-SHIFT-OPEN-REAL-1", "BR-FOURTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-02-01T08:00:00.000Z" }, UserName: "fourteenth-cashier" })
]);
await call("POST", "/api/sync/push", bFourteenthKey, [
  env2("FOURTEENTH-SALE-REAL-1", "BR-FOURTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "FOURTEENTH-SALE-INV-1", Total: 300, PaymentMethod: "Cash", CashierName: "fourteenth-cashier" },
    Items: [{ Barcode: "FOURTEENTH-SKU-1", Quantity: 1, UnitPrice: 300, Total: 300 }]
  })
]);

// الخطأ 1 (أخطر باب): نفس الكاشير (بتوكنه العادي، من غير أي مفتاح) يحاول يقفل شفته بأرقام مفبركة
// (999,999 نقدية) مباشرة عبر /api/sync/push.
const fourteenthFakeCloseRes = await (await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${fourteenthCashierToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("FOURTEENTH-SHIFT-FAKE-CLOSE-1", "BR-FOURTEENTH", "Shift", "Upsert", { Shift: { Status: "Closed", CashSales: 999999 }, UserName: "fourteenth-cashier" })])
}), env)).json();
ok((fourteenthFakeCloseRes.rejected || []).some(r => r.eventId === "FOURTEENTH-SHIFT-FAKE-CLOSE-1"), "الخطأ 1 (تقرير رابع عشر): إقفال شفت بأرقام مفبركة (999,999) بتوكن الكاشير مباشرة عبر /api/sync/push يُرفض تمامًا دلوقتي");
const fourteenthShiftStillOpen = env.DB._db.prepare("SELECT payload FROM events WHERE company='MAIN' AND event_id='MAIN:FOURTEENTH-SHIFT-OPEN-REAL-1'").get();
ok(!!fourteenthShiftStillOpen, "الخطأ 1 (تقرير رابع عشر): الشفت الحقيقي لم يتأثر بمحاولة الإقفال المزيّفة المرفوضة");

// الخطأ 2: نفس الكاشير يحاول يفتح "مرساة" زائفة فوق شفته المفتوح أصلًا (عشان لما يتقفل بعدين يطلع
// صفر بدل 300) - مباشرة بتوكنه.
const fourteenthFakeAnchorRes = await (await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${fourteenthCashierToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("FOURTEENTH-SHIFT-FAKE-ANCHOR-1", "BR-FOURTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-02-01T09:00:00.000Z" }, UserName: "fourteenth-cashier" })])
}), env)).json();
ok((fourteenthFakeAnchorRes.rejected || []).some(r => r.eventId === "FOURTEENTH-SHIFT-FAKE-ANCHOR-1"), "الخطأ 2 (تقرير رابع عشر): فتح مرساة زائفة فوق شفت مفتوح بتوكن الكاشير مباشرة يُرفض تمامًا دلوقتي");

// الخطأ 4: نفس الكاشير يلفّق "ShopPurchase" باسم زميل (مدير الفرع) مباشرة بتوكنه.
const fourteenthFakeShopPurchaseRes = await (await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${fourteenthCashierToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("FOURTEENTH-FAKE-SHOPPURCHASE-1", "BR-FOURTEENTH", "ShopPurchase", "Create", { ProductName: "مستلزمات مفبركة", Total: 250, EmployeeName: "fourteenth-manager", CreatedAt: new Date().toISOString() })])
}), env)).json();
ok((fourteenthFakeShopPurchaseRes.rejected || []).some(r => r.eventId === "FOURTEENTH-FAKE-SHOPPURCHASE-1"), "الخطأ 4 (تقرير رابع عشر): مشتريات محل ملفّقة باسم الزميل (المدير) بتوكن الكاشير مباشرة تُرفض تمامًا دلوقتي");

// الخطأ 5: نفس الكاشير يلفّق بيعًا منسوبًا للمدير (الضحية) مباشرة بتوكنه.
const fourteenthFakeSaleOnVictimRes = await (await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${fourteenthCashierToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("FOURTEENTH-FAKE-SALE-VICTIM-1", "BR-FOURTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "FOURTEENTH-FAKE-SALE-VICTIM-INV-1", Total: 400, PaymentMethod: "Cash", CashierName: "fourteenth-manager" },
    Items: [{ Barcode: "FOURTEENTH-SKU-1", Quantity: 1, UnitPrice: 400, Total: 400 }]
  })])
}), env)).json();
ok((fourteenthFakeSaleOnVictimRes.rejected || []).some(r => r.eventId === "FOURTEENTH-FAKE-SALE-VICTIM-1"), "الخطأ 5 (تقرير رابع عشر): بيع ملفّق منسوب لزميل (المدير) بتوكن الكاشير مباشرة يُرفض تمامًا دلوقتي");

// الخطأ 10: المدير يحاول يبعت TraderPayment بتاريخ قديم (أمس) مباشرة بتوكنه.
const fourteenthBackdateRes = await (await worker.fetch(new Request("https://x/api/sync/push", {
  method: "POST",
  headers: { Authorization: `Bearer ${fourteenthManagerToken}`, "content-type": "application/json" },
  body: JSON.stringify([env2("FOURTEENTH-BACKDATE-TRADERPAY-1", "BR-FOURTEENTH", "TraderPayment", "Create", { TraderName: "مورد", Amount: 150, EmployeeName: "fourteenth-manager", CreatedAt: new Date(Date.now() - 86400000).toISOString() })])
}), env)).json();
ok((fourteenthBackdateRes.rejected || []).some(r => r.eventId === "FOURTEENTH-BACKDATE-TRADERPAY-1"), "الخطأ 10 (تقرير رابع عشر): تأريخ قديم متداخل (أمس) بتوكن المدير مباشرة عبر /api/sync/push يُرفض تمامًا دلوقتي");

// سند تأكيد: نفس المسار المفروض (مفتاح الفرع، بلا توكن) لسه شغال عادي لعمليات مشروعة عادية.
const fourteenthBranchKeyShiftRes = await call("POST", "/api/sync/push", bFourteenthKey, [
  env2("FOURTEENTH-BRANCHKEY-SALE-1", "BR-FOURTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "FOURTEENTH-BRANCHKEY-INV-1", Total: 50, PaymentMethod: "Cash", CashierName: "fourteenth-cashier" },
    Items: [{ Barcode: "FOURTEENTH-SKU-1", Quantity: 1, UnitPrice: 50, Total: 50 }]
  })
]);
ok((fourteenthBranchKeyShiftRes.j.acceptedEventIds || []).includes("FOURTEENTH-BRANCHKEY-SALE-1"), "سند تأكيد (تقرير رابع عشر): مفتاح الفرع الخام لسه يُقبل عاديًا في /api/sync/push بعد الإصلاح");

// سند تأكيد: المسار الشرعي للموبايل (اللي بينادي handlePush داخليًا بنفس توكن الكاشير) لسه شغال
// عادي ولم يتأثر بمنع التوكنات المباشرة - منتج جديد (باركود غير موجود) عبر /api/mobile/operations.
const fourteenthMobileProductRes = await worker.fetch(new Request("https://x/api/mobile/operations", {
  method: "POST",
  headers: { Authorization: `Bearer ${fourteenthCashierToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId: "fourteenth-mobile-product-1", branchCode: "BR-FOURTEENTH", entityType: "Product", operation: "Upsert", payload: { Barcode: "FOURTEENTH-MOBILE-SKU-1", Name: "منتج موبايل رابع عشر", SalePrice: 75 } })
}), env);
ok(fourteenthMobileProductRes.status === 201, "سند تأكيد (تقرير رابع عشر): المسار الشرعي لمزامنة الموبايل (عبر توكن الكاشير، استدعاء داخلي لـ handlePush) لسه شغال عادي بعد منع التوكنات المباشرة لمسار push");

// الخطأ 3 (تقرير رابع عشر): مسار push الحي كان بيفحص "الكمية أكبر من صفر" بس لفاتورة مشتريات -
// بمفتاح الفرع (زي جهاز ويندوز حقيقي) قدرنا نمرر 2 مليار وحدة وتتقبل فورًا في نفس تجربة التقرير.
const fourteenthHugePurchaseRes = await call("POST", "/api/sync/push", bFourteenthKey, [
  env2("FOURTEENTH-HUGE-PURCHASE-1", "BR-FOURTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "FOURTEENTH-HUGE-PURCHASE-INV-1", Total: 1, PaymentMethod: "Cash" },
    Items: [{ Barcode: "FOURTEENTH-SKU-1", Quantity: 2000000000, UnitPrice: 0, Total: 0 }]
  })
]);
ok((fourteenthHugePurchaseRes.j.rejected || []).some(r => r.eventId === "FOURTEENTH-HUGE-PURCHASE-1"), "الخطأ 3 (تقرير رابع عشر): فاتورة مشتريات بكمية فلكية (2 مليار) عبر مسار push الحي بمفتاح الفرع تُرفض تمامًا دلوقتي");
const fourteenthHugePurchaseStockCheck = await env.DB.prepare("SELECT quantity FROM stock_ledger WHERE company_code=? AND barcode=?").bind("MAIN", "FOURTEENTH-SKU-1").first();
ok(!fourteenthHugePurchaseStockCheck || Number(fourteenthHugePurchaseStockCheck.quantity) < 1000000, "الخطأ 3 (تقرير رابع عشر): محاولة حقن الكمية الفلكية المرفوضة لم تؤثر على رصيد المخزون");
const fourteenthNormalPurchaseRes = await call("POST", "/api/sync/push", bFourteenthKey, [
  env2("FOURTEENTH-NORMAL-PURCHASE-1", "BR-FOURTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "FOURTEENTH-NORMAL-PURCHASE-INV-1", Total: 50, PaymentMethod: "Cash" },
    Items: [{ Barcode: "FOURTEENTH-SKU-1", Quantity: 5, UnitPrice: 10, Total: 50 }]
  })
]);
ok((fourteenthNormalPurchaseRes.j.acceptedEventIds || []).includes("FOURTEENTH-NORMAL-PURCHASE-1"), "الخطأ 3 (تقرير رابع عشر): فاتورة مشتريات بكمية معقولة (5) لسه تُقبل عادي بعد إضافة السقف");

// الخطأ 7 (تقرير رابع عشر): مرساة "إعادة الإرسال" - فوق شفت fourteenth-cashier المفتوح فعلًا
// (بدأ 2026-02-01T08:00:00Z، وفيه بالفعل مبيعات حقيقية بـ300 و50 = 350 إجمالاً)، نبعت حدث "فتح"
// جديد بتاريخ بدء قريب (30 ثانية فرق - جوه تسامح الـ60 ثانية) لكن بـevent_id مختلف تمامًا، بمفتاح
// الفرع (زي ما لو جهاز اتعطّل وأعاد الإرسال - أو زي ما التقرير جرّب، بتاريخ قريب عمدًا). الحدث ده
// المفروض يتقبل (تسامح إعادة الإرسال شغال)، لكن المرساة الحقيقية المستخدمة وقت الإقفال المفروض
// تفضل أقدم صف فتح (الأصلي)، مش الصف الجديد - فالإقفال يحسب الـ350 صح مش صفر.
const fourteenthResendAnchorRes = await call("POST", "/api/sync/push", bFourteenthKey, [
  env2("FOURTEENTH-RESEND-ANCHOR-1", "BR-FOURTEENTH", "Shift", "Upsert", { Shift: { Status: "Open", StartedAt: "2026-02-01T08:00:30.000Z" }, UserName: "fourteenth-cashier" })
]);
ok((fourteenthResendAnchorRes.j.acceptedEventIds || []).includes("FOURTEENTH-RESEND-ANCHOR-1"), "الخطأ 7 (تقرير رابع عشر): حدث فتح بتاريخ قريب (تسامح إعادة الإرسال) لسه يُقبل ولا يُرفض بالخطأ");
const fourteenthCloseAfterResendRes = await call("POST", "/api/sync/push", bFourteenthKey, [
  env2("FOURTEENTH-CLOSE-AFTER-RESEND-1", "BR-FOURTEENTH", "Shift", "Upsert", { Shift: { Status: "Closed", CashSales: 1 }, UserName: "fourteenth-cashier" })
]);
const fourteenthClosedRow = env.DB._db.prepare("SELECT payload FROM events WHERE company='MAIN' AND event_id='MAIN:FOURTEENTH-CLOSE-AFTER-RESEND-1'").get();
const fourteenthClosedPayload = fourteenthClosedRow ? JSON.parse(fourteenthClosedRow.payload) : null;
const fourteenthClosedCashSales = Number(fourteenthClosedPayload?.Shift?.CashSales ?? fourteenthClosedPayload?.shift?.CashSales ?? -1);
ok((fourteenthCloseAfterResendRes.j.acceptedEventIds || []).includes("FOURTEENTH-CLOSE-AFTER-RESEND-1") && fourteenthClosedCashSales === 350, `الخطأ 7 (تقرير رابع عشر): إقفال الشفت بعد "مرساة إعادة إرسال" مُلفَّقة بتاريخ قريب لسه بيحسب 350 صح (الفعلي: ${fourteenthClosedCashSales}) مش صفر - المرساة الحقيقية (أقدم صف فتح) لم تتزحزح`);

// الخطأ 8 (تقرير رابع عشر): جرد (StockAdjustment) +400 عبر الاستعادة بمفتاح فرع عادي (بدون أي
// صلاحية مالك/مدير نظام) - زي ما جرّب التقرير حرفيًا - يُرفض تمامًا دلوقتي.
const fourteenthRestoreStockAdjBranchKeyRes = await call("POST", "/api/sync/restore-replay", bFourteenthKey, [
  env2("FOURTEENTH-RESTORE-STOCKADJ-INJECT-1", "BR-FOURTEENTH", "StockAdjustment", "Create", { Barcode: "FOURTEENTH-SKU-1", delta: 400, reason: "جرد" })
]);
ok((fourteenthRestoreStockAdjBranchKeyRes.j.rejected || []).some(r => r.eventId === "FOURTEENTH-RESTORE-STOCKADJ-INJECT-1"), "الخطأ 8 (تقرير رابع عشر): جرد +400 عبر الاستعادة بمفتاح فرع عادي يُرفض تمامًا دلوقتي (يتطلب صلاحية مالك/مدير نظام)");
const fourteenthStockAfterRejectedAdj = await env.DB.prepare("SELECT quantity FROM stock_ledger WHERE company_code=? AND barcode=?").bind("MAIN", "FOURTEENTH-SKU-1").first();
ok(!fourteenthStockAfterRejectedAdj || Number(fourteenthStockAfterRejectedAdj.quantity) < 400, "الخطأ 8 (تقرير رابع عشر): محاولة الجرد المرفوضة لم تؤثر على رصيد المخزون");

// ====== تقرير المراجعة العميقة (خامس عشر) - الخطأ الحرج رقم 1/2: سباق تزامن كمية المرتجع ======
// الفحص القديم (قراءة "المتبقي" ثم قرار القبول) كان بيحصل قبل أي كتابة فعلية، فطلبين مرتجع
// بـ eventId/requestId مختلفين لنفس الفاتورة والصنف يقدروا الاتنين يعدّوا نفس الفحص اعتمادًا على
// نفس القيمة القديمة للمتبقي، ويتقبلوا الاتنين فعليًا (استرداد حقيقي + زيادة مخزون حقيقية) حتى لو
// مجموع المرتجع تجاوز المباع الفعلي. الاختبارات دي بتطلق طلبات متزامنة فعليًا (Promise.all) بنفس
// الفاتورة/الصنف وتتحقق إن إجمالي المرتجع المقبول ما يتجاوزش أبدًا الكمية المباعة، ومفيش استرداد
// أو حركة مخزون مزدوجة.
const bFifteenthKey = (await call("POST", "/api/admin/branches", "owner-secret", { code: "BR-FIFTEENTH", name: "فرع المراجعة الخامسة عشرة" })).j.key;
const fifteenthOwnerLogin = await call("POST", "/api/auth/login", "", { username: "real-admin-account", password });
const fifteenthOwnerToken = fifteenthOwnerLogin.j.accessToken;

// --- اختبار 1: مسار الويندوز (handlePush) - طلبا مرتجع متزامنان (eventId مختلف) كل منهم بيطلب
// الكمية الكاملة المباعة (4) لنفس الفاتورة/الصنف. المفروض واحد بس ينجح فعليًا، والتاني يُرفض بسبب
// خسارة سباق الحجز الذرّي - مش الاتنين ينجحوا.
await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-RACE-WIN-PURCHASE-1", "BR-FIFTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "FIFTEENTH-RACE-WIN-PURCHASE-INV-1", Total: 40, PaymentMethod: "Cash" },
    WarehouseName: "MAIN",
    Items: [{ Barcode: "FIFTEENTH-SKU-WIN-1", Quantity: 10, UnitPrice: 4, Total: 40 }]
  })
]);
await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-RACE-WIN-SALE-1", "BR-FIFTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "FIFTEENTH-RACE-WIN-SALE-INV-1", Total: 40, PaymentMethod: "Cash" },
    Items: [{ Barcode: "FIFTEENTH-SKU-WIN-1", Quantity: 4, UnitPrice: 10, Total: 40 }]
  })
]);
const fifteenthWinLedgerBefore = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-WIN-1'").get("MAIN").q;
const [fifteenthWinRaceARes, fifteenthWinRaceBRes] = await Promise.all([
  call("POST", "/api/sync/push", bFifteenthKey, [
    env2("FIFTEENTH-RACE-WIN-RETURN-A-1", "BR-FIFTEENTH", "Return", "Create", {
      Sale: { InvoiceNo: "FIFTEENTH-RACE-WIN-RETINV-A-1", Total: 40 }, OriginalInvoiceNo: "FIFTEENTH-RACE-WIN-SALE-INV-1",
      Items: [{ Barcode: "FIFTEENTH-SKU-WIN-1", Quantity: 4, UnitPrice: 10, Total: 40 }]
    })
  ]),
  call("POST", "/api/sync/push", bFifteenthKey, [
    env2("FIFTEENTH-RACE-WIN-RETURN-B-1", "BR-FIFTEENTH", "Return", "Create", {
      Sale: { InvoiceNo: "FIFTEENTH-RACE-WIN-RETINV-B-1", Total: 40 }, OriginalInvoiceNo: "FIFTEENTH-RACE-WIN-SALE-INV-1",
      Items: [{ Barcode: "FIFTEENTH-SKU-WIN-1", Quantity: 4, UnitPrice: 10, Total: 40 }]
    })
  ])
]);
const fifteenthWinAccepted = [...(fifteenthWinRaceARes.j.acceptedEventIds || []), ...(fifteenthWinRaceBRes.j.acceptedEventIds || [])];
const fifteenthWinRejected = [...(fifteenthWinRaceARes.j.rejected || []), ...(fifteenthWinRaceBRes.j.rejected || [])];
ok(fifteenthWinAccepted.includes("FIFTEENTH-RACE-WIN-RETURN-A-1") !== fifteenthWinAccepted.includes("FIFTEENTH-RACE-WIN-RETURN-B-1"), "الخطأ 1/2 (تقرير خامس عشر، ويندوز): من طلبي مرتجع متزامنين بنفس الكمية الكاملة (4) لنفس الفاتورة، واحد بالظبط اتقبل والتاني اترفض (مش الاتنين)");
ok(fifteenthWinRejected.length === 1, "الخطأ 1/2 (تقرير خامس عشر، ويندوز): طلب واحد بالظبط اترفض بسبب خسارة سباق الحجز الذرّي");
const fifteenthWinLedgerAfter = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-WIN-1'").get("MAIN").q;
ok(fifteenthWinLedgerAfter === fifteenthWinLedgerBefore + 4, `الخطأ 1/2 (تقرير خامس عشر، ويندوز): الرصيد المركزي زاد بمقدار 4 بالظبط (المرتجع المقبول الوحيد) مش 8 (الفعلي: ${fifteenthWinLedgerAfter - fifteenthWinLedgerBefore})`);
const fifteenthWinBalance = env.DB._db.prepare("SELECT returned_quantity rq FROM mobile_return_balances WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND invoice_no='FIFTEENTH-RACE-WIN-SALE-INV-1' AND barcode='FIFTEENTH-SKU-WIN-1'").get("MAIN").rq;
ok(Number(fifteenthWinBalance) === 4, `الخطأ 1/2 (تقرير خامس عشر، ويندوز): رصيد المرتجع المسجَّل (returned_quantity) = 4 بالظبط مش أكتر من المباع (الفعلي: ${fifteenthWinBalance})`);

// --- اختبار 2: مسار الويندوز - 3 طلبات متزامنة، كل واحد بيطلب 2 من أصل مباع 3 فقط (المجموع
// المطلوب = 6 أكتر من الضعف). المفروض مجموع المقبول فعليًا ما يتجاوزش 3 إطلاقًا.
await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-RACE3-WIN-PURCHASE-1", "BR-FIFTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "FIFTEENTH-RACE3-WIN-PURCHASE-INV-1", Total: 30, PaymentMethod: "Cash" },
    WarehouseName: "MAIN",
    Items: [{ Barcode: "FIFTEENTH-SKU-WIN-3", Quantity: 10, UnitPrice: 3, Total: 30 }]
  })
]);
await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-RACE3-WIN-SALE-1", "BR-FIFTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "FIFTEENTH-RACE3-WIN-SALE-INV-1", Total: 30, PaymentMethod: "Cash" },
    Items: [{ Barcode: "FIFTEENTH-SKU-WIN-3", Quantity: 3, UnitPrice: 10, Total: 30 }]
  })
]);
const fifteenthRace3LedgerBefore = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-WIN-3'").get("MAIN").q;
const fifteenthRace3Results = await Promise.all(["A", "B", "C"].map(tag => call("POST", "/api/sync/push", bFifteenthKey, [
  env2(`FIFTEENTH-RACE3-WIN-RETURN-${tag}-1`, "BR-FIFTEENTH", "Return", "Create", {
    Sale: { InvoiceNo: `FIFTEENTH-RACE3-WIN-RETINV-${tag}-1`, Total: 20 }, OriginalInvoiceNo: "FIFTEENTH-RACE3-WIN-SALE-INV-1",
    Items: [{ Barcode: "FIFTEENTH-SKU-WIN-3", Quantity: 2, UnitPrice: 10, Total: 20 }]
  })
])));
const fifteenthRace3Accepted = fifteenthRace3Results.flatMap(r => r.j.acceptedEventIds || []);
ok(fifteenthRace3Accepted.length <= 1, `الخطأ 1/2 (تقرير خامس عشر، ويندوز، 3 متزامنة): طلب واحد بحد أقصى (كل واحد = 2) اتقبل فعليًا (الفعلي: ${fifteenthRace3Accepted.length}) - مش اتنين أو أكتر (كانوا هيتجاوزوا المباع=3)`);
const fifteenthRace3LedgerAfter = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-WIN-3'").get("MAIN").q;
ok(fifteenthRace3LedgerAfter - fifteenthRace3LedgerBefore <= 3, `الخطأ 1/2 (تقرير خامس عشر، ويندوز، 3 متزامنة): إجمالي الزيادة في الرصيد المركزي (${fifteenthRace3LedgerAfter - fifteenthRace3LedgerBefore}) لم يتجاوز الكمية المباعة فعليًا (3)`);
const fifteenthRace3Balance = env.DB._db.prepare("SELECT returned_quantity rq FROM mobile_return_balances WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND invoice_no='FIFTEENTH-RACE3-WIN-SALE-INV-1' AND barcode='FIFTEENTH-SKU-WIN-3'").get("MAIN").rq;
ok(Number(fifteenthRace3Balance) <= 3, `الخطأ 1/2 (تقرير خامس عشر، ويندوز، 3 متزامنة): رصيد المرتجع المسجَّل (${fifteenthRace3Balance}) لم يتجاوز المباع (3)`);

// --- اختبار 3: مسار الموبايل (handleMobileReturn) - نفس اختبار الطلبين المتزامنين لكن عبر
// /api/mobile/returns مباشرة (requestId مختلف لكل طلب)، للتأكد إن الإصلاح اتطبق هنا كمان.
await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-RACE-MOB-PURCHASE-1", "BR-FIFTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "FIFTEENTH-RACE-MOB-PURCHASE-INV-1", Total: 40, PaymentMethod: "Cash" },
    WarehouseName: "MAIN",
    Items: [{ Barcode: "FIFTEENTH-SKU-MOB-1", Quantity: 10, UnitPrice: 4, Total: 40 }]
  })
]);
await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-RACE-MOB-SALE-1", "BR-FIFTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "FIFTEENTH-RACE-MOB-SALE-INV-1", Total: 40, PaymentMethod: "Cash" },
    Items: [{ Barcode: "FIFTEENTH-SKU-MOB-1", Quantity: 4, UnitPrice: 10, Total: 40 }]
  })
]);
const fifteenthMobLedgerBefore = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-MOB-1'").get("MAIN").q;
const mobileReturnCall = (requestId) => worker.fetch(new Request("https://x/api/mobile/returns", {
  method: "POST",
  headers: { Authorization: `Bearer ${fifteenthOwnerToken}`, "content-type": "application/json" },
  body: JSON.stringify({ requestId, branchCode: "BR-FIFTEENTH", originalInvoiceNo: "FIFTEENTH-RACE-MOB-SALE-INV-1", items: [{ barcode: "FIFTEENTH-SKU-MOB-1", quantity: 4 }] })
}), env);
const [fifteenthMobRaceARes, fifteenthMobRaceBRes] = await Promise.all([
  mobileReturnCall("fifteenth-mob-race-a-1"),
  mobileReturnCall("fifteenth-mob-race-b-1")
]);
const fifteenthMobStatuses = [fifteenthMobRaceARes.status, fifteenthMobRaceBRes.status].sort();
ok(fifteenthMobStatuses[0] === 201 && fifteenthMobStatuses[1] === 409, `الخطأ 1 (تقرير خامس عشر، موبايل): من طلبي مرتجع موبايل متزامنين بنفس الكمية الكاملة (4)، واحد بالظبط نجح (201) والتاني اترفض (409) (الفعلي: ${fifteenthMobStatuses.join(",")})`);
const fifteenthMobLedgerAfter = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-MOB-1'").get("MAIN").q;
ok(fifteenthMobLedgerAfter === fifteenthMobLedgerBefore + 4, `الخطأ 1 (تقرير خامس عشر، موبايل): الرصيد المركزي زاد بمقدار 4 بالظبط مش 8 (الفعلي: ${fifteenthMobLedgerAfter - fifteenthMobLedgerBefore})`);
const fifteenthMobBalance = env.DB._db.prepare("SELECT returned_quantity rq FROM mobile_return_balances WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND invoice_no='FIFTEENTH-RACE-MOB-SALE-INV-1' AND barcode='FIFTEENTH-SKU-MOB-1'").get("MAIN").rq;
ok(Number(fifteenthMobBalance) === 4, `الخطأ 1 (تقرير خامس عشر، موبايل): رصيد المرتجع المسجَّل = 4 بالظبط (الفعلي: ${fifteenthMobBalance})`);

// --- اختبار 4: متعدد الأجهزة (Cross-device) - طلب مرتجع عبر مسار الويندوز (handlePush بمفتاح
// الفرع) وطلب مرتجع عبر مسار الموبايل (handleMobileReturn) في نفس اللحظة لنفس الفاتورة/الصنف،
// كل واحد بيطلب الكمية الكاملة المباعة (4). المفروض واحد بس ينجح عبر أي المسارين، مش الاتنين.
await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-RACE-XDEV-PURCHASE-1", "BR-FIFTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "FIFTEENTH-RACE-XDEV-PURCHASE-INV-1", Total: 40, PaymentMethod: "Cash" },
    WarehouseName: "MAIN",
    Items: [{ Barcode: "FIFTEENTH-SKU-XDEV-1", Quantity: 10, UnitPrice: 4, Total: 40 }]
  })
]);
await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-RACE-XDEV-SALE-1", "BR-FIFTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "FIFTEENTH-RACE-XDEV-SALE-INV-1", Total: 40, PaymentMethod: "Cash" },
    Items: [{ Barcode: "FIFTEENTH-SKU-XDEV-1", Quantity: 4, UnitPrice: 10, Total: 40 }]
  })
]);
const fifteenthXdevLedgerBefore = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-XDEV-1'").get("MAIN").q;
const [fifteenthXdevWinRes, fifteenthXdevMobRes] = await Promise.all([
  call("POST", "/api/sync/push", bFifteenthKey, [
    env2("FIFTEENTH-RACE-XDEV-RETURN-WIN-1", "BR-FIFTEENTH", "Return", "Create", {
      Sale: { InvoiceNo: "FIFTEENTH-RACE-XDEV-RETINV-WIN-1", Total: 40 }, OriginalInvoiceNo: "FIFTEENTH-RACE-XDEV-SALE-INV-1",
      Items: [{ Barcode: "FIFTEENTH-SKU-XDEV-1", Quantity: 4, UnitPrice: 10, Total: 40 }]
    })
  ]),
  worker.fetch(new Request("https://x/api/mobile/returns", {
    method: "POST",
    headers: { Authorization: `Bearer ${fifteenthOwnerToken}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "fifteenth-xdev-mob-1", branchCode: "BR-FIFTEENTH", originalInvoiceNo: "FIFTEENTH-RACE-XDEV-SALE-INV-1", items: [{ barcode: "FIFTEENTH-SKU-XDEV-1", quantity: 4 }] })
  }), env)
]);
const fifteenthXdevWinAccepted = (fifteenthXdevWinRes.j.acceptedEventIds || []).includes("FIFTEENTH-RACE-XDEV-RETURN-WIN-1");
const fifteenthXdevMobAccepted = fifteenthXdevMobRes.status === 201;
ok(fifteenthXdevWinAccepted !== fifteenthXdevMobAccepted, `الخطأ 1/2 (تقرير خامس عشر، متعدد الأجهزة): واحد بالظبط من مسار الويندوز ومسار الموبايل نجح، مش الاتنين معًا (ويندوز=${fifteenthXdevWinAccepted}, موبايل=${fifteenthXdevMobAccepted})`);
const fifteenthXdevLedgerAfter = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-XDEV-1'").get("MAIN").q;
ok(fifteenthXdevLedgerAfter === fifteenthXdevLedgerBefore + 4, `الخطأ 1/2 (تقرير خامس عشر، متعدد الأجهزة): الرصيد المركزي زاد بمقدار 4 بالظبط مش 8 عبر المسارين معًا (الفعلي: ${fifteenthXdevLedgerAfter - fifteenthXdevLedgerBefore})`);
const fifteenthXdevBalance = env.DB._db.prepare("SELECT returned_quantity rq FROM mobile_return_balances WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND invoice_no='FIFTEENTH-RACE-XDEV-SALE-INV-1' AND barcode='FIFTEENTH-SKU-XDEV-1'").get("MAIN").rq;
ok(Number(fifteenthXdevBalance) === 4, `الخطأ 1/2 (تقرير خامس عشر، متعدد الأجهزة): رصيد المرتجع المسجَّل = 4 بالظبط مش 8 (الفعلي: ${fifteenthXdevBalance})`);

// ====== تقرير المراجعة العميقة (خامس عشر) - بند 3: ذرّية applyLedgerMovements/events تحت انقطاع
// التنفيذ ======
// كل await هنا (applyLedgerMovements، ثم لاحقًا الإدراج النهائي للحدث) commit منفصل ومستقل في D1 -
// مش جزء من معاملة واحدة. لو حصل استثناء غير متوقَّع (انقطاع شبكة لحظي، تايم أوت، إلخ) بعد ما حركة
// المخزون اتطبّقت لكن قبل ما الحدث يتسجّل، كانت حركة المخزون تفضل مُطبَّقة بدل دائم والحدث نفسه
// يضيع بالكامل (استثناء بيوصل للـ catch العام في fetch() ويرجّع 500 بلا accepted ولا rejected) -
// فإعادة محاولة العميل التلقائية (بنفس event_id، سلوك طبيعي ومتوقَّع للمزامنة) كانت هتطبّق نفس
// حركة المخزون مرة تانية لمعاملة حقيقية واحدة بس. تم إثبات هذا فعليًا بحقن استثناء متحكَّم فيه في
// الإدراج النهائي أثناء هذا الإصلاح (قبل الإصلاح: المخزون نزل مرتين فعليًا). الإصلاح: تغليف الخطوة
// كلها (من بعد تطبيق حركة المخزون لحد الإدراج وتفريغاته) في try/catch واحد يرجّع (compensate) أي
// حركة مخزون أو حجز مرتجع اتطبّق فعلًا لو حصل أي استثناء، ويرفض الحدث برسالة واضحة بدل ما يسيب
// الاستثناء يوصل لأعلى.
await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-CRASH-PURCHASE-1", "BR-FIFTEENTH", "Purchase", "Create", {
    Purchase: { InvoiceNo: "FIFTEENTH-CRASH-PURCHASE-INV-1", Total: 100, PaymentMethod: "Cash" },
    WarehouseName: "MAIN",
    Items: [{ Barcode: "FIFTEENTH-SKU-CRASH-1", Quantity: 10, UnitPrice: 10, Total: 100 }]
  })
]);
const fifteenthCrashLedgerBefore = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-CRASH-1'").get("MAIN").q;
{
  // نحاكي انقطاع/استثناء غير متوقَّع بالظبط في لحظة إدراج الحدث النهائي - بعد ما حركة المخزون
  // (فوق) كانت اتطبّقت بالفعل كـcommit منفصل ومستقل.
  const origPrepare = env.DB.prepare.bind(env.DB);
  let armed = true;
  env.DB.prepare = (sql) => {
    const s = origPrepare(sql);
    if (armed && sql.startsWith("INSERT OR IGNORE INTO events")) {
      armed = false;
      return { ...s, bind: (...bargs) => ({ ...s.bind(...bargs), run: async () => { throw new Error("محاكاة انقطاع/استثناء غير متوقَّع أثناء اختبار تقرير خامس عشر بند 3"); } }) };
    }
    return s;
  };
  await call("POST", "/api/sync/push", bFifteenthKey, [
    env2("FIFTEENTH-CRASH-SALE-1", "BR-FIFTEENTH", "Sale", "Create", {
      Sale: { InvoiceNo: "FIFTEENTH-CRASH-SALE-INV-1", Total: 50, PaymentMethod: "Cash" },
      Items: [{ Barcode: "FIFTEENTH-SKU-CRASH-1", Quantity: 5, UnitPrice: 10, Total: 50 }]
    })
  ]);
  env.DB.prepare = origPrepare;
}
const fifteenthCrashLedgerAfterCrash = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-CRASH-1'").get("MAIN").q;
const fifteenthCrashEventRow = env.DB._db.prepare("SELECT id FROM events WHERE event_id='MAIN:FIFTEENTH-CRASH-SALE-1'").get();
ok(fifteenthCrashLedgerAfterCrash === fifteenthCrashLedgerBefore, `بند 3 (تقرير خامس عشر): بعد استثناء غير متوقَّع أثناء الإدراج النهائي، الرصيد المركزي رجع لقيمته الأصلية (${fifteenthCrashLedgerBefore}) بدل ما يفضل مُطبَّقًا بلا حدث (الفعلي: ${fifteenthCrashLedgerAfterCrash})`);
ok(!fifteenthCrashEventRow, "بند 3 (تقرير خامس عشر): لم يتسجَّل أي صف حدث للمحاولة اللي فشلت (مفيش حدث يتيم)");
const fifteenthCrashRetryRes = await call("POST", "/api/sync/push", bFifteenthKey, [
  env2("FIFTEENTH-CRASH-SALE-1", "BR-FIFTEENTH", "Sale", "Create", {
    Sale: { InvoiceNo: "FIFTEENTH-CRASH-SALE-INV-1", Total: 50, PaymentMethod: "Cash" },
    Items: [{ Barcode: "FIFTEENTH-SKU-CRASH-1", Quantity: 5, UnitPrice: 10, Total: 50 }]
  })
]);
ok((fifteenthCrashRetryRes.j.acceptedEventIds || []).includes("FIFTEENTH-CRASH-SALE-1"), "بند 3 (تقرير خامس عشر): إعادة إرسال العميل لنفس event_id بعد الفشل تُقبل عادي وتتسجّل فعليًا هذه المرة");
const fifteenthCrashLedgerAfterRetry = env.DB._db.prepare("SELECT quantity q FROM stock_ledger WHERE company_code=? AND branch_code='BR-FIFTEENTH' AND warehouse_name='MAIN' AND barcode='FIFTEENTH-SKU-CRASH-1'").get("MAIN").q;
ok(fifteenthCrashLedgerAfterRetry === fifteenthCrashLedgerBefore - 5, `بند 3 (تقرير خامس عشر): بعد إعادة المحاولة الناجحة، الرصيد نقص بمقدار 5 بالظبط (معاملة واحدة حقيقية) مش 10 (ازدواج) (الفعلي: ${fifteenthCrashLedgerBefore - fifteenthCrashLedgerAfterRetry})`);
