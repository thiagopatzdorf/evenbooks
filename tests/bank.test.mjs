import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './common.mjs';
import { bankCsv, csv, dates, guessType, journalCsv, looseAmount, ofx, payeeKey } from '../src/parse.js';

const CSV = 'Date,Description,Amount\n12/01/2026,"BLUE BOTTLE, NY 881",-4.50\n12/01/2026,"BLUE BOTTLE, NY 881",-4.50\n12/15/2026,ACH HARBOR 1001,"1,000.00"\n';
const OFX = 'OFXHEADER:100\n<OFX><CURDEF>USD<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261203120000[-5:EST]<TRNAMT>-20.00<FITID>A1<NAME>AT&amp;T<MEMO>WIRELESS</STMTTRN><STMTTRN><DTPOSTED>20261204<TRNAMT>+5.5<FITID>A2<NAME>REFUND</STMTTRN><LEDGERBAL><BALAMT>-14.50<DTASOF>20261231</LEDGERBAL></OFX>';

test('amounts written in the ways banks write them', () => {
  for (const [s, n] of [['$1,234.50', 123450], ['(12.00)', -1200], ['1.234,50', 123450], ['12,5', 1250], ['1,234', 123400], ['12.00-', -1200], ['-$3.10', -310], ['.5', 50], ['12.00 DR', -1200], ['€ 7', 700], ['−8.00', -800], ['1,234,567.89', 123456789]]) assert.equal(looseAmount(s, 2, 'x'), n, s);
  assert.throws(() => looseAmount('abc', 2, 'x')); assert.equal(looseAmount(' ', 2, 'x'), null);
});
test('an ambiguous date is an error, never a guess', () => {
  assert.deepEqual(dates(['03/04/2026', '25/04/2026']), ['2026-04-03', '2026-04-25']); assert.deepEqual(dates(['03/04/2026', '04/25/2026']), ['2026-03-04', '2026-04-25']); assert.deepEqual(dates(['5 Jan 2026', 'Jan 6, 2026', '2026/1/7']), ['2026-01-05', '2026-01-06', '2026-01-07']);
  assert.throws(() => dates(['03/04/2026']), { code: 'date_format' }); assert.deepEqual(dates(['03/04/2026'], 'dmy'), ['2026-04-03']); assert.throws(() => dates(['31/02/2026'])); assert.throws(() => dates(['13/01/2026', '01/13/2026']));
});
test('CSV with quotes, line breaks inside cells, semicolons and debit/credit columns', () => {
  assert.deepEqual(csv('a,"b ""q""\nc"\r\n1,2'), [['a', 'b "q"\nc'], ['1', '2']]);
  assert.deepEqual(bankCsv('Account: 123\n\nPosted Date;Payee;Debit;Credit\n2026-01-02;Rent;100,00;\n2026-01-03;Sale;;50,5', 2), [{ date: '2026-01-02', amount: -10000, description: 'Rent' }, { date: '2026-01-03', amount: 5050, description: 'Sale' }]);
});
test('importing the same file, or an overlapping one, adds nothing twice; two equal coffees stay two', async () => {
  const w = world(), k = await w.company(), a = { account: '1000', content: CSV };
  assert.equal((await w.op(k, 'bank_import', a)).added, 3); assert.equal((await w.op(k, 'bank_import', a)).added, 0);
  assert.equal((await w.op(k, 'bank_import', { ...a, content: `${CSV}12/16/2026,NEW,1\n` })).added, 1);
  const f = await w.op(k, 'bank_import', { account: '2100', content: OFX }); assert.deepEqual([f.added, f.statement.balance], [2, '-14.50']);
  assert.equal((await w.op(k, 'bank_list', { account: '2100' })).lines[1].description, 'AT&T WIRELESS');
  assert.equal((await w.op(k, 'bank_import', { account: '1000', content: OFX.replace('USD', 'CAD') })).error, 'currency'); assert.equal((await w.op(k, 'bank_import', { ...a, account: '4000' })).error, 'account');
});
test('from the statement to a reconciled account: match, learn, find what is missing', async () => {
  const w = world(), k = await w.company(), inv = await w.op(k, 'invoice_create', { contact: 'Harbor', date: '2026-12-02', lines: [{ description: 'x', price: '1000' }] });
  await w.op(k, 'bank_import', { account: '1000', content: CSV });
  let l = (await w.op(k, 'bank_list', { account: '1000' })).lines;
  assert.deepEqual([l[0].suggestion.action, l[0].suggestion.document, l[0].suggestion.sure], ['pay', inv.id, true]); assert.equal(l[1].suggestion, undefined);
  assert.equal((await w.op(k, 'bank_reconcile', { account: '1000', date: '2026-12-31', balance: '991.00' })).to_review.count, 3);
  assert.equal((await w.op(k, 'bank_match', { line: l[0].id, document: inv.id })).document.status, 'paid');
  assert.equal((await w.op(k, 'bank_categorize', { line: l[1].id, category: 'Meals' })).status, 200);
  l = (await w.op(k, 'bank_list', { account: '1000' })).lines; assert.equal(l.length, 1); assert.equal(l[0].suggestion.category, '6400');
  const rs = await Promise.all([1, 2].map(() => w.op(k, 'bank_categorize', { line: l[0].id, category: '6400' }))); assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  await w.op(k, 'journal_post', { date: '2026-12-30', memo: 'Check 55', lines: [{ account: '6550', debit: '300' }, { account: '1000', credit: '300' }] });
  const r = await w.op(k, 'bank_reconcile', { account: '1000', date: '2026-12-31', balance: '991.00' });
  assert.deepEqual([r.reconciled, r.ledger_balance, r.not_yet_at_the_bank.total, r.not_yet_at_the_bank.entries[0].memo], [true, '691.00', '-300.00', 'Check 55']);
  assert.deepEqual([(await w.op(k, 'bank_reconcile', { account: '1000', date: '2026-12-31', balance: '992.00' })).difference], ['1.00']);
});
test('money already booked by hand is matched, not booked again, and undoing frees the line', async () => {
  const w = world(), k = await w.company(), i = await w.op(k, 'invoice_create', { contact: 'Harbor', date: '2026-12-02', lines: [{ description: 'x', price: '1000' }] }), p = await w.op(k, 'payment_record', { document: i.id, date: '2026-12-14' });
  await w.op(k, 'bank_import', { account: '1000', content: CSV });
  const s = (await w.op(k, 'bank_list', { account: '1000' })).lines[0]; assert.equal(s.suggestion.action, 'match');
  assert.equal((await w.op(k, 'bank_match', { line: s.id, entry: s.suggestion.entry })).status, 200); await w.op(k, 'payment_void', { payment: p.payment });
  const again = (await w.op(k, 'bank_list', { account: '1000' })).lines[0]; assert.deepEqual([again.status, again.suggestion.action], ['to_review', 'pay']);
});
test('a transfer shows up once when the other account is imported', async () => {
  const w = world(), k = await w.company(), one = (v) => `Date,Description,Amount\n2026-12-20,TRANSFER,${v}`;
  await w.op(k, 'bank_import', { account: '1000', content: one('-500') }); await w.op(k, 'bank_import', { account: '1010', content: one('500') });
  const id = async (a) => (await w.op(k, 'bank_list', { account: a })).lines[0]; await w.op(k, 'bank_categorize', { line: (await id('1000')).id, category: '1010' });
  const b = await id('1010'); assert.equal(b.suggestion.action, 'match'); assert.equal((await w.op(k, 'bank_match', { line: b.id, entry: b.suggestion.entry })).status, 200);
  assert.equal((await w.op(k, 'overview')).cash, '0.00');
});
test('payee and account type guesses', () => {
  assert.equal(payeeKey('SQ *BLUE BOTTLE 8842'), payeeKey('SQ *BLUE BOTTLE 1175'));
  for (const [n, t] of [['Checking 881', 'asset'], ['Visa', 'liability'], ['Bank charges', 'expense'], ['Consulting income', 'income'], ['Owner Draw', 'equity'], ['Accumulated Depreciation', 'asset'], ['Legal & professional fees', 'expense'], ['Loan from bank', 'liability']]) assert.equal(guessType(n).type, t, n);
});

const QBO = 'Acme Inc\nJournal\n"January - December, 2025"\n\n,Date,Transaction Type,Num,Name,Memo/Description,Account,Debit,Credit\n,01/15/2025,Invoice,1001,Harbor,,Accounts Receivable (A/R),"1,200.00",\n,,,,Harbor,Design,Design income,,"1,200.00"\n,,,,,,,"$1,200.00","$1,200.00"\n,01/20/2025,Expense,,Con Edison,Power,Utilities,80.10,\n,,,,,Power,Chase Checking,,80.10\n,,,,,,,$80.10,$80.10\nTOTAL,,,,,,,"$1,280.10","$1,280.10"\n';
test('the QuickBooks journal report comes in: preview first, then once', async () => {
  const w = world(), k = await w.company(), p = await w.op(k, 'import_journal', { content: QBO });
  assert.deepEqual([p.dry_run, p.transactions, p.lines, p.new_accounts.map((a) => `${a.name}:${a.type}`)], [true, 2, 4, ['Design income:income', 'Chase Checking:asset']]); assert.equal((await w.op(k, 'journal_list')).entries.length, 0);
  assert.equal((await w.op(k, 'import_journal', { content: QBO, dry_run: false })).status, 200); assert.equal((await w.op(k, 'import_journal', { content: QBO, dry_run: false })).error, 'repeated');
  const t = await w.op(k, 'report_trial_balance', { date: '2025-12-31' }); assert.deepEqual([t.total_debit, t.accounts.find((a) => a.account === '1200').debit], ['1280.10', '1200.00']);
  assert.equal((await w.op(k, 'import_journal', { content: QBO.replace('80.10,\n,,,,,Power', '81.10,\n,,,,,Power'), dry_run: false })).status, 422);
});
test('journals with a date on every line, with and without a transaction number', () => {
  assert.equal(journalCsv('Date,Account,Debit,Credit\n2026-01-01,A,5,\n2026-01-01,B,,5\n2026-01-01,A,7,\n2026-01-01,C,,3\n2026-01-01,B,,4', 2).entries.length, 2);
  assert.equal(journalCsv('Journal Number,Date,Account,Net Amount\n1,2026-01-01,A,5\n1,2026-01-01,B,-5\n2,2026-01-01,A,7\n2,2026-01-01,B,-7', 2).entries.length, 2);
  assert.equal(ofx(OFX, 2).list.length, 2);
});
test('what goes out can come back: exported journal rebuilds the same trial balance elsewhere', async () => {
  const w = world(), a = (await w.op(null, 'company_create', { demo: true })).key, b = await w.company();
  await w.op(a, 'account_create', { code: '6410', name: '=HYPERLINK("x")', type: 'expense' }); let all = '', cur; do { const r = await w.op(a, 'export', { what: 'journal', cursor: cur }); all += r.csv; cur = r.next_cursor; } while (cur);
  const r = await w.op(b, 'import_journal', { content: all, dry_run: false }); assert.equal(r.status, 200, r.message);
  assert.deepEqual((await w.op(b, 'report_trial_balance')).accounts, (await w.op(a, 'report_trial_balance')).accounts); assert.match((await w.op(a, 'export', { what: 'accounts' })).csv, /'=HYPERLINK/);
});
