// Files people actually have: bank CSV, OFX/QFX/QBO and the journal export of QuickBooks or Xero. Pure functions, no database.
import { format, parseFixed, realDate, refuse } from './money.js';

export function csv(textIn) {
  const t = textIn.replace(/^\uFEFF/, ''), first = t.slice(0, 4000).split(/\r?\n/).slice(0, 12).join('\n');
  const sep = [',', ';', '\t'].map((s) => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"' && !cell.trim()) { q = true; cell = ''; }
    else if (ch === sep) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (q) refuse('csv', 'the CSV has a quote that never closes');
  if (cell || row.length) { row.push(cell.trim()); rows.push(row); }
  return rows;
}

/** "$1,234.50", "(12.00)", "1.234,50", "12.00-" and "CR/DR" become integers. */
export function looseAmount(v, exp, where) {
  let s = String(v ?? '').trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/\bDR$/i.test(s)) neg = true;
  s = s.replace(/\b(CR|DR)$/i, '').replace(/[\s\u00a0'$€£¥]|^[A-Z]{3}|R\$/g, '').replace(/−/g, '-');
  if (/-$/.test(s)) { neg = !neg; s = s.slice(0, -1); }
  if (/^[+-]/.test(s)) { if (s[0] === '-') neg = !neg; s = s.slice(1).replace(/^[$€£¥]/, ''); }
  const dot = s.lastIndexOf('.'), com = s.lastIndexOf(',');
  if (com > dot && (dot >= 0 || !/^\d{1,3}(,\d{3})+$/.test(s))) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  if (!/^\d*\.?\d+$|^\d+\.$/.test(s)) refuse('amount', `${where}: cannot read the amount "${String(v).slice(0, 40)}"`);
  const n = parseFixed(s.replace(/^\./, '0.'), exp, where);
  return neg && n ? -n : n;
}

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
/** Reads a whole column at once: 13/02 anywhere proves the order; a column that proves nothing is an error, never a guess. */
export function dates(values, hint) {
  const parts = values.map((v) => {
    const s = String(v).trim().replace(/[T ]\d\d?:\d\d.*$/, '');
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (m) return { iso: `${m[1]}-${pad(m[2])}-${pad(m[3])}` };
    if ((m = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[a-z]*\.?[-/ ,]+(\d{4})$/)) && MON[m[2].toLowerCase()]) return { iso: `${m[3]}-${pad(MON[m[2].toLowerCase()])}-${pad(m[1])}` };
    if ((m = s.match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})$/)) && MON[m[1].toLowerCase()]) return { iso: `${m[3]}-${pad(MON[m[1].toLowerCase()])}-${pad(m[2])}` };
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/))) return { a: +m[1], b: +m[2], y: m[3].length === 2 ? `20${m[3]}` : m[3] };
    return refuse('date', `cannot read the date "${s.slice(0, 30)}"`);
  });
  const two = parts.filter((p) => !p.iso);
  let order = hint;
  if (two.length) {
    const dmy = two.some((p) => p.a > 12), mdy = two.some((p) => p.b > 12);
    if (dmy && mdy) refuse('date', 'the file mixes day/month and month/day dates');
    if (dmy || mdy) order = dmy ? 'dmy' : 'mdy';
    else if (!order && two.some((p) => p.a !== p.b)) refuse('date_format', 'dates like 03/04 can be read two ways: send date_format "mdy" or "dmy"');
  }
  return parts.map((p) => {
    const r = p.iso || (order === 'dmy' ? `${p.y}-${pad(p.b)}-${pad(p.a)}` : `${p.y}-${pad(p.a)}-${pad(p.b)}`);
    return realDate(r) ? r : refuse('date', `"${r}" is not a real date`);
  });
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z#]+/g, ' ').trim();
const find = (h, names) => { for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; } return -1; };

export function bankCsv(content, exp, hint) {
  const rows = csv(content);
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const h = rows[i].map(norm);
    const d = find(h, ['date', 'transaction date', 'posted date', 'posting date', 'post date', 'value date', 'completed date', 'data']), a = find(h, ['amount', 'transaction amount', 'value', 'valor']);
    const out = find(h, ['debit', 'withdrawal', 'withdrawals', 'money out', 'paid out', 'debit amount']), inn = find(h, ['credit', 'deposit', 'deposits', 'money in', 'paid in', 'credit amount']);
    const t = find(h, ['description', 'payee', 'name', 'transaction description', 'details', 'narrative', 'merchant', 'memo', 'reference', 'descricao', 'descri o']);
    if (d < 0 || t < 0 || (a < 0 && (out < 0 || inn < 0))) continue;
    const body = rows.slice(i + 1).map((r, k) => ({ r, line: i + k + 2 })).filter(({ r }) => r[d] && (a >= 0 ? r[a] : r[out] || r[inn]));
    const ds = dates(body.map(({ r }) => r[d]), hint);
    return body.map(({ r, line }, k) => {
      const w = `line ${line}`;
      const amount = a >= 0 ? looseAmount(r[a], exp, w) : Math.abs(looseAmount(r[inn], exp, w) || 0) - Math.abs(looseAmount(r[out], exp, w) || 0);
      return { date: ds[k], amount, description: r[t] || '(no description)' };
    }).filter((x) => x.amount);
  }
  return refuse('csv', 'could not find the header: the CSV needs columns for date, description and amount (or debit and credit)');
}

const ent = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
export function ofx(content, exp) {
  const tag = (b, n) => { const m = b.match(new RegExp(`<${n}>([^<\\r\\n]*)`, 'i')); return m ? ent(m[1]) : ''; };
  const list = content.split(/<STMTTRN>/i).slice(1).map((b, i) => {
    const t = b.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0], d = tag(t, 'DTPOSTED').slice(0, 8), iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    if (!realDate(iso)) refuse('date', `transaction ${i + 1}: cannot read the date`);
    const name = tag(t, 'NAME'), memo = tag(t, 'MEMO');
    return { date: iso, amount: looseAmount(tag(t, 'TRNAMT'), exp, `transaction ${i + 1}`), description: [name, memo !== name ? memo : ''].filter(Boolean).join(' ') || tag(t, 'TRNTYPE') || '(no description)', fitid: tag(t, 'FITID') || null };
  }).filter((x) => x.amount);
  const lb = content.match(/<LEDGERBAL>([\s\S]{0,300})/i), bd = lb && tag(lb[1], 'DTASOF').slice(0, 8);
  const cur = tag(content, 'CURDEF');
  return { list, currency: cur || null, balance: lb && bd ? { date: `${bd.slice(0, 4)}-${bd.slice(4, 6)}-${bd.slice(6, 8)}`, amount: looseAmount(tag(lb[1], 'BALAMT'), exp, 'balance') } : null };
}

/** SQ *BLUE BOTTLE 8842 and SQ *BLUE BOTTLE 1175 are the same payee. */
export function payeeKey(s) {
  return String(s).toUpperCase().replace(/\b(POS|DEBIT|CREDIT|CARD|PURCHASE|ACH|CHECKCARD|PAYMENT|RECURRING|ONLINE|WEB|PPD|CCD|ID|REF)\b/g, ' ').replace(/[^\p{L} ]+/gu, ' ').split(/\s+/).filter((w) => w.length > 1).slice(0, 3).join(' ') || String(s).toUpperCase().slice(0, 40);
}

/** Journal export: QuickBooks (date only on the first line of each transaction), Xero, or any CSV with date, account, debit, credit. */
export function journalCsv(content, exp, hint) {
  const rows = csv(content);
  let i = 0, c;
  for (; i < Math.min(rows.length, 30); i++) {
    const h = rows[i].map(norm);
    c = { date: find(h, ['date', 'journal date', 'transaction date']), acc: find(h, ['account', 'account name', 'full name', 'distribution account']), code: find(h, ['account code', 'account number', 'account #']), d: find(h, ['debit', 'debit amount']), k: find(h, ['credit', 'credit amount']), a: find(h, ['amount', 'net amount']),
      id: find(h, ['trans #', 'transaction id', 'journal number', 'journal no', 'journal id', 'entry', 'entry no', 'entry number', 'journal']), num: find(h, ['num', 'number', 'no', 'reference']), name: find(h, ['name', 'contact', 'contact name', 'customer', 'vendor']), type: find(h, ['account type']), memo: find(h, ['memo description', 'memo', 'description', 'narration', 'line description']) };
    if (c.date >= 0 && (c.acc >= 0 || c.code >= 0) && ((c.d >= 0 && c.k >= 0) || c.a >= 0)) break;
    c = null;
  }
  if (!c) refuse('csv', 'could not find the header: the journal needs columns for date, account, debit and credit');
  const at = (r, k) => (k >= 0 ? r[k] || '' : '');
  const body = rows.slice(i + 1).map((r, k) => ({ r, line: i + k + 2 })).filter(({ r }) => at(r, c.acc) || at(r, c.code));
  const ids = c.id >= 0 && body.every(({ r }) => at(r, c.id)), blanks = body.some(({ r }) => !at(r, c.date));
  const groups = []; let g = null, sum = 0, lastDate = '';
  for (const { r, line } of body) {
    const amt = c.d >= 0 && c.k >= 0 ? (looseAmount(at(r, c.d), exp, `line ${line}`) || 0) - (looseAmount(at(r, c.k), exp, `line ${line}`) || 0) : looseAmount(at(r, c.a), exp, `line ${line}`) || 0;
    const key = at(r, c.id), d = at(r, c.date);
    const starts = !g || (ids ? key !== g.key : blanks ? Boolean(d) : (sum === 0 && g.lines.length > 1) || d !== lastDate);
    if (starts) { if (!d) refuse('date', `line ${line}: the transaction has no date`); g = { key, line, raw: d, num: at(r, c.num), lines: [] }; groups.push(g); sum = 0; }
    if (d) lastDate = d;
    if (amt) g.lines.push({ account: at(r, c.acc), code: at(r, c.code), type: at(r, c.type), amount: amt, name: at(r, c.name), memo: at(r, c.memo), line });
    sum += amt;
  }
  const full = groups.filter((x) => x.lines.length), ds = dates(full.map((x) => x.raw), hint);
  const errors = [];
  const entries = full.map((x, n) => {
    const diff = x.lines.reduce((s, l) => s + l.amount, 0);
    if (diff || x.lines.length < 2) errors.push({ line: x.line, message: diff ? `transaction out of balance by ${format(Math.abs(diff), exp)}` : 'transaction with a single line' });
    return { date: ds[n], number: x.num, memo: x.lines.find((l) => l.memo)?.memo || '', lines: x.lines };
  });
  return { entries, errors };
}

const GUESS = [[/accum.*deprec|equipment|furniture|vehicle|building|fixed asset/, 'asset', 'fixed'], [/receivable|a\/r/, 'asset', ''], [/payable|a\/p/, 'liability', ''], [/credit card|visa|mastercard|amex/, 'liability', 'credit_card'],
  [/loan|mortgage|liabilit|deferred|unearned|accrued|tax agency|gst|vat|sales tax/, 'liability', ''], [/equity|owner|partner|capital|draw|distribution|retained|common stock|investment by/, 'equity', ''],
  [/checking|savings|bank|cash|undeposited|paypal|stripe|petty/, 'asset', 'bank'], [/cost of|cogs|cost of goods/, 'expense', 'cogs'], [/prepaid|inventory|deposit|asset/, 'asset', ''],
  [/sales|revenue|income|fees billed|services|interest earned|refunds to customers|discounts given/, 'income', '']];
/** A suggestion shown to the person before anything is written. Expense is the fallback. */
export function guessType(name) { const s = String(name).toLowerCase(); const fee = /fee|expense|charge/.test(s) && !/billed/.test(s); const g = !fee && GUESS.find(([re]) => re.test(s)); return g ? { type: g[1], detail: g[2] } : { type: 'expense', detail: '' }; }
