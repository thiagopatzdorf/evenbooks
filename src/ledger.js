// The ledger: chart of accounts, posting and reversing. Everything that moves money goes through `stPost`.
import { date, id, iso, parseFixed, format, refuse, text } from './money.js';

export const TYPES = ['asset', 'liability', 'equity', 'income', 'expense'];
export const DETAILS = ['bank', 'credit_card', 'receivable', 'payable', 'tax', 'cogs', 'fixed', ''];
// Accounts the product itself posts to. They cannot be archived.
export const AR = '1200', AP = '2000', TAX = '2200', OPENING = '3000';
export const CHART = [
  ['1000', 'Checking', 'asset', 'bank'], ['1010', 'Savings', 'asset', 'bank'], [AR, 'Accounts receivable', 'asset', 'receivable'], ['1400', 'Prepaid expenses', 'asset', ''],
  ['1500', 'Equipment', 'asset', 'fixed'], ['1590', 'Accumulated depreciation', 'asset', 'fixed'], [AP, 'Accounts payable', 'liability', 'payable'], ['2100', 'Credit card', 'liability', 'credit_card'],
  [TAX, 'Sales tax', 'liability', 'tax'], ['2300', 'Payroll liabilities', 'liability', ''], ['2500', 'Loans', 'liability', ''], [OPENING, 'Opening balance equity', 'equity', ''],
  ['3100', "Owner's contributions", 'equity', ''], ['3200', "Owner's draws", 'equity', ''], ['4000', 'Sales', 'income', ''], ['4100', 'Services', 'income', ''], ['4900', 'Other income', 'income', ''],
  ['5000', 'Cost of goods sold', 'expense', 'cogs'], ['5100', 'Subcontractors', 'expense', 'cogs'], ['6000', 'Advertising', 'expense', ''], ['6050', 'Bank fees', 'expense', ''], ['6100', 'Payment processing fees', 'expense', ''],
  ['6150', 'Contractors', 'expense', ''], ['6200', 'Depreciation', 'expense', ''], ['6250', 'Insurance', 'expense', ''], ['6300', 'Interest', 'expense', ''], ['6350', 'Legal and accounting', 'expense', ''],
  ['6400', 'Meals', 'expense', ''], ['6450', 'Office supplies', 'expense', ''], ['6500', 'Payroll', 'expense', ''], ['6550', 'Rent', 'expense', ''], ['6600', 'Software', 'expense', ''],
  ['6650', 'Taxes and licenses', 'expense', ''], ['6700', 'Travel', 'expense', ''], ['6750', 'Utilities', 'expense', ''], ['6900', 'Other expenses', 'expense', ''],
];

export const accountsOf = async (c) => (await c.db.prepare('SELECT code, name, type, detail, archived FROM accounts WHERE org = ? ORDER BY code').bind(c.org.id).all()).results;
export async function account(c, ref, field = 'account') {
  const v = text(ref, field, 120);
  const a = await c.db.prepare('SELECT code, name, type, detail, archived FROM accounts WHERE org = ? AND code = ?').bind(c.org.id, v).first()
    || await c.db.prepare('SELECT code, name, type, detail, archived FROM accounts WHERE org = ? AND name = ?').bind(c.org.id, v).first();
  if (!a) refuse('account', `${field}: no account with code or name "${v}" (see account_list)`, 404);
  return a.archived ? refuse('account', `${field}: ${a.code} ${a.name} is archived`) : a;
}
export async function bankAccount(c, ref, field = 'account') {
  const a = await account(c, ref, field);
  return ['bank', 'credit_card'].includes(a.detail) ? a : refuse('account', `${field}: ${a.code} ${a.name} is not a bank or credit card account`);
}

const CHUNK = 4000;
/** Statements that post entries, ready for one atomic batch. e = {id, date, memo, source, ref, reverses, req, req_hash, lines:[{account, amount, contact, memo}]} */
export function stPost(c, list) {
  const rows = [], heads = [];
  list.forEach((e, i) => {
    e.lines.forEach((l, n) => rows.push([e.id, n + 1, e.date, l.account, l.amount, l.contact ?? null, l.memo || null]));
    heads.push([e.id, i + 1, e.date, e.memo || '', e.source, e.ref ?? null, e.reverses ?? null, e.req ?? null, e.req_hash ?? null]);
  });
  const st = [];
  const J = (n) => `json_extract(value, '$[${n}]')`;
  for (let i = 0; i < rows.length; i += CHUNK) {
    st.push(c.db.prepare(`INSERT INTO lines (org, entry, n, date, account, amount, contact, memo) SELECT ?1, ${[0, 1, 2, 3, 4, 5, 6].map(J).join(', ')} FROM json_each(?2)`).bind(c.org.id, JSON.stringify(rows.slice(i, i + CHUNK))));
  }
  for (let i = 0; i < heads.length; i += CHUNK) {
    const part = heads.slice(i, i + CHUNK).map((h, k) => { const x = [...h]; x[1] = k + 1; return x; });
    st.push(c.db.prepare(`INSERT INTO entries (org, id, no, date, memo, source, ref, reverses, req, req_hash, by_key, created)
      SELECT ?1, ${J(0)}, (SELECT COALESCE(MAX(no), 0) FROM entries WHERE org = ?1) + ${J(1)}, ${[2, 3, 4, 5, 6, 7, 8].map(J).join(', ')}, ?3, ?4 FROM json_each(?2)`).bind(c.org.id, JSON.stringify(part), c.key.name, c.now));
  }
  return st;
}

/** debit/credit pair, or a signed `amount` (debit positive), from the outside world. */
export function lineAmount(l, exp, field) {
  const has = (v) => v != null && v !== '';
  if (has(l.amount)) return has(l.debit) || has(l.credit) ? refuse('amount', `${field}: use amount or debit/credit, not both`) : parseFixed(l.amount, exp, `${field}.amount`);
  const d = has(l.debit) ? parseFixed(l.debit, exp, `${field}.debit`) : 0, k = has(l.credit) ? parseFixed(l.credit, exp, `${field}.credit`) : 0;
  if (d < 0 || k < 0) refuse('amount', `${field}: debit and credit are never negative`);
  return d && k ? refuse('amount', `${field}: a line is a debit or a credit, not both`) : d - k;
}

export async function journalPost(c, a, source = 'journal') {
  if (!Array.isArray(a.lines) || a.lines.length < 2 || a.lines.length > 200) refuse('lines', 'lines: from 2 to 200 lines');
  const d = date(a.date), lines = [];
  for (const [i, l] of a.lines.entries()) {
    if (!l || typeof l !== 'object') refuse('lines', `lines[${i}]: must be an object`);
    const amount = lineAmount(l, c.org.exp, `lines[${i}]`);
    if (!amount) refuse('amount', `lines[${i}]: amount cannot be zero`);
    lines.push({ account: (await account(c, l.account, `lines[${i}].account`)).code, amount, memo: text(l.memo, 'memo', 300, false), contact: l.contact ? (await contact(c, l.contact)).id : null });
  }
  const diff = lines.reduce((s, l) => s + l.amount, 0);
  if (diff) refuse('unbalanced', `debits and credits differ by ${format(Math.abs(diff), c.org.exp)} (${diff > 0 ? 'debits' : 'credits'} are higher)`, 422);
  const e = { id: id('je'), date: d, memo: text(a.memo, 'memo', 500, false), source, lines, ...c.req };
  await c.db.batch(stPost(c, [e]));
  return entryGet(c, e.id);
}

export async function entryRow(c, ref) {
  const v = text(ref, 'entry', 60);
  const q = /^\d+$/.test(v) ? c.db.prepare('SELECT * FROM entries WHERE org = ? AND no = ?').bind(c.org.id, Number(v)) : c.db.prepare('SELECT * FROM entries WHERE org = ? AND id = ?').bind(c.org.id, v);
  return await q.first() || refuse('entry', `no journal entry "${v}"`, 404);
}
export const linesOf = async (c, entry) => (await c.db.prepare(`SELECT l.n, l.account, a.name, l.amount, l.memo, l.contact, k.name contact_name FROM lines l JOIN accounts a ON a.org = l.org AND a.code = l.account
  LEFT JOIN contacts k ON k.org = l.org AND k.id = l.contact WHERE l.org = ? AND l.entry = ? ORDER BY l.n`).bind(c.org.id, entry).all()).results;
const side = (l, exp) => ({ account: l.account, name: l.name, ...(l.amount > 0 ? { debit: format(l.amount, exp) } : { credit: format(-l.amount, exp) }), ...(l.contact_name ? { contact: l.contact_name } : {}), ...(l.memo ? { memo: l.memo } : {}) });
export async function entryGet(c, ref) {
  const e = await entryRow(c, ref), rev = await c.db.prepare('SELECT id, no FROM entries WHERE org = ? AND reverses = ?').bind(c.org.id, e.id).first();
  return { id: e.id, no: e.no, date: e.date, memo: e.memo, source: e.source, ...(e.ref ? { ref: e.ref } : {}), ...(e.reverses ? { reverses: e.reverses } : {}), ...(rev ? { reversed_by: rev.id } : {}),
    posted_by: e.by_key, posted_at: new Date(e.created).toISOString(), lines: (await linesOf(c, e.id)).map((l) => side(l, c.org.exp)) };
}
/** The reversing entry, on the original date when the period is still open, otherwise on the date given (default: today). */
export async function reversal(c, e, when, memo) {
  const d = when ? date(when) : e.date > c.org.locked ? e.date : iso(c.now);
  if (d < e.date) refuse('date', 'a reversal cannot come before the original entry');
  return { id: id('je'), date: d, memo: memo || `Reversal of #${e.no}${e.memo ? `: ${e.memo}` : ''}`.slice(0, 500), source: 'reversal', ref: e.ref, reverses: e.id, ...c.req,
    lines: (await linesOf(c, e.id)).map((l) => ({ account: l.account, amount: -l.amount, contact: l.contact, memo: l.memo })) };
}
export const stFreeBank = (c, entry) => c.db.prepare('UPDATE bank_lines SET entry = NULL WHERE org = ? AND entry = ?').bind(c.org.id, entry);
export async function journalReverse(c, a) {
  const e = await entryRow(c, a.entry);
  if (['invoice', 'bill', 'payment'].includes(e.source)) refuse('document', `entry #${e.no} belongs to a ${e.source}: use ${e.source === 'payment' ? 'payment_void' : 'document_void'} with ${e.ref}`, 409);
  if (e.reverses) refuse('reversal', 'this entry is itself a reversal; post a new entry instead', 409);
  const r = await reversal(c, e, a.date, text(a.memo, 'memo', 500, false));
  await c.db.batch([...stPost(c, [r]), stFreeBank(c, e.id)]);
  return entryGet(c, r.id);
}

export async function journalList(c, a) {
  const from = a.from ? date(a.from, 'from') : '0000', to = a.to ? date(a.to, 'to') : '9999', lim = limit(a.limit), cur = cursor(a.cursor, /^(\d{4}-\d\d-\d\d)\.(\d+)$/);
  const top = cur && cur[1] < to ? cur[1] : to;
  const r = (await c.db.prepare(`SELECT id, no, date, memo, source, ref, reverses, by_key, (SELECT SUM(amount) FROM lines l WHERE l.org = e.org AND l.entry = e.id AND amount > 0) total
    FROM entries e WHERE org = ?1 AND date >= ?2 AND date <= ?3 AND (date, no) < (?4, ?5) ORDER BY date DESC, no DESC LIMIT ?6`).bind(c.org.id, from, top, cur ? cur[1] : '9999-99', cur ? Number(cur[2]) : 0, lim + 1).all()).results;
  const more = r.length > lim, page = r.slice(0, lim), z = page[page.length - 1];
  return { entries: page.map((e) => ({ id: e.id, no: e.no, date: e.date, memo: e.memo, source: e.source, ...(e.ref ? { ref: e.ref } : {}), ...(e.reverses ? { reverses: e.reverses } : {}), total: format(e.total, c.org.exp), posted_by: e.by_key })), next_cursor: more ? `${z.date}.${z.no}` : null };
}
export function limit(v, max = 200) { const n = v == null ? 50 : Number(v); return Number.isInteger(n) && n >= 1 && n <= max ? n : refuse('limit', `limit: from 1 to ${max}`); }
export function cursor(v, re) { if (v == null || v === '') return null; return String(v).match(re) || refuse('cursor', 'cursor: use next_cursor from the previous page'); }

export async function accountCreate(c, a) {
  const code = text(a.code, 'code', 12), type = a.type, detail = a.detail || '';
  if (!/^[0-9A-Za-z.-]+$/.test(code)) refuse('code', 'code: letters, digits, dot and dash');
  if (!TYPES.includes(type)) refuse('type', `type: one of ${TYPES.join(', ')}`);
  if (!DETAILS.includes(detail) || ['receivable', 'payable', 'tax'].includes(detail)) refuse('detail', 'detail: bank, credit_card, cogs, fixed or empty');
  if ((detail === 'bank' || detail === 'fixed') && type !== 'asset' || detail === 'credit_card' && type !== 'liability' || detail === 'cogs' && type !== 'expense') refuse('detail', `detail ${detail} does not go with type ${type}`);
  await c.db.prepare('INSERT INTO accounts (org, code, name, type, detail) VALUES (?, ?, ?, ?, ?)').bind(c.org.id, code, text(a.name, 'name', 120), type, detail).run();
  return { account: { code, name: a.name, type, detail } };
}
export async function accountUpdate(c, a) {
  const cur = await c.db.prepare('SELECT code, name, detail, archived FROM accounts WHERE org = ? AND code = ?').bind(c.org.id, text(a.code, 'code', 12)).first() || refuse('account', 'no account with this code', 404);
  const arch = a.archived == null ? cur.archived : Number(a.archived === true);
  if (arch && [AR, AP, TAX, OPENING].includes(cur.code)) refuse('account', 'this account is used by the system and cannot be archived', 409);
  const name = a.name ? text(a.name, 'name', 120) : cur.name;
  await c.db.prepare('UPDATE accounts SET name = ?, archived = ? WHERE org = ? AND code = ?').bind(name, arch, c.org.id, cur.code).run();
  return { account: { code: cur.code, name, archived: Boolean(arch) } };
}

export async function contact(c, ref, create = false) {
  const v = text(ref, 'contact', 160);
  const k = await c.db.prepare('SELECT * FROM contacts WHERE org = ? AND id = ?').bind(c.org.id, v).first() || await c.db.prepare('SELECT * FROM contacts WHERE org = ? AND name = ?').bind(c.org.id, v).first();
  if (k) return k;
  if (!create) refuse('contact', `no contact "${v}" (create it with contact_save)`, 404);
  return { id: id('ct'), name: v, isNew: true };
}
export const stContact = (c, k) => c.db.prepare('INSERT INTO contacts (org, id, name, email, address, tax_id) VALUES (?, ?, ?, ?, ?, ?)').bind(c.org.id, k.id, k.name, k.email ?? null, k.address ?? null, k.tax_id ?? null);
export async function contactSave(c, a) {
  const f = { name: text(a.name, 'name', 160), email: text(a.email, 'email', 200, false), address: text(a.address, 'address', 500, false), tax_id: text(a.tax_id, 'tax_id', 60, false) };
  if (a.id) {
    const k = await contact(c, a.id);
    await c.db.prepare('UPDATE contacts SET name = ?, email = ?, address = ?, tax_id = ? WHERE org = ? AND id = ?').bind(f.name, f.email, f.address, f.tax_id, c.org.id, k.id).run();
    return { contact: { id: k.id, ...f } };
  }
  const k = { id: id('ct'), ...f };
  await stContact(c, k).run();
  return { contact: k };
}
export async function contactList(c, a) {
  const after = a.cursor ? text(a.cursor, 'cursor', 160) : '', lim = limit(a.limit);
  const r = (await c.db.prepare('SELECT id, name, email, address, tax_id FROM contacts WHERE org = ? AND name > ? ORDER BY name LIMIT ?').bind(c.org.id, after, lim + 1).all()).results;
  return { contacts: r.slice(0, lim), next_cursor: r.length > lim ? r[lim - 1].name : null };
}
