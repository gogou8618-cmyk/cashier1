import { DatabaseSync } from "node:sqlite";
export function makeD1(schema) {
  const db = new DatabaseSync(":memory:"); db.exec(schema);
  const stmt = (sql, args = []) => ({
    sql,
    args,
    bind: (...a) => stmt(sql, a),
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    // Mirrors real Cloudflare D1, which returns meta.last_row_id alongside meta.changes
    // on every run()/batch() result — relied on by price-change restore in index.js to
    // link a freshly-inserted row without an ambiguous re-query.
    async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
  });
  return {
    prepare: (s) => stmt(s),
    async batch(statements) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = statements.map((s) => {
          const r = db.prepare(s.sql).run(...s.args);
          return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
        });
        db.exec("COMMIT");
        return res;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    _db: db
  };
}
