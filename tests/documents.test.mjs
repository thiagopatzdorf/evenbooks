import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './common.mjs';

const L = (price, x = {}) => [{ description: 'Work', price, ...x }];
const bal = async (w, k, code) => { const x = (await w.op(k, 'report_trial_balance', { date: '2030-01-01' })).accounts.find((a) => a.account === code); return x ? x.debit || `-${x.credit}` : '0.00'; };

test('an invoice with sales tax books receivable, income and tax, and the payment settles it', async () => {
  const w = world(), k = await w.company(); await w.op(k, 'tax_create', { code: 'NY', percent: '8.875' });
  const i = await w.op(k, 'invoice_create', { contact: 'Harbor', date: '2026-12-01', due: '2026-12-10', lines: [{ description: 'Signs', quantity: '3', price: '19.99', tax: 'NY' }, { description: 'Discount', price: '-5.00' }] });
  assert.deepEqual([i.subtotal, i.tax, i.total, i.status, i.number], ['54.97', '5.32', '60.29', 'overdue', '1001']);
  assert.deepEqual([await bal(w, k, '1200'), await bal(w, k, '4000'), await bal(w, k, '2200')], ['60.29', '-54.97', '-5.32']);
  assert.equal((await w.op(k, 'payment_record', { document: i.id, amount: '20.29' })).document.status, 'overdue');
  const p = await w.op(k, 'payment_record', { document: i.id }); assert.deepEqual([p.document.status, p.document.balance], ['paid', '0.00']);
  assert.deepEqual([await bal(w, k, '1200'), await bal(w, k, '1000')], ['0.00', '60.29']);
  assert.equal((await w.op(k, 'document_void', { id: i.id })).status, 409);
  for (const x of p.document.payments) assert.equal((await w.op(k, 'payment_void', { payment: x.id })).status, 200);
  assert.equal((await w.op(k, 'document_void', { id: i.id })).status, 'void');
  assert.deepEqual((await w.op(k, 'report_trial_balance')).accounts, []); assert.equal((await w.op(k, 'integrity_check')).ok, true);
});

test('two payments at the same instant never pay more than is owed', async () => {
  const w = world(), k = await w.company(), i = await w.op(k, 'invoice_create', { contact: 'Harbor', lines: L('100') });
  const rs = await Promise.all([1, 2, 3].map(() => w.op(k, 'payment_record', { document: i.id, amount: '60' })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1); assert.throws(() => w.raw.exec('UPDATE docs SET paid = paid + 6000'), /CHECK/); assert.equal(await bal(w, k, '1000'), '60.00'); assert.equal((await w.op(k, 'integrity_check')).ok, true);
  const j = await w.op(k, 'invoice_create', { contact: 'Harbor', lines: L('10') }), v = await Promise.all([w.op(k, 'payment_record', { document: j.id }), w.op(k, 'document_void', { id: j.id })]);
  assert.equal(v.filter((r) => r.status === 409).length, 1); assert.equal((await w.op(k, 'integrity_check')).ok, true);
});

test('invoices created together get different numbers, and a number typed by hand is skipped', async () => {
  const w = world(), k = await w.company(); await w.op(k, 'invoice_create', { contact: 'A', number: '1002', lines: L('1') });
  const n = (await Promise.all([1, 2, 3, 4].map((x) => w.op(k, 'invoice_create', { contact: `C${x}`, lines: L('1') })))).map((r) => r.number).sort();
  assert.deepEqual(n, ['1001', '1003', '1004', '1005']); assert.equal((await w.op(k, 'invoice_create', { contact: 'A', number: '1001', lines: L('1') })).error, 'duplicate_number');
});

test('the same bill from the same vendor is refused until the first one is void', async () => {
  const w = world(), k = await w.company(), b = { contact: 'Paper Mill', number: 'PM1', lines: L('50', { account: '5000' }) }, x = await w.op(k, 'bill_create', b);
  assert.equal((await w.op(k, 'bill_create', b)).error, 'duplicate_bill'); assert.equal((await w.op(k, 'bill_create', { ...b, contact: 'Other vendor' })).status, 'open');
  await w.op(k, 'document_void', { id: x.id }); assert.equal((await w.op(k, 'bill_create', b)).status, 'open');
});

test('sales tax on a bill is a cost; VAT on a bill comes back', async () => {
  const w = world(), k = await w.company(); await w.op(k, 'tax_create', { code: 'US', percent: '10' }); await w.op(k, 'tax_create', { code: 'VAT', percent: '20', recoverable: true });
  await w.op(k, 'bill_create', { contact: 'V', number: '1', date: '2026-05-01', lines: L('100', { account: '6450', tax: 'US' }) }); assert.deepEqual([await bal(w, k, '6450'), await bal(w, k, '2200')], ['110.00', '0.00']);
  await w.op(k, 'bill_create', { contact: 'V', number: '2', date: '2026-05-01', lines: L('100', { account: '6450', tax: 'VAT' }) }); assert.deepEqual([await bal(w, k, '6450'), await bal(w, k, '2200')], ['210.00', '20.00']);
  assert.equal((await w.op(k, 'report_tax')).net_tax, '-20.00');
});

test('aging puts each day in the right column and confesses what is not in a document', async () => {
  const w = world(), k = await w.company();
  for (const [due, v] of [['2026-12-28', '1'], ['2026-12-27', '2'], ['2026-11-28', '4'], ['2026-11-27', '8'], ['2026-10-29', '16'], ['2026-10-28', '32'], ['2026-09-29', '64'], ['2026-09-28', '128']]) await w.op(k, 'invoice_create', { contact: 'Z', date: '2026-09-01', due, lines: L(v) });
  await w.op(k, 'journal_post', { date: '2026-01-01', lines: [{ account: '1200', debit: '5' }, { account: '4000', credit: '5' }] });
  const { total, not_in_documents: n } = await w.op(k, 'report_aging', { kind: 'invoice' });
  assert.deepEqual([total.current, total['1_30'], total['31_60'], total['61_90'], total.over_90, total.total, n], ['1.00', '6.00', '24.00', '96.00', '128.00', '255.00', '5.00']);
});
