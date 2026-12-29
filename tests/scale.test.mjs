// House rule: prove 100,000 companies before saying it holds. One of them is big (60,000 entries), the rest are small.
// Runs only inside the monorepo, where packages/escala lives; the published copy skips it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { SCHEMA } from '../sqlite.mjs';
import { sha256 } from '../src/money.js';
import { call } from '../src/operations.js';
import { mine } from '../src/people.js';
import { NOW, world } from './common.mjs';

const lib = new URL('../../../packages/escala/escala.mjs', import.meta.url), BIG = 60000, N = 100000;
test('100,000 companies: no route scans a table, answers stay right and fast', { skip: !existsSync(lib) }, async (t) => {
  const { d1Vigiado, medir } = await import(lib), db = d1Vigiado(SCHEMA), one = db.batch;
  db.batch = async (l) => { db.db.exec('BEGIN'); try { const r = await one(l); db.db.exec('COMMIT'); return r; } catch (e) { db.db.exec('ROLLBACK'); throw e; } };
  const w = world(db), key = await w.company(), org = db.db.prepare('SELECT id FROM orgs').get().id, seq = (n) => `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${n})`;
  db.db.exec(`BEGIN;
    ${seq(N)} INSERT INTO orgs (id, name, currency, exp, created, demo) SELECT 'co_' || i, 'Co ' || i, 'USD', 2, 0, i % 1000 = 0 FROM s;
    ${seq(N)} INSERT INTO accounts (org, code, name, type, detail) SELECT 'co_' || i, a.column1, a.column2, a.column3, a.column4 FROM s, (VALUES ('1000', 'Checking', 'asset', 'bank'), ('4000', 'Sales', 'income', '')) a;
    ${seq(N * 2)} INSERT INTO lines (org, entry, n, date, account, amount) SELECT 'co_' || ((i - 1) / 2 + 1), 'je_' || i, n.column1, '2026-0' || (1 + i % 9) || '-15', n.column2, n.column3 * i FROM s, (VALUES (1, '1000', 1), (2, '4000', -1)) n;
    ${seq(N * 2)} INSERT INTO entries (org, id, no, date, source, by_key, created) SELECT 'co_' || ((i - 1) / 2 + 1), 'je_' || i, 1 + i % 2, '2026-0' || (1 + i % 9) || '-15', 'journal', 'x', 0 FROM s;
    ${seq(BIG)} INSERT INTO lines (org, entry, n, date, account, amount) SELECT '${org}', 'jb_' || i, n.column1, date('2016-01-01', '+' || (i % 4000) || ' days'), n.column2, n.column3 * (i % 977 + 1) FROM s, (VALUES (1, '1000', 1), (2, '4000', -1)) n;
    ${seq(BIG)} INSERT INTO entries (org, id, no, date, source, by_key, created) SELECT '${org}', 'jb_' || i, i, date('2016-01-01', '+' || (i % 4000) || ' days'), 'journal', 'x', 0 FROM s;
    ${seq(N * 2)} INSERT INTO people (org, id, email, sub, role, created) SELECT 'co_' || ((i - 1) / 2 + 1), 'pe_' || i, 'p' || (i % 150000) || '@example.com', CASE WHEN i % 10 THEN 'g' || (i % 150000) END, 'owner', 0 FROM s;
    ${seq(20000)} INSERT INTO bank_lines (org, id, account, date, amount, description, payee, entry) SELECT '${org}', 'bl_' || i, '1000', date('2016-01-01', '+' || (i % 4000) || ' days'), i % 977 + 1, 'P ' || i, 'P', CASE WHEN i > 100 THEN 'jb_' || i END FROM s;
    COMMIT;`);
  const inv = await w.op(key, 'invoice_create', { contact: 'Zed', lines: [{ description: 'x', price: '5' }] }); assert.equal(inv.status, 'open');
  let n = 0; const J = { date: '2026-12-01', lines: [{ account: '1000', debit: '1' }, { account: '4000', credit: '1' }] };
  const calls = { overview: {}, journal_list: { limit: 50 }, 'journal_list ': { limit: 50, cursor: '2020-01-01.30000' }, report_profit_and_loss: { compare: 'previous_year' }, report_balance_sheet: { date: '2024-05-17' }, report_trial_balance: { date: '2021-02-10' }, report_ledger: { account: '1000', from: '2020-01-01' }, report_aging: { kind: 'invoice' }, report_tax: {}, bank_list: { account: '1000' }, document_list: { kind: 'invoice' }, bank_reconcile: { account: '1000', date: '2026-12-15', balance: '1' }, bank_import: { account: '1000', content: 'Date,Description,Amount\n2026-12-02,X,5\n' }, integrity_check: {}, contact_list: {}, account_list: {}, key_list: {}, person_list: {}, journal_post: J, 'export': { what: 'journal', cursor: '30000' } }, table = {};
  for (const [name, a] of Object.entries(calls)) table[name.trim() + (name.endsWith(' ') ? ' (middle)' : '')] = await medir(20, async () => { const r = await w.op(key, name.trim(), name === 'journal_post' ? { ...a, request_id: `r${n++}` } : a); assert.equal(r.status, 200, `${name}: ${r.message}`); });
  // Google accounts: /api/me and the check of every call by a signed-in person, against 200,000 memberships
  const P = { sub: 'g77', email: 'p77@example.com', name: 'P' }; table['api/me'] = await medir(20, async () => assert.deepEqual((await mine(db, P)).map((c) => c.id).sort(), ['co_39', 'co_75039']));
  assert.equal((await call(w.env, 'overview', 'co_75039', {}, { now: NOW, person: P })).status, 200); assert.equal((await call(w.env, 'overview', 'co_40', {}, { now: NOW, person: P })).status, 401);
  await db.prepare('INSERT INTO keys VALUES (?, ?, ?, ?, ?, 0)').bind(await sha256(`eb_${'a'.repeat(48)}`), 'k', 'co_77777', 'viewer', 'x').run();
  assert.equal((await w.op(`eb_${'a'.repeat(48)}`, 'overview')).cash, ((155553 + 155554) / 100).toFixed(2));
  for (const d of ['2016-01-01', '2019-07-31', '2020-02-29', '2024-05-17']) assert.equal((await w.op(key, 'report_trial_balance', { date: d })).total_debit, (db.db.prepare("SELECT SUM(amount) s FROM lines WHERE org = ? AND date <= ? AND account = '1000'").get(org, d).s / 100).toFixed(2), d);
  // json_each walks the few rows of the call itself; "SELECT 1 x" and constant subqueries read no table
  const bad = db.varreduras().filter((v) => v.plano.some((p) => /^SCAN /.test(p) && !/^SCAN (CONSTANT ROW|v VIRTUAL|json_each VIRTUAL|\(subquery|\d+)/.test(p)));
  assert.deepEqual(bad, []);
  t.diagnostic(JSON.stringify(Object.fromEntries(Object.entries(table).map(([k, v]) => [k, [v.p50, v.p95]]))));
  for (const [k, v] of Object.entries(table)) assert.ok(v.p95 < (['bank_reconcile', 'integrity_check'].includes(k) ? 1500 : 150), `${k}: p95 ${v.p95} ms`);
});
