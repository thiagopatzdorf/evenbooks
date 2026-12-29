// Every operation, once. This table is the REST API, the OpenAPI file and the MCP tool list.
// A new operation is one more entry here. role: who may call it (viewer < writer < owner). Money is always text: "1234.50".
import { format, refuse, sha256, text } from './money.js';
import * as L from './ledger.js';
import * as D from './docs.js';
import * as B from './bank.js';
import * as R from './reports.js';
import * as M from './migrate.js';
import * as C from './company.js';
import * as P from './people.js';

const S = (description, x = {}) => ({ type: 'string', description, ...x }), E = (values, description) => S(description, { enum: values }), DATE = (t = 'YYYY-MM-DD') => S(t), MONEY = (t) => S(`${t} (text, like "1234.50")`), BOOL = (description) => ({ type: 'boolean', description });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const PAGE = { limit: { type: 'integer', minimum: 1, maximum: 200 }, cursor: S('next_cursor from the previous page') };
const REQ = { request_id: S('any unique text; repeating the call with the same request_id never books twice') };
const docLines = { type: 'array', minItems: 1, maxItems: 100, items: obj({ description: S('what was sold or bought'), quantity: S('default 1, up to 3 decimals'), price: MONEY('unit price; negative for a discount'), account: S('income or expense account, code or name; invoices default to 4000 Sales'), tax: S('tax code from tax_list') }, ['description', 'price']) };
const docIn = (who, num) => obj({ contact: S(`${who}: name or id; a new name creates the contact`), date: DATE('YYYY-MM-DD, default today'), due: DATE('YYYY-MM-DD, default 30 days later'), number: S(num), memo: S('note'), lines: docLines, ...REQ }, who === 'vendor' ? ['contact', 'number', 'lines'] : ['contact', 'lines']);
const span = { from: DATE('YYYY-MM-DD, default start of the fiscal year'), to: DATE('YYYY-MM-DD, default today') };

export const OPERATIONS = {
  company_create: { public: true, does: 'Open the books of a new company with a ready chart of accounts. Returns the owner key (shown once: hand it to the person to save). demo: true creates a sample company with 12 months of data.', input: obj({ name: S('company name'), currency: S('3-letter code, default USD; one currency per company'), fiscal_year_start_month: { type: 'integer', minimum: 1, maximum: 12 }, demo: BOOL('sample company, deleted after 7 days') }), run: (env, a, d) => C.companyCreate(env, a, d) },
  company_get: { read: true, does: 'The company behind this key, the lock date and the role of the key.', input: obj({}), run: C.companyGet },
  company_update: { role: 'owner', does: 'Rename, change the fiscal year or lock the books: with locked_through nothing can be posted on or before that date (empty text unlocks).', input: obj({ name: S('company name'), fiscal_year_start_month: { type: 'integer', minimum: 1, maximum: 12 }, locked_through: DATE('YYYY-MM-DD or empty') }), run: C.companyUpdate },
  company_delete: { role: 'owner', destructive: true, does: 'Delete the company and every record, for good. Export first and ask the person.', input: obj({ confirm: S('the exact company name') }, ['confirm']), run: C.companyDelete },
  key_create: { role: 'owner', does: 'A new key for a person or an agent: viewer only reads, writer posts, owner does everything. The name appears on every entry it posts.', input: obj({ name: S('who will use it, like "Accountant"'), role: E(['viewer', 'writer', 'owner'], 'role') }, ['name', 'role']), run: C.keyCreate },
  key_list: { role: 'owner', read: true, does: 'Who has access. Keys themselves are never shown again.', input: obj({}), run: C.keyList },
  key_revoke: { role: 'owner', destructive: true, does: 'Cut the access of a key.', input: obj({ id: S('id from key_list') }, ['id']), run: C.keyRevoke },
  person_add: { role: 'owner', does: 'Let someone in with their own Google account: they sign in with this email and the books are there. No message is sent; tell the person yourself. Adding the same email again changes the role.', input: obj({ email: S('the email of their Google account'), role: E(['viewer', 'writer', 'owner'], 'role') }, ['email', 'role']), run: P.personAdd },
  person_list: { role: 'owner', read: true, does: 'People who get in with Google, and who was invited but has not signed in yet.', input: obj({}), run: P.personList },
  person_remove: { role: 'owner', destructive: true, does: 'Cut the access of a person.', input: obj({ id: S('id from person_list') }, ['id']), run: P.personRemove },
  overview: { read: true, does: 'Start here: cash, bank accounts with lines to review, who owes, what is owed, and 12 months of income and expenses.', input: obj({}), run: R.overview },
  account_list: { read: true, does: 'Chart of accounts.', input: obj({}), run: async (c) => ({ accounts: (await L.accountsOf(c)).map((a) => ({ code: a.code, name: a.name, type: a.type, ...(a.detail ? { detail: a.detail } : {}), ...(a.archived ? { archived: true } : {}) })) }) },
  account_create: { does: 'Add an account.', input: obj({ code: S('like 6410'), name: S('name'), type: E(L.TYPES, 'type'), detail: E(['', 'bank', 'credit_card', 'cogs', 'fixed'], 'bank and credit_card accept statements; cogs goes above gross profit') }, ['code', 'name', 'type']), run: L.accountCreate },
  account_update: { does: 'Rename or archive an account.', input: obj({ code: S('code'), name: S('new name'), archived: BOOL('hide it from new entries') }, ['code']), run: L.accountUpdate },
  contact_list: { read: true, does: 'Customers and vendors.', input: obj({ ...PAGE }), run: L.contactList },
  contact_save: { does: 'Create a customer or vendor, or update one by id.', input: obj({ id: S('only to update'), name: S('name'), email: S('email'), address: S('address'), tax_id: S('tax id') }, ['name']), run: L.contactSave },
  tax_list: { read: true, does: 'Tax rates.', input: obj({}), run: async (c) => ({ taxes: (await D.taxesOf(c)).map(D.showTax) }) },
  tax_create: { does: 'Add a tax rate. recoverable: true for VAT/GST you claim back on purchases; false for US sales tax. A rate never changes: when the law does, create another code.', input: obj({ code: S('short code, like NY'), name: S('name'), percent: S('like 8.875'), recoverable: BOOL('default false') }, ['code', 'percent']), run: D.taxSave },
  journal_post: { does: 'Post a journal entry by hand. Debits must equal credits or nothing is written. Posted entries are never edited: use journal_reverse.', input: obj({ date: DATE(), memo: S('what happened'), lines: { type: 'array', minItems: 2, maxItems: 200, items: obj({ account: S('code or name'), debit: MONEY('debit'), credit: MONEY('credit'), memo: S('note'), contact: S('name or id') }, ['account']) }, ...REQ }, ['date', 'lines']), run: L.journalPost },
  opening_balances: { does: 'Opening balances on the day you start: list what each account held; the difference goes to Opening balance equity.', input: obj({ date: DATE(), lines: { type: 'array', minItems: 1, maxItems: 199, items: obj({ account: S('code or name'), debit: MONEY('debit'), credit: MONEY('credit') }, ['account']) }, ...REQ }, ['date', 'lines']), run: opening },
  journal_reverse: { does: 'Undo an entry with an equal and opposite one. The original stays.', input: obj({ entry: S('entry id or number'), date: DATE('YYYY-MM-DD, default the original date, or today when that period is locked'), memo: S('why') , ...REQ }, ['entry']), run: L.journalReverse },
  journal_get: { read: true, does: 'One entry with its lines, who posted it and when.', input: obj({ entry: S('entry id or number') }, ['entry']), run: async (c, a) => L.entryGet(c, a.entry) },
  journal_list: { read: true, does: 'Entries, newest first.', input: obj({ from: DATE(), to: DATE(), ...PAGE }), run: L.journalList },
  invoice_create: { does: 'Issue an invoice to a customer and book it (accounts receivable, income, tax). Does not send any email.', input: docIn('customer', 'default: next in sequence'), run: (c, a) => D.docCreate(c, 'invoice', a) },
  bill_create: { does: 'Record a bill from a vendor and book it (accounts payable, expense). The same number twice from the same vendor is refused.', input: docIn('vendor', "the vendor's number"), run: (c, a) => D.docCreate(c, 'bill', a) },
  document_list: { read: true, does: 'Invoices or bills, newest first.', input: obj({ kind: E(['invoice', 'bill'], 'kind'), only_open: BOOL('only what is still owed'), ...PAGE }, ['kind']), run: D.docList },
  document_get: { read: true, does: 'One invoice or bill with lines and payments.', input: obj({ id: S('id') }, ['id']), run: D.docGet },
  document_void: { does: 'Cancel an invoice or bill with a reversing entry. Void its payments first.', destructive: true, input: obj({ id: S('id'), date: DATE('date of the reversal'), ...REQ }, ['id']), run: D.docVoid },
  payment_record: { does: 'Record money received for an invoice or paid for a bill, in full or in part. It only keeps the books: no money moves. When the money is already on a bank statement, use bank_match instead.', input: obj({ document: S('invoice or bill id'), amount: MONEY('default: everything still owed'), date: DATE('YYYY-MM-DD, default today'), account: S('bank or card account, default 1000'), ...REQ }, ['document']), run: D.paymentRecord },
  payment_void: { does: 'Undo a payment record.', destructive: true, input: obj({ payment: S('payment id'), date: DATE('date of the reversal'), ...REQ }, ['payment']), run: D.paymentVoid },
  bank_import: { does: 'Import a bank or card statement (CSV, OFX, QFX, QBO). Importing the same or an overlapping file again adds nothing twice.', input: obj({ account: S('bank or card account'), content: S('the text of the file'), date_format: E(['mdy', 'dmy'], 'only when the dates are ambiguous') }, ['account', 'content']), run: B.bankImport },
  bank_list: { read: true, does: 'Statement lines waiting for review, each with a suggestion when there is one (already booked, open invoice or bill, or what was chosen before for that payee).', input: obj({ account: S('bank or card account'), status: E(['to_review', 'all'], 'default to_review'), ...PAGE }, ['account']), run: B.bankList },
  bank_categorize: { does: 'Book a statement line to a category (or to another bank account, for a transfer). The choice is remembered for that payee.', input: obj({ line: S('line id'), category: S('account code or name'), contact: S('name or id'), memo: S('note'), ...REQ }, ['line', 'category']), run: B.bankCategorize },
  bank_match: { does: 'Tie a statement line to an open invoice or bill (books the payment) or to an entry already in the ledger.', input: obj({ line: S('line id'), document: S('invoice or bill id'), entry: S('entry id or number'), ...REQ }, ['line']), run: B.bankMatch },
  bank_ignore: { does: 'Leave a statement line out of the books, or bring it back with ignored: false.', input: obj({ line: S('line id'), ignored: BOOL('default true') }, ['line']), run: B.bankIgnore },
  bank_reconcile: { does: 'Compare the books with the balance printed on the statement and say exactly what explains the difference.', input: obj({ account: S('bank or card account'), date: DATE('statement date'), balance: MONEY('balance on the statement; negative for a card you owe') }, ['account', 'date', 'balance']), run: B.reconcile },
  report_profit_and_loss: { read: true, does: 'Income, cost of goods sold, expenses and net income of a period (accrual).', input: obj({ ...span, compare: E(['none', 'previous_period', 'previous_year'], 'default none') }), run: R.profitLoss },
  report_balance_sheet: { read: true, does: 'Assets, liabilities and equity on a date.', input: obj({ date: DATE('YYYY-MM-DD, default today') }), run: R.balanceSheet },
  report_trial_balance: { read: true, does: 'Balance of every account on a date.', input: obj({ date: DATE('YYYY-MM-DD, default today') }), run: R.trialBalance },
  report_ledger: { read: true, does: 'Every movement of one account with the running balance.', input: obj({ account: S('code or name'), ...span, ...PAGE, limit: { type: 'integer', minimum: 1, maximum: 500 } }, ['account']), run: R.ledger },
  report_aging: { read: true, does: 'Who owes you (invoice) or who you owe (bill), by days overdue.', input: obj({ kind: E(['invoice', 'bill'], 'kind') }, ['kind']), run: R.aging },
  report_tax: { read: true, does: 'Tax collected on invoices and recoverable on bills in a period. Not a tax return.', input: obj({ ...span }), run: R.taxSummary },
  integrity_check: { read: true, does: 'Recompute the whole ledger from the raw lines and prove that the reports match.', input: obj({}), run: R.integrity },
  import_journal: { role: 'owner', does: 'Bring the history from QuickBooks or Xero: the Journal report exported as CSV. By default it only shows what it would do (dry_run), including the type guessed for each new account.', input: obj({ content: S('the text of the CSV'), dry_run: BOOL('default true; false writes'), account_types: { type: 'object', description: 'corrections like {"Owner Pay": "equity", "Petty cash": "asset/bank"}', additionalProperties: { type: 'string' } }, date_format: E(['mdy', 'dmy'], 'only when the dates are ambiguous') }, ['content']), run: M.importJournal },
  export: { read: true, does: 'Take everything out as CSV, page by page (join the pages in order). The journal file can be imported back.', input: obj({ what: E(['journal', 'documents', 'contacts', 'accounts', 'bank_lines'], 'what'), cursor: PAGE.cursor }, ['what']), run: M.exportCsv },
};
async function opening(c, a) {
  if (!Array.isArray(a.lines) || !a.lines.length) refuse('lines', 'lines is required');
  const s = a.lines.reduce((t, l, i) => t + L.lineAmount(l || {}, c.org.exp, `lines[${i}]`), 0);
  return L.journalPost(c, { date: a.date, memo: 'Opening balances', lines: [...a.lines, ...(s ? [{ account: L.OPENING, amount: format(-s, c.org.exp) }] : [])] }, 'opening');
}

const RANK = { viewer: 0, writer: 1, owner: 2 };
const DB_SAYS = [
  [/EB:unbalanced/, 422, 'unbalanced', 'debits and credits are different; nothing was written'], [/EB:locked/, 409, 'locked', 'the books are locked on that date (see company_get); use a later date'],
  [/EB:immutable/, 409, 'immutable', 'posted entries are never changed; reverse it and post again'], [/EB:already_void|entries\.reverses/, 409, 'already_void', 'this was already undone'], [/EB:already_matched/, 409, 'already_matched', 'this bank line was already booked'],
  [/bank_lines\.org, bank_lines\.entry/, 409, 'already_matched', 'that entry is already tied to another bank line'], [/docs\.contact, docs\.number/, 409, 'duplicate_bill', 'this vendor already has a bill with this number'], [/docs\.number/, 409, 'duplicate_number', 'an invoice with this number already exists'],
  [/CHECK constraint failed.*paid/, 409, 'changed', 'the document changed while this was being written (paid or void meanwhile); read it again'], [/accounts\.(name|code)/, 409, 'duplicate', 'an account with this code or name already exists'], [/contacts\.name/, 409, 'duplicate', 'a contact with this name already exists'], [/taxes\.code/, 409, 'duplicate', 'this tax code already exists; a rate never changes, so create another code'],
];
/** Runs one operation for whoever holds the key. Always returns {status, body}. */
export async function call(env, name, key, args, d) {
  const op = OPERATIONS[name], a = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {};
  let c = null;
  try {
    const odd = Object.keys(a).find((k) => !Object.hasOwn(op.input.properties, k));
    if (odd) refuse('argument', `unknown argument "${odd}"; ${name} takes: ${Object.keys(op.input.properties).join(', ') || 'nothing'}`);
    if (op.public) return { status: 201, body: await op.run(env, a, d) };
    c = await C.auth(env, key, d.now, d.person);
    if (!c) refuse('key', 'send a valid key: Authorization: Bearer eb_... (company_create gives you one)', 401);
    const need = op.role || (op.read ? 'viewer' : 'writer');
    if (RANK[c.key.role] < RANK[need]) refuse('role', `this key is ${c.key.role} and ${name} needs ${need}`, 403);
    if (a.request_id != null) {
      const { request_id: r, ...rest } = a;
      c.req = { req: `user:${text(r, 'request_id', 120)}`, req_hash: (await sha256(`${name}|${JSON.stringify(rest)}`)).slice(0, 32) };
      const again = await repeated(c);
      if (again) return again;
    }
    return { status: 200, body: await op.run(c, a) };
  } catch (e) {
    if (e?.code && e.status) return { status: e.status, body: { error: e.code, message: e.message, ...(e.extra || {}) } };
    const msg = String(e?.message || e);
    if (c?.req?.req && /entries\.req/.test(msg)) { const again = await repeated(c); if (again) return again; }
    const k = DB_SAYS.find(([re]) => re.test(msg));
    if (k) return { status: k[1], body: { error: k[2], message: k[3] } };
    console.error(`${name}: ${msg}`);
    return { status: 500, body: { error: 'internal', message: 'something failed on our side; nothing was half written' } };
  }
}
async function repeated(c) {
  const e = await c.db.prepare('SELECT id, source, ref, req_hash FROM entries WHERE org = ? AND req = ?').bind(c.org.id, c.req.req).first();
  if (!e) return null;
  if (e.req_hash !== c.req.req_hash) return { status: 409, body: { error: 'request_id', message: 'this request_id was already used with different data' } };
  return { status: 200, body: { repeated: true, ...(['invoice', 'bill'].includes(e.source) ? await D.docGet(c, { id: e.ref }) : { entry: await L.entryGet(c, e.id) }) } };
}
