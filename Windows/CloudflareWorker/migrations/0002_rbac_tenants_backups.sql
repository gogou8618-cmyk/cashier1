-- Migration 0002: RBAC branch_code assignment, composite multi-tenant keys, brute-force protection, and cloud backups
ALTER TABLE owner_users ADD COLUMN branch_code TEXT;

CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  first_fail_ms INTEGER NOT NULL,
  locked_until_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cloud_backups (
  id TEXT PRIMARY KEY,
  company_code TEXT NOT NULL,
  branch_code TEXT,
  kind TEXT NOT NULL DEFAULT 'cloud',
  label TEXT,
  encrypted INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_cloud_backups_company ON cloud_backups(company_code, kind, created_at);

CREATE TABLE IF NOT EXISTS backup_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_code TEXT NOT NULL,
  op TEXT NOT NULL,
  status TEXT NOT NULL,
  user_name TEXT,
  details TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_backup_activity_company ON backup_activity(company_code, id);
