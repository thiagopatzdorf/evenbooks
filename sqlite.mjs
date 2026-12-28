// The D1 interface over Node's own SQLite, so the same code runs on one file on your machine. batch() is one transaction.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export const SCHEMA = readFileSync(new URL('./src/schema.sql', import.meta.url), 'utf8');
export function open(file = ':memory:') {
  const db = new DatabaseSync(file), cache = new Map();
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;\n${SCHEMA}`);
  const st = (sql) => { let s = cache.get(sql); if (!s) cache.set(sql, s = db.prepare(sql)); return s; };
  const go = (sql, a) => (/^\s*(SELECT|WITH)/i.test(sql) ? { results: st(sql).all(...a), meta: { changes: 0 } } : { results: [], meta: { changes: Number(st(sql).run(...a).changes) } });
  const prep = (sql, a = []) => ({ sql, a, bind: (...b) => prep(sql, b), first: async () => st(sql).get(...a) ?? null, all: async () => ({ results: st(sql).all(...a) }), run: async () => go(sql, a) });
  // no await between BEGIN and COMMIT: nothing else can run in the middle
  const batch = async (list) => { db.exec('BEGIN IMMEDIATE'); try { const r = list.map((s) => go(s.sql, s.a)); db.exec('COMMIT'); return r; } catch (e) { if (db.isTransaction) db.exec('ROLLBACK'); throw e; } };
  return { db, prepare: (sql) => prep(sql), batch };
}
