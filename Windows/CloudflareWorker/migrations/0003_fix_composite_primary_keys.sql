-- Migration 0003: rebuild `branches` and `owner_users` with the composite primary key
-- that schema.sql and migration 0002 already assume (same branch code / username allowed
-- to repeat across different companies), but which SQLite/D1 cannot apply via a plain
-- ALTER TABLE (SQLite has no "ALTER TABLE ... DROP/CHANGE PRIMARY KEY").
--
-- Without this migration, a database created before this change still enforces the OLD
-- single-column PRIMARY KEY (branches.code, owner_users.username) even after 0001/0002
-- have been applied, so a second company trying to reuse a branch code or username that
-- already exists in another company will fail with a UNIQUE/PRIMARY KEY constraint error.
--
-- Run this ONCE, after 0001_company_scope.sql and 0002_rbac_tenants_backups.sql have both
-- been applied, against the real production database:
--   npx wrangler d1 execute cashier-gold-sync --remote --file=migrations/0003_fix_composite_primary_keys.sql
-- All existing rows are preserved; nothing is deleted. Safe to run against a disposable
-- copy of the database first to confirm, as with any migration here.

CREATE TABLE branches_v2 (
  code TEXT NOT NULL, company_code TEXT NOT NULL DEFAULT 'MAIN', name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
  last_seen TEXT, last_sync_ok TEXT, last_error TEXT,
  PRIMARY KEY(code, company_code)
);
INSERT INTO branches_v2 (code, company_code, name, key_hash, active, created_at, last_seen, last_sync_ok, last_error)
  SELECT code, company_code, name, key_hash, active, created_at, last_seen, last_sync_ok, last_error FROM branches;
DROP TABLE branches;
ALTER TABLE branches_v2 RENAME TO branches;

CREATE TABLE owner_users_v2 (
  username TEXT NOT NULL, company_code TEXT NOT NULL DEFAULT 'MAIN', password_hash TEXT NOT NULL, role TEXT NOT NULL,
  display_name TEXT, branch_code TEXT, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT,
  PRIMARY KEY(username, company_code)
);
INSERT INTO owner_users_v2 (username, company_code, password_hash, role, display_name, branch_code, active, updated_at)
  SELECT username, company_code, password_hash, role, display_name, branch_code, active, updated_at FROM owner_users;
DROP TABLE owner_users;
ALTER TABLE owner_users_v2 RENAME TO owner_users;

-- Recreate indexes that belonged to the old tables. SQLite drops table-owned indexes
-- when the source tables are dropped above; without these, lookups and key-hash uniqueness
-- silently lose their intended indexes after the rebuild.
CREATE UNIQUE INDEX IF NOT EXISTS ux_branches_key_hash ON branches(key_hash);
CREATE INDEX IF NOT EXISTS ix_branches_company ON branches(company_code, code);
CREATE INDEX IF NOT EXISTS ix_users_company ON owner_users(company_code, username);
