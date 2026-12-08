-- Speeds up latest-archive lookup and two-copy retention by company and branch.
CREATE INDEX IF NOT EXISTS ix_cloud_backups_branch_kind_created
ON cloud_backups(company_code, branch_code, kind, created_at DESC);
