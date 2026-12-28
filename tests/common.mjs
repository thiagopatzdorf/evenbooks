import { open } from '../sqlite.mjs';
import { call } from '../src/operations.js';
import { routes } from '../src/routes.js';

export const NOW = Date.parse('2026-12-28T15:00:00Z');
export function world(DB = open()) {
  const env = { DB, SALT: 's'.repeat(32) }; let now = NOW;
  const op = async (key, name, args = {}) => { const r = await call(env, name, key, args, { now }); return { status: r.status, ...r.body }; };
  const http = (path, init = {}) => routes(new Request(`https://evenbooks.test${path}`, init), env, { now: () => now });
  const company = async (a = {}) => (await op(null, 'company_create', { name: 'Acme', ...a })).key;
  return { env, op, http, company, raw: DB.db, pass: (ms) => { now += ms; } };
}
export const entry = (date, dr, cr, v, x = {}) => ({ date, lines: [{ account: dr, debit: v }, { account: cr, credit: v }], ...x });
