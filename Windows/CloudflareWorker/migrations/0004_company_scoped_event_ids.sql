-- Migration 0004: scope event idempotency to the owning company.
-- The legacy global UNIQUE(event_id) constraint could silently discard a valid write
-- when another tenant happened to submit the same client-generated event identifier.
-- Preserve every existing row and keep server-side event row IDs stable.
CREATE TABLE events_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT 'MAIN',
  branch_code TEXT NOT NULL,
  device_id TEXT,
  entity_type TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT,
  received_at TEXT NOT NULL,
  held INTEGER NOT NULL DEFAULT 0,
  UNIQUE(company, event_id)
);
INSERT INTO events_v2(id,event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held)
  SELECT id,event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held FROM events;
DROP TABLE events;
ALTER TABLE events_v2 RENAME TO events;
CREATE INDEX IF NOT EXISTS ix_events_pull ON events(id, held, entity_type);
CREATE INDEX IF NOT EXISTS ix_events_company_branch_type ON events(company, branch_code, entity_type, operation, held, id);
