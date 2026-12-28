// Bank and card statements: import without duplicates, suggest, match, reconcile.
import { addDays, date, format, id, iso, parseFixed, refuse, sha256, text } from './money.js';
import { account, bankAccount, contact, cursor, entryGet, entryRow, limit, stContact, stPost } from './ledger.js';
import { docGet, docRow, stPay } from './docs.js';
import { bankCsv, ofx, payeeKey } from './parse.js';

export const isOfx = (s) => /<OFX>|<STMTTRN>/i.test(s);
export async function bankImport(c, a) {
  const acc = await bankAccount(c, a.account), body = String(a.content ?? '');
  if (!body.trim()) refuse('missing', 'content is required: the text of the CSV, OFX, QFX or QBO file');
  if (a.date_format && !['mdy', 'dmy'].includes(a.date_format)) refuse('date_format', 'date_format: mdy or dmy');
  const f = isOfx(body) ? ofx(body, c.org.exp) : { list: bankCsv(body, c.org.exp, a.date_format) };
  if (f.currency && f.currency !== c.org.currency) refuse('currency', `the file is in ${f.currency} and this company keeps books in ${c.org.currency}`, 422);
  if (!f.list.length) refuse('empty', 'no transactions found in the file', 422);
  if (f.list.length > 10000) refuse('size', 'up to 10,000 transactions per file');
  // Same file twice, or overlapping months: the id comes from the bank or from the content. Two identical coffees on the
  // same day are two transactions, so the position among equals is part of the id.
  const seen = new Map(), rows = [];
  for (const x of f.list) {
    const base = x.fitid ? `f|${x.fitid}` : `c|${x.date}|${x.amount}|${x.description.toUpperCase().replace(/\s+/g, ' ')}`, n = seen.get(base) || 0;
    if (x.fitid && n) continue;
    seen.set(base, n + 1);
    rows.push([`bl_${(await sha256(`${acc.code}|${base}|${n}`)).slice(0, 26)}`, x.date, x.amount, x.description.slice(0, 300), payeeKey(x.description)]);
  }
  let added = 0;
  const st = [];
  for (let i = 0; i < rows.length; i += 4000) {
    st.push(c.db.prepare(`INSERT INTO bank_lines (org, id, account, date, amount, description, payee) SELECT ?1, json_extract(value, '$[0]'), ?2, json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]')
      FROM json_each(?3) WHERE true ON CONFLICT (org, id) DO NOTHING`).bind(c.org.id, acc.code, JSON.stringify(rows.slice(i, i + 4000))));
  }
  for (const r of await c.db.batch(st)) added += r.meta.changes;
  return { account: acc.code, in_file: f.list.length, added, already_there: f.list.length - added, ...(f.balance ? { statement: { date: f.balance.date, balance: format(f.balance.amount, c.org.exp) } } : {}) };
}

const ALIVE = 'NOT EXISTS (SELECT 1 FROM entries r WHERE r.org = e.org AND r.reverses = e.id) AND e.reverses IS NULL';
/** For each line, the best known explanation, strongest first. Plain rules: what is already booked, what is owed, what was chosen before. */
// CROSS JOIN and INDEXED BY are deliberate: left alone, SQLite starts from the whole ledger (1 s in a company with 60,000 entries).
async function suggest(c, acc, lines) {
  if (!lines.length) return new Map();
  const j = JSON.stringify(lines.map((l) => [l.id, l.date, l.amount, l.payee, addDays(l.date, -7), addDays(l.date, 7)])), J = (n) => `json_extract(v.value, '$[${n}]')`, o = c.org.id;
  const [booked, docs, known] = (await c.db.batch([
    c.db.prepare(`SELECT ${J(0)} line, e.id, e.no, e.memo, e.date FROM json_each(?2) v CROSS JOIN lines l ON l.org = ?1 AND l.account = ?3 AND l.date BETWEEN ${J(4)} AND ${J(5)} AND l.amount = ${J(2)} JOIN entries e ON e.org = ?1 AND e.id = l.entry
      WHERE ${ALIVE} AND NOT EXISTS (SELECT 1 FROM bank_lines b WHERE b.org = ?1 AND b.entry = e.id AND b.account = ?3) ORDER BY ABS(julianday(e.date) - julianday(${J(1)}))`).bind(o, j, acc),
    c.db.prepare(`SELECT ${J(0)} line, d.id, d.kind, d.number, d.date, k.name FROM json_each(?2) v CROSS JOIN docs d INDEXED BY docs_open ON d.org = ?1 AND d.kind = CASE WHEN ${J(2)} > 0 THEN 'invoice' ELSE 'bill' END AND d.total - d.paid = ABS(${J(2)}) AND d.void = 0 AND d.paid < d.total AND d.date <= ${J(1)}
      JOIN contacts k ON k.org = ?1 AND k.id = d.contact ORDER BY d.date LIMIT 500`).bind(o, j),
    c.db.prepare(`SELECT ${J(0)} line, p.account, a.name, k.name contact FROM json_each(?2) v CROSS JOIN payees p ON p.org = ?1 AND p.payee = ${J(3)} AND p.outflow = (${J(2)} < 0) JOIN accounts a ON a.org = ?1 AND a.code = p.account AND a.archived = 0 LEFT JOIN contacts k ON k.org = ?1 AND k.id = p.contact`).bind(o, j),
  ])).map((r) => r.results);
  const out = new Map(), used = new Set();
  for (const l of lines) {
    const up = l.description.toUpperCase(), e = booked.find((x) => x.line === l.id && !used.has(x.id));
    if (e) { used.add(e.id); out.set(l.id, { action: 'match', entry: e.id, label: `Already booked: #${e.no} ${e.memo}`.trim(), sure: true }); continue; }
    const ds = docs.filter((x) => x.line === l.id && !used.has(x.id));
    const named = ds.find((x) => up.includes(x.number.toUpperCase()) && x.number.length > 2 || x.name.toUpperCase().split(/\s+/).some((w) => w.length > 3 && up.includes(w)));
    const k = known.find((x) => x.line === l.id);
    if (named || (ds.length === 1 && !k)) { const d = named || ds[0]; used.add(d.id); out.set(l.id, { action: 'pay', document: d.id, label: `${d.kind === 'invoice' ? 'Payment of invoice' : 'Payment of bill'} ${d.number} · ${d.name}`, sure: Boolean(named) }); continue; }
    if (k) out.set(l.id, { action: 'categorize', category: k.account, label: `${k.account} ${k.name}`, ...(k.contact ? { contact: k.contact } : {}), sure: true });
  }
  return out;
}

export async function bankList(c, a) {
  const acc = await bankAccount(c, a.account), lim = limit(a.limit), cur = cursor(a.cursor, /^(\d{4}-\d\d-\d\d)\.(\w+)$/), todo = a.status !== 'all';
  const r = (await c.db.prepare(`SELECT id, date, amount, description, payee, entry, ignored FROM bank_lines ${todo ? 'INDEXED BY bank_todo' : ''} WHERE org = ?1 AND account = ?2 AND date <= ?3 AND (date, id) < (?3, ?4) ${todo ? 'AND entry IS NULL AND ignored = 0' : ''} ORDER BY date DESC, id DESC LIMIT ?5`)
    .bind(c.org.id, acc.code, cur ? cur[1] : '9999-99-99', cur ? cur[2] : '', lim + 1).all()).results;
  const page = r.slice(0, lim), s = await suggest(c, acc.code, page.filter((l) => !l.entry && !l.ignored)), z = page[page.length - 1];
  return { account: { code: acc.code, name: acc.name }, lines: page.map((l) => ({ id: l.id, date: l.date, amount: format(l.amount, c.org.exp), description: l.description, status: l.entry ? 'done' : l.ignored ? 'ignored' : 'to_review', ...(l.entry ? { entry: l.entry } : {}), ...(s.has(l.id) ? { suggestion: s.get(l.id) } : {}) })),
    next_cursor: r.length > lim ? `${z.date}.${z.id}` : null };
}
async function line(c, a) {
  const l = await c.db.prepare('SELECT * FROM bank_lines WHERE org = ? AND id = ?').bind(c.org.id, text(a.line, 'line', 60)).first() || refuse('line', 'no such bank line', 404);
  return l.entry ? refuse('already_matched', `this bank line is already booked (${l.entry})`, 409) : l;
}
const stLink = (c, l, entry) => c.db.prepare('UPDATE bank_lines SET entry = ?, ignored = 0 WHERE org = ? AND id = ?').bind(entry, c.org.id, l.id);

export async function bankCategorize(c, a) {
  const l = await line(c, a), cat = await account(c, a.category, 'category');
  if (cat.code === l.account) refuse('category', 'category: cannot be the bank account itself');
  if (['receivable', 'payable'].includes(cat.detail)) refuse('category', 'to settle an invoice or a bill use bank_match with its document id, so it shows as paid', 409);
  const k = a.contact ? await contact(c, a.contact, true) : null;
  const e = { id: id('je'), date: l.date, memo: text(a.memo, 'memo', 500, false) || l.description, source: 'bank', ref: l.id, ...c.req, lines: [{ account: l.account, amount: l.amount, contact: k?.id }, { account: cat.code, amount: -l.amount, contact: k?.id }] };
  await c.db.batch([...(k?.isNew ? [stContact(c, k)] : []), ...stPost(c, [e]), stLink(c, l, e.id),
    c.db.prepare('INSERT INTO payees (org, payee, outflow, account, contact) VALUES (?, ?, ?, ?, ?) ON CONFLICT (org, payee, outflow) DO UPDATE SET account = excluded.account, contact = excluded.contact').bind(c.org.id, l.payee, Number(l.amount < 0), cat.code, k?.id ?? null)]);
  return { line: l.id, entry: await entryGet(c, e.id) };
}
export async function bankMatch(c, a) {
  const l = await line(c, a);
  if (Boolean(a.document) === Boolean(a.entry)) refuse('match', 'send document (an invoice or bill to pay) or entry (already in the ledger)');
  if (a.document) {
    const d = await docRow(c, { id: a.document }), want = d.kind === 'invoice' ? 1 : -1, amount = l.amount * want;
    if (d.void) refuse('void', 'this document is void', 409);
    if (amount < 0) refuse('direction', d.kind === 'invoice' ? 'money going out cannot pay an invoice' : 'money coming in cannot pay a bill', 422);
    if (amount > d.total - d.paid) refuse('amount', `the bank line is ${format(amount, c.org.exp)} and only ${format(d.total - d.paid, c.org.exp)} is owed`, 422);
    const p = stPay(c, d, { date: l.date, amount, account: l.account, req: c.req });
    await c.db.batch([...p.st, stLink(c, l, p.entry.id)]);
    return { line: l.id, document: await docGet(c, { id: d.id }) };
  }
  const e = await entryRow(c, a.entry);
  const hit = await c.db.prepare('SELECT SUM(amount) s FROM lines WHERE org = ? AND entry = ? AND account = ?').bind(c.org.id, e.id, l.account).first();
  if (Number(hit?.s) !== l.amount) refuse('amount', `entry #${e.no} moves ${format(Number(hit?.s || 0), c.org.exp)} in this account and the bank line is ${format(l.amount, c.org.exp)}`, 422);
  if (e.reverses || await c.db.prepare('SELECT 1 x FROM entries WHERE org = ? AND reverses = ?').bind(c.org.id, e.id).first()) refuse('reversal', 'this entry was reversed', 409);
  await stLink(c, l, e.id).run();
  return { line: l.id, entry: await entryGet(c, e.id) };
}
export async function bankIgnore(c, a) {
  const l = await line(c, a), on = a.ignored !== false;
  await c.db.prepare('UPDATE bank_lines SET ignored = ? WHERE org = ? AND id = ?').bind(Number(on), c.org.id, l.id).run();
  return { line: l.id, ignored: on };
}

/** The bank says X. Do the books, after removing what the bank has not seen yet, say X too? */
export async function reconcile(c, a) {
  const acc = await bankAccount(c, a.account), d = date(a.date || iso(c.now)), stated = parseFixed(a.balance, c.org.exp, 'balance'), o = c.org.id;
  const first = (await c.db.prepare('SELECT MIN(date) d FROM bank_lines WHERE org = ? AND account = ?').bind(o, acc.code).first())?.d;
  if (!first) refuse('empty', 'import a statement for this account first', 409);
  const OUT = `FROM lines l JOIN entries e ON e.org = l.org AND e.id = l.entry WHERE l.org = ?1 AND l.account = ?2 AND l.date BETWEEN ?3 AND ?4 AND e.source <> 'opening' AND ${ALIVE} AND NOT EXISTS (SELECT 1 FROM bank_lines b WHERE b.org = ?1 AND b.entry = l.entry AND b.account = ?2 AND b.date <= ?4)`;
  const [led, sum, list, todo] = (await c.db.batch([
    c.db.prepare('SELECT COALESCE(SUM(amount), 0) s FROM lines WHERE org = ? AND account = ? AND date <= ?').bind(o, acc.code, d),
    c.db.prepare(`SELECT COALESCE(SUM(l.amount), 0) s, COUNT(*) n ${OUT}`).bind(o, acc.code, first, d),
    c.db.prepare(`SELECT e.id, e.no, e.date, e.memo, l.amount ${OUT} ORDER BY l.date LIMIT 50`).bind(o, acc.code, first, d),
    c.db.prepare('SELECT COALESCE(SUM(amount), 0) s, COUNT(*) n FROM bank_lines WHERE org = ? AND account = ? AND date <= ? AND entry IS NULL AND ignored = 0').bind(o, acc.code, d),
  ])).map((r) => r.results);
  const F = (n) => format(Number(n), c.org.exp), cleared = Number(led[0].s) - Number(sum[0].s), diff = stated - cleared, ok = diff === 0 && Number(todo[0].n) === 0;
  if (ok && a.save !== false && c.key.role !== 'viewer') await c.db.prepare('INSERT INTO reconciliations (org, account, date, balance, by_key, created) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (org, account, date) DO UPDATE SET balance = excluded.balance, by_key = excluded.by_key, created = excluded.created').bind(o, acc.code, d, stated, c.key.name, c.now).run();
  return { account: acc.code, date: d, reconciled: ok, statement_balance: F(stated), ledger_balance: F(led[0].s), not_yet_at_the_bank: { count: Number(sum[0].n), total: F(sum[0].s), entries: list.map((e) => ({ id: e.id, no: e.no, date: e.date, memo: e.memo, amount: F(e.amount) })) },
    to_review: { count: Number(todo[0].n), total: F(todo[0].s) }, difference: F(diff), ...(ok ? {} : { hint: Number(todo[0].n) ? `${todo[0].n} bank line(s) still need a category or a match (bank_list)` : 'every bank line is booked, so the difference is in the opening balance or in a line missing from the statement' }) };
}
