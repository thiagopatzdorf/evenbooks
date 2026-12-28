import test from 'node:test';
import assert from 'node:assert/strict';
import { NOW, entry, world } from './common.mjs';
import { format, mulDiv, parseFixed } from '../src/money.js';
import { sorteio } from './random.mjs';

test('an unbalanced entry is refused and leaves nothing behind', async () => {
  const w = world(), k = await w.company();
  const r = await w.op(k, 'journal_post', { date: '2026-01-05', lines: [{ account: '1000', debit: '10.00' }, { account: '4000', credit: '9.99' }] });
  assert.equal(r.status, 422); assert.match(r.message, /0\.01/);
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM lines').get().n, 0);
});

test('writing straight to the database cannot unbalance, edit or delete the books either', async () => {
  const w = world(), k = await w.company(), e = await w.op(k, 'journal_post', entry('2026-01-05', '1000', '4000', '10.00')), org = w.raw.prepare('SELECT id FROM orgs').get().id;
  const sql = (s) => () => w.raw.exec(s);
  assert.throws(sql(`UPDATE lines SET amount = 5`), /immutable/);
  assert.throws(sql(`UPDATE entries SET date = '2020-01-01'`), /immutable/);
  assert.throws(sql(`DELETE FROM lines`), /immutable/); assert.throws(sql(`DELETE FROM entries`), /immutable/);
  assert.throws(sql(`INSERT INTO lines VALUES ('${org}', '${e.id}', 3, '2026-01-05', '1000', 5, NULL, NULL)`), /immutable/);
  assert.throws(sql(`INSERT INTO lines VALUES ('${org}', 'je_ghost', 1, '2026-01-05', '1000', 5, NULL, NULL)`), /FOREIGN KEY/);
  const two = (a, b, d = '2026-01-05') => async () => w.env.DB.batch([w.env.DB.prepare(`INSERT INTO lines VALUES ('${org}', 'je_x', 1, '2026-01-05', '1000', ${a}, NULL, NULL), ('${org}', 'je_x', 2, '${d}', '4000', ${b}, NULL, NULL)`), w.env.DB.prepare(`INSERT INTO entries (org, id, no, date, source, by_key, created) VALUES ('${org}', 'je_x', 9, '2026-01-05', 'x', 'x', 0)`)]);
  await assert.rejects(two(5, -4), /unbalanced/); await assert.rejects(two(5, -5, '2026-01-06'), /line_date/); await assert.rejects(two(1.5, -1.5), /CHECK/);
  assert.equal((await w.op(k, 'integrity_check')).ok, true);
  assert.equal((await w.op(k, 'report_trial_balance')).total_debit, '10.00');
});

test('reversing twice is refused, and the reversal brings every balance back', async () => {
  const w = world(), k = await w.company(), e = await w.op(k, 'journal_post', entry('2026-01-05', '1000', '4000', '10.00'));
  const rs = await Promise.all([w.op(k, 'journal_reverse', { entry: e.id }), w.op(k, 'journal_reverse', { entry: String(e.no) })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual((await w.op(k, 'report_trial_balance')).accounts, []);
  assert.ok((await w.op(k, 'journal_get', { entry: e.id })).reversed_by);
});

test('locked books refuse old dates, and a reversal of a locked entry lands today', async () => {
  const w = world(), k = await w.company(), e = await w.op(k, 'journal_post', entry('2026-01-05', '1000', '4000', '10.00'));
  await w.op(k, 'company_update', { locked_through: '2026-06-30' });
  assert.equal((await w.op(k, 'journal_post', entry('2026-06-30', '1000', '4000', '1.00'))).error, 'locked');
  assert.equal((await w.op(k, 'journal_post', entry('2026-07-01', '1000', '4000', '1.00'))).status, 200);
  assert.equal((await w.op(k, 'journal_reverse', { entry: e.id })).date, '2026-12-28');
});

test('the same request_id books once, even twice at the same time, and refuses other data', async () => {
  const w = world(), k = await w.company(), a = entry('2026-01-05', '1000', '4000', '10.00', { request_id: 'r1' });
  const rs = await Promise.all([w.op(k, 'journal_post', a), w.op(k, 'journal_post', a), w.op(k, 'journal_post', a)]);
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200]); assert.equal(rs.filter((r) => r.repeated).length, 2);
  assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM entries').get().n, 1);
  assert.equal((await w.op(k, 'journal_post', { ...a, memo: 'other' })).error, 'request_id');
  const inv = { contact: 'Zed', lines: [{ description: 'x', price: '5' }], request_id: 'r2' }, i1 = await w.op(k, 'invoice_create', inv), i2 = await w.op(k, 'invoice_create', inv);
  assert.equal(i1.id, i2.id); assert.equal(i2.repeated, true);
});

test('one company never sees or touches another', async () => {
  const w = world(), a = await w.company(), b = await w.company({ name: 'Other' });
  const e = await w.op(a, 'journal_post', entry('2026-01-05', '1000', '4000', '10.00')), i = await w.op(a, 'invoice_create', { contact: 'Zed', lines: [{ description: 'x', price: '5' }] });
  for (const [n, x] of [['journal_get', { entry: e.id }], ['journal_reverse', { entry: e.id }], ['document_get', { id: i.id }], ['document_void', { id: i.id }], ['payment_record', { document: i.id }]]) assert.equal((await w.op(b, n, x)).status, 404, n);
  assert.deepEqual((await w.op(b, 'report_trial_balance')).accounts, []); assert.deepEqual((await w.op(b, 'contact_list')).contacts, []);
  assert.equal((await w.op(b, 'key_revoke', { id: w.raw.prepare("SELECT id FROM keys LIMIT 1").get().id })).status === 200, false);
});

test('roles: the viewer reads, the writer posts, only the owner manages; a revoked key stops', async () => {
  const w = world(), k = await w.company(), v = await w.op(k, 'key_create', { name: 'Accountant', role: 'viewer' }), r = await w.op(k, 'key_create', { name: 'Agent', role: 'writer' });
  assert.equal((await w.op(v.key, 'overview')).status, 200); assert.equal((await w.op(v.key, 'journal_post', entry('2026-01-05', '1000', '4000', '1'))).status, 403);
  const e = await w.op(r.key, 'journal_post', entry('2026-01-05', '1000', '4000', '1')); assert.equal(e.posted_by, 'Agent');
  assert.equal((await w.op(r.key, 'key_create', { name: 'x', role: 'owner' })).status, 403); assert.equal((await w.op(r.key, 'company_delete', { confirm: 'Acme' })).status, 403);
  await w.op(k, 'key_revoke', { id: r.id }); assert.equal((await w.op(r.key, 'overview')).status, 401);
  assert.equal(JSON.stringify(w.raw.prepare('SELECT * FROM keys').all()).includes(k), false);
});

test('money never passes through floating point', () => {
  assert.equal(parseFixed('0.07', 2), 7); assert.equal(parseFixed(1.1, 2), 110); assert.equal(parseFixed('90071992547.41', 2), 9007199254741);
  for (const bad of ['1.005', '1e5', 'NaN', '', '1,000', '--1', '99999999999999', null, {}]) assert.throws(() => parseFixed(bad, 2), { code: 'amount' });
  assert.equal(format(-5, 2), '-0.05'); assert.equal(format(1234, 0), '1234'); assert.equal(format(5, 3), '0.005');
  assert.equal(mulDiv(3, 5, 10), 2); assert.equal(mulDiv(-3, 5, 10), -2); assert.equal(mulDiv(9999999999, 88750, 1e6), 887500000);
});

test('yen has no cents and dinar has three', async () => {
  const w = world(), y = await w.company({ currency: 'JPY' }), q = await w.company({ currency: 'KWD' });
  assert.equal((await w.op(y, 'journal_post', entry('2026-01-05', '1000', '4000', '10.5'))).error, 'amount');
  assert.equal((await w.op(q, 'journal_post', entry('2026-01-05', '1000', '4000', '10.125'))).lines[0].debit, '10.125');
});

test('reports match brute force over 1,500 random entries, on random dates and fiscal years', async () => {
  const w = world(), k = await w.company({ fiscal_year_start_month: 4 }), s = sorteio(7), codes = w.raw.prepare("SELECT code, type FROM accounts").all(), all = [], day = (i) => new Date(Date.parse('2024-01-01') + i * 864e5).toISOString().slice(0, 10);
  for (let i = 0; i < 1500; i++) {
    const d = day(Math.floor(s.r() * 1080)), a = s.de(codes), b = s.de(codes.filter((x) => x !== a)), v = 1 + Math.floor(s.r() * 1e6);
    const r = await w.op(k, 'journal_post', entry(d, a.code, b.code, format(v, 2))); assert.equal(r.status, 200);
    all.push({ d, a: a.code, v }, { d, a: b.code, v: -v });
    if (i % 9 === 0) { const x = await w.op(k, 'journal_reverse', { entry: r.id }); all.push({ d: x.date, a: a.code, v: -v }, { d: x.date, a: b.code, v }); }
  }
  const type = new Map(codes.map((c) => [c.code, c.type])), sum = (f) => all.filter(f).reduce((t, l) => t + l.v, 0);
  for (let n = 0; n < 60; n++) {
    const to = n === 0 ? '2024-02-29' : n === 1 ? '2024-12-31' : day(Math.floor(s.r() * 1080)), t = await w.op(k, 'report_trial_balance', { date: to });
    assert.equal(t.balanced, true);
    for (const c of codes) { const row = t.accounts.find((x) => x.account === c.code); assert.equal(row ? row.debit || `-${row.credit}` : '0.00', format(sum((l) => l.a === c.code && l.d <= to), 2), `${c.code} at ${to}`); }
    const b = await w.op(k, 'report_balance_sheet', { date: to }); assert.equal(b.balanced, true); assert.equal(b.assets.total, b.liabilities_and_equity);
    const from = day(Math.max(0, Math.floor((Date.parse(to) - Date.parse('2024-01-01')) / 864e5 * s.r()))), p = await w.op(k, 'report_profit_and_loss', { from, to });
    assert.equal(p.net_income, format(-sum((l) => ['income', 'expense'].includes(type.get(l.a)) && l.d >= from && l.d <= to) || 0, 2));
  }
  assert.equal((await w.op(k, 'integrity_check')).ok, true);
  const l = []; let cur; do { const r = await w.op(k, 'report_ledger', { account: '1000', from: '2024-03-15', to: '2026-12-28', limit: 37, cursor: cur }); l.push(...r.lines); cur = r.next_cursor; if (!cur) assert.equal(r.closing_balance, format(sum((x) => x.a === '1000' && x.d <= '2026-12-28'), 2)); } while (cur);
  assert.equal(l.length, all.filter((x) => x.a === '1000' && x.d >= '2024-03-15' && x.d <= '2026-12-28').length);
  const seen = new Set(); cur = undefined; do { const r = await w.op(k, 'journal_list', { limit: 200, cursor: cur }); r.entries.forEach((e) => seen.add(e.id)); cur = r.next_cursor; } while (cur);
  assert.equal(seen.size, w.raw.prepare('SELECT COUNT(*) n FROM entries').get().n);
});

test('last year profit becomes retained earnings on the first day of the new year, without closing entries', async () => {
  const w = world(), k = await w.company();
  await w.op(k, 'journal_post', entry('2025-12-31', '1000', '4000', '100.00')); await w.op(k, 'journal_post', entry('2026-01-01', '1000', '4000', '7.00'));
  const names = async (date) => (await w.op(k, 'report_balance_sheet', { date })).equity.accounts.map((x) => [x.name, x.amount]);
  assert.deepEqual(await names('2025-12-31'), [['Net income since 2025-01-01', '100.00']]);
  assert.deepEqual(await names('2026-01-01'), [['Retained earnings (earlier years)', '100.00'], ['Net income since 2026-01-01', '7.00']]);
});

test('deleting a company asks for its name and removes every trace; demo companies expire in 7 days', async () => {
  const { daily } = await import('../src/routes.js'), w = world(), k = await w.company(), demo = await w.op(null, 'company_create', { demo: true });
  assert.equal(demo.status, 201); assert.equal((await w.op(demo.key, 'integrity_check')).ok, true);
  assert.equal((await w.op(k, 'company_delete', { confirm: 'acme' })).status, 409); assert.equal((await w.op(k, 'company_delete', { confirm: 'Acme' })).deleted, true);
  assert.equal((await daily(w.env, NOW + 6 * 864e5)).demos_deleted, 0); assert.equal((await daily(w.env, NOW + 8 * 864e5)).demos_deleted, 1);
  for (const { name } of w.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) assert.equal(w.raw.prepare(`SELECT COUNT(*) n FROM ${name}`).get().n, 0, name);
});
