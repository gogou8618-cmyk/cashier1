CREATE TABLE IF NOT EXISTS companies (
  code TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL);
INSERT OR IGNORE INTO companies(code,name,active,created_at) VALUES('MAIN','الشركة الرئيسية',1,CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS branches (
  code TEXT NOT NULL, company_code TEXT NOT NULL DEFAULT 'MAIN', name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
  last_seen TEXT, last_sync_ok TEXT, last_error TEXT,
  PRIMARY KEY(code, company_code));
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT 'MAIN', branch_code TEXT NOT NULL, device_id TEXT,
  entity_type TEXT NOT NULL, operation TEXT NOT NULL, payload TEXT NOT NULL,
  created_at TEXT, received_at TEXT NOT NULL,
  held INTEGER NOT NULL DEFAULT 0,  -- 0 = يُوزَّع, 1 = بانتظار اعتماد المالك, 2 = مرفوض
  -- هذا القيد موجود أصلاً في migrations/0005_company_scoped_event_ids.sql وأي قاعدة قديمة
  -- طبّقت الترحيلات بترتيبها هتاخده صح. لكن لو بيئة جديدة اتبنت من ملف المخطط ده لوحده (schema.sql)
  -- بدون تشغيل الترحيلات، كانت هتفتقد هذا القيد، فيختلف ضمان منع تكرار الأحداث (event_id) بين
  -- الشركات حسب طريقة إنشاء القاعدة. اتأكد الخطأ ده بمراجعة خارجية، فاتضاف هنا كمان لضمان تطابق
  -- كل بيئة جديدة مع النتيجة النهائية للترحيلات بغض النظر عن طريقة الإنشاء.
  UNIQUE(company, event_id));
CREATE INDEX IF NOT EXISTS ix_events_pull ON events(id, held, entity_type);
CREATE INDEX IF NOT EXISTS ix_events_company_branch_type ON events(company, branch_code, entity_type, operation, held, id);
CREATE TABLE IF NOT EXISTS mobile_return_balances (
  company_code TEXT NOT NULL, branch_code TEXT NOT NULL, invoice_no TEXT NOT NULL, barcode TEXT NOT NULL,
  sold_quantity REAL NOT NULL CHECK(sold_quantity>=0), returned_quantity REAL NOT NULL DEFAULT 0 CHECK(returned_quantity>=0 AND returned_quantity<=sold_quantity),
  PRIMARY KEY(company_code,branch_code,invoice_no,barcode));
CREATE TABLE IF NOT EXISTS product_prices (
  barcode TEXT PRIMARY KEY, price REAL NOT NULL, updated_at TEXT NOT NULL, decided_by TEXT);
CREATE TABLE IF NOT EXISTS product_prices_by_company (
  company_code TEXT NOT NULL, barcode TEXT NOT NULL, price REAL NOT NULL,
  updated_at TEXT NOT NULL, decided_by TEXT,
  PRIMARY KEY(company_code, barcode));
CREATE TABLE IF NOT EXISTS price_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, company_code TEXT NOT NULL DEFAULT 'MAIN', barcode TEXT NOT NULL, name TEXT,
  old_price REAL, new_price REAL NOT NULL, branch_code TEXT NOT NULL,
  status TEXT NOT NULL, event_row INTEGER, created_at TEXT NOT NULL,
  decided_at TEXT, decided_by TEXT);
CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, company_code TEXT NOT NULL DEFAULT 'MAIN', branch_code TEXT,
  direction TEXT NOT NULL, entity_type TEXT, count INTEGER DEFAULT 0,
  result TEXT NOT NULL, detail TEXT);
CREATE INDEX IF NOT EXISTS ix_log_ts ON sync_log(id);
CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT PRIMARY KEY, requests INTEGER NOT NULL DEFAULT 0,
  bytes_in INTEGER NOT NULL DEFAULT 0, bytes_out INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS usage_daily_by_company (
  company_code TEXT NOT NULL, day TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0,
  bytes_in INTEGER NOT NULL DEFAULT 0, bytes_out INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(company_code, day));
CREATE TABLE IF NOT EXISTS owner_users (
  username TEXT NOT NULL, company_code TEXT NOT NULL DEFAULT 'MAIN', password_hash TEXT NOT NULL, role TEXT NOT NULL,
  display_name TEXT, branch_code TEXT, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT,
  PRIMARY KEY(username, company_code));
CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_hash TEXT PRIMARY KEY, username TEXT NOT NULL, company_code TEXT NOT NULL DEFAULT 'MAIN',
  created_at TEXT, expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_refresh_username ON refresh_tokens(username);
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0,
  first_fail_ms INTEGER NOT NULL, locked_until_ms INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS cloud_backups (
  id TEXT PRIMARY KEY, company_code TEXT NOT NULL, branch_code TEXT,
  kind TEXT NOT NULL DEFAULT 'cloud', label TEXT, encrypted INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL,
  created_by TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_cloud_backups_company ON cloud_backups(company_code, kind, created_at);
CREATE INDEX IF NOT EXISTS ix_cloud_backups_branch_kind_created ON cloud_backups(company_code, branch_code, kind, created_at DESC);
CREATE TABLE IF NOT EXISTS backup_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT, company_code TEXT NOT NULL,
  op TEXT NOT NULL, status TEXT NOT NULL, user_name TEXT, details TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_backup_activity_company ON backup_activity(company_code, id);
