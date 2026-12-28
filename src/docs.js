// Invoices (money coming in) and bills (money going out). Same shape, mirrored signs.
import { addDays, date, format, id, iso, mulDiv, parseFixed, refuse, text } from './money.js';
import { AP, AR, TAX, account, bankAccount, contact, cursor, entryRow, limit, reversal, stContact, stFreeBank, stPost } from './ledger.js';

const QTY = 3;   // quantities carry 3 decimals; tax rates are parts per million (8.875% = 88750)
export const taxesOf = async (c) => (await c.db.prepare('SELECT code, name, rate, recoverable FROM taxes WHERE org = ? ORDER BY code').bind(c.org.id).all()).results;
export const showTax = (t) => ({ code: t.code, name: t.name, percent: format(t.rate, 4).replace(/\.?0+$/, ''), recoverable: Boolean(t.recoverable) });
export async function taxSave(c, a) {
  const code = text(a.code, 'code', 20);
  const rate = parseFixed(a.percent, 4, 'percent');
  if (rate < 0 || rate > 1e6) refuse('percent', 'percent: from 0 to 100');
  // a rate already used on a document never changes: past invoices must keep reading the same
  await c.db.prepare('INSERT INTO taxes (org, code, name, rate, recoverable) VALUES (?, ?, ?, ?, ?)').bind(c.org.id, code, text(a.name || code, 'name', 80), rate, Number(a.recoverable === true)).run();
  return { tax: showTax({ code, name: a.name || code, rate, recoverable: a.recoverable === true }) };
}

/** Pure: turns document lines into totals and the journal entry. Tax is rounded per line, half up. */
export function buildDoc(c, kind, d, lines, taxes) {
  const inv = kind === 'invoice', by = new Map(taxes.map((t) => [t.code, t])), add = new Map();
  const put = (acc, v) => add.set(acc, (add.get(acc) || 0) + v);
  let subtotal = 0, tax = 0;
  const rows = lines.map((l) => {
    const net = mulDiv(l.qty, l.price, 10 ** QTY), t = l.tax_code ? by.get(l.tax_code) || refuse('tax', `no tax "${l.tax_code}" (see tax_list)`, 404) : null, tx = t ? mulDiv(net, t.rate, 1e6) : 0;
    subtotal += net; tax += tx;
    put(l.account, net);
    // sales tax paid on a purchase is part of its cost; VAT/GST (recoverable) goes to the tax account
    if (tx) put(inv || t.recoverable ? TAX : l.account, tx);
    return { ...l, net, tax: tx };
  });
  const total = subtotal + tax;
  if (total <= 0) refuse('total', 'the total must be greater than zero', 422);
  const s = inv ? -1 : 1, control = inv ? AR : AP;
  const jl = [{ account: control, amount: -s * total, contact: d.contact }, ...[...add].filter(([, v]) => v).map(([acc, v]) => ({ account: acc, amount: s * v, contact: d.contact }))];
  const entry = { id: id('je'), date: d.date, memo: `${inv ? 'Invoice' : 'Bill'} ${d.number}${d.contact_name ? ` · ${d.contact_name}` : ''}`, source: kind, ref: d.id, lines: jl, ...(d.req || {}) };
  return { doc: { ...d, kind, subtotal, tax, total, entry: entry.id }, rows, entry };
}
export function stDoc(c, { doc: d, rows, entry }) {
  return [...stPost(c, [entry]),
    c.db.prepare('INSERT INTO docs (org, id, kind, number, contact, date, due, subtotal, tax, total, entry, memo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(c.org.id, d.id, d.kind, d.number, d.contact, d.date, d.due, d.subtotal, d.tax, d.total, d.entry, d.memo || ''),
    c.db.prepare(`INSERT INTO doc_lines (org, doc, n, description, account, qty, price, tax_code, net, tax) SELECT ?1, ?2, ${[0, 1, 2, 3, 4, 5, 6, 7].map((n) => `json_extract(value, '$[${n}]')`).join(', ')} FROM json_each(?3)`)
      .bind(c.org.id, d.id, JSON.stringify(rows.map((l, i) => [i + 1, l.description, l.account, l.qty, l.price, l.tax_code || null, l.net, l.tax])))];
}

export async function docCreate(c, kind, a) {
  if (!Array.isArray(a.lines) || !a.lines.length || a.lines.length > 100) refuse('lines', 'lines: from 1 to 100 lines');
  const d = date(a.date || iso(c.now)), due = a.due ? date(a.due, 'due') : addDays(d, 30);
  if (due < d) refuse('due', 'due: cannot be before the date');
  const k = await contact(c, a.contact, true), lines = [];
  for (const [i, l] of a.lines.entries()) {
    if (!l || typeof l !== 'object') refuse('lines', `lines[${i}]: must be an object`);
    const acc = await account(c, l.account || (kind === 'invoice' ? '4000' : undefined), `lines[${i}].account`);
    if (['receivable', 'payable', 'tax'].includes(acc.detail)) refuse('account', `lines[${i}].account: ${acc.name} is filled in by the system`);
    const qty = parseFixed(l.quantity ?? 1, QTY, `lines[${i}].quantity`);
    if (qty <= 0) refuse('quantity', `lines[${i}].quantity: must be greater than zero (for a discount, use a negative price)`);
    lines.push({ description: text(l.description, `lines[${i}].description`, 500), account: acc.code, qty, price: parseFixed(l.price, c.org.exp, `lines[${i}].price`), tax_code: text(l.tax, 'tax', 20, false) });
  }
  const auto = kind === 'invoice' && !a.number, taxes = await taxesOf(c), docId = id(kind === 'invoice' ? 'inv' : 'bill');
  let next = c.org.next_invoice;
  for (let turn = 0; ; turn++) {
    const number = auto ? String(next) : text(a.number, 'number', 40);
    const b = buildDoc(c, kind, { id: docId, number, contact: k.id, contact_name: k.name, date: d, due, memo: text(a.memo, 'memo', 1000, false), req: c.req }, lines, taxes);
    const st = [...(k.isNew ? [stContact(c, k)] : []), ...stDoc(c, b)];
    if (auto) st.push(c.db.prepare('UPDATE orgs SET next_invoice = ? WHERE id = ?').bind(next + 1, c.org.id));
    try { await c.db.batch(st); break; } catch (e) {
      // two invoices at the same instant, or a number typed by hand earlier: take the next free one
      if (!auto || turn > 20 || !/docs\.number/.test(String(e?.message))) throw e;
      next++;
    }
  }
  return docGet(c, { id: docId });
}

export function status(d, today) { return d.void ? 'void' : d.paid === d.total ? 'paid' : d.due < today ? 'overdue' : d.paid ? 'partial' : 'open'; }
const head = (c, d) => ({ id: d.id, kind: d.kind, number: d.number, contact: d.contact_name, contact_id: d.contact, date: d.date, due: d.due, status: status(d, iso(c.now)), total: format(d.total, c.org.exp), paid: format(d.paid, c.org.exp), balance: format(d.void ? 0 : d.total - d.paid, c.org.exp) });
const DOC = 'SELECT d.*, k.name contact_name, k.email contact_email, k.address contact_address FROM docs d JOIN contacts k ON k.org = d.org AND k.id = d.contact WHERE d.org = ?1';
export async function docRow(c, a) { return await c.db.prepare(`${DOC} AND d.id = ?2`).bind(c.org.id, text(a.id, 'id', 60)).first() || refuse('document', 'no such document', 404); }
export async function docGet(c, a) {
  const d = await docRow(c, a), e = c.org.exp;
  const [l, p] = (await c.db.batch([c.db.prepare('SELECT * FROM doc_lines WHERE org = ? AND doc = ? ORDER BY n').bind(c.org.id, d.id), c.db.prepare('SELECT id, date, amount, account, void FROM payments WHERE org = ? AND doc = ? ORDER BY date, id').bind(c.org.id, d.id)])).map((r) => r.results);
  return { ...head(c, d), contact_email: d.contact_email, contact_address: d.contact_address, memo: d.memo, entry: d.entry, currency: c.org.currency, subtotal: format(d.subtotal, e), tax: format(d.tax, e),
    lines: l.map((x) => ({ description: x.description, account: x.account, quantity: format(x.qty, QTY).replace(/\.?0+$/, ''), price: format(x.price, e), ...(x.tax_code ? { tax: x.tax_code } : {}), amount: format(x.net, e) })),
    payments: p.map((x) => ({ id: x.id, date: x.date, amount: format(x.amount, e), account: x.account, ...(x.void ? { void: true } : {}) })) };
}
export async function docList(c, a) {
  if (!['invoice', 'bill'].includes(a.kind)) refuse('kind', 'kind: invoice or bill');
  const lim = limit(a.limit), open = a.only_open === true || a.only_open === 'true', cur = cursor(a.cursor, /^(\d{4}-\d\d-\d\d)\.(\w+)$/);
  const r = (await c.db.prepare(`${DOC} AND d.kind = ?2 AND d.date <= ?3 AND (d.date, d.id) < (?3, ?4) ${open ? 'AND d.void = 0 AND d.paid < d.total' : ''} ORDER BY d.date DESC, d.id DESC LIMIT ?5`)
    .bind(c.org.id, a.kind, cur ? cur[1] : '9999-99-99', cur ? cur[2] : '', lim + 1).all()).results;
  const z = r[lim - 1];
  return { documents: r.slice(0, lim).map((d) => head(c, d)), next_cursor: r.length > lim ? `${z.date}.${z.id}` : null };
}

/** The entry and statements of one payment. The database refuses paying more than is owed, even with two payments at once. */
export function stPay(c, d, { date: when, amount, account: acc, req }) {
  const s = d.kind === 'invoice' ? 1 : -1, pid = id('pay');
  const entry = { id: id('je'), date: when, memo: `Payment · ${d.kind === 'invoice' ? 'invoice' : 'bill'} ${d.number}${d.contact_name ? ` · ${d.contact_name}` : ''}`, source: 'payment', ref: pid, ...(req || {}),
    lines: [{ account: acc, amount: s * amount, contact: d.contact }, { account: d.kind === 'invoice' ? AR : AP, amount: -s * amount, contact: d.contact }] };
  return { id: pid, entry, st: [...stPost(c, [entry]), c.db.prepare('UPDATE docs SET paid = paid + ? WHERE org = ? AND id = ?').bind(amount, c.org.id, d.id),
    c.db.prepare('INSERT INTO payments (org, id, doc, entry, date, amount, account) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(c.org.id, pid, d.id, entry.id, when, amount, acc)] };
}
export async function paymentRecord(c, a) {
  const d = await docRow(c, { id: a.document });
  if (d.void) refuse('void', 'this document is void', 409);
  const left = d.total - d.paid, amount = a.amount == null || a.amount === '' ? left : parseFixed(a.amount, c.org.exp);
  if (!left) refuse('paid', 'this document is already paid', 409);
  if (amount <= 0 || amount > left) refuse('amount', `amount: between zero and the ${format(left, c.org.exp)} still owed`, 422);
  const when = date(a.date || iso(c.now));
  if (when < d.date) refuse('date', 'date: a payment cannot come before the document');
  const p = stPay(c, d, { date: when, amount, account: (await bankAccount(c, a.account || '1000')).code, req: c.req });
  await c.db.batch(p.st);
  return { payment: p.id, document: await docGet(c, { id: d.id }) };
}
export async function paymentVoid(c, a) {
  const p = await c.db.prepare('SELECT * FROM payments WHERE org = ? AND id = ?').bind(c.org.id, text(a.payment, 'payment', 60)).first() || refuse('payment', 'no such payment', 404);
  if (p.void) refuse('already_void', 'this payment is already void', 409);
  const r = await reversal(c, await entryRow(c, p.entry), a.date);
  await c.db.batch([...stPost(c, [r]), c.db.prepare('UPDATE payments SET void = 1 WHERE org = ? AND id = ?').bind(c.org.id, p.id), c.db.prepare('UPDATE docs SET paid = paid - ? WHERE org = ? AND id = ?').bind(p.amount, c.org.id, p.doc), stFreeBank(c, p.entry)]);
  return { document: await docGet(c, { id: p.doc }) };
}
export async function docVoid(c, a) {
  const d = await docRow(c, a);
  if (d.void) refuse('already_void', 'this document is already void', 409);
  if (d.paid) refuse('paid', 'void its payments first (payment_void)', 409);
  const r = await reversal(c, await entryRow(c, d.entry), a.date);
  await c.db.batch([...stPost(c, [r]), c.db.prepare('UPDATE docs SET void = 1 WHERE org = ? AND id = ?').bind(c.org.id, d.id)]);
  return docGet(c, { id: d.id });
}
