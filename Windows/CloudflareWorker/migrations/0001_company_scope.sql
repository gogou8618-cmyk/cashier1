-- Draft migration for review. It is not applied by this package and must be tested against
-- a disposable D1 database before a separately approved production rollout.
CREATE TABLE IF NOT EXISTS companies (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
INSERT OR IGNORE INTO companies(code,name,active,created_at)
VALUES('MAIN','الشركة الرئيسية',1,CURRENT_TIMESTAMP);

-- Preserve tenant codes already carried by synchronized events. Codes that cannot be
-- normalized to the supported alphabet remain unassigned for explicit review.
INSERT OR IGNORE INTO companies(code,name,active,created_at)
SELECT DISTINCT upper(trim(company)),upper(trim(company)),1,CURRENT_TIMESTAMP
FROM events
WHERE company IS NOT NULL AND trim(company)<>'' AND length(trim(company)) BETWEEN 2 AND 32
  AND upper(trim(company)) NOT GLOB '*[^A-Z0-9_-]*';

ALTER TABLE branches ADD COLUMN company_code TEXT NOT NULL DEFAULT 'MAIN';
CREATE UNIQUE INDEX IF NOT EXISTS ux_branches_key_hash ON branches(key_hash);
CREATE INDEX IF NOT EXISTS ix_branches_company ON branches(company_code,code);

-- events.company already carries a tenant value in the desktop protocol.
UPDATE events SET company='MAIN' WHERE company IS NULL OR trim(company)='';
CREATE INDEX IF NOT EXISTS ix_events_company_branch_type ON events(company,branch_code,entity_type,operation,held,id);
UPDATE branches SET company_code=(
  SELECT upper(trim(e.company)) FROM events e
  WHERE upper(e.branch_code)=upper(branches.code) AND e.company IS NOT NULL AND trim(e.company)<>''
    AND upper(trim(e.company)) NOT GLOB '*[^A-Z0-9_-]*'
  GROUP BY upper(trim(e.company))
  HAVING COUNT(DISTINCT upper(trim(e.company)))=1
  LIMIT 1
)
WHERE EXISTS(
  SELECT 1 FROM events e WHERE upper(e.branch_code)=upper(branches.code)
    AND e.company IS NOT NULL AND trim(e.company)<>'' AND upper(trim(e.company)) NOT GLOB '*[^A-Z0-9_-]*'
  GROUP BY e.branch_code HAVING COUNT(DISTINCT upper(trim(e.company)))=1
);

ALTER TABLE owner_users ADD COLUMN company_code TEXT NOT NULL DEFAULT 'MAIN';
ALTER TABLE refresh_tokens ADD COLUMN company_code TEXT NOT NULL DEFAULT 'MAIN';
ALTER TABLE price_changes ADD COLUMN company_code TEXT NOT NULL DEFAULT 'MAIN';
ALTER TABLE sync_log ADD COLUMN company_code TEXT NOT NULL DEFAULT 'MAIN';
UPDATE price_changes SET company_code=COALESCE((SELECT company_code FROM branches WHERE code=price_changes.branch_code),'MAIN');
UPDATE sync_log SET company_code=COALESCE((SELECT company_code FROM branches WHERE code=sync_log.branch_code),'MAIN');
CREATE INDEX IF NOT EXISTS ix_users_company ON owner_users(company_code,username);
CREATE INDEX IF NOT EXISTS ix_prices_company_status ON price_changes(company_code,status,id);
CREATE INDEX IF NOT EXISTS ix_logs_company_ts ON sync_log(company_code,id);

-- Keep the legacy global price table intact for rollback. New code reads and writes only this
-- tenant-keyed table; existing prices are assigned to MAIN without altering their values.
CREATE TABLE IF NOT EXISTS product_prices_by_company (
  company_code TEXT NOT NULL,
  barcode TEXT NOT NULL,
  price REAL NOT NULL,
  updated_at TEXT NOT NULL,
  decided_by TEXT,
  PRIMARY KEY(company_code,barcode)
);
INSERT OR IGNORE INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by)
SELECT 'MAIN',barcode,price,updated_at,decided_by FROM product_prices;
CREATE TABLE IF NOT EXISTS usage_daily_by_company (
  company_code TEXT NOT NULL,
  day TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  bytes_in INTEGER NOT NULL DEFAULT 0,
  bytes_out INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(company_code,day)
);
INSERT OR IGNORE INTO usage_daily_by_company(company_code,day,requests,bytes_in,bytes_out,errors)
SELECT 'MAIN',day,requests,bytes_in,bytes_out,errors FROM usage_daily;

