import fs from "node:fs"; import assert from "node:assert/strict"; import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js"; import { makeD1 } from "./d1shim.js";
const r2Objects = new Map();
const fakeR2 = {
  async put(key, value) {
    const bytes = typeof value === "string"
      ? new TextEncoder().encode(value)
      : value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value);
    r2Objects.set(key, bytes);
  },
  async get(key) {
    const bytes = r2Objects.get(key);
    if (!bytes) return null;
    return { size: bytes.byteLength, body: new Response(bytes).body, text: async () => new TextDecoder().decode(bytes) };
  },
  async delete(key) { r2Objects.delete(key); }
};
const env = { DB: makeD1(fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8")), OWNER_KEY: "owner-secret", JWT_SECRET: "test-jwt-secret-that-is-long-enough-for-hmac", BACKUP_BUCKET: fakeR2 };
const call = async (method, path, key, body) => { const r = await worker.fetch(new Request("https://x" + path, { method, headers: { "X-CashierGold-Key": key ?? "", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env); return { s: r.status, j: await r.json() }; };
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log("PASS", m); };
const env2 = (id, br, type, op, payload, companyCode = "MAIN") => ({ EventId: id, CompanyCode: companyCode, DeviceId: "d", BranchCode: br, EntityType: type, Operation: op, Payload: JSON.stringify(payload), CreatedAt: new Date().toISOString() });

ok((await call("GET", "/health")).j.status === "ok", "health بدون مفتاح");
ok((await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1", "")).s === 401, "بدون مفتاح = 401");
ok((await call("GET", "/api/sync/pull?afterId=0&branchCode=BR1", "bad")).s === 401, "مفتاح خاطئ = 401");
ok((await call("POST", "/api/admin/branches", "owner-secret", { code: "BR1", name: "فرع 1" })).s === 200, "المالك ينشئ فرع");
const k1 = (await call("POST", "/api/admin/branches", "owner-secret", { code: "BR2", name: "فرع 2" })).j.key;
const b1 = (await call("POST", "/api/admin/branches/BR1/rotate-key", "owner-secret")).j.key;
ok(b1 && k1, "مفاتيح الفروع");
ok((await call("POST", "/api/admin/branches", b1, { code: "X1", name: "x" })).s === 403, "الفرع لا يدير الفروع");
ok((await call("POST", "/api/admin/branches", "owner-secret", { code: "BR1", name: "dup" })).s === 409, "منع تكرار الكود");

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
ok(r.j.acceptedEventIds.includes("E1") && env.DB._db.prepare("select count(*) c from events where event_id='E1'").get().c === 1, "إعادة الإرسال لا تكرر");
// إيقاف فرع
await call("PATCH", "/api/admin/branches/BR2", "owner-secret", { active: false });
ok((await call("GET", "/api/sync/pull?afterId=0&branchCode=BR2", k1)).s === 403, "فرع موقوف مرفوض");
await call("PATCH", "/api/admin/branches/BR2", "owner-secret", { active: true });
// مفتاح قديم بعد التدوير
const old = b1; const nk = (await call("POST", "/api/admin/branches/BR1/rotate-key", "owner-secret")).j.key;
ok((await call("GET", "/api/whoami", old)).s === 401 && (await call("GET", "/api/whoami", nk)).j.branchCode === "BR1", "تدوير المفتاح يبطل القديم");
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
const ownerBranchCreate = await worker.fetch(new Request("https://x/api/admin/branches", { method: "POST", headers: { Authorization: `Bearer ${acmeAccess}`, "content-type": "application/json" }, body: JSON.stringify({ code: "AC2", name: "فرع المالك" }) }), env);
ok(ownerBranchCreate.status === 200, "صاحب الشركة يدير فروع شركته فقط");
const ownerAdminEscalation = await worker.fetch(new Request("https://x/api/admin/users/upsert", { method: "POST", headers: { Authorization: `Bearer ${acmeAccess}`, "content-type": "application/json" }, body: JSON.stringify({ username: "forbidden-admin", passwordHash, role: "Admin", displayName: "Forbidden Admin", active: true }) }), env);
ok(ownerAdminEscalation.status === 403, "منع Owner من ترقية حساب إلى Admin دون مفتاح الإدارة المركزي");
ok((await call("POST", "/api/admin/users/upsert", "owner-secret", { companyCode: "ACME", username: "acme-admin", passwordHash, role: "Admin", displayName: "ACME Admin", active: true })).s === 200, "المفتاح المركزي فقط ينشئ حساب Admin");
const acmeAdminLogin = await call("POST", "/api/auth/login", "", { username: "acme-admin", password, companyCode: "ACME" });
const adminSelfEscalation = await worker.fetch(new Request("https://x/api/admin/users/upsert", { method: "POST", headers: { Authorization: `Bearer ${acmeAdminLogin.j.accessToken}`, "content-type": "application/json" }, body: JSON.stringify({ username: "second-admin", passwordHash, role: "Admin", displayName: "Second Admin", active: true }) }), env);
ok(acmeAdminLogin.s === 200 && adminSelfEscalation.status === 403, "حتى حساب Admin لا يستطيع إنشاء أو ترقية Admin آخر دون المفتاح المركزي");
const acmeBranchResponse = await worker.fetch(new Request("https://x/api/admin/branches", { method: "POST", headers: { "X-CashierGold-Key": "owner-secret", "X-CashierGold-Company": "ACME", "content-type": "application/json" }, body: JSON.stringify({ code: "AC1", name: "فرع الشركة" }) }), env);
const acmeBranch = await acmeBranchResponse.json();
ok(acmeBranchResponse.status === 200, "مدير النظام ينشئ فرعًا داخل الشركة المحددة فقط");
const r2UploadHeaders = { "X-CashierGold-Key": acmeBranch.key, "X-CashierGold-Company": "ACME", "content-type": "application/octet-stream", "X-CashierGold-Backup-Has-Data": "true", "X-CashierGold-Backup-Label": "ACME-Branch-Backup" };
let r2UploadResponse;
for (let i = 0; i < 3; i++) {
  r2UploadResponse = await worker.fetch(new Request("https://x/api/backup/upload", { method: "POST", headers: r2UploadHeaders, body: new Uint8Array([67,71,66,65,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40]) }), env);
  const r2UploadJson = await r2UploadResponse.json();
  ok(r2UploadResponse.status === 201 && r2UploadJson.encrypted === true && r2UploadJson.storage === "r2", `رفع نسخة R2 مشفرة للفرع AC1 #${i + 1}`);
}
const r2Rows = await env.DB.prepare("SELECT id,payload FROM cloud_backups WHERE company_code='ACME' AND branch_code='AC1' AND kind='r2-archive' ORDER BY created_at DESC").all();
ok(r2Rows.results.length === 2 && r2Objects.size >= 2, "الاحتفاظ بآخر نسختين R2 لكل فرع");
const latestR2 = await worker.fetch(new Request("https://x/api/backup/latest", { headers: { "X-CashierGold-Key": acmeBranch.key, "X-CashierGold-Company": "ACME" } }), env);
const latestR2Json = await latestR2.json();
ok(latestR2.status === 200 && r2Rows.results.some(x => x.id === latestR2Json.id), "عرض أحدث نسخة R2 للفرع نفسه " + JSON.stringify({ status: latestR2.status, body: latestR2Json, expectedIds: r2Rows.results.map(x => x.id), rows: r2Rows.results.length }));
const r2ListResponse = await worker.fetch(new Request("https://x/api/backup/list", { headers: { "X-CashierGold-Key": acmeBranch.key, "X-CashierGold-Company": "ACME" } }), env);
const r2ListJson = await r2ListResponse.json();
ok(r2ListResponse.status === 200 && r2ListJson.backups.length === 2 && r2ListJson.backups.some(x => x.id === latestR2Json.id), "إتاحة النسختين السحابيتين المحفوظتين للفرع");
const r2Download = await worker.fetch(new Request("https://x/api/backup/download/" + latestR2Json.id, { headers: { "X-CashierGold-Key": acmeBranch.key, "X-CashierGold-Company": "ACME" } }), env);
const downloadedR2 = new Uint8Array(await r2Download.arrayBuffer());
ok(r2Download.status === 200 && downloadedR2.length === 44 && downloadedR2[0] === 67 && downloadedR2[1] === 71, "تنزيل ملف R2 المشفر كما رُفع دون تغييره " + JSON.stringify({ status: r2Download.status, length: downloadedR2.length, first: downloadedR2[0], second: downloadedR2[1] }));
const previousR2Id = r2ListJson.backups.find(x => x.id !== latestR2Json.id)?.id;
const previousR2Download = await worker.fetch(new Request("https://x/api/backup/download/" + previousR2Id, { headers: { "X-CashierGold-Key": acmeBranch.key, "X-CashierGold-Company": "ACME" } }), env);
ok(!!previousR2Id && previousR2Download.status === 200 && (await previousR2Download.arrayBuffer()).byteLength === 44, "تنزيل النسخة السابقة عند الحاجة بدل حصر الاستعادة في الأحدث");
const forbiddenR2Download = await worker.fetch(new Request("https://x/api/backup/download/" + latestR2Json.id, { headers: { "X-CashierGold-Key": nk, "X-CashierGold-Company": "MAIN" } }), env);
ok(forbiddenR2Download.status === 403 || forbiddenR2Download.status === 404, "عزل نسخ R2 بين الشركات والفروع (403/404) " + forbiddenR2Download.status);
const emptyR2Upload = await worker.fetch(new Request("https://x/api/backup/upload", { method: "POST", headers: { ...r2UploadHeaders, "X-CashierGold-Backup-Has-Data": "false" }, body: new Uint8Array([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32]) }), env);
ok(emptyR2Upload.status === 422, "رفض رفع نسخة فارغة إلى R2 دون المساس بالنسخ السابقة");
const plaintextR2Upload = await worker.fetch(new Request("https://x/api/backup/upload", { method: "POST", headers: { ...r2UploadHeaders, "X-CashierGold-Backup-Has-Data": "true" }, body: new Uint8Array([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32]) }), env);
ok(plaintextR2Upload.status === 400, "رفض رفع ملف غير مشفر إلى R2 حتى لو ادعى العميل أنه يحتوي بيانات");
const crossCompanySameEventId = await call("POST", "/api/sync/push", acmeBranch.key, [env2("E1", "AC1", "Expense", "Create", { Expense: { Description: "Cross-tenant idempotency test", Amount: 12 } }, "ACME")]);
ok(crossCompanySameEventId.j.acceptedEventIds.includes("E1") && env.DB._db.prepare("SELECT COUNT(*) c FROM events WHERE event_id='E1'").get().c === 2, "السماح بنفس EventId في شركتين دون تصادم أو إسقاط العملية");
const acmeStatusResponse = await worker.fetch(new Request("https://x/api/admin/status", { headers: { Authorization: `Bearer ${acmeAccess}` } }), env);
const acmeStatus = await acmeStatusResponse.json();
ok(acmeStatusResponse.status === 200 && acmeStatus.branches.length === 2 && acmeStatus.branches.some(b => b.code === "AC1") && acmeStatus.branches.some(b => b.code === "AC2"), "حصر لوحة إدارة الفروع في الشركة المصادق عليها");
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
  env2("MOBILE-SHIFT-START-1", "MAIN", "Shift", "Start", { Shift: { Status: "Open", StartedAt: today + "T08:00:00" }, UserName: "cashier" }),
  env2("MOBILE-SHIFT-CLOSE-1", "MAIN", "Shift", "Close", { Shift: { Status: "Closed", StartedAt: today + "T08:00:00", ClosedAt: today + "T16:00:00", CashSales: 75.5, CardSales: 25, TraderPayments: 12, ShopPurchases: 10 }, UserName: "cashier" }),
  env2("MOBILE-PRODUCT-1", "MAIN", "Product", "Upsert", { Barcode: "SKU-1", Name: "منتج اختبار", IsActive: true })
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
    Sale: { InvoiceNo: "M-RET-1", Total: 300, CreatedAt: today + "T10:30:00" },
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
const mgrUpsert = await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "DesktopMgr", passwordHash: hash100k, role: "Manager", displayName: "Mgr", branchCode: "BR1", active: true });
ok(mgrUpsert.s === 200 && mgrUpsert.j.branchCode === "BR1", "مزامنة حساب Manager مع حفظ الفرع المعيّن له");
const mgrLogin = await call("POST", "/api/auth/login", "", { username: "desktopmgr", password });
ok(mgrLogin.s === 200 && mgrLogin.j.role === "Manager" && mgrLogin.j.branchCode === "BR1", "دخول Manager يعيد الدور والفرع المعيّن");
const mgrWhoami = await (await worker.fetch(new Request("https://x/api/whoami", { headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}` } }), env)).json();
ok(mgrWhoami.role === "manager" && mgrWhoami.userRole === "manager" && mgrWhoami.branchCode === "BR1", "/api/whoami يعيد الدور الفعلي والفرع المعيّن");
const mgrStatusResponse = await worker.fetch(new Request("https://x/api/admin/status", { headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}` } }), env);
const mgrStatusJson = await mgrStatusResponse.json();
ok(mgrStatusResponse.status === 200 && mgrStatusJson.branches.length === 1 && !Object.prototype.hasOwnProperty.call(mgrStatusJson, "usage"), "مدير الفرع لا يرى إحصائيات الاستخدام أو إجمالي أحداث الشركة");
await call("PATCH", "/api/admin/branches/BR1", "owner-secret", { active: false });
const inactiveOwnerPull = await worker.fetch(new Request("https://x/api/sync/pull?afterId=0&branchCode=BR1", { headers: { Authorization: `Bearer ${caseLogin.j.accessToken}` } }), env);
ok(inactiveOwnerPull.status === 403, "رفض Owner من سحب بيانات فرع موقوف حتى بتوكن صالح");
const inactiveStaffPull = await worker.fetch(new Request("https://x/api/sync/pull?afterId=0&branchCode=BR1", { headers: { Authorization: `Bearer ${mgrLogin.j.accessToken}` } }), env);
ok(inactiveStaffPull.status === 403, "رفض sync pull لموظف فرعه موقوف حتى مع توكن صالح");
const inactiveStaffUpsert = await call("POST", "/api/admin/users/upsert", "owner-secret", { username: "inactive-branch-manager", passwordHash: hash100k, role: "Manager", displayName: "Inactive", branchCode: "BR1", active: true });
ok(inactiveStaffUpsert.s === 400, "رفض ربط مستخدم جديد بفرع موقوف");
await call("PATCH", "/api/admin/branches/BR1", "owner-secret", { active: true });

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
  body: JSON.stringify([env2("CASHIER-FORBIDDEN-EXPENSE", "BR1", "Expense", "Create", { Expense: { Amount: 1 } })])
}), env);
const cashierForbiddenPushJson = await cashierForbiddenPush.json();
ok(cashierForbiddenPush.status === 200 && cashierForbiddenPushJson.accepted === 0 && cashierForbiddenPushJson.rejected.length === 1, "منع الكاشير من إرسال نوع Expense عبر sync push");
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

// Create a pending product-price approval before the snapshot; it must survive restore.
await call("POST", "/api/sync/push", nk, [env2("PBACK-REQ", "BR1", "Product", "Upsert", { Barcode: "PBACK", Name: "Pending Backup Price", SalePrice: 7 })]);
ok((await env.DB.prepare("SELECT COUNT(*) c FROM price_changes WHERE company_code='MAIN' AND barcode='PBACK' AND status='pending'").first()).c === 1, "إنشاء طلب اعتماد سعر قبل النسخة");
const snapshotOnlyBranch = await call("POST", "/api/admin/branches", "owner-secret", { code: "SNAPONLY", name: "فرع داخل النسخة فقط" });
ok(snapshotOnlyBranch.s === 200, "إضافة فرع سيتم تضمينه في النسخة قبل الاستعادة");
for (let k = 1; k <= 3; k++) {
  const upRes = await worker.fetch(new Request("https://x/api/admin/backup/cloud", {
    method: "POST",
    headers: { Authorization: `Bearer ${ownerBearer}`, "content-type": "application/json" },
    body: JSON.stringify({ label: `Snap-${k}` })
  }), env);
  ok(upRes.status === 201 && (await upRes.json()).encrypted === true, `إنشاء ورفع نسخة سحابية مشفرة #${k}`);
}
const bkOverview = await (await worker.fetch(new Request("https://x/api/admin/backup", { headers: { Authorization: `Bearer ${ownerBearer}` } }), env)).json();
const cloudCount = bkOverview.cloudBackups.filter(b => b.kind === "cloud").length;
ok(cloudCount === 2, "الاحتفاظ بآخر نسختين سحابيتين فقط تلقائيًا");
const legacyJwtSecret = env.JWT_SECRET;
env.BACKUP_KEY = "test-dedicated-backup-key-that-is-over-32-characters";
env.BACKUP_LEGACY_KEY = legacyJwtSecret;
env.JWT_SECRET = "rotated-test-jwt-secret-that-is-over-32-characters";
const latestCloudRow = bkOverview.cloudBackups.find(x => x.kind === "cloud");
const legacyBackupGet = await worker.fetch(new Request(`https://x/api/admin/backup/cloud/${latestCloudRow.id}`, { headers: { "X-CashierGold-Key": "owner-secret" } }), env);
const legacySnapshot = { ...(await legacyBackupGet.json()).snapshot };
delete legacySnapshot.priceChanges;
const legacyRestore = await worker.fetch(new Request("https://x/api/admin/backup/restore", { method: "POST", headers: { "X-CashierGold-Key": "owner-secret", "content-type": "application/json" }, body: JSON.stringify({ source: "local", snapshot: legacySnapshot }) }), env);
ok(legacyRestore.status === 409, "رفض استعادة نسخة قديمة لا تحفظ طلبات اعتماد الأسعار بدل فقدها");
const dedicatedBackup = await call("POST", "/api/admin/backup/cloud", "owner-secret", { branchCode: "ALL", label: "مفتاح مخصص" });
const dedicatedRead = await call("GET", `/api/admin/backup/cloud/${dedicatedBackup.j.id}`, "owner-secret");
ok(dedicatedBackup.s === 201 && dedicatedRead.s === 200 && dedicatedRead.j.snapshot.companyCode === "MAIN", "النسخ الجديدة تستخدم BACKUP_KEY وتظل قابلة للفك بعد تدوير JWT_SECRET");

// Simulate a branch removed after snapshot, plus new post-snapshot branch/user/event.
await env.DB.prepare("DELETE FROM branches WHERE code='SNAPONLY' AND company_code='MAIN'").run();
const postSnapshotBranch = await call("POST", "/api/admin/branches", "owner-secret", { code: "POSTSNAP", name: "فرع بعد النسخة" });
ok(postSnapshotBranch.s === 200, "إنشاء فرع بعد النسخة لاختبار تعطيله عند الاستعادة");
const postSnapshotUser = await call("POST", "/api/admin/users", "owner-secret", { username: "post-snapshot-user", password: "Strong-Post-Snapshot-123!", role: "Owner", displayName: "Post Snapshot User" });
ok(postSnapshotUser.s === 201, "إنشاء مستخدم بعد النسخة لاختبار تعطيله عند الاستعادة");
await call("POST", "/api/sync/push", "owner-secret", [env2("POST-SNAP-EV", "MAIN", "Expense", "Create", { Expense: { Description: "مصروف بعد النسخة", Amount: 999 } })]);
await env.DB.prepare("UPDATE price_changes SET status='rejected',event_row=NULL WHERE company_code='MAIN' AND barcode='PBACK'").run();
await env.DB.prepare("UPDATE events SET held=2 WHERE company='MAIN' AND event_id='PBACK-REQ'").run();
const preRestoreCheck = await env.DB.prepare("SELECT event_id FROM events WHERE event_id='POST-SNAP-EV'").first();
ok(!!preRestoreCheck, "وجود الحدث المضاف بعد النسخة قبل الاستعادة");

const exportedSnap = await (await worker.fetch(new Request("https://x/api/admin/backup/export", { headers: { "X-CashierGold-Key": "owner-secret" } }), env)).json();
ok(exportedSnap.app === "Cashier Gold" && exportedSnap.events.length === exportedSnap.eventsCount && !JSON.stringify(exportedSnap).includes("password_hash"), "تصدير قاعدة البيانات كاملة بصيغة آمنة بدون بصمات كلمات المرور");

const restoreRes = await worker.fetch(new Request("https://x/api/admin/backup/restore", {
  method: "POST",
  headers: { "X-CashierGold-Key": "owner-secret", "content-type": "application/json" },
  body: JSON.stringify({ source: "cloud" })
}), env);
const restoreJson = await restoreRes.json();
const postRestoreCheck = await env.DB.prepare("SELECT event_id FROM events WHERE event_id='POST-SNAP-EV'").first();
ok(restoreRes.status === 200 && restoreJson.ok === true && !!restoreJson.safetyBackupId && !postRestoreCheck, "الاستعادة الفعلية تحذف ما بعد النسخة وتنشئ نسخة أمان تلقائية");
const restoredMobileUser = await env.DB.prepare("SELECT role,display_name,active,password_hash FROM owner_users WHERE lower(username)='mobile-created' AND company_code='MAIN'").first();
ok(!!restoredMobileUser && restoredMobileUser.role === "Owner" && restoredMobileUser.display_name === "Mobile Created" && restoredMobileUser.active === 1 && restoredMobileUser.password_hash !== "RESTORE_DISABLED$", "استعادة بيانات المستخدم مع الحفاظ على كلمة المرور الحالية");
const restoredPostSnapshotBranch = await env.DB.prepare("SELECT active FROM branches WHERE code='POSTSNAP' AND company_code='MAIN'").first();
ok(!!restoredPostSnapshotBranch && restoredPostSnapshotBranch.active === 0, "الفرع الذي أُنشئ بعد النسخة يبقى محفوظًا لكنه يتوقف بعد الاستعادة");
const restoredSnapshotOnlyBranch = await env.DB.prepare("SELECT active FROM branches WHERE code='SNAPONLY' AND company_code='MAIN'").first();
ok(!!restoredSnapshotOnlyBranch && restoredSnapshotOnlyBranch.active === 1 && restoreJson.branchPairing.some(x => x.code === "SNAPONLY" && x.key.length > 10), "إعادة إنشاء فرع النسخة بمفتاح ربط جديد وإرجاعه مرة واحدة");
const restoredPostSnapshotUser = await env.DB.prepare("SELECT active FROM owner_users WHERE username='post-snapshot-user' AND company_code='MAIN'").first();
ok(!!restoredPostSnapshotUser && restoredPostSnapshotUser.active === 0, "المستخدم الذي أُنشئ بعد النسخة يبقى محفوظًا ومعطلًا بعد الاستعادة");
const restoredPendingPrice = await env.DB.prepare("SELECT id,status,event_row FROM price_changes WHERE company_code='MAIN' AND barcode='PBACK'").first();
const restoredPendingEvent = await env.DB.prepare("SELECT held FROM events WHERE company='MAIN' AND event_id='PBACK-REQ'").first();
ok(!!restoredPendingPrice && restoredPendingPrice.status === "pending" && !!restoredPendingPrice.event_row && restoredPendingEvent?.held === 1, "استعادة طلبات اعتماد الأسعار وربطها بصف الحدث الجديد");

// Multi-tenant same username and branch code isolation across companies
ok((await call("POST", "/api/admin/branches", "owner-secret", { code: "AC1", name: "فرع بنفس الكود في MAIN" })).s === 200, "السماح بنفس كود الفرع داخل شركة مختلفة");

// Verify migration 0003 preserves legacy rows and restores secondary indexes.
const migrationDb = new DatabaseSync(":memory:");
migrationDb.exec(`
  CREATE TABLE branches (
    code TEXT PRIMARY KEY, company_code TEXT NOT NULL DEFAULT 'MAIN', name TEXT NOT NULL,
    key_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
    last_seen TEXT, last_sync_ok TEXT, last_error TEXT
  );
  CREATE UNIQUE INDEX ux_branches_key_hash ON branches(key_hash);
  CREATE INDEX ix_branches_company ON branches(company_code, code);
  CREATE TABLE owner_users (
    username TEXT PRIMARY KEY, company_code TEXT NOT NULL DEFAULT 'MAIN', password_hash TEXT NOT NULL,
    role TEXT NOT NULL, display_name TEXT, branch_code TEXT, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT
  );
  CREATE INDEX ix_users_company ON owner_users(company_code, username);
  INSERT INTO branches(code,company_code,name,key_hash,created_at) VALUES('BR1','MAIN','Branch 1','hash-main','2026-01-01');
  INSERT INTO owner_users(username,company_code,password_hash,role,display_name) VALUES('same-user','MAIN','hash','Owner','Main User');
`);
migrationDb.exec(fs.readFileSync(new URL("../migrations/0003_fix_composite_primary_keys.sql", import.meta.url), "utf8"));
ok(migrationDb.prepare("SELECT name FROM branches WHERE code='BR1' AND company_code='MAIN'").get()?.name === "Branch 1", "Migration 0003 preserves existing branch rows");
ok(migrationDb.prepare("SELECT display_name FROM owner_users WHERE username='same-user' AND company_code='MAIN'").get()?.display_name === "Main User", "Migration 0003 preserves existing user rows");
const branchIndexes = migrationDb.prepare("PRAGMA index_list('branches')").all().map(x => x.name);
const userIndexes = migrationDb.prepare("PRAGMA index_list('owner_users')").all().map(x => x.name);
ok(branchIndexes.includes("ux_branches_key_hash") && branchIndexes.includes("ix_branches_company"), "Migration 0003 restores required branch indexes");
ok(userIndexes.includes("ix_users_company"), "Migration 0003 restores required user index");
migrationDb.prepare("INSERT INTO branches(code,company_code,name,key_hash,created_at) VALUES('BR1','ACME','ACME Branch','hash-acme','2026-01-02')").run();
migrationDb.prepare("INSERT INTO owner_users(username,company_code,password_hash,role) VALUES('same-user','ACME','hash','Owner')").run();
ok(migrationDb.prepare("SELECT COUNT(*) AS n FROM branches WHERE code='BR1'").get().n === 2, "Migration 0003 permits same branch code across companies");
ok(migrationDb.prepare("SELECT COUNT(*) AS n FROM owner_users WHERE username='same-user'").get().n === 2, "Migration 0003 permits same username across companies");
assert.throws(() => migrationDb.prepare("INSERT INTO branches(code,company_code,name,key_hash,created_at) VALUES('BR2','MAIN','Dup','hash-main','2026-01-03')").run(), /UNIQUE/);
ok(true, "Migration 0003 still enforces unique branch API key hashes");
migrationDb.close();

// Verify migration 0004 converts legacy global event IDs into company-scoped uniqueness.
const migrationEventsDb = new DatabaseSync(":memory:");
migrationEventsDb.exec(`
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
    company TEXT NOT NULL DEFAULT 'MAIN', branch_code TEXT NOT NULL, device_id TEXT,
    entity_type TEXT NOT NULL, operation TEXT NOT NULL, payload TEXT NOT NULL,
    created_at TEXT, received_at TEXT NOT NULL, held INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX ix_events_pull ON events(id, held, entity_type);
  CREATE INDEX ix_events_company_branch_type ON events(company, branch_code, entity_type, operation, held, id);
  INSERT INTO events(event_id,company,branch_code,entity_type,operation,payload,received_at)
    VALUES('shared-id','MAIN','MAIN','Sale','Create','{}','2026-01-01');
`);
migrationEventsDb.exec(fs.readFileSync(new URL("../migrations/0004_company_scoped_event_ids.sql", import.meta.url), "utf8"));
ok(migrationEventsDb.prepare("SELECT company FROM events WHERE event_id='shared-id'").get()?.company === "MAIN", "Migration 0004 preserves existing event rows");
migrationEventsDb.prepare("INSERT INTO events(event_id,company,branch_code,entity_type,operation,payload,received_at) VALUES('shared-id','ACME','AC1','Sale','Create','{}','2026-01-02')").run();
ok(migrationEventsDb.prepare("SELECT COUNT(*) AS n FROM events WHERE event_id='shared-id'").get().n === 2, "Migration 0004 permits identical event IDs across companies");
assert.throws(() => migrationEventsDb.prepare("INSERT INTO events(event_id,company,branch_code,entity_type,operation,payload,received_at) VALUES('shared-id','MAIN','MAIN','Sale','Create','{}','2026-01-03')").run(), /UNIQUE/);
ok(true, "Migration 0004 still enforces idempotency inside each company");
const eventIndexes = migrationEventsDb.prepare("PRAGMA index_list('events')").all().map(x => x.name);
ok(eventIndexes.includes("ix_events_pull") && eventIndexes.includes("ix_events_company_branch_type"), "Migration 0004 restores event query indexes");
migrationEventsDb.close();

let scheduledTask;
await worker.scheduled({ cron: "*/15 * * * *", scheduledTime: Date.now() }, env, { waitUntil(promise) { scheduledTask = promise; } });
const scheduledResults = await scheduledTask;
const mainScheduledCount = await env.DB.prepare("SELECT COUNT(*) c FROM cloud_backups WHERE company_code='MAIN' AND branch_code='ALL' AND kind='cloud'").first();
const acmeScheduledCount = await env.DB.prepare("SELECT COUNT(*) c FROM cloud_backups WHERE company_code='ACME' AND branch_code='ALL' AND kind='cloud'").first();
ok(scheduledResults.length >= 2 && scheduledResults.every(x => x.ok) && mainScheduledCount.c === 2 && acmeScheduledCount.c === 1, "النسخ السحابي المجدول يعمل دون تشغيل جهاز المحل ويحتفظ بنسختين لكل شركة " + JSON.stringify({ scheduledResults, mainCount: mainScheduledCount.c, acmeCount: acmeScheduledCount.c }));

console.log(`\n${pass} checks passed`);
