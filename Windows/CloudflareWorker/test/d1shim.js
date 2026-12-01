import { DatabaseSync } from "node:sqlite";
export function makeD1(schema) {
  const db = new DatabaseSync(":memory:"); db.exec(schema);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; }
  });
  return { prepare: (s) => stmt(s), _db: db };
}
