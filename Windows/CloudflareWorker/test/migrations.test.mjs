import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

const db = new DatabaseSync(":memory:");
try {
  // Minimal pre-tenant production-shaped schema, including representative live data.
  db.exec(`
    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
      company TEXT, branch_code TEXT, device_id TEXT, entity_type TEXT,
      operation TEXT, payload TEXT, created_at TEXT, received_at TEXT,
      held INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE branches (
      code TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
      last_seen TEXT, last_sync_ok TEXT, last_error TEXT
    );
    CREATE TABLE owner_users (
      username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, role TEXT NOT NULL,
      display_name TEXT, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT
    );
    CREATE TABLE refresh_tokens (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL);
    CREATE TABLE price_changes (id INTEGER PRIMARY KEY, branch_code TEXT, status TEXT);
    CREATE TABLE sync_log (id INTEGER PRIMARY KEY, branch_code TEXT, direction TEXT);
    CREATE TABLE product_prices (barcode TEXT PRIMARY KEY, price REAL NOT NULL, updated_at TEXT, decided_by TEXT);
    CREATE TABLE usage_daily (day TEXT PRIMARY KEY, requests INTEGER DEFAULT 0, bytes_in INTEGER DEFAULT 0, bytes_out INTEGER DEFAULT 0, errors INTEGER DEFAULT 0);
    INSERT INTO branches(code,name,key_hash,created_at) VALUES('BR1','فرع قائم','hash-br1','2026-01-01');
    INSERT INTO owner_users(username,password_hash,role,display_name,updated_at) VALUES('gold','preserved-hash','Admin','gold','2026-01-01');
    INSERT INTO refresh_tokens(id,token_hash) VALUES('rt-1','refresh-hash');
    INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held)
      VALUES('same-client-event','ACME','BR1','device-acme','Product','Upsert','{}','2026-01-01','2026-01-01',0);
    INSERT INTO price_changes(id,branch_code,status) VALUES(1,'BR1','pending');
    INSERT INTO sync_log(id,branch_code,direction) VALUES(1,'BR1','server');
    INSERT INTO product_prices(barcode,price,updated_at,decided_by) VALUES('111',125,'2026-01-01','gold');
    INSERT INTO usage_daily(day,requests,bytes_in,bytes_out,errors) VALUES('2026-01-01',7,100,200,0);
  `);

  const migrationRoot = new URL("../migrations/", import.meta.url);
  for (const file of [
    "0001_company_scope.sql",
    "0002_rbac_tenants_backups.sql",
    "0003_fix_composite_primary_keys.sql",
    "0004_r2_archive_index.sql",
    "0005_company_scoped_event_ids.sql",
  ]) {
    db.exec(fs.readFileSync(new URL(file, migrationRoot), "utf8"));
  }

  assert.equal(db.prepare("SELECT company_code FROM branches WHERE code='BR1'").get().company_code, "ACME");
  assert.equal(db.prepare("SELECT password_hash FROM owner_users WHERE username='gold'").get().password_hash, "preserved-hash");
  assert.equal(db.prepare("SELECT token_hash FROM refresh_tokens WHERE id='rt-1'").get().token_hash, "refresh-hash");
  assert.equal(db.prepare("SELECT price FROM product_prices_by_company WHERE company_code='MAIN' AND barcode='111'").get().price, 125);
  assert.equal(db.prepare("SELECT requests FROM usage_daily_by_company WHERE day='2026-01-01'").get().requests, 7);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM price_changes").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_log").get().n, 1);
  assert.equal(db.prepare("SELECT event_id FROM events WHERE company='ACME'").get().event_id, "same-client-event");
  db.prepare("INSERT INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run("same-client-event","MAIN","BR1","device-main","Expense","Create","{}","2026-01-02","2026-01-02",0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE event_id='same-client-event'").get().n, 2);


  db.prepare("INSERT INTO branches(code,company_code,name,key_hash,created_at) VALUES(?,?,?,?,?)")
    .run("BR1","MAIN","Main branch","hash-main","2026-01-02");
  db.prepare("INSERT INTO owner_users(username,company_code,password_hash,role,updated_at) VALUES(?,?,?,?,?)")
    .run("gold","ACME","different-hash","Owner","2026-01-02");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM branches WHERE code='BR1'").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_users WHERE username='gold'").get().n, 2);

  const branchIndexes = db.prepare("PRAGMA index_list('branches')").all();
  const userIndexes = db.prepare("PRAGMA index_list('owner_users')").all();
  const backupIndexes = db.prepare("PRAGMA index_list('cloud_backups')").all();
  assert.ok(branchIndexes.some(x => x.name === "ux_branches_key_hash" && x.unique === 1));
  assert.ok(branchIndexes.some(x => x.name === "ix_branches_company"));
  assert.ok(userIndexes.some(x => x.name === "ix_users_company"));
  assert.ok(backupIndexes.some(x => x.name === "ix_cloud_backups_branch_kind_created"));

  let duplicateKeyRejected = false;
  try {
    db.prepare("INSERT INTO branches(code,company_code,name,key_hash,created_at) VALUES(?,?,?,?,?)")
      .run("BR2","ACME","Duplicate key hash","hash-br1","2026-01-03");
  } catch { duplicateKeyRejected = true; }
  assert.equal(duplicateKeyRejected, true);
  console.log("PASS full legacy-to-tenant migration chain preserves records, account hashes, indexes, and tenant key reuse");
} finally {
  db.close();
}
