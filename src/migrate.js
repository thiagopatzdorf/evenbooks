// Coming in from QuickBooks or Xero, and leaving with everything.
import { format, id, refuse, sha256 } from './money.js';
import { AP, AR, DETAILS, TAX, TYPES, accountsOf, cursor, stPost } from './ledger.js';
import { guessType, journalCsv } from './parse.js';

const ALIAS = [[/^accounts receivable( \(a\/r\))?$/i, AR], [/^accounts payable( \(a\/p\))?$/i, AP], [/^(sales tax|vat|gst)( payable)?$/i, TAX]];
export async function importJournal(c, a) {
  const body = String(a.content ?? '');
  if (!body.trim()) refuse('missing', 'content is required: the text of the journal CSV');
  const { entries, errors } = journalCsv(body, c.org.exp, a.date_format), nLines = entries.reduce((s, e) => s + e.lines.length, 0), dry = a.dry_run !== false;
  if (!entries.length) refuse('empty', 'no transactions found in the file', 422);
  if (nLines > 20000) refuse('size', 'up to 20,000 lines per file: split it by year');
  const have = await accountsOf(c), byName = new Map(have.map((x) => [x.name.toLowerCase(), x])), byCode = new Map(have.map((x) => [x.code, x])), types = a.account_types || {}, fresh = new Map();
  let auto = 7000;
  const resolve = (l) => {
    const m = !l.code && l.account.match(/^(\d{3,8})\s+(.+)$/), code = l.code || (m ? m[1] : ''), name = (m ? m[2] : l.account) || code, low = name.toLowerCase();
    const alias = ALIAS.find(([re]) => re.test(name));
    const hit = byName.get(low) || (alias && byCode.get(alias[1])) || (code && (!l.account || byCode.get(code)?.name.toLowerCase() === low) && byCode.get(code)) || fresh.get(low);
    if (hit) return hit.code;
    const [type, detail = ''] = String(types[name] || types[l.account] || l.type || '').split('/'), g = type ? { type, detail } : guessType(name);
    if (!TYPES.includes(g.type) || !DETAILS.includes(g.detail)) refuse('account_types', `"${name}": type must be one of ${TYPES.join(', ')}`);
    let k = /^[0-9A-Za-z.-]{1,12}$/.test(code) && !byCode.has(code) ? code : '';
    while (!k) { if (!byCode.has(String(auto))) k = String(auto); auto++; }
    const n = { code: k, name: name.slice(0, 120), type: g.type, detail: ['receivable', 'payable', 'tax'].includes(g.detail) ? '' : g.detail, guessed: !type };
    fresh.set(low, n); byCode.set(k, n);
    return k;
  };
  const people = new Map(), hash = (await sha256(body)).slice(0, 20);
  const list = entries.map((e, i) => ({ id: id('je'), date: e.date, memo: [e.number, e.memo].filter(Boolean).join(' · ').slice(0, 500), source: 'import', req: `import:${hash}:${i}`,
    lines: e.lines.map((l) => { const n = l.name.slice(0, 160).trim(); if (n) people.set(n.toLowerCase(), n); return { account: resolve(l), amount: l.amount, person: n.toLowerCase(), memo: l.memo.slice(0, 300) }; }) }));
  const ds = list.map((e) => e.date).sort();
  const res = { dry_run: dry, transactions: list.length, lines: nLines, from: ds[0], to: ds[ds.length - 1], new_accounts: [...fresh.values()].map((n) => ({ code: n.code, name: n.name, type: n.type, ...(n.detail ? { detail: n.detail } : {}), ...(n.guessed ? { guessed: true } : {}) })), errors: errors.slice(0, 50) };
  if (dry) return { ...res, next: errors.length ? 'fix the lines above and send the file again' : 'check the guessed account types, then send again with dry_run: false (use account_types to correct them, like {"Owner Pay": "equity"})' };
  if (errors.length) refuse('unbalanced', `${errors.length} transaction(s) do not balance; nothing was imported`, 422, { errors: errors.slice(0, 50) });
  if (await c.db.prepare('SELECT 1 x FROM entries WHERE org = ? AND req = ?').bind(c.org.id, `import:${hash}:0`).first()) refuse('repeated', 'this exact file was already imported', 409);
  await c.db.batch([
    c.db.prepare("INSERT INTO accounts (org, code, name, type, detail) SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(?2)").bind(c.org.id, JSON.stringify([...fresh.values()].map((n) => [n.code, n.name, n.type, n.detail]))),
    c.db.prepare("INSERT INTO contacts (org, id, name) SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2) WHERE true ON CONFLICT DO NOTHING").bind(c.org.id, JSON.stringify([...people.values()].map((n) => [id('ct'), n]))),
  ]);
  if (people.size) {
    const ids = new Map((await c.db.prepare('SELECT k.id, k.name FROM json_each(?2) v JOIN contacts k ON k.org = ?1 AND k.name = v.value').bind(c.org.id, JSON.stringify([...people.values()])).all()).results.map((k) => [k.name.toLowerCase(), k.id]));
    for (const e of list) for (const l of e.lines) l.contact = ids.get(l.person) || null;
  }
  await c.db.batch(stPost(c, list));
  return res;
}

// text that a spreadsheet would run as a formula goes out quoted with an apostrophe
const cell = (v, raw) => { let s = String(v ?? ''); if (!raw && /^[=+\-@\t]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const PAGE = 2000;
export async function exportCsv(c, a) {
  const o = c.org.id, F = (n) => format(Number(n), c.org.exp), q = async (sql, ...b) => (await c.db.prepare(sql).bind(o, ...b).all()).results;
  let head, rows, next = null;
  if (a.what === 'journal') {
    // whole transactions per page, in posting order
    const from = Number(cursor(a.cursor, /^\d+$/)?.[0] || 0);
    const r = await q(`SELECT e.no, e.date, e.memo, l.amount, l.memo lm, a.code, a.name, a.type, a.detail, k.name person FROM entries e JOIN lines l ON l.org = e.org AND l.entry = e.id JOIN accounts a ON a.org = l.org AND a.code = l.account LEFT JOIN contacts k ON k.org = l.org AND k.id = l.contact
      WHERE e.org = ?1 AND e.no > ?2 AND e.no <= ?2 + ${PAGE} ORDER BY e.no, l.n`, from);
    head = ['Date', 'Journal number', 'Account code', 'Account', 'Account type', 'Debit', 'Credit', 'Name', 'Memo'];
    rows = r.map((x) => [x.date, x.no, x.code, x.name, x.type + (x.detail ? `/${x.detail}` : ''), x.amount > 0 ? F(x.amount) : '', x.amount < 0 ? F(-x.amount) : '', x.person, x.lm || x.memo]);
    const last = Number((await q('SELECT MAX(no) n FROM entries WHERE org = ?1'))[0].n || 0);
    if (from + PAGE < last) next = String(from + PAGE);
  } else if (a.what === 'documents') {
    const from = cursor(a.cursor, /^\w+$/)?.[0] || '', r = await q(`SELECT d.*, k.name person FROM docs d JOIN contacts k ON k.org = d.org AND k.id = d.contact WHERE d.org = ?1 AND d.id > ?2 ORDER BY d.id LIMIT ${PAGE}`, from);
    head = ['Kind', 'Number', 'Contact', 'Date', 'Due', 'Subtotal', 'Tax', 'Total', 'Paid', 'Void', 'Id'];
    rows = r.map((d) => [d.kind, d.number, d.person, d.date, d.due, F(d.subtotal), F(d.tax), F(d.total), F(d.paid), d.void ? 'yes' : '', d.id]);
    if (r.length === PAGE) next = r[PAGE - 1].id;
  } else if (a.what === 'bank_lines') {
    const from = cursor(a.cursor, /^\w+$/)?.[0] || '', r = await q(`SELECT * FROM bank_lines WHERE org = ?1 AND id > ?2 ORDER BY id LIMIT ${PAGE}`, from);
    head = ['Account code', 'Date', 'Amount', 'Description', 'Entry', 'Id'];
    rows = r.map((b) => [b.account, b.date, F(b.amount), b.description, b.entry, b.id]);
    if (r.length === PAGE) next = r[PAGE - 1].id;
  } else if (a.what === 'accounts') { head = ['Code', 'Name', 'Type', 'Detail']; rows = (await accountsOf(c)).map((x) => [x.code, x.name, x.type, x.detail]); }
  else if (a.what === 'contacts') { head = ['Name', 'Email', 'Address', 'Tax id']; rows = (await q('SELECT * FROM contacts WHERE org = ?1 ORDER BY name')).map((x) => [x.name, x.email, x.address, x.tax_id]); }
  else refuse('what', 'what: journal, documents, contacts, accounts or bank_lines');
  const raw = (v) => typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(String(v ?? ''));
  return { what: a.what, csv: [...(a.cursor ? [] : [head]), ...rows].map((r) => r.map((v) => cell(v, raw(v))).join(',')).join('\n') + '\n', next_cursor: next };
}
