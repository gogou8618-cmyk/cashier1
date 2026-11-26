import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export interface D1Statement {
  sql: string;
  args: unknown[];
  bind: (...a: unknown[]) => D1Statement;
  first: <T = Record<string, unknown>>() => Promise<T | null>;
  all: <T = Record<string, unknown>>() => Promise<{ results: T[] }>;
  run: () => Promise<{ meta: { changes: number } }>;
}

export interface D1Database {
  prepare: (sql: string) => D1Statement;
  batch: (statements: D1Statement[]) => Promise<Array<{ meta: { changes: number } }>>;
  _db: DatabaseSync;
}

export function createD1Database(schemaPath: string, dbPath: string): D1Database {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  const schema = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schema);
  try {
    db.exec('ALTER TABLE owner_users ADD COLUMN branch_code TEXT');
  } catch {
    // column already exists
  }

  const stmt = (sql: string, args: unknown[] = []): D1Statement => ({
    sql,
    args,
    bind: (...a: unknown[]) => stmt(sql, a),
    async first<T = Record<string, unknown>>() {
      return (db.prepare(sql).get(...(args as never[])) as T | undefined) ?? null;
    },
    async all<T = Record<string, unknown>>() {
      return { results: db.prepare(sql).all(...(args as never[])) as T[] };
    },
    async run() {
      const r = db.prepare(sql).run(...(args as never[]));
      return { meta: { changes: Number(r.changes) } };
    },
  });

  return {
    prepare: (s: string) => stmt(s),
    async batch(statements: D1Statement[]) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((s) => {
          const r = db.prepare(s.sql).run(...(s.args as never[]));
          return { meta: { changes: Number(r.changes) } };
        });
        db.exec('COMMIT');
        return results;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    _db: db,
  };
}
